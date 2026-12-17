// The live mirror (row 15.2): a Bob box POSTs the newest JPEG of its screen to /v2/device/mirror/frame with its
// device bearer, and its owner reads GET /api/devices/:id/mirror/frame. One picture per box in memory, newest
// wins, 5 s old at most, accepted and served only while the box is mirroring, never journaled. Real HTTP over the
// real local Postgres; the box is a fake socket on the real control registry.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { createMirrorRouter, MIRROR_FRAME_MAX_BYTES } from '../../src/devices/mirror-http.ts';
import { MIRROR_FRAME_TTL_MS, latestMirrorFrame, resetMirrorFrames } from '../../src/devices/mirror-store.ts';
import { controlRegistry, REMOTE_QUIET_MS, type ControlLink } from '../../src/devices/control/registry.ts';
import { ControlCommandSchema, type ControlCommandDto } from '../../src/devices/control/protocol.ts';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const newToken = (): string => `olxd_${randomBytes(32).toString('base64url')}`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2_000), Buffer.from([0xff, 0xd9])]);

/** A paired box: its owner's JWT (the web's bearer) and its own device token (the upload's bearer). */
type Box = { userId: string; token: string; deviceId: string; deviceToken: string };

/** A fake control socket for a box on the real registry. */
interface FakeBox {
  box: Box;
  link: ControlLink;
  sent: ControlCommandDto[];
}

const frame = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8');

