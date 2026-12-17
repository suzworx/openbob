/** The Bob box release health store and the box's failed-health report, on the real local Postgres (row 27.1). */
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANDROID_HALT_REASONS, clearAndroidHalt, getAndroidHalt, markAndroidReleaseBad, recordAndroidHealth,
  resetAndroidHealthDedupe, setAndroidHalt,
} from '../../src/firmware/android-health.ts';
import type { ControlUpdatePayload } from '../../src/devices/control/protocol.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const token = `olxd_${randomBytes(32).toString('base64url')}`;

describe('Bob box release health', () => {
  let pg: TestDb;
  let db: Db;
  let deviceId = '';
  let log: ReturnType<typeof vi.spyOn>;

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);
  const journaled = (event: string): Array<Record<string, unknown>> =>
    (log.mock.calls as unknown[][]).map(([line]) => String(line)).filter((line) => line.includes(`"${event}"`))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const failed = (overrides: Partial<ControlUpdatePayload> = {}): ControlUpdatePayload => ({
    state: 'installed', current_version_code: 4, target_version_code: 4, target_version_name: '0.1.4',
    progress: null, error: null, health: { state: 'failed', reason: 'crash' }, ...overrides,
  });
  const checking = (overrides: Partial<ControlUpdatePayload> = {}): ControlUpdatePayload =>
    failed({ health: { state: 'checking', reason: null }, ...overrides });

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    const { userId } = await addAccount(pg);
    const [row] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'box', 'portal', '0.1.3', $2) returning id`,
      [userId, createHash('sha256').update(token).digest()],
    );
    deviceId = row?.id ?? '';
  }, 120_000);

  afterAll(async () => {
    await closeTestDb(pg);
  });

  beforeEach(async () => {
    // A plain delete: clearAndroidHalt now leaves a cleared floor for its code, which a later test must not inherit.
    await admin('delete from bob.android_release_health');
    resetAndroidHealthDedupe();
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    log.mockRestore();
  });

  it('has no marker until one is set, and a set records the code, reason and last good build', async () => {
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    expect(await setAndroidHalt(db, 'stable', {
      versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' },
    })).toBe(true);
    expect(await getAndroidHalt(db, 'stable')).toMatchObject({
      versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' },
    });
    // The channels are independent.
    expect(await getAndroidHalt(db, 'beta')).toBeNull();
    // Repeating it is not a change.
    expect(await setAndroidHalt(db, 'stable', {
      versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' },
    })).toBe(false);
  });

  it('clears a marker, and a clear of nothing is not a change', async () => {
    await markAndroidReleaseBad(db, 'beta', 7, 'health_failed');
    expect(await clearAndroidHalt(db, 'beta')).toBe(true);
    expect(await getAndroidHalt(db, 'beta')).toBeNull();
    expect(await clearAndroidHalt(db, 'beta')).toBe(false);
  });

  it('a box report marks only a higher code, so a stale report cannot hide a newer release', async () => {
    expect(await markAndroidReleaseBad(db, 'stable', 4, 'health_failed')).toBe(true);
    expect(await getAndroidHalt(db, 'stable')).toMatchObject({ versionCode: 4, reason: 'health_failed', lastGood: null });
    expect(await markAndroidReleaseBad(db, 'stable', 4, 'health_failed')).toBe(false);
    expect(await markAndroidReleaseBad(db, 'stable', 3, 'health_failed')).toBe(false);
    expect((await getAndroidHalt(db, 'stable'))?.versionCode).toBe(4);
    expect(await markAndroidReleaseBad(db, 'stable', 5, 'health_failed')).toBe(true);
    expect((await getAndroidHalt(db, 'stable'))?.versionCode).toBe(5);
  });

  it('a newer automatic mark keeps a last good pointer only when it still precedes the bad code', async () => {
    await setAndroidHalt(db, 'stable', { versionCode: 6, reason: 'operator', lastGood: { versionCode: 4, versionName: '0.1.4' } });
    await markAndroidReleaseBad(db, 'stable', 7, 'health_failed');
    expect(await getAndroidHalt(db, 'stable')).toMatchObject({
      versionCode: 7, reason: 'health_failed', lastGood: { versionCode: 4, versionName: '0.1.4' },
    });
  });

  it("does not erase the operator's marker or last good pointer when a box reports the same code failed", async () => {
    await setAndroidHalt(db, 'stable', { versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' } });
    await recordAndroidHealth(async () => db, deviceId, failed({ current_version_code: 12, target_version_code: 12 }));
    expect(await getAndroidHalt(db, 'stable')).toMatchObject({
      versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' },
    });
    expect(journaled('v2.app_release_health')).toEqual([]);
  });

  it('a later operator halt without a last good keeps the pointer already recorded', async () => {
    await setAndroidHalt(db, 'stable', { versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' } });
    expect(await setAndroidHalt(db, 'stable', { versionCode: 12, reason: 'operator', lastGood: null })).toBe(false);
    expect(await getAndroidHalt(db, 'stable')).toMatchObject({
      versionCode: 12, reason: 'operator', lastGood: { versionCode: 11, versionName: '0.2.0' },
    });
  });

  it('marks only the installed code: a target the box has not installed is ignored, and so is a non-installed state', async () => {
    await recordAndroidHealth(async () => db, deviceId, failed({ current_version_code: 4, target_version_code: 2_000_000_000 }));
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    await recordAndroidHealth(async () => db, deviceId, failed({ state: 'installing', current_version_code: 4, target_version_code: 5 }));
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    // The build it is actually running is what counts.
    await recordAndroidHealth(async () => db, deviceId, failed());
    expect((await getAndroidHalt(db, 'stable'))?.versionCode).toBe(4);
  });

  it('a clear floors its code: the same failed report is ignored until a checking report re-opens it', async () => {
    expect(await markAndroidReleaseBad(db, 'stable', 4, 'health_failed')).toBe(true);
    expect(await clearAndroidHalt(db, 'stable')).toBe(true);
    // The box reconnects with its stale failed report: the operator's clear stands.
    await recordAndroidHealth(async () => db, deviceId, failed());
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    // A new health window on that code (checking) re-opens the floor: the next failure marks it again.
    await recordAndroidHealth(async () => db, deviceId, checking());
    expect(await markAndroidReleaseBad(db, 'stable', 4, 'health_failed')).toBe(true);
    expect((await getAndroidHalt(db, 'stable'))?.versionCode).toBe(4);
  });

  it('a repeated identical health report costs one store read and one journal line, however often the box reconnects', async () => {
    let reads = 0;
    const getDb = async (): Promise<Db> => {
      reads += 1;
      return db;
    };
    await recordAndroidHealth(getDb, deviceId, failed());
    await recordAndroidHealth(getDb, deviceId, failed());
    expect(reads).toBe(1);
    expect(journaled('v2.app_release_health')).toHaveLength(1);
    // A changed report (a new health window) is seen again.
    await recordAndroidHealth(getDb, deviceId, checking());
    expect(reads).toBe(2);
  });

  it('every reason in the contract is storable', async () => {
    for (const reason of ANDROID_HALT_REASONS) {
      await setAndroidHalt(db, 'dev', { versionCode: 9, reason, lastGood: null });
      expect((await getAndroidHalt(db, 'dev'))?.reason).toBe(reason);
    }
  });

  it("records a box's failed health on its channel and journals one line per marker change", async () => {
    await recordAndroidHealth(async () => db, deviceId, failed());
    expect(await getAndroidHalt(db, 'stable')).toMatchObject({ versionCode: 4, reason: 'health_failed' });
    expect(journaled('v2.app_release_health')).toEqual([
      expect.objectContaining({ device_id: deviceId, channel: 'stable', version_code: 4, state: 'failed', reason: 'crash' }),
    ]);
    // The box repeats its last update on every reconnect: no second line, no second change.
    await recordAndroidHealth(async () => db, deviceId, failed());
    expect(journaled('v2.app_release_health')).toHaveLength(1);
  });

  it('records nothing for a health that is not failed, an unknown device, or an unreadable store', async () => {
    await recordAndroidHealth(async () => db, deviceId, failed({ health: null }));
    await recordAndroidHealth(async () => db, deviceId, failed({ health: { state: 'ok', reason: null } }));
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    await recordAndroidHealth(async () => db, '00000000-0000-4000-8000-000000000000', failed());
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    await recordAndroidHealth(async () => { throw new Error('store down'); }, deviceId, failed());
    expect(await getAndroidHalt(db, 'stable')).toBeNull();
    expect(journaled('v2.app_release_health')).toEqual([
      expect.objectContaining({ device_id: deviceId, state: 'failed', recorded: false }),
    ]);
  });

  it('never journals a crash message: only the bounded reason the contract allows', async () => {
    await recordAndroidHealth(async () => db, deviceId, failed({ health: { state: 'failed', reason: 'welcome_timeout' } }));
    const line = JSON.stringify(journaled('v2.app_release_health'));
    expect(line).toContain('welcome_timeout');
    expect(line).not.toContain('Exception');
    expect(line).not.toContain(token);
  });
});
