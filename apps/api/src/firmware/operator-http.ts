/**
 * The operator's firmware controls: what each channel serves, promote, halt and
 * ingest. The operator gate and the JWT guard run before this router (server.ts).
 * Errors are neutral reason codes; nothing here echoes a manifest, key or URL.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { asServer, type Db } from '../platform/db/db.ts';
import { moduleJournal } from '../platform/logger.ts';
import { IngestSourceError, ingestFromGithub } from './ingest-github.ts';
import { getChannel, type IngestResult } from './store.ts';
import {
  ANDROID_HALT_REASONS, clearAndroidHalt, getAndroidHalt, setAndroidHalt, type AndroidHaltReason, type AndroidLastGood,
} from './android-health.ts';
import type { FirmwareChannelName } from './offer-policy.ts';
import { parseVersion } from './semver.ts';
import { FirmwareVerifyError } from './verify.ts';

const journal = moduleJournal('firmware');

export interface OperatorFirmwareDeps {
  getDb: () => Promise<Db>;
  ingest?: (db: Db, input: { tag: string }) => Promise<IngestResult>;
}

const CHANNELS = ['dev', 'beta', 'stable'] as const;
const Channel = z.enum(CHANNELS);
const Board = z.string().min(1).max(64);
const Version = z.string().refine((text) => parseVersion(text) !== null);

export const PromoteBody = z.object({ channel: Channel, board: Board, version: Version, rollout_pct: z.number().int().min(0).max(100).default(100) }).strict();
export const HaltBody = z.object({ channel: Channel, board: Board, halted: z.boolean() }).strict();
export const IngestBody = z.object({ tag: z.string().min(1).max(32) }).strict();
/** Android's largest versionCode. */
const AndroidVersionCode = z.number().int().min(1).max(2_100_000_000);
/**
 * The Bob box release halt (row 27.1): the bad code with its reason, or `halted: false` to clear it. The last good
 * build is written together and must precede the bad one (the roll-forward publishes bad + 1).
 */
export const AndroidHaltBody = z.discriminatedUnion('halted', [
  z.object({
    channel: Channel,
    halted: z.literal(true),
    version_code: AndroidVersionCode,
    reason: z.enum(ANDROID_HALT_REASONS).default('operator'),
    last_good_version_code: AndroidVersionCode.optional(),
    last_good_version_name: z.string().regex(/^[0-9A-Za-z._-]{1,32}$/).optional(),
  }).strict(),
  z.object({ channel: Channel, halted: z.literal(false) }).strict(),
]);
export const BoardQuery = z.union([Board, z.array(Board).max(16)]).default('cardputer');

/** A valid Android halt request: clear a channel's marker, or mark a release bad with its last good pointer. */
type AndroidHaltRequest =
  | { kind: 'clear'; channel: FirmwareChannelName }
  | { kind: 'halt'; channel: FirmwareChannelName; versionCode: number; reason: AndroidHaltReason; lastGood: AndroidLastGood | null };

/**
 * The body as one request, or null: the last good code and name go together, and the code must precede the bad one (a
 * roll-forward publishes the bad code plus one; a stale or wrong code is refused).
 */
function parseAndroidHalt(body: unknown): AndroidHaltRequest | null {
  const parsed = AndroidHaltBody.safeParse(body);
  if (!parsed.success) return null;
  if (!parsed.data.halted) return { kind: 'clear', channel: parsed.data.channel };
  const { channel, version_code: versionCode, reason, last_good_version_code: lastGoodCode, last_good_version_name: lastGoodName } = parsed.data;
  if ((lastGoodCode === undefined) !== (lastGoodName === undefined)) return null;
  if (lastGoodCode !== undefined && lastGoodCode >= versionCode) return null;
  const lastGood = lastGoodCode === undefined || lastGoodName === undefined
    ? null
    : { versionCode: lastGoodCode, versionName: lastGoodName };
  return { kind: 'halt', channel, versionCode, reason, lastGood };
}

interface ReleaseRow {
  version: string;
  boards: string[];
  size: number;
  mandatory: boolean;
  security_fix: boolean;
  key_id: string;
  created_at: Date | string;
}

const fail = (response: Response, status: number, code: string): void => {
  response.status(status).json({ error: { code } });
};

/** The last good build as the route reports it (the operator's JSON names). */
function lastGoodJson(halt: { lastGood: AndroidLastGood | null } | null): { version_code: number; version_name: string } | null {
  const lastGood = halt?.lastGood ?? null;
  return lastGood === null ? null : { version_code: lastGood.versionCode, version_name: lastGood.versionName };
}

const call = <T>(db: Db, sql: string, params: unknown[]): Promise<T[]> => asServer(db, (s) => s.query<T>(sql, params));

async function release(db: Db, version: string): Promise<ReleaseRow | null> {
  return (await call<ReleaseRow>(db, 'select * from bob_private.fw_get_release($1)', [version]))[0] ?? null;
}

async function channelReport(db: Db, channel: (typeof CHANNELS)[number], board: string): Promise<object | null> {
  const current = await getChannel(db, channel, board);
  if (current === null) return null;
  const [counts] = await call<{ attempts: number; rollbacks: number; fleet_size: number }>(
    db, 'select * from bob_private.fw_halt_counts($1, $2)', [channel, board],
  );
  const row = await release(db, current.version);
  return {
    channel, board, version: current.version, rollout_pct: current.rolloutPct, halted: current.halted,
    release: row === null ? null : { boards: row.boards, size: row.size, mandatory: row.mandatory, security_fix: row.security_fix, key_id: row.key_id, created_at: row.created_at },
    last_7_days: { attempts: counts?.attempts ?? 0, rollbacks: counts?.rollbacks ?? 0, fleet_size: counts?.fleet_size ?? 0 },
  };
}

