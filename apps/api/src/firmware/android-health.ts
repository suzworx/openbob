/**
 * The Bob box (apps/android) release health (row 27.1, D18 U5/U6): the one release per channel that is marked bad,
 * with the operator's last-good pointer that a roll-forward rebuild starts from. Server-only data (no account id, no
 * PII): channel, version codes, names and a bounded reason. Rows live behind bob_private definers (the migration
 * 20261205120000_android_release_health.sql); the release read route answers 204 while the channel's release is the
 * halted code, and a new (higher) release supersedes the marker without needing a clear.
 *
 * A box's report is never the sole authority: it marks only the code it is actually running, never touches the
 * operator's pointer or reason for that same code, and a cleared code stays floored against a stale report until the
 * box reports a new checking window. The control hook repeats its last update on every reconnect, so an unchanged
 * report is answered from memory instead of a second write.
 */
import { moduleJournal } from '../platform/logger.ts';
import { asServer, type Db } from '../platform/db/db.ts';
import type { ControlUpdatePayload } from '../devices/control/protocol.ts';
import type { FirmwareChannelName } from './offer-policy.ts';
import { channelFor } from './store.ts';

const journal = moduleJournal('firmware');

/** Why a release is marked bad: the box's failed health check, an operator's judgement, or a known bad build. */
export const ANDROID_HALT_REASONS = ['health_failed', 'bad_build', 'operator'] as const;

export type AndroidHaltReason = (typeof ANDROID_HALT_REASONS)[number];

export interface AndroidLastGood {
  versionCode: number;
  versionName: string;
}

/** A channel's halted release: the code that must not be offered, why, and the last good build a roll-forward rebuilds. */
export interface AndroidHalt {
  versionCode: number;
  reason: AndroidHaltReason;
  lastGood: AndroidLastGood | null;
  updatedAt: string;
}

interface HaltRow {
  version_code: number;
  reason: AndroidHaltReason;
  last_good_version_code: number | null;
  last_good_version_name: string | null;
  updated_at: Date | string;
}

/**
 * The last health payload seen per device, with the channel a write resolved for it: the control service sends its
 * whole update state on every reconnect, and an unchanged failed report must not cost another write. Kept in memory
 * only: after a restart one report per device is a fair price for not persisting a second piece of device state.
 */
const lastReports = new Map<string, { key: string; channel: FirmwareChannelName | null }>();

const call = <T>(db: Db, sql: string, params: unknown[]): Promise<T[]> => asServer(db, (s) => s.query<T>(sql, params));

