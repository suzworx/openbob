// The Bob box control channel wire contract (v1 and the v1.1 additions): every box message is strict (the
// contract's own JSON examples parse, anything else is refused), and the server's command builder writes each
// command in the contract's key order with a fresh cmd_<20 hex> id.
import { describe, expect, it } from 'vitest';
import {
  CONTROL_COMMAND_NAMES,
  CONTROL_FRAME_MAX_BYTES,
  ControlAckSchema,
  ControlCommandSchema,
  ControlStatusSchema,
  DiagnosticsBundleSchema,
  commandDto,
  parseBoxMessage,
  redactLine,
} from '../../src/devices/control/protocol.ts';
import { DeviceControlCommandRequestSchema, DeviceControlCommandResponseSchema } from '../../src/devices/schemas.ts';

// The contract's examples, verbatim.
const STATUS = {
  v: 1, type: 'status', id: 'st_1', payload: {
    app_version: '0.1.0', version_code: 1,
    bob_in_front: true,
    screen_on: true,
    volume: 4,
    battery: { percent: 100, charging: true },
    permissions: { mic: 'granted', camera: 'denied' },
    wifi: { rssi_dbm: -55, level: 3 },
  },
};
const ACK_OK = { v: 1, type: 'ack', id: 'ak_1', payload: { command_id: 'cmd_0123456789abcdef0123', ok: true, result: { uptime_s: 42 } } };
const ACK_ERROR = {
  v: 1, type: 'ack', id: 'ak_2',
  payload: { command_id: 'cmd_0123456789abcdef0123', ok: false, error: { code: 'unknown_command', message: 'Bob does not know that command' } },
};

type Json = Record<string, unknown>;
const withPayload = (message: Json, patch: Json): Json => ({ ...message, payload: { ...(message.payload as Json), ...patch } });

describe('box -> server: status', () => {
  it("accepts the contract's example", () => {
    expect(ControlStatusSchema.parse(STATUS)).toEqual(STATUS);
  });

  it('accepts null battery and wifi fields (not on Wi-Fi, no battery reading)', () => {
    const offWifi = withPayload(STATUS, { battery: { percent: null, charging: null }, wifi: { rssi_dbm: null, level: null } });
    expect(ControlStatusSchema.safeParse(offWifi).success).toBe(true);
  });

  it.each<[string, Json]>([
    ['an unknown envelope key', { ...STATUS, extra: 1 }],
    ['an unknown payload key', withPayload(STATUS, { extra: 1 })],
    ['another version', { ...STATUS, v: 2 }],
    ['an empty id', { ...STATUS, id: '' }],
    ['a 65-char id', { ...STATUS, id: 'a'.repeat(65) }],
    ['an id with a dot', { ...STATUS, id: 'st.1' }],
    ['an empty app_version', withPayload(STATUS, { app_version: '' })],
    ['a 33-char app_version', withPayload(STATUS, { app_version: '1'.repeat(33) })],
    ['a negative version_code', withPayload(STATUS, { version_code: -1 })],
    ['a fractional version_code', withPayload(STATUS, { version_code: 1.5 })],
    ['volume 11', withPayload(STATUS, { volume: 11 })],
    ['volume -1', withPayload(STATUS, { volume: -1 })],
    ['battery 101 %', withPayload(STATUS, { battery: { percent: 101, charging: true } })],
    ['a battery without charging', withPayload(STATUS, { battery: { percent: 50 } })],
    ['a permission that is neither granted nor denied', withPayload(STATUS, { permissions: { mic: 'granted', camera: 'maybe' } })],
    ['a missing permission', withPayload(STATUS, { permissions: { mic: 'granted' } })],
    ['rssi above 0', withPayload(STATUS, { wifi: { rssi_dbm: 1, level: 3 } })],
    ['rssi below -127', withPayload(STATUS, { wifi: { rssi_dbm: -128, level: 3 } })],
    ['wifi level 5', withPayload(STATUS, { wifi: { rssi_dbm: -55, level: 5 } })],
    ['a missing screen_on', { ...STATUS, payload: { ...(STATUS.payload as Json), screen_on: undefined } }],
  ])('refuses %s', (_label, message) => {
    expect(ControlStatusSchema.safeParse(message).success).toBe(false);
  });
});

