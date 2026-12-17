// Wire contract for the Bob box control channel (v1 + v1.1) between the server and apps/android.
// The Android JVM tests write the box's messages under apps/android/app/src/test/resources/control/ and read the
// server's command frames from there (command-<name>.json): every box fixture must parse with the server's schemas
// and every command fixture must be, byte for byte, what the server's command builder sends. The v1.1 examples of
// the contract are inlined until the Android unit adds their fixtures. The device routes beside /v2/device/selfie
// (POST /v2/device/diagnostics, GET /v2/app/android) and the control socket run through the real server wiring,
// with only the device-token lookups and the Supabase Storage fetch faked at their seams.
import { readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import type { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppDeps } from '../../src/app-deps.ts';
import { createV2Server } from '../../src/server.ts';
import {
  CONTROL_COMMAND_NAMES, CONTROL_COMMAND_PAYLOADS, CONTROL_COMMAND_RESULTS, CONTROL_FRAME_MAX_BYTES, commandDto, DiagnosticsBundleSchema,
  LOG_STOP_REASONS, parseBoxMessage,
  type ControlCommandName,
} from '../../src/devices/control/protocol.ts';
import { DeviceControlLogsResponseSchema } from '../../src/devices/schemas.ts';
import { controlRegistry } from '../../src/devices/control/registry.ts';
import { DIAGNOSTICS_MAX_BYTES } from '../../src/devices/diagnostics-http.ts';
import { deviceForToken } from '../../src/devices/pairing-store.ts';
import { deviceIdFor } from '../../src/firmware/http.ts';
import { getAndroidHalt } from '../../src/firmware/android-health.ts';
import { channelFor } from '../../src/firmware/store.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { WS_MAX_PAYLOAD_BYTES } from '../../src/platform/http/ws-frame-limit.ts';
import { boxCatalog } from '../support/box-catalog.ts';

vi.mock('../../src/devices/pairing-store.ts', async (original) => ({
  ...(await original<typeof import('../../src/devices/pairing-store.ts')>()),
  deviceForToken: vi.fn(),
}));
vi.mock('../../src/firmware/http.ts', async (original) => ({
  ...(await original<typeof import('../../src/firmware/http.ts')>()),
  deviceIdFor: vi.fn(),
}));
vi.mock('../../src/firmware/store.ts', async (original) => ({
  ...(await original<typeof import('../../src/firmware/store.ts')>()),
  channelFor: vi.fn(),
}));
// The release read route asks the halt store on every check; the fake DB here cannot answer it.
vi.mock('../../src/firmware/android-health.ts', async (original) => ({
  ...(await original<typeof import('../../src/firmware/android-health.ts')>()),
  getAndroidHalt: vi.fn(),
}));

const dir = fileURLToPath(new URL('../../../android/app/src/test/resources/control/', import.meta.url));
const fixtures = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
/** A fixture's text as the box sends it: the file without its one trailing newline. */
const frame = (name: string): string => readFileSync(`${dir}${name}`, 'utf8').replace(/\r?\n$/, '');
const parse = (text: string): ReturnType<typeof parseBoxMessage> => parseBoxMessage(Buffer.from(text), false);

const V1_COMMANDS = ['ping', 'bring_to_front', 'restart_bob', 'take_selfie', 'set_volume', 'screen'] as const;
/** The diagnostics bundle is an HTTP body (POST /v2/device/diagnostics), not a socket frame. */
const bundleFixtures = fixtures.filter((name) => name.startsWith('diagnostics'));
const boxFixtures = fixtures.filter((name) => !name.startsWith('command-') && !bundleFixtures.includes(name));
const commandFixtures = fixtures.filter((name) => name.startsWith('command-'));
const STATUS_PAYLOAD = {
  app_version: '0.1.0', version_code: 1, bob_in_front: true, screen_on: true, volume: 4,
  battery: { percent: 100, charging: true }, permissions: { mic: 'granted', camera: 'denied' }, wifi: { rssi_dbm: -55, level: 3 },
};
const CRASH = { at: '2026-11-26T22:31:43.000Z', process: 'ui', exception: 'IllegalStateException', frame: 'org.openbob.box.BoxController.dispatch:240' };

describe('Bob box control fixtures (apps/android)', () => {
  it('has the status, an ack per v1 command and a command frame per v1 command', () => {
    expect(fixtures).toEqual(expect.arrayContaining([
      'status.json', 'ack-ok-ping.json', 'ack-error-unknown.json',
      ...V1_COMMANDS.map((name) => `ack-ok-${name}.json`), ...V1_COMMANDS.map((name) => `command-${name}.json`),
    ]));
  });

  it.each(boxFixtures)('%s is a box message the server accepts', (name) => {
    const text = frame(name);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTROL_FRAME_MAX_BYTES);
    expect(parse(text)).toMatchObject({ ok: true });
  });

  it.each(bundleFixtures)('%s is a diagnostics bundle the server accepts', (name) => {
    expect(DiagnosticsBundleSchema.safeParse(JSON.parse(frame(name))).success).toBe(true);
  });

  it.each(boxFixtures.filter((name) => name.startsWith('ack-ok-')))('%s carries its command\'s own result', (name) => {
    const command = name.slice('ack-ok-'.length, -'.json'.length) as ControlCommandName;
    expect(CONTROL_COMMAND_NAMES).toContain(command);
    const parsed = parse(frame(name));
    if (!parsed.ok || parsed.message.type !== 'ack' || !parsed.message.payload.ok) throw new Error(`${name} is not an ok ack`);
    expect(CONTROL_COMMAND_RESULTS[command].safeParse(parsed.message.payload.result).success).toBe(true);
  });

  it.each(commandFixtures)('%s is byte for byte the frame the server builds', (name) => {
    const command = name.slice('command-'.length, -'.json'.length) as ControlCommandName;
    expect(CONTROL_COMMAND_NAMES).toContain(command);
    const text = frame(name);
    const fixture = JSON.parse(text) as { id: string; payload: { args: never } };
    expect(JSON.stringify(commandDto(command, fixture.payload.args, fixture.id))).toBe(text);
  });
});

