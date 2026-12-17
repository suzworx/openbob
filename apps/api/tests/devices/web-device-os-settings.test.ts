// Bob OS device settings on Postgres (CI): GET /api/devices shows os_settings only for a Bob OS device, PATCH stores
// and pushes them (only a socket with hello cap os_settings gets the keys), a device without them is refused 409, and
// a box's device_state report of mic_off, silent, dnd_until and personality is stored and takes part in the pending
// match. The database-free half is tests/devices/os-settings.test.ts.
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WebSocket } from 'ws';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as pairing from '../../src/devices/pairing-service.ts';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { DEFAULT_OS_SETTINGS, getDeviceSettings, patchDeviceSettings, setDeviceSettings } from '../../src/devices/settings-store.ts';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import type { CreateBobAgentOptions } from '@bob/ai';
import { createSession } from '../../src/voice/session-handlers.ts';
import { voiceAgent } from '../../src/turn/policy.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const NIGHT = { schedule_on: false, from: '21:30', until: '06:45' };
const REPORT = { volume: 6, muted: false, mode: 'wake' as const, dnd: false };

describe('Bob OS device settings API', () => {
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
    const issued = await pairing.issueCode(db, { model: 'PortalGo', fwVersion: '0.2.0', claim: `claim-${randomUUID()}`, ip: '203.0.113.92' });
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

  /** A connected device whose hello advertised `caps`; returns the device_control payloads it was sent. */
  function connect(userId: string, deviceId: string, caps: string[]): { controls: () => Array<Record<string, unknown>>; stop: () => void } {
    const socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    rememberSocketCaps(socket as unknown as WebSocket, caps);
    const session = { id: `sess-${deviceId}`, stage: 'ready' as const, deviceState: { ...REPORT, fw_version: '0.2.0' } };
    getDeviceSessions().register(socket as unknown as WebSocket, session, userId, deviceId);
    return {
      controls: () => socket.send.mock.calls.map(([text]) => JSON.parse(String(text)) as { type: string; payload: Record<string, unknown> })
        .filter((dto) => dto.type === 'device_control').map((dto) => dto.payload),
      stop: () => getDeviceSessions().unregister(session),
    };
  }

  it('shows no os_settings for a device without them and refuses Bob OS keys 409, storing nothing', async () => {
    const { userId, token, deviceId } = await owner();
    expect(await row(token)).not.toHaveProperty('os_settings');
    const res = await patch(token, deviceId, { personality: 'calm' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: 'os_settings_unsupported' } });
    expect(await getDeviceSettings(db, userId, deviceId)).toBeNull();
  });

  it('stores and pushes Bob OS keys for a live box with the cap, which an older socket never gets', async () => {
    const { userId, token, deviceId } = await owner();
    const box = connect(userId, deviceId, ['os_settings', 'reply_text']);
    expect((await row(token)).os_settings).toEqual(DEFAULT_OS_SETTINGS);
    const res = await patch(token, deviceId, { silent: true, night: NIGHT });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: deviceId, os_settings: { ...DEFAULT_OS_SETTINGS, silent: true, night: NIGHT }, delivered: true, pending: true });
    expect(box.controls()).toEqual([{ silent: true, night: NIGHT }]);
    box.stop();
    // Stored: shown offline too.
    expect((await row(token)).os_settings).toMatchObject({ silent: true, night: NIGHT, personality: 'cheerful' });
    const older = connect(userId, deviceId, ['reply_text']);
    expect((await patch(token, deviceId, { personality: 'gentle', volume: 3 })).status).toBe(200);
    expect(older.controls()).toEqual([{ volume: 3 }]);
    older.stop();
  });

  it("a web personality change reaches the live box's next turn without a reconnect", async () => {
    const { userId, token, deviceId } = await owner();
    const socket = { readyState: 1, send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(socket, ['os_settings']);
    const session = createSession();
    session.stage = 'ready';
    session.deviceState = { ...REPORT, personality: 'cheerful' };
    getDeviceSessions().register(socket, session, userId, deviceId);
    expect((await patch(token, deviceId, { personality: 'playful' })).status).toBe(200);
    const create = vi.fn((_options: CreateBobAgentOptions) => ({}) as AgentImpl);
    const port = { kind: 'real', base: () => ({}) as AgentImpl, create, createInvocation: () => ({}) as never, withOfferedTools: (given: unknown) => given } as unknown as AgentPort;
    voiceAgent({ agent: port } as unknown as TurnDeps, session);
    expect(create.mock.calls[0]?.[0].memoryContext).toContain('Personality set on this Bob box: playful.');
    getDeviceSessions().unregister(session);
  });

  it('refuses a bad Bob OS value with the field named', async () => {
    const { token, deviceId } = await owner();
    const res = await patch(token, deviceId, { personality: 'grumpy' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'invalid_request', fields: ['personality'] } });
  });

  it("stores a box's own report of mic_off, silent, dnd_until and personality", async () => {
    const { userId, deviceId } = await owner();
    const result = await setDeviceSettings(db, userId, deviceId, {
      ...REPORT, mic_off: true, silent: false, dnd_until: 1_790_000_000_000, personality: 'playful',
    }, { keepPending: true });
    expect(result).toMatchObject({ outcome: 'stored', os: { ...DEFAULT_OS_SETTINGS, mic_off: true, dnd_until: 1_790_000_000_000, personality: 'playful' } });
    expect(result.changed).toEqual(expect.arrayContaining(['dnd_until', 'mic_off', 'personality']));
    expect((await getDeviceSettings(db, userId, deviceId))?.os).toMatchObject({ mic_off: true, personality: 'playful', night: DEFAULT_OS_SETTINGS.night });
    // An older report (no OS keys) keeps them.
    await setDeviceSettings(db, userId, deviceId, { ...REPORT, volume: 4 }, { keepPending: false });
    expect((await getDeviceSettings(db, userId, deviceId))?.os).toMatchObject({ mic_off: true, personality: 'playful' });
  });

  it('a web personality stays pending until the box reports it, and its first differing report is pushed back', async () => {
    const { userId, deviceId } = await owner();
    await setDeviceSettings(db, userId, deviceId, { ...REPORT, personality: 'cheerful' }, { keepPending: true });
    expect(await patchDeviceSettings(db, userId, deviceId, { personality: 'calm' })).toMatchObject({ os: { personality: 'calm' } });
    const kept = await setDeviceSettings(db, userId, deviceId, { ...REPORT, personality: 'cheerful' }, { keepPending: true });
    expect(kept).toMatchObject({ outcome: 'kept_pending', os: { personality: 'calm' } });
    const synced = await setDeviceSettings(db, userId, deviceId, { ...REPORT, personality: 'calm' }, { keepPending: false });
    expect(synced).toMatchObject({ outcome: 'synced', pendingPush: false, os: { personality: 'calm' } });
  });

  it("web Mic off over a stored Silent clears silent, so the box's mic_off=true silent=false report is synced to_device", async () => {
    const { userId, deviceId } = await owner();
    await setDeviceSettings(db, userId, deviceId, { ...REPORT, mic_off: false, silent: true }, { keepPending: true });
    expect(await patchDeviceSettings(db, userId, deviceId, { mic_off: true })).toMatchObject({ os: { mic_off: true, silent: false } });
    // The box makes Mic off and Silent exclusive (OsController.fromWeb), so it reports silent=false.
    const synced = await setDeviceSettings(db, userId, deviceId, { ...REPORT, mic_off: true, silent: false }, { keepPending: true });
    expect(synced).toMatchObject({ outcome: 'synced', pendingPush: false, os: { mic_off: true, silent: false } });
  });

  it('web Silent while Mic off is stored is dropped, so the box report stays synced', async () => {
    const { userId, deviceId } = await owner();
    await setDeviceSettings(db, userId, deviceId, { ...REPORT, mic_off: true, silent: false }, { keepPending: true });
    expect(await patchDeviceSettings(db, userId, deviceId, { silent: true })).toMatchObject({ os: { mic_off: true, silent: false } });
    // The box ignores Silent while the mic is off (OsController), so it reports silent=false.
    const synced = await setDeviceSettings(db, userId, deviceId, { ...REPORT, mic_off: true, silent: false }, { keepPending: true });
    expect(synced).toMatchObject({ outcome: 'synced', pendingPush: false, os: { mic_off: true, silent: false } });
    // Both in one PATCH: Mic off wins.
    expect(await patchDeviceSettings(db, userId, deviceId, { mic_off: true, silent: true })).toMatchObject({ os: { mic_off: true, silent: false } });
  });

  it('a web Silent under Mic off pushes silent=false to the connected box', async () => {
    const { userId, token, deviceId } = await owner();
    await setDeviceSettings(db, userId, deviceId, { ...REPORT, mic_off: true, silent: false }, { keepPending: true });
    const box = connect(userId, deviceId, ['os_settings']);
    expect((await patch(token, deviceId, { silent: true })).status).toBe(200);
    // Both in one PATCH: the push carries the stored values, and never mic_off=false (D31).
    expect((await patch(token, deviceId, { mic_off: true, silent: true })).status).toBe(200);
    expect(box.controls()).toEqual([{ silent: false }, { mic_off: true, silent: false }]);
    box.stop();
  });
});