describe('box -> server: ack', () => {
  it("accepts the contract's ok and error examples", () => {
    expect(ControlAckSchema.parse(ACK_OK)).toEqual(ACK_OK);
    expect(ControlAckSchema.parse(ACK_ERROR)).toEqual(ACK_ERROR);
  });

  it.each(['unknown_command', 'invalid_args', 'busy', 'unsupported', 'failed'])('accepts the box error code %s', (code) => {
    expect(ControlAckSchema.safeParse(withPayload(ACK_ERROR, { error: { code, message: 'no' } })).success).toBe(true);
  });

  it.each<[string, Json]>([
    ['each command result shape', { result: { volume: 4 } }],
    ['screen', { result: { screen_on: false } }],
    ['an empty result', { result: {} }],
    ['logs_start', { result: { streaming: true } }],
    ['logs_stop', { result: { streaming: false } }],
    ['check_update', { result: { state: 'checking' } }],
  ])('accepts %s', (_label, patch) => {
    expect(ControlAckSchema.safeParse(withPayload(ACK_OK, patch)).success).toBe(true);
  });

  it.each<[string, Json]>([
    ['a malformed command id', withPayload(ACK_OK, { command_id: 'cmd_123' })],
    ['an uppercase command id', withPayload(ACK_OK, { command_id: 'cmd_0123456789ABCDEF0123' })],
    ['ok with an error', withPayload(ACK_OK, { error: { code: 'failed', message: 'x' } })],
    ['an error without a message', withPayload(ACK_ERROR, { error: { code: 'failed' } })],
    ['an error code the contract does not list', withPayload(ACK_ERROR, { error: { code: 'offline', message: 'x' } })],
    ['a 121-char message', withPayload(ACK_ERROR, { error: { code: 'failed', message: 'm'.repeat(121) } })],
    ['a result no command returns', withPayload(ACK_OK, { result: { uptime_s: 1, extra: true } })],
    ['an unknown payload key', withPayload(ACK_OK, { extra: 1 })],
    ['ok as a string', withPayload(ACK_OK, { ok: 'true' })],
    ['streaming as a string', withPayload(ACK_OK, { result: { streaming: 'yes' } })],
    ['an update state the contract does not list', withPayload(ACK_OK, { result: { state: 'sleeping' } })],
  ])('refuses %s', (_label, message) => {
    expect(ControlAckSchema.safeParse(message).success).toBe(false);
  });
});

// The v1.1 box messages, verbatim from the contract.
const LOG = { v: 1, type: 'log', id: 'lg_1', payload: { seq: 0, lines: ['11-26 22:31:43.316 I BobBox: control connected'], done: false } };
const LOG_DONE = { v: 1, type: 'log', id: 'lg_9', payload: { seq: 8, lines: [], done: true, reason: 'time' } };
const CRASH = { at: '2026-11-26T22:31:43.000Z', process: 'ui', exception: 'IllegalStateException', frame: 'org.openbob.box.BoxController.dispatch:240' };
const CRASHES = { v: 1, type: 'crashes', id: 'cr_1', payload: { items: [CRASH] } };
const UPDATE = {
  v: 1, type: 'update', id: 'up_1',
  payload: { state: 'ready', current_version_code: 3, target_version_code: 4, target_version_name: '0.2.0', progress: 100, error: null },
};
const box = (message: Json): ReturnType<typeof parseBoxMessage> => parseBoxMessage(Buffer.from(JSON.stringify(message), 'utf8'), false);