describe('live mirror routes', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let base = '';
  let mine: Box;
  let theirs: Box;
  let journal: Array<Record<string, unknown>> = [];
  const boxes: FakeBox[] = [];

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);

  const addDevice = async (owner: string, token: string): Promise<string> => {
    const [row] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'Bob box', 'android', '1.0.0', $2) returning id`,
      [owner, createHash('sha256').update(token).digest()],
    );
    return row?.id ?? '';
  };

  async function account(): Promise<Box> {
    const owner = await addAccount(pg);
    const deviceToken = newToken();
    const deviceId = await addDevice(owner.userId, deviceToken);
    const token = await signToken({ userId: owner.userId, sessionId: owner.sessionId });
    return { userId: owner.userId, token, deviceId, deviceToken };
  }

  const post = (body: Uint8Array = JPEG, opts: { token?: string | null; type?: string } = {}): Promise<Response> => {
    const token = opts.token === undefined ? mine.deviceToken : opts.token;
    return fetch(`${base}/v2/device/mirror/frame`, {
      method: 'POST',
      headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), 'Content-Type': opts.type ?? 'image/jpeg' },
      body: body as BodyInit,
    });
  };
  const readFrame = (token: string, deviceId: string, etag?: string): Promise<Response> =>
    fetch(`${base}/api/devices/${deviceId}/mirror/frame`, {
      headers: { Authorization: `Bearer ${token}`, ...(etag === undefined ? {} : { 'If-None-Match': etag }) },
    });
  const rejected = (): Array<Record<string, unknown>> => journal.filter((line) => line.event === 'v2.mirror_rejected');

  /** Attaches a fake control socket for the box. */
  function connectBox(box: Box): FakeBox {
    const fake = { box, sent: [] as ControlCommandDto[] } as FakeBox;
    const socket = {
      readyState: 1,
      send: (text: string): void => { fake.sent.push(ControlCommandSchema.parse(JSON.parse(text))); },
      close: (): void => undefined,
      terminate: (): void => undefined,
    };
    fake.link = controlRegistry.connect({ userId: box.userId, deviceId: box.deviceId }, socket as never);
    boxes.push(fake);
    return fake;
  }

  /** The box's mirror_start written and acked, so the server carries the box's frames. */
  async function startMirror(box: Box, fps = 2): Promise<FakeBox> {
    const fake = connectBox(box);
    const started = controlRegistry.send(box.userId, box.deviceId, 'mirror_start', { fps });
    const command = fake.sent.filter((entry) => entry.payload.name === 'mirror_start').at(-1);
    if (command === undefined) throw new Error('mirror_start was not written');
    fake.link.receive(frame({ v: 1, type: 'ack', id: 'ak_1', payload: { command_id: command.id, ok: true, result: {} } }), false);
    await expect(started).resolves.toEqual({ ok: true, result: {} });
    return fake;
  }

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    const app = express();
    app.use(express.json());
    app.use('/v2/device/mirror', createMirrorRouter({ getDb: () => Promise.resolve(db) }));
    // The same route under a one-request limit, for the per-IP burst test.
    app.use('/limited/mirror', createMirrorRouter({ getDb: () => Promise.resolve(db), perMinute: 1 }));
    app.use('/api', createJwtWebAuthGuard(createLocalVerifier({ jwks: testJwks, issuer: testIssuer })));
    app.use('/api/devices', createDevicesRouter({
      getDb: () => Promise.resolve(db),
      requireActiveSession: requireActiveSession(() => Promise.resolve(db)),
      events: getAccountEvents(),
      deviceSessions: getDeviceSessions(),
    }));
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    mine = await account();
    theirs = await account();
  }, 120_000);

  afterAll(async () => {
    server.close();
    await closeTestDb(pg);
  });

  beforeEach(async () => {
    journal = [];
    resetMirrorFrames();
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
    // Every test starts with the default box mirroring; `theirs` never starts one.
    await startMirror(mine);
  });
  afterEach(() => {
    for (const fake of boxes.splice(0)) {
      fake.link.closed();
      controlRegistry.closeDevice(fake.box.deviceId, 4003, 'revoked');
    }
    setJournalSink(null);
    vi.useRealTimers();
  });

  it('keeps the newest frame and serves it to its owner as image/jpeg, advancing its ETag', async () => {
    expect((await post(JPEG)).status).toBe(201);
    expect(await (await post(JPEG)).json()).toEqual({ ok: true });
    const res = await readFrame(mine.token, mine.deviceId);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^image\/jpeg/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const etag = res.headers.get('etag');
    expect(etag).toMatch(/^"\d+"$/);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(JPEG);

    const newer = Buffer.concat([JPEG.subarray(0, 4), randomBytes(1_000), Buffer.from([0xff, 0xd9])]);
    expect((await post(newer)).status).toBe(201);
    const next = await readFrame(mine.token, mine.deviceId);
    expect(next.headers.get('etag')).not.toBe(etag);
    expect(Buffer.from(await next.arrayBuffer())).toEqual(newer);
    // The old ETag is not the newest frame any more: a full picture, not a 304.
    expect((await readFrame(mine.token, mine.deviceId, etag as string)).status).toBe(200);
  });

  it('answers 304 for the frame already held, and 204 before the first and once it is 5 s old', async () => {
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(204);
    await post(JPEG);
    const etag = (await readFrame(mine.token, mine.deviceId)).headers.get('etag') as string;
    expect((await readFrame(mine.token, mine.deviceId, etag)).status).toBe(304);

    const postedAt = latestMirrorFrame(mine.userId, mine.deviceId)?.at ?? 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(postedAt + MIRROR_FRAME_TTL_MS - 1);
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(200);
    vi.setSystemTime(postedAt + MIRROR_FRAME_TTL_MS);
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(204);
  });

  it("answers the one 404 body for another account's box and unknown ids, and leaves their frame alone", async () => {
    await post(JPEG);
    for (const id of [mine.deviceId, randomUUID(), 'not-a-device']) {
      const res = await readFrame(theirs.token, id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: 'not_found' } });
    }
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(200);
  });

  it('answers 401 for a missing, malformed, unknown or revoked device token, and stores nothing', async () => {
    expect((await post(JPEG, { token: null })).status).toBe(401);
    expect((await post(JPEG, { token: 'olxd_short' })).status).toBe(401);
    expect((await post(JPEG, { token: newToken() })).status).toBe(401);
    await admin('update bob.devices set revoked_at = now() where id = $1::uuid', [mine.deviceId]);
    try {
      expect((await post(JPEG)).status).toBe(401);
    } finally {
      await admin('update bob.devices set revoked_at = null where id = $1::uuid', [mine.deviceId]);
    }
    expect(rejected().map((line) => line.reason)).toEqual(['unauthorized', 'unauthorized', 'unauthorized', 'unauthorized']);
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(204);
  });

  it('answers 415 for another content type and 413 past 1 MiB, and stores nothing', async () => {
    expect((await post(JPEG, { type: 'image/png' })).status).toBe(415);
    expect(MIRROR_FRAME_MAX_BYTES).toBe(1024 * 1024);
    const big = Buffer.concat([JPEG.subarray(0, 4), Buffer.alloc(MIRROR_FRAME_MAX_BYTES - 3)]);
    expect((await post(big)).status).toBe(413);
    expect(rejected().map((line) => [line.status, line.reason])).toEqual([[415, 'unsupported_type'], [413, 'too_large']]);
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(204);
  });

  it('answers 400 for bytes that are not a JPEG, and keeps the last good frame', async () => {
    await post(JPEG);
    expect((await post(Buffer.from('not a jpeg at all'))).status).toBe(400);
    expect((await post(new Uint8Array(0))).status).toBe(400);
    expect(rejected().map((line) => line.reason)).toEqual(['not_jpeg', 'not_jpeg']);
    expect((await readFrame(mine.token, mine.deviceId)).status).toBe(200);
  });

  it('refuses a frame while no mirror is on, and serves nothing for that box', async () => {
    const refused = await post(JPEG, { token: theirs.deviceToken });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: { code: 'not_mirroring' } });
    expect((await readFrame(theirs.token, theirs.deviceId)).status).toBe(204);
    expect(latestMirrorFrame(theirs.userId, theirs.deviceId)).toBeNull();
    expect(rejected()).toEqual([expect.objectContaining({ status: 409, reason: 'not_mirroring' })]);
  });

  it('a Stop at the box drops the frame and refuses the next upload, so the owner reads 204', async () => {
    const stopped = await startMirror(await account());
    expect((await post(JPEG, { token: stopped.box.deviceToken })).status).toBe(201);
    expect((await readFrame(stopped.box.token, stopped.box.deviceId)).status).toBe(200);
    stopped.link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
    expect(controlRegistry.mirrorState(stopped.box.userId, stopped.box.deviceId)).toEqual({ active: false, fps: null });
    expect(latestMirrorFrame(stopped.box.userId, stopped.box.deviceId)).toBeNull();
    expect((await readFrame(stopped.box.token, stopped.box.deviceId)).status).toBe(204);
    expect((await post(JPEG, { token: stopped.box.deviceToken })).status).toBe(409);
  });

  it('the quiet end drops the frame and refuses uploads: the owner reads 204 after the 2 quiet minutes', async () => {
    const box = await account();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    await startMirror(box);
    expect((await post(JPEG, { token: box.deviceToken })).status).toBe(201);
    expect((await readFrame(box.token, box.deviceId)).status).toBe(200);
    await vi.advanceTimersByTimeAsync(REMOTE_QUIET_MS);
    expect(controlRegistry.mirrorState(box.userId, box.deviceId)).toEqual({ active: false, fps: null });
    expect(latestMirrorFrame(box.userId, box.deviceId)).toBeNull();
    expect((await readFrame(box.token, box.deviceId)).status).toBe(204);
    expect((await post(JPEG, { token: box.deviceToken })).status).toBe(409);
  });

  it('never journals a frame: a good upload leaves no line, and a refusal only its status and reason', async () => {
    await post(JPEG);
    expect(journal).toEqual([]);
    await post(Buffer.from('no jpeg here'));
    expect(JSON.stringify(journal)).not.toContain(JPEG.toString('base64'));
    expect(rejected()).toEqual([expect.objectContaining({ status: 400, reason: 'not_jpeg' })]);
    expect(rejected()[0]).not.toHaveProperty('bytes');
    expect(rejected()[0]).not.toHaveProperty('device_id');
  });

  it('lets a normal frame through and refuses a burst from the same address with 429, one line', async () => {
    const limited = (): Array<Record<string, unknown>> => journal.filter((line) => line.event === 'v2.rate_limited');
    const limitedPost = (): Promise<Response> => fetch(`${base}/limited/mirror/frame`, {
      method: 'POST', headers: { Authorization: `Bearer ${mine.deviceToken}`, 'Content-Type': 'image/jpeg' }, body: JPEG as BodyInit,
    });
    expect((await limitedPost()).status).toBe(201);
    const refused = await limitedPost();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: { code: 'rate_limited' } });
    expect(limited()).toEqual([expect.objectContaining({ route: '/v2/device/mirror/frame', module: 'platform' })]);
    expect(JSON.stringify(journal)).not.toContain(mine.deviceToken);
  });

  it('forgets the frame when the box is revoked (DELETE /api/devices/:id)', async () => {
    // A box of its own, so the rest of the file keeps its device.
    const revoked = await account();
    await startMirror(revoked);
    expect((await post(JPEG, { token: revoked.deviceToken })).status).toBe(201);
    expect((await readFrame(revoked.token, revoked.deviceId)).status).toBe(200);
    const res = await fetch(`${base}/api/devices/${revoked.deviceId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${revoked.token}` } });
    expect(res.status).toBe(204);
    expect(latestMirrorFrame(revoked.userId, revoked.deviceId)).toBeNull();
    expect((await readFrame(revoked.token, revoked.deviceId)).status).toBe(404);
  });
});
