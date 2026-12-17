/** POST /v2/device/diagnostics on the real local Postgres, over a real HTTP socket: the box's bundle, latest only. */
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiagnosticsRouter, DIAGNOSTICS_MAX_BYTES } from '../../src/devices/diagnostics-http.ts';
import { controlRegistry, DIAGNOSTICS_TTL_MS } from '../../src/devices/control/registry.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const newToken = (): string => `bobd_${randomBytes(32).toString('base64url')}`;
const STATUS = {
  app_version: '0.1.0', version_code: 1, bob_in_front: true, screen_on: true, volume: 4,
  battery: { percent: 100, charging: true }, permissions: { mic: 'granted', camera: 'denied' }, wifi: { rssi_dbm: -55, level: 3 },
};
const CRASH = { at: '2026-11-26T22:31:43.000Z', process: 'ui', exception: 'IllegalStateException', frame: 'org.openbob.box.BoxController.dispatch:240' };
const BUNDLE = {
  created_at: '2026-11-26T22:31:43.000Z', app_version: '0.1.0', version_code: 1, status: STATUS, crashes: [CRASH],
  logs: ['11-26 22:31:43.316 I BobBox: control connected'],
};

describe('diagnostics upload route', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let base = '';
  let userId = '';
  const devices: Record<'box' | 'other', { id: string; token: string }> = { box: { id: '', token: newToken() }, other: { id: '', token: newToken() } };
  let journal: Array<Record<string, unknown>> = [];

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
  const post = (body: string | Uint8Array, opts: { token?: string | null; type?: string | null; path?: string } = {}): Promise<Response> => {
    const token = opts.token === undefined ? devices.box.token : opts.token;
    const type = opts.type === undefined ? 'application/json' : opts.type;
    return fetch(`${base}${opts.path ?? '/v2/device/diagnostics'}`, {
      method: 'POST',
      headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...(type === null ? {} : { 'Content-Type': type }) },
      body: body as BodyInit,
    });
  };
  const json = (value: unknown): string => JSON.stringify(value);
  const stored = (deviceId = devices.box.id): unknown => {
    const bundle = controlRegistry.diagnostics(userId, deviceId);
    return bundle === null ? null : JSON.parse(bundle.json);
  };
  const rejected = (): Array<[unknown, unknown]> =>
    journal.filter((line) => line.event === 'v2.diagnostics_rejected').map((line) => [line.status, line.reason]);
  /** A JSON body of `bytes` bytes: the bundle padded with one long whitespace run. */
  const padded = (bytes: number): string => {
    const text = json(BUNDLE);
    return `${text.slice(0, -1)}${' '.repeat(bytes - text.length)}}`;
  };

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    userId = (await addAccount(pg)).userId;
    devices.box.id = await addDevice(userId, devices.box.token);
    devices.other.id = await addDevice(userId, devices.other.token);
    const app = express();
    // The per-IP bucket is device-route-limits.test.ts's subject; this file exercises the route itself, many times.
    app.use('/v2/device/diagnostics', createDiagnosticsRouter({ getDb: async () => db, perMinute: 1_000 }));
    app.use('/broken/diagnostics', createDiagnosticsRouter({ getDb: async () => { throw new Error('down'); }, perMinute: 1_000 }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server.close();
    await closeTestDb(pg);
  });

  beforeEach(() => {
    journal = [];
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
  });
  afterEach(() => {
    setJournalSink(null);
    vi.useRealTimers();
  });

  it('keeps the bundle for its box and answers 201 {ok:true}, journaling only the device and size', async () => {
    const response = await post(json(BUNDLE));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(stored()).toEqual(BUNDLE);
    const received = journal.filter((line) => line.event === 'v2.diagnostics_received');
    expect(received).toEqual([expect.objectContaining({ device_id: devices.box.id, bytes: controlRegistry.diagnostics(userId, devices.box.id)?.json.length })]);
    const text = JSON.stringify(journal);
    for (const secret of [devices.box.token, 'BobBox', 'IllegalStateException']) expect(text).not.toContain(secret);
  });

  it('redacts the log lines again before keeping them', async () => {
    const logs = ['auth bobd_AbC123 ok', 'Authorization: Bearer abc', 'GET https://api.example.com/v2/x', 'from owner@example.com'];
    expect((await post(json({ ...BUNDLE, logs }))).status).toBe(201);
    expect((stored() as { logs: string[] }).logs).toEqual(['auth [redacted] ok', 'Authorization: [redacted]', 'GET [redacted]', 'from [redacted]']);
  });

  it('keeps only the latest bundle per box, and each box its own', async () => {
    expect((await post(json({ ...BUNDLE, logs: ['first'] }))).status).toBe(201);
    expect((await post(json({ ...BUNDLE, logs: ['second'] }))).status).toBe(201);
    expect((await post(json({ ...BUNDLE, logs: ['other box'] }), { token: devices.other.token })).status).toBe(201);
    expect((stored() as { logs: string[] }).logs).toEqual(['second']);
    expect((stored(devices.other.id) as { logs: string[] }).logs).toEqual(['other box']);
  });

  it('forgets the bundle 24 h after it arrived', async () => {
    expect((await post(json(BUNDLE))).status).toBe(201);
    const receivedAt = controlRegistry.diagnostics(userId, devices.box.id)?.receivedAt ?? 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(receivedAt + DIAGNOSTICS_TTL_MS - 1);
    expect(stored()).toEqual(BUNDLE);
    vi.setSystemTime(receivedAt + DIAGNOSTICS_TTL_MS);
    expect(stored()).toBeNull();
  });

  it('answers 401 for a missing, malformed, unknown or revoked device token, before the type or size', async () => {
    const before = await post(json({ ...BUNDLE, logs: ['kept'] }));
    expect(before.status).toBe(201);
    expect((await post(json(BUNDLE), { token: null })).status).toBe(401);
    expect((await post(json(BUNDLE), { token: 'bobd_short' })).status).toBe(401);
    expect((await post('not json', { token: newToken(), type: 'text/plain' })).status).toBe(401);
    expect((await post(padded(DIAGNOSTICS_MAX_BYTES + 1), { token: newToken() })).status).toBe(401);
    await admin('update bob.devices set revoked_at = now() where id = $1::uuid', [devices.box.id]);
    try {
      expect((await post(json(BUNDLE))).status).toBe(401);
    } finally {
      await admin('update bob.devices set revoked_at = null where id = $1::uuid', [devices.box.id]);
    }
    expect(rejected()).toEqual(Array.from({ length: 5 }, () => [401, 'unauthorized']));
    expect((stored() as { logs: string[] }).logs).toEqual(['kept']);
  });

  it('answers 415 for a body that is not application/json, before its size', async () => {
    expect((await post(json(BUNDLE), { type: 'text/plain' })).status).toBe(415);
    expect((await post(json(BUNDLE), { type: null })).status).toBe(415);
    expect((await post(padded(DIAGNOSTICS_MAX_BYTES + 1), { type: 'text/plain' })).status).toBe(415);
    expect(rejected()).toEqual(Array.from({ length: 3 }, () => [415, 'unsupported_type']));
  });

  it('answers 413 past 2 MiB and takes a bundle of exactly 2 MiB', async () => {
    expect(DIAGNOSTICS_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect((await post(padded(DIAGNOSTICS_MAX_BYTES + 1))).status).toBe(413);
    expect(rejected()).toEqual([[413, 'too_large']]);
    expect((await post(padded(DIAGNOSTICS_MAX_BYTES))).status).toBe(201);
  });

  it.each<[string, string]>([
    ['a body that is not JSON', '{"created_at":'],
    ['an empty body', ''],
    ['an unknown key', json({ ...BUNDLE, logcat: [] })],
    ['a missing status', json({ ...BUNDLE, status: undefined })],
    ['4001 log lines', json({ ...BUNDLE, logs: Array.from({ length: 4001 }, () => 'l') })],
    ['a JSON array', json([BUNDLE])],
  ])('answers 400 for %s and keeps the bundle before it', async (_label, body) => {
    expect((await post(json({ ...BUNDLE, logs: ['kept'] }))).status).toBe(201);
    expect((await post(body)).status).toBe(400);
    expect(rejected()).toEqual([[400, 'invalid_body']]);
    expect((stored() as { logs: string[] }).logs).toEqual(['kept']);
  });

  it('answers 500 when the device store fails', async () => {
    const response = await post(json(BUNDLE), { path: '/broken/diagnostics' });
    expect(response.status).toBe(500);
    expect(rejected()).toEqual([[500, 'failed']]);
  });
});
