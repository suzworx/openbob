// The companion app's Bob box control API: GET /api/devices/:id/control (the box's live state, with v1.1's
// crashes, update, diagnostics and log streaming), POST /api/devices/:id/control/commands (one command, answered
// with the box's ack), GET .../control/logs (the log ring after a seq) and GET .../control/diagnostics (the latest
// bundle as a download). Real HTTP over the real local Postgres; the box is a fake socket on the real control
// registry.
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as pairing from '../../src/devices/pairing-service.ts';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { ACK_TIMEOUT_MS, DIAGNOSTICS_TTL_MS, controlRegistry, type ControlLink } from '../../src/devices/control/registry.ts';
import { ControlCommandSchema, type ControlCommandDto } from '../../src/devices/control/protocol.ts';
import { takeSelfie } from '../../src/devices/selfie-store.ts';
import { putMirrorFrame } from '../../src/devices/mirror-store.ts';
import { createConversation } from '../../src/conversations/store.ts';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const STATUS = {
  v: 1, type: 'status', id: 'st_1', payload: {
    app_version: '0.1.0', version_code: 1, bob_in_front: true, screen_on: true, volume: 4,
    battery: { percent: 100, charging: true }, permissions: { mic: 'granted', camera: 'granted' }, wifi: { rssi_dbm: -55, level: 3 },
  },
};

const CRASH = { at: '2026-11-26T22:31:43.000Z', process: 'ui', exception: 'IllegalStateException', frame: 'fun.openbob.box.BoxController.dispatch:240' };
const UPDATE = { state: 'ready', current_version_code: 3, target_version_code: 4, target_version_name: '0.2.0', progress: 100, error: null };
const BUNDLE = {
  created_at: '2026-11-26T22:31:43.000Z', app_version: '0.1.0', version_code: 1, status: STATUS.payload, crashes: [CRASH], logs: ['hello'],
};
const frame = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8');

type Ack = { ok: true; result: Record<string, unknown> } | { ok: false; error: { code: string; message: string } };

interface FakeBox {
  commands: ControlCommandDto[];
  remotes?: unknown[];
  link: ControlLink;
  close: ReturnType<typeof vi.fn>;
}

