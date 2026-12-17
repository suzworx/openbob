// DELETE /v2/device/timers/:id (Bob OS row 39.3): the box's Timers app Stop cancels one timer by its id with the device
// bearer, no model turn. A real HTTP server over Postgres with the real store; only the device-token lookup is faked at
// its module seam. Another account's timer answers exactly like a missing one.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Db } from '../../src/platform/db/db.ts';
import { deviceForToken } from '../../src/devices/pairing-store.ts';
import { createTimer, listPendingTimers } from '../../src/timers/store.ts';
import { createDeviceTimersRouter } from '../../src/timers/http.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestAccount, type TestDb } from '../support/test-db.ts';

vi.mock('../../src/devices/pairing-store.ts', async (original) => ({
  ...(await original<typeof import('../../src/devices/pairing-store.ts')>()),
  deviceForToken: vi.fn(),
}));

const TOKEN = `bobd_${'a'.repeat(43)}`;
const DEVICE = '22222222-2222-4222-8222-222222222222';
const NOW = Date.UTC(2026, 10, 30, 21, 0);

let pg: TestDb;
let db: Db;
let server: Server;
let base = '';
let owner: TestAccount;
let other: TestAccount;
const changed: string[] = [];

const stop = (id: string, token = TOKEN): Promise<Response> =>
  fetch(`${base}/v2/device/timers/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });

describe('DELETE /v2/device/timers/:id', () => {
  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    owner = await addAccount(pg);
    other = await addAccount(pg);
    const app = express();
    app.use('/v2/device/timers', createDeviceTimersRouter({ getDb: async () => db, onChange: (userId) => { changed.push(userId); } }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server?.close();
    await closeTestDb(pg).catch(() => undefined);
  });
  beforeEach(() => {
    changed.length = 0;
    vi.mocked(deviceForToken).mockResolvedValue({ userId: owner.userId, deviceId: DEVICE, name: 'Bob box', revoked: false, disabled: false });
  });

  it('cancels the box owner\'s timer by id and pushes the owner\'s devices', async () => {
    const teeth = await createTimer(db, owner.userId, { durationMs: 120_000, label: 'Teeth', now: NOW });
    const res = await stop(teeth.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ cancelled: { id: teeth.id, kind: 'timer', label: 'Teeth' }, remaining: 0 });
    expect(changed).toEqual([owner.userId]);
    expect((await listPendingTimers(db, owner.userId, NOW)).map((t) => t.id)).not.toContain(teeth.id);
  });

  it('another account\'s timer answers 404 and stays pending', async () => {
    const tea = await createTimer(db, other.userId, { durationMs: 60_000, now: NOW });
    expect((await stop(tea.id)).status).toBe(404);
    expect(changed).toEqual([]);
    expect((await listPendingTimers(db, other.userId, NOW)).map((t) => t.id)).toEqual([tea.id]);
  });

  it('refuses an unknown or revoked device and a malformed id', async () => {
    const pasta = await createTimer(db, owner.userId, { durationMs: 60_000, now: NOW });
    vi.mocked(deviceForToken).mockResolvedValueOnce(null);
    expect((await stop(pasta.id)).status).toBe(401);
    expect((await stop(pasta.id, 'not-a-device-token')).status).toBe(401);
    expect((await stop('not-a-uuid')).status).toBe(400);
    expect(changed).toEqual([]);
  });
});