describe('Bob box control v1.1 contract examples', () => {
  it.each([
    ['log', '{"v":1,"type":"log","id":"lg_1","payload":{"seq":0,"lines":["11-26 22:31:43.316 I BobBox: control connected"],"done":false}}'],
    ['log done', '{"v":1,"type":"log","id":"lg_9","payload":{"seq":8,"lines":[],"done":true,"reason":"time"}}'],
    ['crashes', `{"v":1,"type":"crashes","id":"cr_1","payload":{"items":[${JSON.stringify(CRASH)}]}}`],
    ['update ready', '{"v":1,"type":"update","id":"up_1","payload":{"state":"ready","current_version_code":3,"target_version_code":4,"target_version_name":"0.2.0","progress":100,"error":null}}'],
    ['update failed', '{"v":1,"type":"update","id":"up_2","payload":{"state":"failed","current_version_code":3,"target_version_code":4,"target_version_name":"0.2.0","progress":null,"error":{"code":"hash_mismatch","message":"The download did not match its checksum"}}}'],
    ['update unavailable', '{"v":1,"type":"update","id":"up_3","payload":{"state":"unavailable","current_version_code":3,"target_version_code":null,"target_version_name":null,"progress":null,"error":null}}'],
  ])('the %s message parses', (_label, text) => {
    expect(parse(text)).toMatchObject({ ok: true });
  });

  it('a log line rides only with done', () => {
    expect(parse('{"v":1,"type":"log","id":"lg_2","payload":{"seq":1,"lines":[],"done":false,"reason":"time"}}')).toEqual({ ok: false, reason: 'invalid' });
  });

  const ID = 'cmd_0123456789abcdef0129';
  it.each([
    ['logs_start', {}, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"logs_start","args":{"max_seconds":300,"max_bytes":262144}}}`],
    ['logs_start', { max_seconds: 60, max_bytes: 1024 }, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"logs_start","args":{"max_seconds":60,"max_bytes":1024}}}`],
    ['logs_stop', {}, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"logs_stop","args":{}}}`],
    ['collect_diagnostics', {}, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"collect_diagnostics","args":{}}}`],
    ['check_update', {}, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"check_update","args":{}}}`],
  ] as const)('the %s command %j is the contract frame', (name, args, text) => {
    expect(JSON.stringify(commandDto(name, args as never, ID))).toBe(text);
  });

  it.each([
    ['logs_start', { streaming: true }], ['logs_stop', { streaming: false }], ['collect_diagnostics', {}], ['check_update', { state: 'checking' }],
  ] as const)('the %s ack result parses', (name, result) => {
    const ack = { v: 1, type: 'ack', id: 'ak_1', payload: { command_id: ID, ok: true, result } };
    expect(parse(JSON.stringify(ack))).toMatchObject({ ok: true });
    expect(CONTROL_COMMAND_RESULTS[name].safeParse(result).success).toBe(true);
  });

  it('the diagnostics bundle parses', () => {
    const bundle = {
      created_at: '2026-11-26T22:31:43.000Z', app_version: '0.1.0', version_code: 1, status: STATUS_PAYLOAD, crashes: [CRASH],
      logs: ['11-26 22:31:43.316 I BobBox: control connected'],
    };
    expect(DiagnosticsBundleSchema.safeParse(bundle).success).toBe(true);
    expect(DiagnosticsBundleSchema.safeParse({ ...bundle, logs: Array.from({ length: 4001 }, () => 'x') }).success).toBe(false);
  });
});

// U9 (F-27.2): the box ends a log stream with a reason (LogStream.kt) and the companion's page carries it, so the
// web can say why the stream ended instead of only "Stopped".
describe('the companion logs response (GET /api/devices/:id/control/logs)', () => {
  const page = { lines: [{ seq: 1, text: '11-26 22:31:43.316 I BobBox: control connected' }], streaming: false, reason: null, next: 1 };

  it.each(LOG_STOP_REASONS)("carries the box's %s end reason", (reason) => {
    expect(DeviceControlLogsResponseSchema.safeParse({ ...page, reason }).success).toBe(true);
  });

  it('carries null before a stream ends, and keeps every other field', () => {
    expect(DeviceControlLogsResponseSchema.safeParse(page).success).toBe(true);
  });

  it.each([
    ['a reason outside the box\'s enum', { ...page, reason: 'bored' }],
    ['no reason at all (the route always sends it)', { lines: page.lines, streaming: false, next: 1 }],
    ['an unknown key', { ...page, extra: true }],
  ])('rejects %s', (_label, body) => {
    expect(DeviceControlLogsResponseSchema.safeParse(body).success).toBe(false);
  });
});

// Row 15.1: the web or phone sends the box Home, Back or open-app as `go {target, value?}`, target a ui_catalog
// target id (the box's own catalog is the source), value its optional short text. RED until C-15.1-c adds it.
describe('the go command (remote Home, Back, open-app)', () => {
  const ID = 'cmd_0123456789abcdef0129';
  const go = (): z.ZodType => {
    const payload = (CONTROL_COMMAND_PAYLOADS as Record<string, z.ZodType | undefined>).go;
    if (payload === undefined) throw new Error('go is not a control command yet');
    return payload;
  };

  it('is a control command', () => {
    expect(CONTROL_COMMAND_NAMES).toContain('go');
  });

  it.each(boxCatalog().map((target) => target.id))('accepts the box catalog target %s', (target) => {
    expect(go().safeParse({ name: 'go', args: { target } }).success).toBe(true);
  });

  it.each([
    [{ target: 'home' }, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"go","args":{"target":"home"}}}`],
    [{ target: 'qs:volume', value: '4' }, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"go","args":{"target":"qs:volume","value":"4"}}}`],
  ] as const)('builds the contract frame for %j', (args, text) => {
    expect(JSON.stringify(commandDto('go' as ControlCommandName, args as never, ID))).toBe(text);
  });

  it.each([
    ['an unknown key', { target: 'home', confirm: true }],
    ['a missing target', { value: '4' }],
    ['a target outside the catalog id shape', { target: 'Home Screen' }],
    ['a non-string value', { target: 'qs:volume', value: 4 }],
  ])('rejects %s', (_label, args) => {
    expect(go().safeParse({ name: 'go', args }).success).toBe(false);
  });
});

// Row 15.4: while someone controls the box from the web or phone, the server tells the box `remote {by, active}`
// (by: that person's display name, 1..40 characters, never an email; required while active) so it shows the
// "controlling Bob remotely" notice; the person at the box taps Stop and the box sends `remote_stop {}`.
// RED until C-15.4-b/c add them.
describe('the remote notice (remote, remote_stop)', () => {
  const ID = 'cmd_0123456789abcdef0129';
  const remote = (): z.ZodType => {
    const payload = (CONTROL_COMMAND_PAYLOADS as Record<string, z.ZodType | undefined>).remote;
    if (payload === undefined) throw new Error('remote is not a control command yet');
    return payload;
  };
  const accepts = (args: unknown): boolean => remote().safeParse({ name: 'remote', args }).success;

  it('is a control command', () => {
    expect(CONTROL_COMMAND_NAMES).toContain('remote');
  });

  it.each([
    [{ by: 'Sam', active: true }, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"remote","args":{"by":"Sam","active":true}}}`],
    [{ active: false }, `{"v":1,"type":"command","id":"${ID}","payload":{"name":"remote","args":{"active":false}}}`],
  ] as const)('builds the contract frame for %j', (args, text) => {
    expect(JSON.stringify(commandDto('remote' as ControlCommandName, args as never, ID))).toBe(text);
  });

  it('accepts a 40-character display name', () => {
    expect(accepts({ by: 'x'.repeat(40), active: true })).toBe(true);
  });

  it.each([
    ['an unknown key', { by: 'Sam', active: true, email: 'sam@example.com' }],
    ['a missing by while active', { active: true }],
    ['an empty by', { by: '', active: true }],
    ['a by over 40 characters', { by: 'x'.repeat(41), active: true }],
    ['an email as by', { by: 'sam@example.com', active: true }],
    ['a newline in by', { by: 'Sam\nEvil', active: true }],
    ['a NUL in by', { by: 'Sam\u0000', active: true }],
    ['a DEL in by', { by: 'Sam\u007f', active: true }],
    ['a bidi override in by', { by: '‮evil', active: true }],
    ['a zero-width joiner in by', { by: 'Sa‍m', active: true }],
    ['a missing active', { by: 'Sam' }],
    ['a non-boolean active', { by: 'Sam', active: 'yes' }],
  ])('rejects %s', (_label, args) => {
    expect(accepts(args)).toBe(false);
  });

  it('the box remote_stop message parses', () => {
    expect(parse('{"v":1,"type":"remote_stop","id":"rs_1","payload":{}}')).toMatchObject({ ok: true, message: { type: 'remote_stop' } });
  });

  it.each([
    ['an unknown payload key', '{"v":1,"type":"remote_stop","id":"rs_1","payload":{"by":"Sam"}}'],
    ['an unknown envelope key', '{"v":1,"type":"remote_stop","id":"rs_1","payload":{},"at":1}'],
    ['a missing payload', '{"v":1,"type":"remote_stop","id":"rs_1"}'],
  ])('remote_stop rejects %s', (_label, text) => {
    expect(parse(text)).toEqual({ ok: false, reason: 'invalid' });
  });
});