describe('Bob box control API', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let baseUrl = '';
  let journal: Array<Record<string, unknown>> = [];
  const boxes: FakeBox[] = [];

  beforeAll(async () => {
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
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
    for (const box of boxes.splice(0)) box.link.closed();
    vi.useRealTimers();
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
      model: 'android', fwVersion: '0.1.0', claim: `claim-${randomUUID()}`, ip: '203.0.113.92',
    });
    const deviceId = await pairing.approve(db, account.userId, issued.pairingId, 'Bob box');
    // Valid for three days: the diagnostics expiry test moves the clock a day on.
    const token = await signToken({ userId: account.userId, sessionId: account.sessionId, expiresInSeconds: 3 * 86_400 });
    return { userId: account.userId, token, deviceId };
  }

  /** A box on the control registry; `answer` is its ack payload for a command, null for no answer. */
  function connectBox(userId: string, deviceId: string, answer: (command: ControlCommandDto) => Ack | null = () => null): FakeBox {
    const box = { commands: [] as ControlCommandDto[] } as FakeBox;
    const socket = {
      readyState: 1,
      send: (text: string): void => {
        const command = ControlCommandSchema.parse(JSON.parse(text));
        // The registry's remote-session notices (row 15.4) are kept apart from the owner's commands.
        if (command.payload.name === 'remote') {
          (box.remotes ??= []).push(command.payload.args);
          return;
        }
        box.commands.push(command);
        const reply = answer(command);
        if (reply === null) return;
        const ack = { v: 1, type: 'ack', id: 'ak_1', payload: { command_id: command.id, ...reply } };
        setImmediate(() => box.link.receive(Buffer.from(JSON.stringify(ack), 'utf8'), false));
      },
      close: vi.fn(),
      terminate: vi.fn(),
    };
    box.close = socket.close;
    box.link = controlRegistry.connect({ userId, deviceId }, socket as never);
    boxes.push(box);
    return box;
  }

  const get = (token: string, deviceId: string): Promise<Response> =>
    fetch(`${baseUrl}/api/devices/${deviceId}/control`, { headers: { authorization: `Bearer ${token}` } });
  const post = (token: string, deviceId: string, body: unknown): Promise<Response> =>
    fetch(`${baseUrl}/api/devices/${deviceId}/control/commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const commandLines = (): Array<Record<string, unknown>> => journal.filter((line) => line.event === 'v2.control_command');
  const EMPTY = {
    crashes: [], update: null, diagnostics: null, logs: { streaming: false }, remote: { active: false, stopped_at_box: null },
    mirror: { active: false, fps: null },
  };

  describe('GET /api/devices/:id/control', () => {
    it('is offline with nothing seen for a box that never connected', async () => {
      const { token, deviceId } = await owner();
      const res = await get(token, deviceId);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ online: false, last_seen: null, status: null, ...EMPTY });
    });

    it('shows the latest status while online, and keeps it with last_seen once the box goes', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId);
      box.link.receive(Buffer.from(JSON.stringify(STATUS), 'utf8'), false);
      const online = await (await get(token, deviceId)).json() as { online: boolean; last_seen: string; status: unknown };
      expect(online).toEqual({ online: true, last_seen: expect.any(String), status: STATUS.payload, ...EMPTY });
      expect(new Date(online.last_seen).toISOString()).toBe(online.last_seen);
      box.link.closed();
      expect(await (await get(token, deviceId)).json())
        .toEqual({ online: false, last_seen: online.last_seen, status: STATUS.payload, ...EMPTY });
    });

    it('shows the latest crashes, update report, diagnostics bundle and whether logs are streaming', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId);
      box.link.receive(frame({ v: 1, type: 'crashes', id: 'cr_1', payload: { items: [CRASH] } }), false);
      box.link.receive(frame({ v: 1, type: 'update', id: 'up_1', payload: UPDATE }), false);
      box.link.receive(frame({ v: 1, type: 'log', id: 'lg_1', payload: { seq: 0, lines: ['hello'], done: false } }), false);
      const bytes = controlRegistry.putDiagnostics({ userId, deviceId }, JSON.stringify(BUNDLE));
      const body = await (await get(token, deviceId)).json() as { diagnostics: { received_at: string } };
      expect(body).toEqual({
        online: true, last_seen: expect.any(String), status: null,
        crashes: [CRASH], update: UPDATE, diagnostics: { received_at: expect.any(String), bytes }, logs: { streaming: true },
        remote: { active: false, stopped_at_box: null },
        mirror: { active: false, fps: null },
      });
      expect(new Date(body.diagnostics.received_at).toISOString()).toBe(body.diagnostics.received_at);
    });

    it("answers the one 404 body for another account's box and unknown ids", async () => {
      const mine = await owner();
      const theirs = await owner();
      connectBox(theirs.userId, theirs.deviceId);
      for (const id of [theirs.deviceId, randomUUID(), 'not-a-device']) {
        const res = await get(mine.token, id);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: { code: 'not_found' } });
      }
    });
  });

  describe('POST /api/devices/:id/control/commands', () => {
    it("sends the command to the box and answers its result with the round trip's ms", async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: { volume: 4 } }));
      const res = await post(token, deviceId, { name: 'set_volume', args: { volume: 4 } });
      expect(res.status).toBe(200);
      const body = await res.json() as { ok: boolean; result: unknown; ms: number };
      expect(body).toEqual({ ok: true, result: { volume: 4 }, ms: expect.any(Number) });
      expect(body.ms).toBeGreaterThanOrEqual(0);
      expect(box.commands.map((command) => command.payload)).toEqual([{ name: 'set_volume', args: { volume: 4 } }]);
      expect(commandLines()).toEqual([expect.objectContaining({ device_id: deviceId, name: 'set_volume', ok: true, ms: expect.any(Number) })]);
      expect(commandLines()[0]).not.toHaveProperty('code');
      expect(JSON.stringify(commandLines())).not.toContain('args');
    });

    it('opens a remote session on the box, and the control state reads "stopped at the box" after its remote_stop', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: { volume: 4 } }));
      await post(token, deviceId, { name: 'set_volume', args: { volume: 4 } });
      // The test token carries no display name: the box shows "Someone", never an email.
      expect(box.remotes).toEqual([{ by: 'Someone', active: true }]);
      expect(await (await get(token, deviceId)).json()).toMatchObject({ remote: { active: true, stopped_at_box: null } });
      box.link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
      const state = await (await get(token, deviceId)).json() as { remote: { active: boolean; stopped_at_box: string } };
      expect(state.remote).toEqual({ active: false, stopped_at_box: expect.any(String) });
      expect(box.remotes).toHaveLength(1);
    });

    it('sends go {target, value} to the box and answers its empty ack', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      const res = await post(token, deviceId, { name: 'go', args: { target: 'qs:volume', value: '4' } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, result: {}, ms: expect.any(Number) });
      expect(box.commands.map((command) => command.payload)).toEqual([{ name: 'go', args: { target: 'qs:volume', value: '4' } }]);
    });

    it("passes the box's own error through and journals its code", async () => {
      const { userId, token, deviceId } = await owner();
      const error = { code: 'unsupported', message: 'Bob cannot do that here' };
      connectBox(userId, deviceId, () => ({ ok: false, error }));
      const res = await post(token, deviceId, { name: 'screen', args: { on: false } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: false, error });
      expect(commandLines()).toEqual([expect.objectContaining({ device_id: deviceId, name: 'screen', ok: false, code: 'unsupported' })]);
    });

    it('answers offline when the box has no control socket', async () => {
      const { token, deviceId } = await owner();
      const res = await post(token, deviceId, { name: 'ping', args: {} });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: false, error: { code: 'offline', message: expect.any(String) } });
      expect(commandLines()).toEqual([expect.objectContaining({ name: 'ping', ok: false, code: 'offline' })]);
    });

    it('answers timeout when the box does not ack within 10 s', async () => {
      const { userId, token, deviceId } = await owner();
      // Real time still flows for the HTTP and database work (a timer they wait on would otherwise stall them);
      // the ack's 10 s are skipped.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
      const box = connectBox(userId, deviceId);
      const pending = post(token, deviceId, { name: 'bring_to_front', args: {} });
      while (box.commands.length === 0) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS);
      const res = await pending;
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: false, error: { code: 'timeout', message: expect.any(String) } });
      expect(commandLines()).toEqual([expect.objectContaining({ name: 'bring_to_front', ok: false, code: 'timeout' })]);
    });

    it.each<[string, unknown, string]>([
      ['an unknown command', { name: 'dance', args: {} }, 'unknown_command'],
      ['no name', { args: {} }, 'unknown_command'],
      ['a name that is not a string', { name: 5, args: {} }, 'unknown_command'],
      ['volume 11', { name: 'set_volume', args: { volume: 11 } }, 'invalid_args'],
      ['missing args', { name: 'ping' }, 'invalid_args'],
      ['a go target off the catalog id shape', { name: 'go', args: { target: 'Home Screen' } }, 'invalid_args'],
      ['an unknown arg', { name: 'restart_bob', args: { now: true } }, 'invalid_args'],
      ['an unknown top-level key', { name: 'ping', args: {}, extra: 1 }, 'invalid_args'],
      ['a client-chosen selfie id', { name: 'take_selfie', args: { selfie_id: 'selfie_0123456789abcdef0123' } }, 'invalid_args'],
    ])('answers 400 for %s and sends nothing', async (_label, body, code) => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      const res = await post(token, deviceId, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code } });
      expect(box.commands).toEqual([]);
    });

    it("answers the one 404 body for another account's box and unknown ids, and sends nothing", async () => {
      const mine = await owner();
      const theirs = await owner();
      const box = connectBox(theirs.userId, theirs.deviceId, () => ({ ok: true, result: { uptime_s: 1 } }));
      for (const id of [theirs.deviceId, randomUUID()]) {
        const res = await post(mine.token, id, { name: 'ping', args: {} });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: { code: 'not_found' } });
      }
      expect(box.commands).toEqual([]);
    });
  });

  describe('v1.1 commands', () => {
    it('starts a log stream with the default caps and shows it streaming once the box acks', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: { streaming: true } }));
      const res = await post(token, deviceId, { name: 'logs_start', args: {} });
      expect(await res.json()).toEqual({ ok: true, result: { streaming: true }, ms: expect.any(Number) });
      expect(box.commands.map((command) => command.payload)).toEqual([{ name: 'logs_start', args: { max_seconds: 300, max_bytes: 262_144 } }]);
      expect(await (await get(token, deviceId)).json()).toMatchObject({ logs: { streaming: true } });
      expect(commandLines()).toEqual([expect.objectContaining({ name: 'logs_start', ok: true })]);
      expect(journal.filter((line) => line.event === 'v2.control_logs')).toEqual([expect.objectContaining({ device_id: deviceId, action: 'start' })]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['logs_stop', { streaming: false }],
      ['collect_diagnostics', {}],
      ['check_update', { state: 'checking' }],
    ])('sends %s and answers its result', async (name, result) => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result }));
      const res = await post(token, deviceId, { name, args: {} });
      expect(await res.json()).toEqual({ ok: true, result, ms: expect.any(Number) });
      expect(box.commands.map((command) => command.payload)).toEqual([{ name, args: {} }]);
    });

    it('answers 400 invalid_args for a log stream over 600 s, and sends nothing', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: { streaming: true } }));
      const res = await post(token, deviceId, { name: 'logs_start', args: { max_seconds: 601 } });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code: 'invalid_args' } });
      expect(box.commands).toEqual([]);
    });
  });

  describe('mirror', () => {
    it('marks the box mirroring at the fps it acked, and stopping ends the mirror and its remote session', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      const started = await post(token, deviceId, { name: 'mirror_start', args: { fps: 3 } });
      expect(await started.json()).toEqual({ ok: true, result: {}, ms: expect.any(Number) });
      expect(await (await get(token, deviceId)).json())
        .toMatchObject({ mirror: { active: true, fps: 3 }, remote: { active: true } });
      expect(box.remotes).toEqual([{ by: 'Someone', active: true }]);

      const stopped = await post(token, deviceId, { name: 'mirror_stop', args: {} });
      expect(await stopped.json()).toEqual({ ok: true, result: {}, ms: expect.any(Number) });
      expect(await (await get(token, deviceId)).json())
        .toMatchObject({ mirror: { active: false, fps: null }, remote: { active: false } });
      // Stop closes the session with the notice's own active false; the box never hears that one again.
      expect(box.remotes).toEqual([{ by: 'Someone', active: true }, { active: false }]);
      expect(commandLines().map((line) => line.name)).toEqual(['mirror_start', 'mirror_stop']);
    });

    it('a stop takes the last frame with it: the owner reads 204 straight away', async () => {
      const { userId, token, deviceId } = await owner();
      connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      await post(token, deviceId, { name: 'mirror_start', args: { fps: 2 } });
      const frame = (): Promise<Response> =>
        fetch(`${baseUrl}/api/devices/${deviceId}/mirror/frame`, { headers: { authorization: `Bearer ${token}` } });
      putMirrorFrame({ userId, deviceId }, Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]));
      expect((await frame()).status).toBe(200);
      await post(token, deviceId, { name: 'mirror_stop', args: {} });
      expect((await frame()).status).toBe(204);
    });

    it('a stop with no session open sends no remote notice and leaves the box not mirroring', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      await post(token, deviceId, { name: 'mirror_stop', args: {} });
      expect(box.remotes).toBeUndefined();
      expect(await (await get(token, deviceId)).json()).toMatchObject({ mirror: { active: false, fps: null }, remote: { active: false } });
    });

    it("leaves the box not mirroring when it refuses mirror_start, and a box Stop clears it", async () => {
      const { userId, token, deviceId } = await owner();
      const refusing = connectBox(userId, deviceId, () => ({ ok: false, error: { code: 'busy', message: 'One moment' } }));
      await post(token, deviceId, { name: 'mirror_start', args: { fps: 2 } });
      expect(await (await get(token, deviceId)).json()).toMatchObject({ mirror: { active: false, fps: null } });
      refusing.link.closed();

      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      await post(token, deviceId, { name: 'mirror_start', args: { fps: 2 } });
      expect(await (await get(token, deviceId)).json()).toMatchObject({ mirror: { active: true, fps: 2 } });
      box.link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
      expect(await (await get(token, deviceId)).json()).toMatchObject({ mirror: { active: false, fps: null }, remote: { active: false } });
    });

    it.each<[string, unknown]>([
      ['no fps', { name: 'mirror_start', args: {} }],
      ['0 fps', { name: 'mirror_start', args: { fps: 0 } }],
      ['6 fps', { name: 'mirror_start', args: { fps: 6 } }],
      ['2.5 fps', { name: 'mirror_start', args: { fps: 2.5 } }],
      ['args for the stop', { name: 'mirror_stop', args: { fps: 2 } }],
    ])('answers 400 invalid_args for %s and sends nothing', async (_label, body) => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      const res = await post(token, deviceId, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code: 'invalid_args' } });
      expect(box.commands).toEqual([]);
    });
  });

  describe('GET /api/devices/:id/control/logs', () => {
    const logs = (token: string, deviceId: string, query = ''): Promise<Response> =>
      fetch(`${baseUrl}/api/devices/${deviceId}/control/logs${query}`, { headers: { authorization: `Bearer ${token}` } });

    it('answers the redacted lines after a seq, whether the box is streaming, why its last stream ended, and the seq to ask after next', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId);
      box.link.receive(frame({ v: 1, type: 'log', id: 'lg_1', payload: { seq: 0, lines: ['one', 'mail owner@example.com'], done: false } }), false);
      box.link.receive(frame({ v: 1, type: 'log', id: 'lg_2', payload: { seq: 1, lines: ['three'], done: true, reason: 'stopped' } }), false);
      const all = await logs(token, deviceId);
      expect(all.status).toBe(200);
      expect(await all.json()).toEqual({
        lines: [{ seq: 1, text: 'one' }, { seq: 2, text: 'mail [redacted]' }, { seq: 3, text: 'three' }],
        streaming: false, reason: 'stopped', next: 3,
      });
      expect(await (await logs(token, deviceId, '?after=2')).json())
        .toEqual({ lines: [{ seq: 3, text: 'three' }], streaming: false, reason: 'stopped', next: 3 });
      expect(await (await logs(token, deviceId, '?after=3')).json())
        .toEqual({ lines: [], streaming: false, reason: 'stopped', next: 3 });
    });

    it('is empty for a box that never sent a line', async () => {
      const { token, deviceId } = await owner();
      expect(await (await logs(token, deviceId)).json()).toEqual({ lines: [], streaming: false, reason: null, next: 0 });
    });

    it.each(['?after=-1', '?after=abc', '?after=1.5', '?since=1'])('answers 400 for %s', async (query) => {
      const { token, deviceId } = await owner();
      const res = await logs(token, deviceId, query);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code: 'invalid_request' } });
    });

    it("answers the one 404 body for another account's box and unknown ids", async () => {
      const mine = await owner();
      const theirs = await owner();
      connectBox(theirs.userId, theirs.deviceId).link
        .receive(frame({ v: 1, type: 'log', id: 'lg_1', payload: { seq: 0, lines: ['private'], done: false } }), false);
      for (const id of [theirs.deviceId, randomUUID()]) {
        const res = await logs(mine.token, id);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: { code: 'not_found' } });
      }
    });
  });

  describe('GET /api/devices/:id/control/diagnostics', () => {
    const download = (token: string, deviceId: string): Promise<Response> =>
      fetch(`${baseUrl}/api/devices/${deviceId}/control/diagnostics`, { headers: { authorization: `Bearer ${token}` } });

    it('downloads the latest bundle as a JSON attachment named for the box and the time it arrived', async () => {
      const { userId, token, deviceId } = await owner();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2030-01-02T03:04:05.678Z'));
      controlRegistry.putDiagnostics({ userId, deviceId }, JSON.stringify({ ...BUNDLE, logs: ['older'] }));
      controlRegistry.putDiagnostics({ userId, deviceId }, JSON.stringify(BUNDLE));
      vi.useRealTimers();
      const res = await download(token, deviceId);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="bob-diagnostics-${deviceId}-20300102T030405Z.json"`);
      expect(await res.json()).toEqual(BUNDLE);
    });

    it('answers 404 when the box has sent none', async () => {
      const { token, deviceId } = await owner();
      const res = await download(token, deviceId);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: { code: 'not_found' } });
    });

    it('answers 404 once the bundle is 24 h old', async () => {
      const { userId, token, deviceId } = await owner();
      controlRegistry.putDiagnostics({ userId, deviceId }, JSON.stringify(BUNDLE));
      const receivedAt = controlRegistry.diagnostics(userId, deviceId)?.receivedAt ?? 0;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(receivedAt + DIAGNOSTICS_TTL_MS - 1);
      expect((await download(token, deviceId)).status).toBe(200);
      vi.setSystemTime(receivedAt + DIAGNOSTICS_TTL_MS);
      expect((await download(token, deviceId)).status).toBe(404);
      expect(await (await get(token, deviceId)).json()).toMatchObject({ diagnostics: null });
    });

    it("answers the one 404 body for another account's box and unknown ids", async () => {
      const mine = await owner();
      const theirs = await owner();
      controlRegistry.putDiagnostics({ userId: theirs.userId, deviceId: theirs.deviceId }, JSON.stringify(BUNDLE));
      for (const id of [theirs.deviceId, randomUUID()]) {
        const res = await download(mine.token, id);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: { code: 'not_found' } });
      }
      expect(await (await get(mine.token, theirs.deviceId)).json()).toEqual({ error: { code: 'not_found' } });
    });
  });

  describe('DELETE /api/devices/:id (revoke)', () => {
    it("closes the box's control socket 4003, answers its waiting command offline and forgets everything it reported", async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId);
      box.link.receive(frame(STATUS), false);
      box.link.receive(frame({ v: 1, type: 'log', id: 'lg_1', payload: { seq: 0, lines: ['hello'], done: false } }), false);
      controlRegistry.putDiagnostics({ userId, deviceId }, JSON.stringify(BUNDLE));
      const waiting = controlRegistry.send(userId, deviceId, 'ping', {});
      const res = await fetch(`${baseUrl}/api/devices/${deviceId}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(204);
      expect(box.close).toHaveBeenCalledWith(4003, 'revoked');
      await expect(waiting).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
      expect(controlRegistry.snapshot(userId, deviceId)).toEqual({ online: false, last_seen: null, status: null, ...EMPTY });
      expect(controlRegistry.logs(userId, deviceId, 0)).toEqual({ lines: [], streaming: false, reason: null, next: 0 });
      expect(controlRegistry.diagnostics(userId, deviceId)).toBeNull();
      // The revoked box is no longer the caller's: GET control answers the one 404 body.
      expect((await get(token, deviceId)).status).toBe(404);
    });
  });

  describe('take_selfie', () => {
    async function pointAt(token: string, deviceId: string, conversationId: string): Promise<void> {
      const res = await fetch(`${baseUrl}/api/devices/active-conversation`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ conversation_id: conversationId, space_id: null, device_id: deviceId }),
      });
      expect([200, 202]).toContain(res.status);
    }

    it("mints a pending selfie for the box's private chat and sends its id", async () => {
      const { userId, token, deviceId } = await owner();
      const conversationId = (await createConversation(db, userId, 'Kitchen')).id;
      await pointAt(token, deviceId, conversationId);
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      const res = await post(token, deviceId, { name: 'take_selfie', args: {} });
      expect(await res.json()).toEqual({ ok: true, result: {}, ms: expect.any(Number) });
      const [command] = box.commands;
      expect(command?.payload.name).toBe('take_selfie');
      const selfieId = command?.payload.name === 'take_selfie' ? command.payload.args.selfie_id : '';
      expect(selfieId).toMatch(/^selfie_[0-9a-f]{20}$/);
      expect(takeSelfie(selfieId, { userId, deviceId })).toMatchObject({ userId, deviceId, conversationId });
      const lines = JSON.stringify(journal);
      expect(lines).not.toContain(selfieId);
      expect(lines).not.toContain(conversationId);
    });

    it('answers no_private_chat and sends nothing when the box has no conversation', async () => {
      const { userId, token, deviceId } = await owner();
      const box = connectBox(userId, deviceId, () => ({ ok: true, result: {} }));
      const res = await post(token, deviceId, { name: 'take_selfie', args: {} });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: false, error: { code: 'no_private_chat', message: expect.any(String) } });
      expect(box.commands).toEqual([]);
      expect(commandLines()).toEqual([expect.objectContaining({ name: 'take_selfie', ok: false, code: 'no_private_chat' })]);
    });

    it('forgets the pending selfie when the box refuses it', async () => {
      const { userId, token, deviceId } = await owner();
      await pointAt(token, deviceId, (await createConversation(db, userId, 'Hall')).id);
      const box = connectBox(userId, deviceId, () => ({ ok: false, error: { code: 'busy', message: 'One moment' } }));
      const res = await post(token, deviceId, { name: 'take_selfie', args: {} });
      expect(await res.json()).toMatchObject({ ok: false, error: { code: 'busy' } });
      const [command] = box.commands;
      const selfieId = command?.payload.name === 'take_selfie' ? command.payload.args.selfie_id : '';
      expect(takeSelfie(selfieId, { userId, deviceId })).toBeNull();
    });
  });
});