const INGEST_STATUS: Record<string, number> = { bad_tag: 400, release_not_found: 404, asset_missing: 404, too_large: 413, fetch_failed: 502 };

interface AndroidHaltResult {
  status: number;
  body: object;
}

/** A clear: the marker's code stays as its floor, and the journal says which code was released. */
async function clearAndroidRelease(db: Db, channel: FirmwareChannelName): Promise<AndroidHaltResult> {
  const before = await getAndroidHalt(db, channel);
  const changed = await clearAndroidHalt(db, channel);
  if (changed) {
    journal('v2.app_release_halt', {
      channel, halted: false, ...(before === null ? {} : { version_code: before.versionCode }),
    });
  }
  return { status: 200, body: { channel, halted: false } };
}

/** A halt: answer with the stored pointer, which a request that names none keeps (the operator's earlier choice). */
async function haltAndroidRelease(
  db: Db,
  channel: FirmwareChannelName,
  versionCode: number,
  reason: AndroidHaltReason,
  lastGood: AndroidLastGood | null,
): Promise<AndroidHaltResult> {
  const changed = await setAndroidHalt(db, channel, { versionCode, reason, lastGood });
  const effective = lastGoodJson(await getAndroidHalt(db, channel));
  if (changed) {
    journal('v2.app_release_halt', {
      channel, halted: true, version_code: versionCode, reason,
      ...(effective === null ? {} : { last_good_version_code: effective.version_code }),
    });
  }
  return { status: 200, body: { channel, halted: true, version_code: versionCode, reason, last_good: effective } };
}

export function createOperatorFirmwareRouter({ getDb, ingest }: OperatorFirmwareDeps): Router {
  const router = Router();

  router.get('/', async (request, response) => {
    const boards = BoardQuery.safeParse(request.query.board);
    if (!boards.success) return fail(response, 400, 'invalid_request');
    const db = await getDb();
    const channels = [];
    for (const channel of CHANNELS) {
      for (const board of [boards.data].flat()) {
        const entry = await channelReport(db, channel, board);
        if (entry !== null) channels.push(entry);
      }
    }
    response.json({ channels });
  });

  router.post('/channel', async (request, response) => {
    const body = PromoteBody.safeParse(request.body);
    if (!body.success) return fail(response, 400, 'invalid_request');
    const { channel, board, version, rollout_pct } = body.data;
    const db = await getDb();
    const row = await release(db, version);
    if (row === null) return fail(response, 404, 'unknown_release');
    if (!row.boards.includes(board)) return fail(response, 400, 'board_not_in_release');
    await call(db, 'select bob_private.fw_set_channel($1, $2, $3, $4)', [channel, board, version, rollout_pct]);
    journal('v2.ota.promote', { channel, board, version, rollout_pct });
    response.json({ channel, board, version, rollout_pct });
  });

  router.post('/halt', async (request, response) => {
    const body = HaltBody.safeParse(request.body);
    if (!body.success) return fail(response, 400, 'invalid_request');
    const { channel, board, halted } = body.data;
    const db = await getDb();
    if ((await getChannel(db, channel, board)) === null) return fail(response, 404, 'unknown_channel');
    const [set] = await call<{ changed: boolean }>(db, 'select bob_private.fw_set_halted($1, $2, $3) as changed', [channel, board, halted]);
    if (set?.changed === true) journal('v2.ota.halt', { channel, board, halted });
    response.json({ channel, board, halted });
  });

  router.post('/ingest', async (request, response) => {
    const body = IngestBody.safeParse(request.body);
    if (!body.success) return fail(response, 400, 'invalid_request');
    try {
      const db = await getDb();
      const result = await (ingest ?? ((d, input) => ingestFromGithub(d, input)))(db, body.data);
      response.json(result);
    } catch (error) {
      if (error instanceof FirmwareVerifyError) return fail(response, 422, error.code);
      if (error instanceof IngestSourceError) return fail(response, INGEST_STATUS[error.code] ?? 502, error.code);
      throw error;
    }
  });

  /** The Bob box release markers: each channel's halted code, reason and last good pointer (row 27.1). */
  router.get('/android', async (_request, response) => {
    const db = await getDb();
    const channels = [];
    for (const channel of CHANNELS) {
      const halt = await getAndroidHalt(db, channel);
      channels.push({
        channel,
        halted: halt === null ? null : {
          version_code: halt.versionCode,
          reason: halt.reason,
          last_good: lastGoodJson(halt),
          updated_at: halt.updatedAt,
        },
      });
    }
    response.json({ channels });
  });

  /**
   * Halts (or resumes) a Bob box release for the operator's roll-forward. A box's own failed health report marks a
   * release bad automatically; this route is how the operator overrides or clears it and records the last good build.
   */
  router.post('/android/halt', async (request, response) => {
    const haltRequest = parseAndroidHalt(request.body);
    if (haltRequest === null) return fail(response, 400, 'invalid_request');
    const db = await getDb();
    const result = haltRequest.kind === 'clear'
      ? await clearAndroidRelease(db, haltRequest.channel)
      : await haltAndroidRelease(db, haltRequest.channel, haltRequest.versionCode, haltRequest.reason, haltRequest.lastGood);
    response.status(result.status).json(result.body);
  });

  return router;
}