describe('box -> server: log', () => {
  it("accepts the contract's streaming and done examples", () => {
    expect(box(LOG)).toEqual({ ok: true, message: LOG });
    expect(box(LOG_DONE)).toEqual({ ok: true, message: LOG_DONE });
  });

  it.each(['stopped', 'time', 'bytes', 'error'])('accepts the done reason %s', (reason) => {
    expect(box(withPayload(LOG_DONE, { reason })).ok).toBe(true);
  });

  it('accepts a line of exactly 512 chars', () => {
    expect(box(withPayload(LOG, { lines: ['x'.repeat(512)] })).ok).toBe(true);
  });

  it.each<[string, Json]>([
    ['a 513-char line', withPayload(LOG, { lines: ['x'.repeat(513)] })],
    ['a negative seq', withPayload(LOG, { seq: -1 })],
    ['a fractional seq', withPayload(LOG, { seq: 0.5 })],
    ['a reason while streaming', withPayload(LOG, { reason: 'time' })],
    ['done without a reason', { ...LOG_DONE, payload: { seq: 8, lines: [], done: true } }],
    ['a reason the contract does not list', withPayload(LOG_DONE, { reason: 'bored' })],
    ['a line that is not a string', withPayload(LOG, { lines: [42] })],
    ['an unknown payload key', withPayload(LOG, { level: 'I' })],
  ])('refuses %s', (_label, message) => {
    expect(box(message)).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('box -> server: crashes', () => {
  it("accepts the contract's example, an empty list, a control-process crash and a crash with no Bob frame", () => {
    expect(box(CRASHES)).toEqual({ ok: true, message: CRASHES });
    expect(box(withPayload(CRASHES, { items: [] })).ok).toBe(true);
    expect(box(withPayload(CRASHES, { items: [{ ...CRASH, process: 'control', frame: '' }] })).ok).toBe(true);
  });

  it.each<[string, Json]>([
    ['eleven crashes', withPayload(CRASHES, { items: Array.from({ length: 11 }, () => CRASH) })],
    ['a process that is neither ui nor control', withPayload(CRASHES, { items: [{ ...CRASH, process: 'native' }] })],
    ['an 81-char exception', withPayload(CRASHES, { items: [{ ...CRASH, exception: 'E'.repeat(81) }] })],
    ['a 161-char frame', withPayload(CRASHES, { items: [{ ...CRASH, frame: 'f'.repeat(161) }] })],
    ['a time that is not ISO', withPayload(CRASHES, { items: [{ ...CRASH, at: 'yesterday' }] })],
    ['the exception message', withPayload(CRASHES, { items: [{ ...CRASH, message: 'boom' }] })],
  ])('refuses %s', (_label, message) => {
    expect(box(message)).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('box -> server: update', () => {
  it("accepts the contract's example", () => {
    expect(box(UPDATE)).toEqual({ ok: true, message: UPDATE });
  });

  it.each(['idle', 'checking', 'downloading', 'ready', 'installing', 'installed', 'failed', 'unavailable'])('accepts the state %s', (state) => {
    expect(box(withPayload(UPDATE, { state })).ok).toBe(true);
  });

  it('accepts a check that could not run: unavailable, no target and no error', () => {
    const unavailable = withPayload(UPDATE, {
      state: 'unavailable', target_version_code: null, target_version_name: null, progress: null, error: null,
    });
    expect(box(unavailable)).toEqual({ ok: true, message: unavailable });
  });

  it.each(['check_failed', 'download_failed', 'hash_mismatch', 'signature_mismatch', 'no_space', 'install_failed', 'install_cancelled'])(
    'accepts a failure with the code %s', (code) => {
      expect(box(withPayload(UPDATE, { state: 'failed', progress: null, error: { code, message: 'Bob will try again later' } })).ok).toBe(true);
    },
  );

  it('accepts an idle box with no target', () => {
    const idle = withPayload(UPDATE, { state: 'idle', target_version_code: null, target_version_name: null, progress: null });
    expect(box(idle).ok).toBe(true);
  });

  // Row 27.1: the post-install health. Additive: an older box sends no key, and both shapes are accepted.
  it.each([null, { state: 'checking', reason: null }, { state: 'ok', reason: null }, { state: 'failed', reason: 'crash' },
    { state: 'failed', reason: 'welcome_timeout' }])('accepts the health %j', (health) => {
    const withHealth = withPayload(UPDATE, { health });
    expect(box(withHealth)).toEqual({ ok: true, message: withHealth });
  });

  it.each<[string, Json]>([
    ['a health state the contract does not list', withPayload(UPDATE, { health: { state: 'paused', reason: null } })],
    ['a health reason the contract does not list', withPayload(UPDATE, { health: { state: 'failed', reason: 'bored' } })],
    ['a missing health state', withPayload(UPDATE, { health: { reason: 'crash' } })],
    ['a missing health reason', withPayload(UPDATE, { health: { state: 'ok' } })],
    ['a free-text health reason', withPayload(UPDATE, { health: { state: 'failed', reason: 'IllegalStateException: boom' } })],
    ['an unknown health key', withPayload(UPDATE, { health: { state: 'ok', reason: null, detail: 'x' } })],
  ])('refuses %s', (_label, message) => {
    expect(box(message)).toEqual({ ok: false, reason: 'invalid' });
  });

  it.each<[string, Json]>([
    ['a state the contract does not list', withPayload(UPDATE, { state: 'paused' })],
    ['progress 101', withPayload(UPDATE, { progress: 101 })],
    ['a fractional progress', withPayload(UPDATE, { progress: 50.5 })],
    ['a negative version code', withPayload(UPDATE, { current_version_code: -1 })],
    ['an error code the contract does not list', withPayload(UPDATE, { error: { code: 'oops', message: 'x' } })],
    ['a 121-char error message', withPayload(UPDATE, { error: { code: 'no_space', message: 'm'.repeat(121) } })],
    ['a missing error', { ...UPDATE, payload: { ...(UPDATE.payload as Json), error: undefined } }],
    ['the download url', withPayload(UPDATE, { url: 'https://example.com/bob.apk' })],
  ])('refuses %s', (_label, message) => {
    expect(box(message)).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('diagnostics bundle', () => {
  const BUNDLE = {
    created_at: '2026-11-26T22:31:43.000Z', app_version: '0.1.0', version_code: 1,
    status: STATUS.payload, crashes: [CRASH], logs: ['11-26 22:31:43.316 I BobBox: control connected'],
  };

  it('accepts a bundle in the contract shape, with no crashes and no logs too', () => {
    expect(DiagnosticsBundleSchema.parse(BUNDLE)).toEqual(BUNDLE);
    expect(DiagnosticsBundleSchema.safeParse({ ...BUNDLE, crashes: [], logs: [] }).success).toBe(true);
    expect(DiagnosticsBundleSchema.safeParse({ ...BUNDLE, logs: Array.from({ length: 4000 }, () => 'l') }).success).toBe(true);
  });

  it.each<[string, Json]>([
    ['4001 log lines', { ...BUNDLE, logs: Array.from({ length: 4001 }, () => 'l') }],
    ['a 513-char log line', { ...BUNDLE, logs: ['x'.repeat(513)] }],
    ['a status off the contract', { ...BUNDLE, status: { ...STATUS.payload, volume: 11 } }],
    ['a crash off the contract', { ...BUNDLE, crashes: [{ ...CRASH, process: 'native' }] }],
    ['a missing created_at', { ...BUNDLE, created_at: undefined }],
    ['a created_at that is not ISO', { ...BUNDLE, created_at: 'now' }],
    ['an unknown key', { ...BUNDLE, logcat: [] }],
  ])('refuses %s', (_label, bundle) => {
    expect(DiagnosticsBundleSchema.safeParse(bundle).success).toBe(false);
  });
});

describe('redactLine', () => {
  it.each<[string, string, string]>([
    ['a device token', 'token bobd_AbC123-_xyz sent', 'token [redacted] sent'],
    ['a bearer credential', 'Authorization: Bearer abc.def-ghi', 'Authorization: [redacted]'],
    ['a lowercase bearer', 'header bearer xyz', 'header [redacted]'],
    ['an https URL', 'GET https://api.example.com/v2/x?y=1 ok', 'GET [redacted] ok'],
    ['an http URL', 'see http://example.com', 'see [redacted]'],
    ['a ws URL', 'dial ws://192.0.2.2:7444/v2/device/control now', 'dial [redacted] now'],
    ['a wss URL', 'dial wss://api.example.com/v2/device/control', 'dial [redacted]'],
    ['an e-mail address', 'mail owner.name+bob@example.co.uk now', 'mail [redacted] now'],
    ['several at once', 'a@example.com bobd_x https://example.com', '[redacted] [redacted] [redacted]'],
  ])('redacts %s', (_label, line, redacted) => {
    expect(redactLine(line)).toBe(redacted);
  });

  it('leaves an ordinary line alone and cuts a line to 512 chars', () => {
    expect(redactLine('11-26 22:31:43.316 I BobBox: control connected')).toBe('11-26 22:31:43.316 I BobBox: control connected');
    expect(redactLine('x'.repeat(600))).toBe('x'.repeat(512));
  });

  it('stays fast on a hostile line', () => {
    const started = performance.now();
    for (let i = 0; i < 4000; i += 1) redactLine(`${'a.'.repeat(250)}@`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('server -> box: command', () => {
  const ID = 'cmd_0123456789abcdef0123';

  it.each<[string, Json, string]>([
    ['ping', {}, '{}'],
    ['bring_to_front', {}, '{}'],
    ['restart_bob', {}, '{}'],
    ['take_selfie', { selfie_id: 'selfie_0123456789abcdef0123' }, '{"selfie_id":"selfie_0123456789abcdef0123"}'],
    ['set_volume', { volume: 4 }, '{"volume":4}'],
    ['screen', { on: false }, '{"on":false}'],
    ['logs_start', { max_bytes: 2048, max_seconds: 10 }, '{"max_seconds":10,"max_bytes":2048}'],
    ['logs_start', {}, '{"max_seconds":300,"max_bytes":262144}'],
    ['logs_stop', {}, '{}'],
    ['collect_diagnostics', {}, '{}'],
    ['check_update', {}, '{}'],
    ['mirror_start', { fps: 2 }, '{"fps":2}'],
    ['mirror_stop', {}, '{}'],
  ])('builds %s %j in contract key order', (name, args, argsJson) => {
    const dto = commandDto(name as never, args as never, ID);
    expect(JSON.stringify(dto)).toBe(`{"v":1,"type":"command","id":"${ID}","payload":{"name":"${name}","args":${argsJson}}}`);
    expect(ControlCommandSchema.parse(dto)).toEqual(dto);
  });

  it('lists exactly the fourteen contract commands', () => {
    expect([...CONTROL_COMMAND_NAMES].sort()).toEqual([
      'bring_to_front', 'check_update', 'collect_diagnostics', 'go', 'logs_start', 'logs_stop', 'mirror_start', 'mirror_stop', 'ping',
      'remote', 'restart_bob', 'screen', 'set_volume', 'take_selfie',
    ]);
  });

  it('mints a fresh cmd_<20 lowercase hex> id per command', () => {
    const first = commandDto('ping', {});
    const second = commandDto('ping', {});
    expect(first.id).toMatch(/^cmd_[0-9a-f]{20}$/);
    expect(second.id).not.toBe(first.id);
  });

  it.each<[string, Json]>([
    ['set_volume', { volume: 11 }],
    ['set_volume', { volume: 2.5 }],
    ['screen', { on: 'off' }],
    ['take_selfie', { selfie_id: 'selfie_1' }],
    ['ping', { extra: 1 }],
    ['logs_start', { max_seconds: 0 }],
    ['logs_start', { max_seconds: 601 }],
    ['logs_start', { max_seconds: 1.5 }],
    ['logs_start', { max_bytes: 1023 }],
    ['logs_start', { max_bytes: 1_048_577 }],
    ['logs_start', { lines: 10 }],
    ['logs_stop', { now: true }],
    ['check_update', { force: true }],
    ['mirror_start', { fps: 0 }],
    ['mirror_start', { fps: 6 }],
    ['mirror_start', { fps: 1.5 }],
    ['mirror_start', {}],
    ['mirror_start', { fps: 2, quality: 90 }],
    ['mirror_stop', { fps: 2 }],
  ])('refuses to build %s with %j', (name, args) => {
    expect(() => commandDto(name as never, args as never)).toThrow();
  });
});

describe('parseBoxMessage', () => {
  const frame = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8');

  it('parses a status and an ack text frame', () => {
    expect(parseBoxMessage(frame(STATUS), false)).toEqual({ ok: true, message: STATUS });
    expect(parseBoxMessage(frame(ACK_ERROR), false)).toEqual({ ok: true, message: ACK_ERROR });
  });

  it('drops binary, oversized, non-JSON and off-contract frames, each with its reason', () => {
    expect(parseBoxMessage(frame(STATUS), true)).toEqual({ ok: false, reason: 'binary' });
    const padded = withPayload(STATUS, { app_version: '0.1.0' });
    const big = Buffer.from(JSON.stringify(padded).padEnd(CONTROL_FRAME_MAX_BYTES + 1, ' '), 'utf8');
    expect(parseBoxMessage(big, false)).toEqual({ ok: false, reason: 'too_large' });
    expect(parseBoxMessage(Buffer.from('{not json', 'utf8'), false)).toEqual({ ok: false, reason: 'not_json' });
    expect(parseBoxMessage(frame({ ...STATUS, type: 'hello' }), false)).toEqual({ ok: false, reason: 'invalid' });
    expect(parseBoxMessage(frame(commandDto('ping', {})), false)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('accepts a frame of exactly the 4096-byte limit', () => {
    const exact = Buffer.from(JSON.stringify(STATUS).padEnd(CONTROL_FRAME_MAX_BYTES, ' '), 'utf8');
    expect(exact.length).toBe(CONTROL_FRAME_MAX_BYTES);
    expect(parseBoxMessage(exact, false).ok).toBe(true);
  });
});

describe('companion API bodies', () => {
  it('takes each command by name with its args; take_selfie takes none (the server mints the selfie id)', () => {
    for (const body of [
      { name: 'ping', args: {} }, { name: 'bring_to_front', args: {} }, { name: 'restart_bob', args: {} },
      { name: 'take_selfie', args: {} }, { name: 'set_volume', args: { volume: 0 } }, { name: 'screen', args: { on: true } },
    ]) expect(DeviceControlCommandRequestSchema.parse(body)).toEqual(body);
  });

  it('takes the v1.1 commands, filling in the default log caps', () => {
    for (const body of [{ name: 'logs_stop', args: {} }, { name: 'collect_diagnostics', args: {} }, { name: 'check_update', args: {} }]) {
      expect(DeviceControlCommandRequestSchema.parse(body)).toEqual(body);
    }
    expect(DeviceControlCommandRequestSchema.parse({ name: 'logs_start', args: {} }))
      .toEqual({ name: 'logs_start', args: { max_seconds: 300, max_bytes: 262_144 } });
    expect(DeviceControlCommandRequestSchema.parse({ name: 'logs_start', args: { max_seconds: 600, max_bytes: 1024 } }))
      .toEqual({ name: 'logs_start', args: { max_seconds: 600, max_bytes: 1024 } });
  });

  it('takes the mirror commands, with fps 1..5 and no args for the stop', () => {
    expect(DeviceControlCommandRequestSchema.parse({ name: 'mirror_start', args: { fps: 1 } }))
      .toEqual({ name: 'mirror_start', args: { fps: 1 } });
    expect(DeviceControlCommandRequestSchema.parse({ name: 'mirror_start', args: { fps: 5 } }))
      .toEqual({ name: 'mirror_start', args: { fps: 5 } });
    expect(DeviceControlCommandRequestSchema.parse({ name: 'mirror_stop', args: {} }))
      .toEqual({ name: 'mirror_stop', args: {} });
  });

  it.each<[string, Json]>([
    ['a client-chosen selfie id', { name: 'take_selfie', args: { selfie_id: 'selfie_0123456789abcdef0123' } }],
    ['missing args', { name: 'ping' }],
    ['an unknown top-level key', { name: 'ping', args: {}, device_id: 'x' }],
    ['volume 11', { name: 'set_volume', args: { volume: 11 } }],
    ['a 601 s log stream', { name: 'logs_start', args: { max_seconds: 601 } }],
    ['args for check_update', { name: 'check_update', args: { channel: 'beta' } }],
    ['a mirror start with no fps', { name: 'mirror_start', args: {} }],
    ['a mirror start at 0 fps', { name: 'mirror_start', args: { fps: 0 } }],
    ['a mirror start at 6 fps', { name: 'mirror_start', args: { fps: 6 } }],
    ['a fractional fps', { name: 'mirror_start', args: { fps: 2.5 } }],
    ['a mirror start with an unknown key', { name: 'mirror_start', args: { fps: 2, quality: 90 } }],
    ['a mirror stop with args', { name: 'mirror_stop', args: { fps: 2 } }],
  ])('refuses %s', (_label, body) => {
    expect(DeviceControlCommandRequestSchema.safeParse(body).success).toBe(false);
  });

  it('answers ok with result and ms, or an error with a server or box code', () => {
    expect(DeviceControlCommandResponseSchema.safeParse({ ok: true, result: { uptime_s: 42 }, ms: 123 }).success).toBe(true);
    expect(DeviceControlCommandResponseSchema.safeParse({ ok: true, result: { streaming: true }, ms: 9 }).success).toBe(true);
    expect(DeviceControlCommandResponseSchema.safeParse({ ok: true, result: { state: 'downloading' }, ms: 9 }).success).toBe(true);
    for (const code of ['offline', 'timeout', 'no_private_chat', 'unknown_command', 'invalid_args', 'busy', 'unsupported', 'failed']) {
      expect(DeviceControlCommandResponseSchema.safeParse({ ok: false, error: { code, message: 'Bob is away' } }).success).toBe(true);
    }
    expect(DeviceControlCommandResponseSchema.safeParse({ ok: false, error: { code: 'nope', message: 'x' } }).success).toBe(false);
  });
});
