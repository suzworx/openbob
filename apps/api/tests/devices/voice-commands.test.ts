// D-25.2-a: Bob OS voice_commands { aliases, disabled } on Postgres (CI). PATCH stores it and GET shows it; it is
// never a default (a box without it shows the same os_settings as before), bad shapes are refused 400, and it goes
// only to a socket whose hello caps list 'voice_commands' (D-25.2-b) on top of 'os_settings'.
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WebSocket } from 'ws';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as pairing from '../../src/devices/pairing-service.ts';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { DEFAULT_OS_SETTINGS } from '../../src/devices/settings-store.ts';
import { DeviceSettingsPatchSchema } from '../../src/devices/schemas.ts';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const VOICE = { aliases: { 'app:photos': ['show my pictures', 'gallery'] }, disabled: ['settings:night'] };

describe('voice_commands schema', () => {
  const ok = (voice_commands: unknown): boolean => DeviceSettingsPatchSchema.safeParse({ voice_commands }).success;

  it('takes aliases per catalog target id and a list of disabled ids', () => {
    expect(ok(VOICE)).toBe(true);
    expect(ok({ aliases: {}, disabled: [] })).toBe(true);
  });

  it('refuses an over-long phrase, too many aliases or phrases, a control character and a bad target id', () => {
    expect(ok({ aliases: { 'app:photos': ['x'.repeat(41)] }, disabled: [] })).toBe(false);
    expect(ok({ aliases: { 'app:photos': ['a', 'b', 'c', 'd', 'e', 'f'] }, disabled: [] })).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`app:a${i}`, ['go']]));
    expect(ok({ aliases: many, disabled: [] })).toBe(false);
    expect(ok({ aliases: { 'app:photos': ['bad\u0007bell'] }, disabled: [] })).toBe(false);
    expect(ok({ aliases: { 'App Photos!': ['photos'] }, disabled: [] })).toBe(false);
    expect(ok({ aliases: {}, disabled: ['Bad Id'] })).toBe(false);
    expect(ok({ aliases: {}, disabled: Array.from({ length: 65 }, (_, i) => `app:a${i}`) })).toBe(false);
    expect(ok({ aliases: { 'app:photos': [''] }, disabled: [] })).toBe(false);
  });
});

describe('voice_commands device settings API', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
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
    await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    getDeviceSessions().clear();
    server.close();
    await closeTestDb(pg);
  });

  async function owner(): Promise<{ userId: string; token: string; deviceId: string }> {
    const account = await addAccount(pg);
    const issued = await pairing.issueCode(db, { model: 'PortalGo', fwVersion: '0.2.0', claim: `claim-${randomUUID()}`, ip: '203.0.113.93' });
    const deviceId = await pairing.approve(db, account.userId, issued.pairingId, 'Kitchen Bob');
    return { userId: account.userId, token: await signToken({ userId: account.userId, sessionId: account.sessionId }), deviceId };
  }

  const patch = (token: string, deviceId: string, body: unknown): Promise<Response> => fetch(`${baseUrl}/api/devices/${deviceId}/settings`, {
    method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  async function row(token: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${baseUrl}/api/devices`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const [device] = ((await res.json()) as { devices: Array<Record<string, unknown>> }).devices;
    return device ?? {};
  }

  function connect(userId: string, deviceId: string, caps: string[]): { controls: () => Array<Record<string, unknown>>; stop: () => void } {
    const socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    rememberSocketCaps(socket as unknown as WebSocket, caps);
    const session = { id: `sess-${randomUUID()}`, stage: 'ready' as const, deviceState: { volume: 6, muted: false, mode: 'wake' as const, dnd: false } };
    getDeviceSessions().register(socket as unknown as WebSocket, session, userId, deviceId);
    return {
      controls: () => socket.send.mock.calls.map(([text]) => JSON.parse(String(text)) as { type: string; payload: Record<string, unknown> })
        .filter((dto) => dto.type === 'device_control').map((dto) => dto.payload),
      stop: () => getDeviceSessions().unregister(session),
    };
  }

  it('PATCH voice_commands then GET returns it; the defaults never gain the key', async () => {
    const { userId, token, deviceId } = await owner();
    const box = connect(userId, deviceId, ['os_settings']);
    expect((await row(token)).os_settings).toEqual(DEFAULT_OS_SETTINGS);
    expect(DEFAULT_OS_SETTINGS).not.toHaveProperty('voice_commands');
    const res = await patch(token, deviceId, { voice_commands: VOICE });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ os_settings: { ...DEFAULT_OS_SETTINGS, voice_commands: VOICE } });
    box.stop();
    expect((await row(token)).os_settings).toEqual({ ...DEFAULT_OS_SETTINGS, voice_commands: VOICE });
  });

  it('refuses a bad voice_commands with the field named', async () => {
    const { userId, token, deviceId } = await owner();
    const box = connect(userId, deviceId, ['os_settings']);
    const res = await patch(token, deviceId, { voice_commands: { aliases: { 'app:photos': ['x'.repeat(200)] }, disabled: [] } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'invalid_request', fields: ['voice_commands.aliases.app:photos.0'] } });
    box.stop();
  });

  it("pushes voice_commands only to a box whose hello caps list 'voice_commands'", async () => {
    const { userId, token, deviceId } = await owner();
    const box = connect(userId, deviceId, ['os_settings']);
    expect((await patch(token, deviceId, { voice_commands: VOICE, silent: true })).status).toBe(200);
    expect(box.controls()).toEqual([{ silent: true }]);
    box.stop();
    const next = connect(userId, deviceId, ['os_settings', 'voice_commands']);
    expect((await patch(token, deviceId, { voice_commands: VOICE })).status).toBe(200);
    expect(next.controls()).toEqual([{ voice_commands: VOICE }]);
    next.stop();
  });
});
