// /v2/device/control over a real WebSocket on the real local Postgres: the box's olxd_ bearer is checked
// BEFORE the upgrade completes (401 otherwise), a second socket for the same box replaces the first (4001),
// and a command sent through the registry reaches the box and resolves with its ack.
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketExpress } from 'websocket-express';
import { WebSocket } from 'ws';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppDeps } from '../../src/app-deps.ts';
import { CONTROL_PATH, controlSocketModule } from '../../src/devices/control/socket.ts';
import { controlRegistry } from '../../src/devices/control/registry.ts';
import { ControlCommandSchema } from '../../src/devices/control/protocol.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const newToken = (): string => `olxd_${randomBytes(32).toString('base64url')}`;
const STATUS = {
  v: 1, type: 'status', id: 'st_1', payload: {
    app_version: '0.1.0', version_code: 1, bob_in_front: true, screen_on: true, volume: 4,
    battery: { percent: 100, charging: true }, permissions: { mic: 'granted', camera: 'denied' }, wifi: { rssi_dbm: -55, level: 3 },
  },
};

describe('control socket upgrade', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let url = '';
  let userId = '';
  let deviceId = '';
  const token = newToken();
  let journal: Array<Record<string, unknown>> = [];
  const open: WebSocket[] = [];

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);

  /** Opens a box socket; resolves with it once open, or with the HTTP status that refused the upgrade. */
  const connect = (authorization: string | null): Promise<WebSocket | number> => new Promise((resolve, reject) => {
    const socket = new WebSocket(url, authorization === null ? {} : { headers: { Authorization: authorization } });
    socket.once('open', () => { open.push(socket); resolve(socket); });
    socket.once('unexpected-response', (request, response) => {
      resolve(response.statusCode ?? 0);
      request.destroy();
    });
    socket.on('error', reject);
  });
  const box = async (): Promise<WebSocket> => {
    const socket = await connect(`Bearer ${token}`);
    if (typeof socket === 'number') throw new Error(`refused ${socket}`);
    return socket;
  };
  const closedWith = (socket: WebSocket): Promise<{ code: number; reason: string }> =>
    new Promise((resolve) => socket.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') })));
  const waitFor = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  };

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    userId = (await addAccount(pg)).userId;
    const [row] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'Bob box', 'android', '1.0.0', $2) returning id`,
      [userId, createHash('sha256').update(token).digest()],
    );
    deviceId = row?.id ?? '';
    const app = new WebSocketExpress();
    controlSocketModule.mount?.(app, { getDb: async () => db } as unknown as AppDeps);
    server = app.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${CONTROL_PATH}`;
  }, 120_000);

  afterAll(async () => {
    server.close();
    await closeTestDb(pg);
  });

  beforeEach(() => {
    journal = [];
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
  });
  afterEach(async () => {
    for (const socket of open.splice(0)) socket.terminate();
    await waitFor(() => !controlRegistry.snapshot(userId, deviceId).online);
    setJournalSink(null);
  });

  it('serves the contract path', () => {
    expect(CONTROL_PATH).toBe('/v2/device/control');
  });

  it('refuses the upgrade with 401 for a missing, malformed, unknown or revoked token, before any socket opens', async () => {
    expect(await connect(null)).toBe(401);
    expect(await connect('Bearer olxd_short')).toBe(401);
    expect(await connect(`Bearer ${newToken()}`)).toBe(401);
    expect(await connect(token)).toBe(401);
    await admin('update bob.devices set revoked_at = now() where id = $1::uuid', [deviceId]);
    try {
      expect(await connect(`Bearer ${token}`)).toBe(401);
    } finally {
      await admin('update bob.devices set revoked_at = null where id = $1::uuid', [deviceId]);
    }
    expect(journal.filter((line) => line.event === 'v2.control_connected')).toEqual([]);
    expect(journal.filter((line) => line.event === 'v2.control_refused').map((line) => line.reason)).toEqual(Array(5).fill('invalid_token'));
    expect(controlRegistry.snapshot(userId, deviceId).online).toBe(false);
    expect(JSON.stringify(journal)).not.toContain(token);
  });

  it('accepts the paired box, keeps its status and journals connect and close by device id only', async () => {
    const socket = await box();
    await waitFor(() => controlRegistry.snapshot(userId, deviceId).online);
    socket.send(JSON.stringify(STATUS));
    await waitFor(() => controlRegistry.snapshot(userId, deviceId).status !== null);
    expect(controlRegistry.snapshot(userId, deviceId)).toMatchObject({ online: true, status: STATUS.payload });
    const closed = closedWith(socket);
    socket.close(1000, 'bye');
    await closed;
    await waitFor(() => journal.some((line) => line.event === 'v2.control_closed'));
    expect(journal.filter((line) => line.event === 'v2.control_connected')).toEqual([expect.objectContaining({ device_id: deviceId })]);
    expect(journal.filter((line) => line.event === 'v2.control_closed')).toEqual([expect.objectContaining({ device_id: deviceId, code: 1000 })]);
    expect(JSON.stringify(journal)).not.toContain(token);
  });

  it('delivers a command to the box and resolves with its ack', async () => {
    const socket = await box();
    await waitFor(() => controlRegistry.snapshot(userId, deviceId).online);
    socket.on('message', (raw) => {
      const command = ControlCommandSchema.parse(JSON.parse(raw.toString()));
      socket.send(JSON.stringify({ v: 1, type: 'ack', id: 'ak_1', payload: { command_id: command.id, ok: true, result: { uptime_s: 42 } } }));
    });
    await expect(controlRegistry.send(userId, deviceId, 'ping', {})).resolves.toEqual({ ok: true, result: { uptime_s: 42 } });
  });

  it('replaces the old socket with the new one: the old is closed 4001 "replaced"', async () => {
    const first = await box();
    const firstClosed = closedWith(first);
    const second = await box();
    expect(await firstClosed).toEqual({ code: 4001, reason: 'replaced' });
    await waitFor(() => journal.filter((line) => line.event === 'v2.control_closed').length === 1);
    expect(controlRegistry.snapshot(userId, deviceId).online).toBe(true);
    expect(second.readyState).toBe(WebSocket.OPEN);
  });

  it('drops a bad frame and keeps the socket open', async () => {
    const socket = await box();
    socket.send('not json');
    await waitFor(() => journal.some((line) => line.event === 'v2.control_dropped'));
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });
});