function toHalt(row: HaltRow): AndroidHalt {
  return {
    versionCode: row.version_code,
    reason: row.reason,
    lastGood: row.last_good_version_code === null || row.last_good_version_name === null
      ? null
      : { versionCode: row.last_good_version_code, versionName: row.last_good_version_name },
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** The channel's halted release, or null when it offers its current one (a cleared floor offers it again). */
export async function getAndroidHalt(db: Db, channel: FirmwareChannelName): Promise<AndroidHalt | null> {
  const [row] = await call<HaltRow>(db, 'select * from bob_private.android_halt_get($1)', [channel]);
  return row === undefined ? null : toHalt(row);
}

/**
 * Marks `versionCode` bad on `channel` for the box's own failed health report. A stale report for an older code
 * changes nothing once a newer code is marked; a repeated report is idempotent. `last_good` always belongs to the
 * operator: a box report never writes it. True when the marker changed.
 */
export async function markAndroidReleaseBad(
  db: Db,
  channel: FirmwareChannelName,
  versionCode: number,
  reason: AndroidHaltReason = 'health_failed',
): Promise<boolean> {
  const [row] = await call<{ changed: boolean }>(db, 'select bob_private.android_halt_mark_bad($1, $2, $3) as changed',
    [channel, versionCode, reason]);
  return row?.changed === true;
}

/** The operator's halt: the bad code, its reason and the last good build (which must precede the bad one). */
export async function setAndroidHalt(
  db: Db,
  channel: FirmwareChannelName,
  { versionCode, reason, lastGood }: { versionCode: number; reason: AndroidHaltReason; lastGood: AndroidLastGood | null },
): Promise<boolean> {
  const [row] = await call<{ changed: boolean }>(db, 'select bob_private.android_halt_set($1, $2, $3, $4, $5) as changed',
    [channel, versionCode, reason, lastGood?.versionCode ?? null, lastGood?.versionName ?? null]);
  return row?.changed === true;
}

/** A box's new health window on the cleared code re-opens it, so a later failure may mark it again. */
async function reopenAndroidHealth(db: Db, channel: FirmwareChannelName, versionCode: number): Promise<boolean> {
  const [row] = await call<{ changed: boolean }>(db, 'select bob_private.android_halt_reopen($1, $2) as changed',
    [channel, versionCode]);
  return row?.changed === true;
}

/** Forgets an unchanged-report cache: every device whose channel was just cleared may report it again. */
function forgetAndroidHealthReports(channel: FirmwareChannelName): void {
  for (const [deviceId, report] of lastReports) {
    if (report.channel === channel) lastReports.delete(deviceId);
  }
}

/** Clears the channel's marker: it offers its current release again. True when one was there. */
export async function clearAndroidHalt(db: Db, channel: FirmwareChannelName): Promise<boolean> {
  const [row] = await call<{ changed: boolean }>(db, 'select bob_private.android_halt_clear($1) as changed', [channel]);
  const changed = row?.changed === true;
  if (changed) forgetAndroidHealthReports(channel);
  return changed;
}

/** Test seam: forget every device's last report (a test reuses device ids and version codes across cases). */
export function resetAndroidHealthDedupe(): void {
  lastReports.clear();
}

/** Everything that makes a health report a different report: the phase, the build, and the health state. */
function reportKey(update: ControlUpdatePayload): string {
  const health = update.health;
  return [update.state, update.current_version_code, update.target_version_code ?? '', health?.state ?? '',
    health?.reason ?? ''].join(':');
}

type HealthReport = NonNullable<ControlUpdatePayload['health']>;

/** The installed build's channel and the report's effect: a verdict marks it, a new window lifts a cleared floor. */
async function applyHealthReport(
  db: Db,
  deviceId: string,
  health: HealthReport,
  versionCode: number,
  key: string,
): Promise<void> {
  const device = await channelFor(db, deviceId);
  if (device === null) return;
  lastReports.set(deviceId, { key, channel: device.channel });
  if (health.state === 'checking') {
    // A new window (a fresh install, or a restart before a verdict): a cleared floor for this code is open again.
    await reopenAndroidHealth(db, device.channel, versionCode);
    return;
  }
  const changed = await markAndroidReleaseBad(db, device.channel, versionCode, 'health_failed');
  // One journal line per marker change: a box repeats its last update on every reconnect.
  if (changed) {
    journal('v2.app_release_health', {
      device_id: deviceId, channel: device.channel, version_code: versionCode, state: 'failed',
      reason: health.reason ?? 'unknown',
    });
  }
}

/**
 * A box's `update` report is not the sole authority (the operator and the server's own release state are), but a
 * failed health check is recorded for the operator: the installed build is marked bad on the box's channel, so the
 * next check answers 204 and the roll-forward releases a higher code. Only the build the box is actually running
 * counts (`current_version_code`, state `installed`): a target it has not installed proves nothing. Never throws to
 * the socket: a store outage is journaled and the box's report is dropped.
 */
export async function recordAndroidHealth(
  getDb: () => Promise<Db>,
  deviceId: string,
  update: ControlUpdatePayload,
): Promise<void> {
  const health = update.health;
  if (health === undefined || health === null) return;
  if (update.state !== 'installed') return;
  const versionCode = update.current_version_code;
  if (update.target_version_code !== null && update.target_version_code !== versionCode) return;
  if (!Number.isInteger(versionCode) || versionCode <= 0) return;
  // Only two states matter here: a verdict (failed) and a new window that may lift a cleared floor (checking).
  if (health.state !== 'failed' && health.state !== 'checking') return;
  const key = reportKey(update);
  const seen = lastReports.get(deviceId);
  if (seen?.key === key) return;
  // Remembered before the awaits: the box can send the same frame twice while the first write runs.
  lastReports.set(deviceId, { key, channel: seen?.channel ?? null });
  try {
    await applyHealthReport(await getDb(), deviceId, health, versionCode, key);
  } catch {
    // The next reconnect retries; a store outage is not the report's answer, and only a failed check is that event.
    lastReports.delete(deviceId);
    if (health.state === 'failed') {
      journal('v2.app_release_health', { device_id: deviceId, state: 'failed', recorded: false });
    }
  }
}