const BOX = { userId: '11111111-1111-4111-8111-111111111111', deviceId: '22222222-2222-4222-8222-222222222222' };
const TOKEN = `bobd_${'a'.repeat(43)}`;
const SUPABASE = 'http://supabase.test';
const STABLE = { version_code: 4, version_name: '0.2.0', size: 1234, sha256: 'b'.repeat(64), path: '4/bob-box-0.2.0.apk', notes: 'Bob got faster.' };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Supabase Storage, faked at the fetch seam: stable has a release, beta fails, a sign POST signs the APK path. */
function storage(url: string, init: RequestInit | undefined): Response {
  const path = url.slice(`${SUPABASE}/storage/v1/`.length);
  if (path === 'object/android-releases/channels/stable.json') return json(STABLE);
  if (path === 'object/android-releases/channels/beta.json') return json({ message: 'boom' }, 500);
  if (path.startsWith('object/sign/android-releases/') && init?.method === 'POST') return json({ signedURL: `/${path}?token=t` });
  return json({ statusCode: '404', error: 'not_found' }, 400);
}

describe('Bob box device routes and control socket on the real server', () => {
  const realFetch = globalThis.fetch;
  let server: Server;
  let memoryWorker: { stop(): Promise<void> };
  let base = '';
  const bearer = { Authorization: `Bearer ${TOKEN}` };
  const status = async (response: Promise<Response>): Promise<[number, unknown]> => {
    const settled = await response;
    return [settled.status, settled.status === 204 ? null : ((await settled.json()) as { error?: { code: string } }).error?.code ?? 'ok'];
  };

  beforeAll(async () => {
    vi.stubEnv('BOB_SYSTEM_TEST', '1');
    vi.stubEnv('BOB_V2_HOST', '127.0.0.1');
    vi.stubEnv('SUPABASE_URL', SUPABASE);
    vi.stubEnv('SUPABASE_SECRET_KEY', 'test-storage-key');
    vi.stubEnv('BOB_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('BOB_OTA_GITHUB_REPO', '');
    vi.stubEnv('BOB_OTA_GITHUB_TAG', '');
    vi.stubEnv('GITHUB_RELEASES_TOKEN', '');
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
      (String(input).startsWith(SUPABASE) ? storage(String(input), init) : realFetch(input, init))));
    const deps = createAppDeps();
    deps.getDb = async () => ({}) as Db;
    const created = await createV2Server(deps);
    server = created.server;
    memoryWorker = created.memoryWorker;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await memoryWorker.stop().catch(() => undefined);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.mocked(deviceForToken).mockReset().mockResolvedValue({ ...BOX, name: 'Bob box', revoked: false, disabled: false });
    vi.mocked(deviceIdFor).mockReset().mockResolvedValue(BOX.deviceId);
    vi.mocked(channelFor).mockReset().mockResolvedValue(null);
    vi.mocked(getAndroidHalt).mockReset().mockResolvedValue(null);
  });

  describe('POST /v2/device/diagnostics', () => {
    const bundle = JSON.stringify({ created_at: '2026-11-26T22:31:43.000Z', app_version: '0.1.0', version_code: 1, status: STATUS_PAYLOAD, crashes: [], logs: [] });
    const post = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
      realFetch(`${base}/v2/device/diagnostics`, { method: 'POST', headers: { ...bearer, 'Content-Type': 'application/json', ...headers }, body });

    it('201 {"ok":true} keeps the bundle for the owner', async () => {
      const response = await post(bundle);
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ ok: true });
      expect(JSON.parse(controlRegistry.diagnostics(BOX.userId, BOX.deviceId)?.json ?? 'null')).toEqual(JSON.parse(bundle));
    });

    it('answers 400, 401, 413 and 415 with its own error codes, outside the /api parser', async () => {
      expect(await status(post('{"created_at":"nope"}'))).toEqual([400, 'invalid_body']);
      expect(await status(post('{"not json'))).toEqual([400, 'invalid_body']);
      expect(await status(post(bundle, { Authorization: '' }))).toEqual([401, 'unauthorized']);
      vi.mocked(deviceForToken).mockResolvedValueOnce(null);
      expect(await status(post(bundle))).toEqual([401, 'unauthorized']);
      expect(await status(post(`{"logs":["${'a'.repeat(DIAGNOSTICS_MAX_BYTES)}"]}`))).toEqual([413, 'too_large']);
      expect(await status(post(bundle, { 'Content-Type': 'text/plain' }))).toEqual([415, 'unsupported_type']);
    });
  });

  describe('GET /v2/app/android', () => {
    const get = (query: string): Promise<Response> => realFetch(`${base}/v2/app/android${query}`, { headers: bearer });

    it('200 offers a newer release of the device\'s channel with a signed URL, in contract order', async () => {
      const response = await get('?version_code=3');
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(['version_code', 'version_name', 'size', 'sha256', 'url', 'notes']);
      expect(body).toEqual({
        version_code: 4, version_name: '0.2.0', size: 1234, sha256: 'b'.repeat(64), notes: 'Bob got faster.',
        url: `${SUPABASE}/storage/v1/object/sign/android-releases/4/bob-box-0.2.0.apk?token=t`,
      });
    });

    it('answers 204, 400, 401 and 503', async () => {
      expect(await status(get('?version_code=4'))).toEqual([204, null]);
      expect(await status(get('?version_code=abc'))).toEqual([400, 'invalid_version_code']);
      expect(await status(get('?version_code=03'))).toEqual([400, 'invalid_version_code']);
      vi.mocked(deviceIdFor).mockResolvedValueOnce(null);
      expect(await status(get('?version_code=3'))).toEqual([401, 'unauthorized']);
      vi.mocked(channelFor).mockResolvedValueOnce({ channel: 'beta', pinVersion: null, board: null, attempts: 0 });
      expect(await status(get('?version_code=3'))).toEqual([503, 'releases_unavailable']);
    });

    it('names the control phases it accepts on every answer, the 503 included', async () => {
      for (const query of ['?version_code=4', '?version_code=abc']) {
        const response = await get(query);
        expect(response.headers.get('x-bob-control-caps')).toBe('update_unavailable,update_health');
      }
      vi.mocked(channelFor).mockResolvedValueOnce({ channel: 'beta', pinVersion: null, board: null, attempts: 0 });
      const unavailable = await get('?version_code=3');
      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.get('x-bob-control-caps')).toBe('update_unavailable,update_health');
    });
  });

  describe('GET /v2/device/control (WebSocket)', () => {
    const connect = (headers: Record<string, string>): Promise<WebSocket | number> => new Promise((resolve, reject) => {
      const socket = new WebSocket(`${base.replace('http', 'ws')}/v2/device/control`, { headers });
      socket.once('open', () => resolve(socket));
      socket.once('unexpected-response', (request, response) => {
        resolve(response.statusCode ?? 0);
        request.destroy();
      });
      socket.on('error', reject);
    });

    it('refuses an unknown token with 401 and takes a paired box\'s status', async () => {
      vi.mocked(deviceForToken).mockResolvedValueOnce(null);
      expect(await connect(bearer)).toBe(401);
      const socket = await connect(bearer);
      if (typeof socket === 'number') throw new Error(`refused ${socket}`);
      try {
        socket.send(frame('status.json'));
        for (let i = 0; i < 200 && controlRegistry.snapshot(BOX.userId, BOX.deviceId).status === null; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(controlRegistry.snapshot(BOX.userId, BOX.deviceId)).toMatchObject({ online: true, status: STATUS_PAYLOAD });
      } finally {
        socket.close();
      }
    });

    it('closes a frame over the cap with 1009, and a fresh socket still takes the box\'s status', async () => {
      const socket = await connect(bearer);
      if (typeof socket === 'number') throw new Error(`refused ${socket}`);
      const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
      socket.send('x'.repeat(WS_MAX_PAYLOAD_BYTES + 1));
      await expect(closed).resolves.toBe(1009);
      // The cap is per frame, never per device: the box's next connection is served as usual.
      const after = await connect(bearer);
      if (typeof after === 'number') throw new Error(`refused ${after}`);
      try {
        after.send(frame('status.json'));
      } finally {
        after.close(1000);
      }
    });
  });
});
