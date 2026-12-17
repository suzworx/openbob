// D-25.2-d: GET /api/devices/:id/voice-catalog, the box's last ui_catalog (targets and their voice phrases) for the
// owner, so the web can show and later edit them. Real HTTP over the real local Postgres; the box is a fake session on
// the real device-session registry. The catalog lives on the live session only, so an offline box reads as
// { connected: false, targets: [] }.
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { WebSocket } from 'ws';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as pairing from '../../src/devices/pairing-service.ts';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { UiTarget } from '../../src/voice/protocol.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const CATALOG: UiTarget[] = [
  { id: 'home', label: 'Home', phrases: ['go home', 'home screen'] },
  { id: 'settings.volume', label: 'Volume', phrases: ['volume'], value: '0..10' },
  { id: 'settings.privacy', label: 'Privacy', phrases: ['privacy mode'], risk: 'confirm', value_risk: { on: 'none', off: 'touch_only' } },
];

describe('GET /api/devices/:id/voice-catalog', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let baseUrl = '';
  let journal: string[] = [];
  const stops: Array<() => void> = [];

  beforeAll(async () => {
    setJournalSink((line) => { journal.push(line); });
    pg = await createTestDb();
    db = asDb(pg);
    const app = express();
    app.use(express.json());
    app.use(createJwtWebAuthGuard(createLocalVerifier({ jwks: testJwks, issuer: testIssuer })));
    app.use('/api/devices', createDevicesRouter({
      getDb: () => Promise.resolve(db),
      requireActiveSession: requireActiveSession(() => Promise.resolve(db)),
      events: getAccountEvents(),
      deviceSessions: getDeviceSessions(),
    }));
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    journal = [];
  });

  afterAll(async () => {
    setJournalSink(null);
    server.close();
    await closeTestDb(pg);
  });

  async function owner(): Promise<{ userId: string; token: string; deviceId: string }> {
    const account = await addAccount(pg);
    const issued = await pairing.issueCode(db, {
      model: 'android', fwVersion: '0.1.0', claim: `claim-${randomUUID()}`, ip: '203.0.113.93',
    });
    const deviceId = await pairing.approve(db, account.userId, issued.pairingId, 'Bob box');
    const token = await signToken({ userId: account.userId, sessionId: account.sessionId });
    return { userId: account.userId, token, deviceId };
  }

  function connect(userId: string, deviceId: string, uiCatalog?: UiTarget[], guest = false, caps?: string[]): void {
    const socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    if (caps !== undefined) rememberSocketCaps(socket as unknown as WebSocket, caps);
    const session = { id: `sess-${deviceId}`, stage: 'ready' as const, uiCatalog, ...(guest ? { deviceState: { guest: true } as never } : {}) };
    getDeviceSessions().register(socket as unknown as WebSocket, session, userId, deviceId);
    stops.push(() => getDeviceSessions().unregister(session));
  }

  const get = (token: string, deviceId: string): Promise<Response> =>
    fetch(`${baseUrl}/api/devices/${deviceId}/voice-catalog`, { headers: { authorization: `Bearer ${token}` } });

  it("returns a connected box's targets with their ids, labels, phrases and risks, and nothing else", async () => {
    const { userId, token, deviceId } = await owner();
    connect(userId, deviceId, CATALOG);
    const res = await get(token, deviceId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: deviceId,
      connected: true,
      guest: false,
      targets: [
        { id: 'home', label: 'Home', phrases: ['go home', 'home screen'] },
        { id: 'settings.volume', label: 'Volume', phrases: ['volume'] },
        { id: 'settings.privacy', label: 'Privacy', phrases: ['privacy mode'], risk: 'confirm', value_risk: { on: 'none', off: 'touch_only' } },
      ],
    });
    // No journal line carries a phrase or a label.
    expect(journal.join('\n')).not.toMatch(/go home|home screen|privacy mode/);
  });

  it("answers another account's device with the one 404 body", async () => {
    const { userId, deviceId } = await owner();
    connect(userId, deviceId, CATALOG);
    const stranger = await owner();
    const res = await get(stranger.token, deviceId);
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain('go home');
  });

  it('reads an offline box as not connected with no targets (the catalog is kept on the live session only)', async () => {
    const { token, deviceId } = await owner();
    const res = await get(token, deviceId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: deviceId, connected: false, guest: false, targets: [] });
  });

  it('reads a connected box that has not sent a catalog yet as connected with no targets', async () => {
    const { userId, token, deviceId } = await owner();
    connect(userId, deviceId);
    const res = await get(token, deviceId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: deviceId, connected: true, guest: false, targets: [] });
  });

  it('says guest: true while the live box is in guest mode (it then sends only its guest targets)', async () => {
    const { userId, token, deviceId } = await owner();
    connect(userId, deviceId, [CATALOG[0]!], true);
    const res = await get(token, deviceId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: deviceId, connected: true, guest: true, targets: [{ id: 'home', label: 'Home', phrases: ['go home', 'home screen'] }],
    });
  });

  it('says guest: true for a Bob OS box that has not reported its settings yet (the safe reading until it does)', async () => {
    const { userId, token, deviceId } = await owner();
    connect(userId, deviceId, [CATALOG[0]!], false, ['os_settings']);
    const res = await get(token, deviceId);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: deviceId, connected: true, guest: true });
  });
});
