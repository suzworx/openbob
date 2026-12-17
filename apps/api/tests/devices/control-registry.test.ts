// The control registry: one control socket per Bob box. A command resolves with its matching ack,
// "timeout" after 10 s, or "offline" with no socket; a reconnect replaces the old socket (4001); a socket
// silent for 75 s is terminated; every inbound frame is parsed strictly and a bad one is dropped and
// journaled, never thrown; a revoke closes the socket by device id and forgets everything the box reported. v1.1:
// the latest crashes and update report, a ring of the last 2000 redacted log lines of the last 24 h with a
// server-side seq, the streaming flag, and the latest diagnostics bundle for 24 h.
// Fake sockets and fake timers, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACK_TIMEOUT_MS,
  DIAGNOSTICS_TTL_MS,
  LOG_RING_LINES,
  REMOTE_QUIET_MS,
  REMOTE_STOP_HOLD_MS,
  SILENCE_TIMEOUT_MS,
  createControlRegistry,
  type ControlLink,
  type ControlRegistry,
} from '../../src/devices/control/registry.ts';
import { ControlCommandSchema, type ControlCommandDto } from '../../src/devices/control/protocol.ts';
import { latestMirrorFrame, putMirrorFrame, resetMirrorFrames } from '../../src/devices/mirror-store.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const BOX = { userId: 'user-1', deviceId: 'dev-1' };
const STATUS = {
  v: 1, type: 'status', id: 'st_1', payload: {
    app_version: '0.1.0', version_code: 1, bob_in_front: true, screen_on: true, volume: 4,
    battery: { percent: 100, charging: true }, permissions: { mic: 'granted', camera: 'denied' }, wifi: { rssi_dbm: -55, level: 3 },
  },
};

interface FakeSocket {
  readyState: number;
  sent: string[];
  send: (text: string) => void;
  close: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
}

function fakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    readyState: 1,
    sent: [],
    send: (text: string) => { socket.sent.push(text); },
    close: vi.fn(() => { socket.readyState = 2; }),
    terminate: vi.fn(() => { socket.readyState = 3; }),
  };
  return socket;
}

const frame = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8');
/** Every command written, the remote-session notices included. */
const allCommands = (socket: FakeSocket): ControlCommandDto[] => socket.sent.map((text) => ControlCommandSchema.parse(JSON.parse(text)));
/** The owner's commands: without the remote-session notices the registry adds (see "remote session"). */
const commands = (socket: FakeSocket): ControlCommandDto[] => allCommands(socket).filter((command) => command.payload.name !== 'remote');
const ack = (commandId: string, payload: Record<string, unknown>): Buffer =>
  frame({ v: 1, type: 'ack', id: 'ak_1', payload: { command_id: commandId, ...payload } });

let registry: ControlRegistry;
let journal: Array<Record<string, unknown>>;
const events = (name: string): Array<Record<string, unknown>> => journal.filter((line) => line.event === name);

beforeEach(() => {
  vi.useFakeTimers();
  registry = createControlRegistry();
  journal = [];
  resetMirrorFrames();
  setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
});
afterEach(() => {
  setJournalSink(null);
  vi.useRealTimers();
});

describe('send and ack', () => {
  it('sends a strict command and resolves with the ack that names its id', async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    const reply = registry.send(BOX.userId, BOX.deviceId, 'set_volume', { volume: 4 });
    const [command] = commands(socket);
    expect(command?.payload).toEqual({ name: 'set_volume', args: { volume: 4 } });
    link.receive(ack('cmd_ffffffffffffffffffff', { ok: true, result: { volume: 1 } }), false);
    link.receive(ack(command?.id ?? '', { ok: true, result: { volume: 4 } }), false);
    await expect(reply).resolves.toEqual({ ok: true, result: { volume: 4 } });
    expect(events('v2.control_dropped')).toEqual([expect.objectContaining({ device_id: BOX.deviceId, reason: 'unmatched_ack' })]);
  });

  it("passes the box's own error through", async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    const reply = registry.send(BOX.userId, BOX.deviceId, 'restart_bob', {});
    const error = { code: 'busy', message: 'Bob is in the middle of something' };
    link.receive(ack(commands(socket)[0]?.id ?? '', { ok: false, error }), false);
    await expect(reply).resolves.toEqual({ ok: false, error });
  });

  it("answers failed when an ok ack's result is not that command's result", async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    const reply = registry.send(BOX.userId, BOX.deviceId, 'ping', {});
    link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: { volume: 4 } }), false);
    await expect(reply).resolves.toMatchObject({ ok: false, error: { code: 'failed' } });
  });

  it('answers timeout 10 s after the command with no ack, and drops the late ack', async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    let settled: unknown = 'pending';
    void registry.send(BOX.userId, BOX.deviceId, 'ping', {}).then((value) => { settled = value; });
    await vi.advanceTimersByTimeAsync(ACK_TIMEOUT_MS - 1);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toMatchObject({ ok: false, error: { code: 'timeout' } });
    link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: { uptime_s: 3 } }), false);
    expect(events('v2.control_dropped')).toEqual([expect.objectContaining({ reason: 'unmatched_ack' })]);
  });

  it('answers offline with no socket, for another account, and for a socket that is not open', async () => {
    await expect(registry.send(BOX.userId, BOX.deviceId, 'ping', {})).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
    const socket = fakeSocket();
    registry.connect(BOX, socket as never);
    await expect(registry.send('user-2', BOX.deviceId, 'ping', {})).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
    socket.readyState = 2;
    await expect(registry.send(BOX.userId, BOX.deviceId, 'ping', {})).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
    expect(socket.sent).toEqual([]);
  });

  it('answers offline at once for a command still waiting when its socket closes', async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    const reply = registry.send(BOX.userId, BOX.deviceId, 'bring_to_front', {});
    link.closed();
    await expect(reply).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
    // Only the box's remote session quiet timer outlives the socket (row 15.4); it ends with nothing written.
    const written = socket.sent.length;
    vi.advanceTimersByTime(REMOTE_QUIET_MS);
    expect(socket.sent).toHaveLength(written);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('one socket per device', () => {
  it('a reconnect closes the old socket 4001 "replaced" and takes over its commands', async () => {
    const first = fakeSocket();
    const oldLink = registry.connect(BOX, first as never);
    const waiting = registry.send(BOX.userId, BOX.deviceId, 'ping', {});
    const second = fakeSocket();
    const link = registry.connect(BOX, second as never);
    expect(first.close).toHaveBeenCalledWith(4001, 'replaced');
    await expect(waiting).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });

    // The old socket's last words never overwrite the new one's state, and its close keeps the new socket online.
    link.receive(frame(STATUS), false);
    oldLink.receive(frame({ ...STATUS, payload: { ...STATUS.payload, volume: 9 } }), false);
    oldLink.closed();
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toMatchObject({ online: true, status: { volume: 4 } });

    const reply = registry.send(BOX.userId, BOX.deviceId, 'ping', {});
    expect(first.sent).toHaveLength(1);
    link.receive(ack(commands(second)[0]?.id ?? '', { ok: true, result: { uptime_s: 1 } }), false);
    await expect(reply).resolves.toEqual({ ok: true, result: { uptime_s: 1 } });
  });
});

describe('close by device (revoke)', () => {
  it("closes the box's socket with the code given, answers its waiting commands offline and shows it offline at once", async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    link.receive(log(0, ['a']), false);
    const waiting = registry.send(BOX.userId, BOX.deviceId, 'ping', {});
    // A real socket stays OPEN until its closing handshake ends: offline must not wait for it.
    socket.close.mockImplementation(() => undefined);
    registry.closeDevice(BOX.deviceId, 4003, 'revoked');
    expect(socket.close).toHaveBeenCalledWith(4003, 'revoked');
    await expect(waiting).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toMatchObject({ online: false, logs: { streaming: false } });
    await expect(registry.send(BOX.userId, BOX.deviceId, 'ping', {})).resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
    expect(vi.getTimerCount()).toBe(0);
    // The socket's own close event afterwards changes nothing, and a box with no socket is a no-op.
    link.closed();
    expect(() => registry.closeDevice(BOX.deviceId, 4003, 'revoked')).not.toThrow();
    expect(() => registry.closeDevice('dev-unknown', 4003, 'revoked')).not.toThrow();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  /** The box reports everything the registry keeps: status, crashes, update, a log line and a diagnostics bundle. */
  const report = (link: ControlLink): void => {
    link.receive(frame(STATUS), false);
    link.receive(crashes([CRASH]), false);
    link.receive(update(UPDATE), false);
    link.receive(log(0, ['a']), false);
    registry.putDiagnostics(BOX, '{}');
  };
  const expectKept = (): void => {
    expect(registry.snapshot(BOX.userId, BOX.deviceId))
      .toMatchObject({ online: false, status: STATUS.payload, crashes: [CRASH], update: UPDATE, diagnostics: { bytes: 2 } });
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).lines).toEqual([{ seq: 1, text: 'a' }]);
  };
  const expectForgotten = (): void => {
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toEqual(EMPTY);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toEqual({ lines: [], streaming: false, reason: null, next: 0 });
    expect(registry.diagnostics(BOX.userId, BOX.deviceId)).toBeNull();
  };

  it('a revoke (4003) forgets everything the box reported, and keeps nothing its closing socket still delivers', () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    report(link);
    registry.closeDevice(BOX.deviceId, 4003, 'revoked');
    link.receive(frame(STATUS), false);
    link.closed();
    expectForgotten();
  });

  it("a revoke forgets a box that was already offline: the box's own close kept its report", () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    report(link);
    link.closed();
    expectKept();
    registry.closeDevice(BOX.deviceId, 4003, 'revoked');
    expectForgotten();
  });

  it('a close that is not a revoke keeps the report', () => {
    const socket = fakeSocket();
    report(registry.connect(BOX, socket as never));
    registry.closeDevice(BOX.deviceId, 1001, 'going_away');
    expect(socket.close).toHaveBeenCalledWith(1001, 'going_away');
    expectKept();
  });
});

describe('silence', () => {
  it('terminates a socket that sent nothing for 75 s; any frame, ping or pong resets the clock', async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS - 1_000);
    link.touch();
    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS - 1_000);
    link.receive(frame(STATUS), false);
    await vi.advanceTimersByTimeAsync(SILENCE_TIMEOUT_MS - 1);
    expect(socket.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.terminate).toHaveBeenCalledOnce();
  });

  it('stops the silence clock when the socket closes', async () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    link.closed();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('strict inbound frames', () => {
  it('drops and journals a binary, oversized, non-JSON or off-contract frame without throwing', () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    expect(() => {
      link.receive(frame(STATUS), true);
      link.receive(Buffer.alloc(5_000, 0x20), false);
      link.receive(Buffer.from('{oops', 'utf8'), false);
      link.receive(frame({ ...STATUS, payload: { ...STATUS.payload, volume: 11 } }), false);
    }).not.toThrow();
    expect(events('v2.control_dropped').map((line) => line.reason)).toEqual(['binary', 'too_large', 'not_json', 'invalid']);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).status).toBeNull();
    expect(socket.close).not.toHaveBeenCalled();
    expect(JSON.stringify(journal)).not.toContain('oops');
  });

  it('closes a socket 1008 on its fifth bad frame', () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    for (let i = 0; i < 4; i += 1) link.receive(Buffer.from('garbage', 'utf8'), false);
    expect(socket.close).not.toHaveBeenCalled();
    link.receive(Buffer.from('garbage', 'utf8'), false);
    expect(socket.close).toHaveBeenCalledWith(1008, 'bad_frames');
  });
});

const EMPTY = {
  online: false, last_seen: null, status: null, crashes: [], update: null, diagnostics: null, logs: { streaming: false },
  remote: { active: false, stopped_at_box: null }, mirror: { active: false, fps: null },
};

describe('snapshot', () => {
  it('is empty for a device never seen, and for another account', () => {
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toEqual(EMPTY);
    registry.connect(BOX, fakeSocket() as never);
    expect(registry.snapshot('user-2', BOX.deviceId)).toEqual(EMPTY);
  });

  it('keeps the latest status and when anything was last received, also after the socket closes', async () => {
    vi.setSystemTime(new Date('2026-11-26T22:31:00.000Z'));
    const link = registry.connect(BOX, fakeSocket() as never);
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toEqual({ ...EMPTY, online: true, last_seen: '2026-11-26T22:31:00.000Z' });
    await vi.advanceTimersByTimeAsync(20_000);
    link.receive(frame(STATUS), false);
    await vi.advanceTimersByTimeAsync(23_000);
    link.touch();
    link.closed();
    expect(registry.snapshot(BOX.userId, BOX.deviceId))
      .toEqual({ ...EMPTY, online: false, last_seen: '2026-11-26T22:31:43.000Z', status: STATUS.payload });
  });
});

const CRASH = { at: '2026-11-26T22:31:43.000Z', process: 'ui', exception: 'IllegalStateException', frame: 'fun.openbob.box.BoxController.dispatch:240' };
const UPDATE = { state: 'ready', current_version_code: 3, target_version_code: 4, target_version_name: '0.2.0', progress: 100, error: null };
const crashes = (items: unknown[]): Buffer => frame({ v: 1, type: 'crashes', id: 'cr_1', payload: { items } });
const update = (payload: Record<string, unknown>): Buffer => frame({ v: 1, type: 'update', id: 'up_1', payload });
const log = (seq: number, lines: string[], done?: string): Buffer =>
  frame({ v: 1, type: 'log', id: `lg_${seq}`, payload: done === undefined ? { seq, lines, done: false } : { seq, lines, done: true, reason: done } });

describe('crashes and update reports', () => {
  it('keeps the latest of each, replacing the one before, also after the socket closes', () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(crashes([CRASH]), false);
    link.receive(update({ ...UPDATE, state: 'downloading', progress: 40 }), false);
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toMatchObject({ crashes: [CRASH], update: { state: 'downloading', progress: 40 } });
    const newer = { ...CRASH, at: '2026-11-26T23:00:00.000Z', process: 'control' };
    link.receive(crashes([newer, CRASH]), false);
    link.receive(update(UPDATE), false);
    link.closed();
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toMatchObject({ online: false, crashes: [newer, CRASH], update: UPDATE });
    expect(registry.snapshot('user-2', BOX.deviceId)).toEqual(EMPTY);
  });
});

describe('log ring', () => {
  it('numbers every line with a server seq that keeps rising across streams and reconnects', () => {
    let link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['one', 'two']), false);
    link.receive(log(1, ['three'], 'stopped'), false);
    link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['four']), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toEqual({
      lines: [{ seq: 1, text: 'one' }, { seq: 2, text: 'two' }, { seq: 3, text: 'three' }, { seq: 4, text: 'four' }],
      streaming: true,
      reason: null,
      next: 4,
    });
    expect(registry.logs(BOX.userId, BOX.deviceId, 2))
      .toEqual({ lines: [{ seq: 3, text: 'three' }, { seq: 4, text: 'four' }], streaming: true, reason: null, next: 4 });
  });

  it('answers no lines and the newest seq as next when nothing is newer, also for an after past it (a server restart)', () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toEqual({ lines: [], streaming: false, reason: null, next: 0 });
    link.receive(log(0, ['a', 'b', 'c']), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 3)).toEqual({ lines: [], streaming: true, reason: null, next: 3 });
    expect(registry.logs(BOX.userId, BOX.deviceId, 900)).toEqual({ lines: [], streaming: true, reason: null, next: 3 });
  });

  it('keeps only the last 2000 lines', () => {
    expect(LOG_RING_LINES).toBe(2000);
    const link = registry.connect(BOX, fakeSocket() as never);
    for (let batch = 0; batch < 21; batch += 1) {
      link.receive(log(batch, Array.from({ length: 100 }, (_, i) => `line ${batch * 100 + i + 1}`)), false);
    }
    const { lines, next } = registry.logs(BOX.userId, BOX.deviceId, 0);
    expect(lines).toHaveLength(2000);
    expect(lines[0]).toEqual({ seq: 101, text: 'line 101' });
    expect(lines.at(-1)).toEqual({ seq: 2100, text: 'line 2100' });
    expect(next).toBe(2100);
  });

  it('redacts tokens, bearer credentials, URLs and e-mail addresses again before storing, and never journals a line', () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['auth olxd_AbC123 ok', 'Bearer xyz', 'to wss://api.example.com/v2/device/control', 'hi owner@example.com']), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).lines.map((line) => line.text))
      .toEqual(['auth [redacted] ok', '[redacted]', 'to [redacted]', 'hi [redacted]']);
    const text = JSON.stringify(journal);
    for (const secret of ['olxd_AbC123', 'xyz', 'example.com', 'auth ']) expect(text).not.toContain(secret);
  });

  it("is empty for another account's view of the box", () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['mine']), false);
    expect(registry.logs('user-2', BOX.deviceId, 0)).toEqual({ lines: [], streaming: false, reason: null, next: 0 });
  });

  it('forgets a line 24 h after it arrived, the same day as a diagnostics bundle', () => {
    const at = new Date('2026-11-26T22:31:43.000Z').getTime();
    vi.setSystemTime(at);
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['old']), false);
    vi.setSystemTime(at + 1_000);
    link.receive(log(1, ['newer']), false);
    vi.setSystemTime(at + DIAGNOSTICS_TTL_MS - 1);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).lines.map((line) => line.text)).toEqual(['old', 'newer']);
    vi.setSystemTime(at + DIAGNOSTICS_TTL_MS);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0))
      .toEqual({ lines: [{ seq: 2, text: 'newer' }], streaming: true, reason: null, next: 2 });
    vi.setSystemTime(at + 1_000 + DIAGNOSTICS_TTL_MS);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toEqual({ lines: [], streaming: true, reason: null, next: 2 });
  });

  it('drops the expired lines when a new batch arrives, not merely hides them', () => {
    const at = new Date('2026-11-26T22:31:43.000Z').getTime();
    vi.setSystemTime(at);
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['old']), false);
    vi.setSystemTime(at + DIAGNOSTICS_TTL_MS);
    link.receive(log(1, ['fresh']), false);
    // Back inside the old line's day: it is gone.
    vi.setSystemTime(at);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).lines).toEqual([{ seq: 2, text: 'fresh' }]);
  });
});

describe('streaming flag', () => {
  const logLines = (): Array<Record<string, unknown>> => events('v2.control_logs');

  it('turns on with the logs_start ack and off with the logs_stop ack, journaling start and stop', async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    const started = registry.send(BOX.userId, BOX.deviceId, 'logs_start', { max_seconds: 60, max_bytes: 4096 });
    expect(commands(socket)[0]?.payload).toEqual({ name: 'logs_start', args: { max_seconds: 60, max_bytes: 4096 } });
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: false });
    link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: { streaming: true } }), false);
    await expect(started).resolves.toEqual({ ok: true, result: { streaming: true } });
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: true });

    const stopped = registry.send(BOX.userId, BOX.deviceId, 'logs_stop', {});
    link.receive(ack(commands(socket)[1]?.id ?? '', { ok: true, result: { streaming: false } }), false);
    await expect(stopped).resolves.toEqual({ ok: true, result: { streaming: false } });
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: false });
    expect(logLines()).toEqual([
      expect.objectContaining({ device_id: BOX.deviceId, action: 'start' }),
      expect.objectContaining({ device_id: BOX.deviceId, action: 'stop' }),
    ]);
    for (const line of logLines()) for (const key of ['reason', 'lines', 'bytes']) expect(line).not.toHaveProperty(key);
  });

  it("stays off when the box refuses logs_start, and answers failed for a result that is not logs_start's", async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    const refused = registry.send(BOX.userId, BOX.deviceId, 'logs_start', {});
    link.receive(ack(commands(socket)[0]?.id ?? '', { ok: false, error: { code: 'busy', message: 'One moment' } }), false);
    await expect(refused).resolves.toMatchObject({ ok: false, error: { code: 'busy' } });
    const odd = registry.send(BOX.userId, BOX.deviceId, 'logs_start', {});
    link.receive(ack(commands(socket)[1]?.id ?? '', { ok: true, result: { streaming: false } }), false);
    await expect(odd).resolves.toMatchObject({ ok: false, error: { code: 'failed' } });
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: false });
    expect(logLines()).toEqual([]);
  });

  it("follows the box's log messages: a batch means streaming, done ends it and journals the stream's reason, lines and bytes", () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['old stream']), false);
    link.receive(log(0, ['abc', 'défg']), false);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: true });
    link.receive(log(1, ['h'], 'bytes'), false);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: false });
    // seq 0 starts a new stream's count: 'abc' (3) + 'défg' (5 bytes in UTF-8) + 'h' (1).
    expect(logLines()).toEqual([expect.objectContaining({ device_id: BOX.deviceId, action: 'done', reason: 'bytes', lines: 3, bytes: 9 })]);
  });

  it('turns off when the socket closes or the box reconnects', () => {
    let link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['a']), false);
    link.closed();
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: false });
    link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(1, ['b']), false);
    registry.connect(BOX, fakeSocket() as never);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).logs).toEqual({ streaming: false });
  });
});

describe('log stream end reason', () => {
  it.each(['stopped', 'time', 'bytes', 'error'])('keeps the done frame\'s %s reason for the companion', (reason) => {
    const link = registry.connect(BOX, fakeSocket() as never);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).reason).toBeNull();
    link.receive(log(1, [], reason), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toEqual({ lines: [], streaming: false, reason, next: 0 });
  });

  it('returns it beside the lines, the streaming flag and next, in that order', () => {
    const link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, ['one']), false);
    link.receive(log(1, ['two'], 'time'), false);
    const page = registry.logs(BOX.userId, BOX.deviceId, 0);
    expect(Object.keys(page)).toEqual(['lines', 'streaming', 'reason', 'next']);
    expect(page).toEqual({ lines: [{ seq: 1, text: 'one' }, { seq: 2, text: 'two' }], streaming: false, reason: 'time', next: 2 });
  });

  it('clears it when a new stream starts, by its seq 0 frame or by the logs_start ack', async () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    link.receive(log(0, [], 'time'), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).reason).toBe('time');
    link.receive(log(0, ['fresh']), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toMatchObject({ streaming: true, reason: null });

    link.receive(log(1, [], 'error'), false);
    const started = registry.send(BOX.userId, BOX.deviceId, 'logs_start', {});
    link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: { streaming: true } }), false);
    await expect(started).resolves.toMatchObject({ ok: true });
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toMatchObject({ streaming: true, reason: null });
  });

  it('clears it when the socket closes or the box reconnects, never keeping it past the connection', () => {
    let link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(0, [], 'bytes'), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).reason).toBe('bytes');
    link.closed();
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toMatchObject({ streaming: false, reason: null });

    link = registry.connect(BOX, fakeSocket() as never);
    link.receive(log(3, [], 'stopped'), false);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).reason).toBe('stopped');
    registry.connect(BOX, fakeSocket() as never);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0)).toMatchObject({ streaming: false, reason: null });
  });

  it('is null for a box that never reported a stream, and for another account', () => {
    registry.connect(BOX, fakeSocket() as never);
    expect(registry.logs(BOX.userId, BOX.deviceId, 0).reason).toBeNull();
    expect(registry.logs('user-2', BOX.deviceId, 0).reason).toBeNull();
  });
});

describe('diagnostics bundle', () => {
  const at = new Date('2026-11-26T22:31:43.000Z');

  it('keeps only the latest bundle per device, also for a box that never opened its control socket', () => {
    vi.setSystemTime(at);
    expect(registry.putDiagnostics(BOX, '{"n":1}')).toBe(7);
    expect(registry.snapshot(BOX.userId, BOX.deviceId)).toEqual({ ...EMPTY, diagnostics: { received_at: at.toISOString(), bytes: 7 } });
    vi.setSystemTime(new Date(at.getTime() + 1_000));
    registry.putDiagnostics(BOX, '{"n":"two"}');
    expect(registry.diagnostics(BOX.userId, BOX.deviceId)).toEqual({ receivedAt: at.getTime() + 1_000, json: '{"n":"two"}' });
    expect(registry.snapshot(BOX.userId, BOX.deviceId).diagnostics).toEqual({ received_at: '2026-11-26T22:31:44.000Z', bytes: 11 });
  });

  it('counts the bytes of the stored JSON in UTF-8', () => {
    expect(registry.putDiagnostics(BOX, '{"é":1}')).toBe(8);
  });

  it("is nothing for another account's view of the box", () => {
    registry.putDiagnostics(BOX, '{}');
    expect(registry.diagnostics('user-2', BOX.deviceId)).toBeNull();
    expect(registry.snapshot('user-2', BOX.deviceId)).toEqual(EMPTY);
  });

  it('forgets a bundle 24 h after it arrived', () => {
    expect(DIAGNOSTICS_TTL_MS).toBe(24 * 60 * 60 * 1000);
    vi.setSystemTime(at);
    registry.putDiagnostics(BOX, '{}');
    vi.setSystemTime(new Date(at.getTime() + DIAGNOSTICS_TTL_MS - 1));
    expect(registry.diagnostics(BOX.userId, BOX.deviceId)).not.toBeNull();
    vi.setSystemTime(new Date(at.getTime() + DIAGNOSTICS_TTL_MS));
    expect(registry.diagnostics(BOX.userId, BOX.deviceId)).toBeNull();
    expect(registry.snapshot(BOX.userId, BOX.deviceId).diagnostics).toBeNull();
  });

  it("drops other boxes' expired bundles when a new one arrives", () => {
    const other = { userId: 'user-2', deviceId: 'dev-2' };
    vi.setSystemTime(at);
    registry.putDiagnostics(other, '{}');
    vi.setSystemTime(new Date(at.getTime() + DIAGNOSTICS_TTL_MS));
    registry.putDiagnostics(BOX, '{}');
    // Back inside the other bundle's day: it is gone, not merely hidden.
    vi.setSystemTime(at);
    expect(registry.diagnostics(other.userId, other.deviceId)).toBeNull();
  });
});

// Row 15.4 (O9, O14): any owner command from afar opens a remote session (the box shows "<name> is controlling
// Bob"), every further command refreshes a 2-minute quiet timer, the timer or a box remote_stop closes it; ping alone
// never opens one. The quiet timer runs on an injected clock.
describe('remote session', () => {
  interface ManualClock {
    setTimeout: (fn: () => void, ms: number) => number;
    clearTimeout: (handle: number) => void;
    advance: (ms: number) => void;
  }
  function manualClock(): ManualClock {
    let now = 0;
    let next = 1;
    const timers = new Map<number, { at: number; fn: () => void }>();
    return {
      setTimeout: (fn, ms) => { timers.set(next, { at: now + ms, fn }); return next++; },
      clearTimeout: (handle) => { timers.delete(handle); },
      advance(ms) {
        now += ms;
        for (const [handle, timer] of [...timers]) {
          if (timer.at <= now) { timers.delete(handle); timer.fn(); }
        }
      },
    };
  }
  const remotes = (socket: FakeSocket): unknown[] =>
    allCommands(socket).flatMap((command) => (command.payload.name === 'remote' ? [command.payload.args] : []));
  let clock: ManualClock;
  beforeEach(() => {
    clock = manualClock();
    registry = createControlRegistry({ clock });
  });

  it('opens once on the first owner command, with the display name', () => {
    const socket = fakeSocket();
    registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'set_volume', { volume: 4 }, 'Alex');
    void registry.send(BOX.userId, BOX.deviceId, 'bring_to_front', {}, 'Alex');
    expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }]);
    expect(allCommands(socket).map((command) => command.payload.name)).toEqual(['remote', 'set_volume', 'bring_to_front']);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: true, stopped_at_box: null });
  });

  it('ping alone does not open a session', () => {
    const socket = fakeSocket();
    registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'ping', {}, 'Alex');
    expect(remotes(socket)).toEqual([]);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(false);
  });

  it('every command refreshes the quiet timer; 2 minutes of quiet closes with active false', () => {
    expect(REMOTE_QUIET_MS).toBe(120_000);
    const socket = fakeSocket();
    registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
    clock.advance(REMOTE_QUIET_MS - 1000);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: false }, 'Alex');
    clock.advance(REMOTE_QUIET_MS - 1000);
    expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }]);
    clock.advance(1000);
    expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }, { active: false }]);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: false, stopped_at_box: null });
    // The next command opens a fresh session.
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
    expect(remotes(socket)).toHaveLength(3);
  });

  it('a box remote_stop closes the session at once, with no echo, and the web reads "stopped at the box"', () => {
    vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'bring_to_front', {}, 'Alex');
    link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: false, stopped_at_box: '2026-12-01T10:00:00.000Z' });
    clock.advance(REMOTE_QUIET_MS);
    expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }]);
    // A later command opens a new session and clears the stop.
    void registry.send(BOX.userId, BOX.deviceId, 'bring_to_front', {}, 'Alex');
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: true, stopped_at_box: null });
  });

  it('the display name is never an email: an email or a missing name shows "Someone"', () => {
    const socket = fakeSocket();
    registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'dev@bob.local');
    clock.advance(REMOTE_QUIET_MS);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true });
    clock.advance(REMOTE_QUIET_MS);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, `  ${'A'.repeat(60)}  `);
    const opened = remotes(socket).filter((args) => (args as { active: boolean }).active);
    expect(opened).toEqual([{ by: 'Someone', active: true }, { by: 'Someone', active: true }, { by: 'A'.repeat(40), active: true }]);
    expect(JSON.stringify(socket.sent)).not.toContain('@');
  });

  it.each([
    ['a newline', 'A\nB', 'Someone'],
    ['a NUL', 'A\u0000', 'Someone'],
    ['a bidi override', '‮evil', 'Someone'],
    ['a zero-width joiner', 'A‍B', 'Someone'],
    ['39 characters then an emoji', `${'A'.repeat(39)}\u{1F600}`, 'A'.repeat(39)],
  ])('a name with %s shows %j, never a control or format character or half an emoji', (_label, name, shown) => {
    const socket = fakeSocket();
    registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, name);
    expect(remotes(socket)).toEqual([{ by: shown, active: true }]);
    expect(commands(socket).map((command) => command.payload.name)).toEqual(['screen']);
  });

  it('a box remote_stop with no session open is ignored: no journal line, no stopped_at_box', () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
    expect(events('v2.control_remote')).toEqual([]);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: false, stopped_at_box: null });
  });

  it('a socket closed mid-session: the quiet timer still fires but writes nothing to the closed socket', () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
    link.closed();
    const written = socket.sent.length;
    clock.advance(REMOTE_QUIET_MS * 2);
    expect(socket.sent).toHaveLength(written);
  });

  it('a socket replaced mid-session: the session moves to the new socket and the old one hears nothing more', () => {
    const first = fakeSocket();
    registry.connect(BOX, first as never);
    void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
    const second = fakeSocket();
    registry.connect(BOX, second as never);
    const written = first.sent.length;
    expect(remotes(second)).toEqual([{ by: 'Alex', active: true }]);
    clock.advance(REMOTE_QUIET_MS * 2);
    expect(first.sent).toHaveLength(written);
    expect(remotes(second)).toEqual([{ by: 'Alex', active: true }, { active: false }]);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(false);
  });

  // Row 15.4 privacy: the session is the device's, not the socket's. A box that reconnects (socket drop, app
  // restart) while the owner is still acting from afar shows the notice again at once, and the quiet clock goes on.
  describe('reconnect during a session', () => {
    function openThenDrop(): void {
      const socket = fakeSocket();
      const link = registry.connect(BOX, socket as never);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      link.closed();
    }

    it('a new socket for the same box within the quiet window gets remote active with the same name, and the quiet timer goes on', () => {
      openThenDrop();
      clock.advance(REMOTE_QUIET_MS / 2);
      const again = fakeSocket();
      registry.connect(BOX, again as never);
      expect(remotes(again)).toEqual([{ by: 'Alex', active: true }]);
      expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(true);
      clock.advance(REMOTE_QUIET_MS / 2);
      expect(remotes(again)).toEqual([{ by: 'Alex', active: true }, { active: false }]);
      expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(false);
    });

    it('a new socket after the quiet window gets nothing', () => {
      openThenDrop();
      clock.advance(REMOTE_QUIET_MS);
      const again = fakeSocket();
      registry.connect(BOX, again as never);
      expect(again.sent).toEqual([]);
    });

    it("another account's socket for a different box gets nothing", () => {
      openThenDrop();
      const other = fakeSocket();
      registry.connect({ userId: 'user-2', deviceId: 'dev-2' }, other as never);
      expect(other.sent).toEqual([]);
      expect(registry.snapshot('user-2', 'dev-2').remote.active).toBe(false);
    });

    it('a new socket for the same box after a Stop at the box gets nothing', () => {
      const socket = fakeSocket();
      const link = registry.connect(BOX, socket as never);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
      link.closed();
      const again = fakeSocket();
      registry.connect(BOX, again as never);
      expect(again.sent).toEqual([]);
      expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(false);
    });

    it('another account connecting with the same device id mid-session gets no notice, and the quiet clock writes nothing to it', () => {
      const socket = fakeSocket();
      registry.connect(BOX, socket as never);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      const intruder = fakeSocket();
      registry.connect({ userId: 'user-2', deviceId: BOX.deviceId }, intruder as never);
      expect(intruder.sent).toEqual([]);
      clock.advance(REMOTE_QUIET_MS);
      expect(intruder.sent).toEqual([]);
      expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }]);
    });

    it('a revoke mid-session ends it: past the quiet window and after an owner reconnect, no active false and no re-send', () => {
      const socket = fakeSocket();
      registry.connect(BOX, socket as never);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      registry.closeDevice(BOX.deviceId, 4003, 'revoked');
      clock.advance(REMOTE_QUIET_MS);
      const again = fakeSocket();
      registry.connect(BOX, again as never);
      clock.advance(REMOTE_QUIET_MS);
      expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }]);
      expect(again.sent).toEqual([]);
      expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: false, stopped_at_box: null });
    });

    it('a Stop at the box survives a reconnect: a command answers stopped_at_box and the new socket hears nothing', async () => {
      const socket = fakeSocket();
      const link = registry.connect(BOX, socket as never);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
      link.closed();
      const again = fakeSocket();
      registry.connect(BOX, again as never);
      await expect(registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex'))
        .resolves.toMatchObject({ ok: false, error: { code: 'stopped_at_box' } });
      expect(again.sent).toEqual([]);
    });

    // Row 15.2: the mirror is part of the remote session, from mirror_start's write until mirror_stop, the box's
    // own Stop or the quiet timeout; each frame the box posts keeps that quiet clock fresh, and the end drops it.
    describe('mirror', () => {
      const FRAME = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);

      it('marks the box mirroring at its fps; each frame keeps the notice up, and the quiet end drops the frame', async () => {
        const socket = fakeSocket();
        const link = registry.connect(BOX, socket as never);
        const started = registry.send(BOX.userId, BOX.deviceId, 'mirror_start', { fps: 2 }, 'Alex');
        // On from the write: a box's first frame may beat its ack over the HTTP route.
        expect(registry.mirrorState(BOX.userId, BOX.deviceId)).toEqual({ active: true, fps: 2 });
        link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: {} }), false);
        await expect(started).resolves.toEqual({ ok: true, result: {} });
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: true, fps: 2 });
        expect(registry.mirrorState('user-2', BOX.deviceId)).toEqual({ active: false, fps: null });

        // Frames keep the quiet clock fresh: two quiet windows after the command, the notice is still up.
        putMirrorFrame(BOX, FRAME);
        clock.advance(REMOTE_QUIET_MS - 1_000);
        registry.refreshRemote(BOX.userId, BOX.deviceId);
        clock.advance(REMOTE_QUIET_MS - 1_000);
        expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }]);
        expect(latestMirrorFrame(BOX.userId, BOX.deviceId)?.bytes).toEqual(FRAME);
        clock.advance(1_000);
        expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }, { active: false }]);
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: false, fps: null });
        expect(latestMirrorFrame(BOX.userId, BOX.deviceId)).toBeNull();
      });

      it('a mirror_stop acked ok ends the mirror, the session and its frame, telling the box the notice is off', async () => {
        const socket = fakeSocket();
        const link = registry.connect(BOX, socket as never);
        void registry.send(BOX.userId, BOX.deviceId, 'mirror_start', { fps: 1 }, 'Alex');
        link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: {} }), false);
        putMirrorFrame(BOX, FRAME);
        const stopped = registry.send(BOX.userId, BOX.deviceId, 'mirror_stop', {}, 'Alex');
        link.receive(ack(commands(socket)[1]?.id ?? '', { ok: true, result: {} }), false);
        await expect(stopped).resolves.toEqual({ ok: true, result: {} });
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: false, fps: null });
        expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(false);
        expect(latestMirrorFrame(BOX.userId, BOX.deviceId)).toBeNull();
        expect(remotes(socket)).toEqual([{ by: 'Alex', active: true }, { active: false }]);
        expect(allCommands(socket).map((command) => command.payload.name)).toEqual(['remote', 'mirror_start', 'mirror_stop', 'remote']);
      });

      it('a mirror_stop with no session open does not open one', async () => {
        const socket = fakeSocket();
        const link = registry.connect(BOX, socket as never);
        const stopped = registry.send(BOX.userId, BOX.deviceId, 'mirror_stop', {}, 'Alex');
        link.receive(ack(commands(socket)[0]?.id ?? '', { ok: true, result: {} }), false);
        await expect(stopped).resolves.toEqual({ ok: true, result: {} });
        expect(remotes(socket)).toEqual([]);
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: false, fps: null });
      });

      it('a refused mirror_start clears the pending mirror, and the box own Stop drops a live one and its frame', async () => {
        const socket = fakeSocket();
        const link = registry.connect(BOX, socket as never);
        const refused = registry.send(BOX.userId, BOX.deviceId, 'mirror_start', { fps: 3 }, 'Alex');
        link.receive(ack(commands(socket)[0]?.id ?? '', { ok: false, error: { code: 'busy', message: 'One moment' } }), false);
        await expect(refused).resolves.toMatchObject({ ok: false, error: { code: 'busy' } });
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: false, fps: null });

        const live = registry.send(BOX.userId, BOX.deviceId, 'mirror_start', { fps: 3 }, 'Alex');
        link.receive(ack(commands(socket)[1]?.id ?? '', { ok: true, result: {} }), false);
        await expect(live).resolves.toEqual({ ok: true, result: {} });
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: true, fps: 3 });
        putMirrorFrame(BOX, FRAME);
        link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
        expect(registry.snapshot(BOX.userId, BOX.deviceId).mirror).toEqual({ active: false, fps: null });
        expect(latestMirrorFrame(BOX.userId, BOX.deviceId)).toBeNull();
      });

      it('a frame when no mirror is on does not keep a plain remote session alive', () => {
        const socket = fakeSocket();
        registry.connect(BOX, socket as never);
        void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
        clock.advance(REMOTE_QUIET_MS - 1_000);
        registry.refreshRemote(BOX.userId, BOX.deviceId);
        clock.advance(1_000);
        expect(registry.snapshot(BOX.userId, BOX.deviceId).remote.active).toBe(false);
      });
    });
  });

  // Row 15.4 trust: Stop at the box means something. For 2 minutes after a box remote_stop every owner command but
  // ping is refused with `stopped_at_box`, and nothing reaches the box; then commands work and open a new session.
  describe('hold after a box Stop', () => {
    function stopped(): { socket: FakeSocket; link: ControlLink } {
      const socket = fakeSocket();
      const link = registry.connect(BOX, socket as never);
      void registry.send(BOX.userId, BOX.deviceId, 'bring_to_front', {}, 'Alex');
      link.receive(frame({ v: 1, type: 'remote_stop', id: 'rs_1', payload: {} }), false);
      socket.sent.length = 0;
      return { socket, link };
    }

    it.each([
      ['bring_to_front', {}],
      ['set_volume', { volume: 4 }],
      ['take_selfie', {}],
    ] as const)('refuses %s with stopped_at_box and writes nothing to the box', async (name, args) => {
      expect(REMOTE_STOP_HOLD_MS).toBe(120_000);
      const { socket } = stopped();
      await expect(registry.send(BOX.userId, BOX.deviceId, name as never, args as never, 'Alex'))
        .resolves.toEqual({ ok: false, error: { code: 'stopped_at_box', message: expect.stringContaining('2 minutes') } });
      expect(socket.sent).toEqual([]);
      expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toMatchObject({ active: false, stopped_at_box: expect.any(String) });
    });

    it('ping still reaches the box during the hold', () => {
      const { socket } = stopped();
      void registry.send(BOX.userId, BOX.deviceId, 'ping', {}, 'Alex');
      expect(allCommands(socket).map((command) => command.payload.name)).toEqual(['ping']);
    });

    it('after 2 minutes commands work again and a new session opens', () => {
      const { socket } = stopped();
      clock.advance(REMOTE_STOP_HOLD_MS - 1);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      expect(socket.sent).toEqual([]);
      clock.advance(1);
      void registry.send(BOX.userId, BOX.deviceId, 'screen', { on: true }, 'Alex');
      expect(allCommands(socket).map((command) => command.payload.name)).toEqual(['remote', 'screen']);
      expect(registry.snapshot(BOX.userId, BOX.deviceId).remote).toEqual({ active: true, stopped_at_box: null });
    });

    it('another account still gets offline, not the hold', async () => {
      const { socket } = stopped();
      await expect(registry.send('user-2', BOX.deviceId, 'screen', { on: true }, 'Eve'))
        .resolves.toMatchObject({ ok: false, error: { code: 'offline' } });
      expect(socket.sent).toEqual([]);
    });
  });
});

// Row 27.1: a failed post-install health report is handed to the transport's hook (the release store), which records
// it; the registry itself only keeps the payload for the companion page.
describe('update health', () => {
  const UPDATE = {
    v: 1, type: 'update', id: 'up_1',
    payload: {
      state: 'installed', current_version_code: 4, target_version_code: 4, target_version_name: '0.1.4',
      progress: null, error: null, health: { state: 'failed', reason: 'crash' },
    },
  };

  it('hands every update to the hook and keeps it for the snapshot', () => {
    const socket = fakeSocket();
    const seen: unknown[] = [];
    const link = registry.connect(BOX, socket as never, { update: (_deviceId, payload) => seen.push(payload) });
    link.receive(frame(UPDATE), false);
    expect(seen).toEqual([UPDATE.payload]);
    expect(registry.snapshot(BOX.userId, BOX.deviceId).update).toEqual(UPDATE.payload);
    const healthy = { ...UPDATE, payload: { ...UPDATE.payload, health: { state: 'ok', reason: null } } };
    link.receive(frame(healthy), false);
    expect(seen).toEqual([UPDATE.payload, healthy.payload]);
  });

  it('works without a hook, as the socket did before row 27.1', () => {
    const socket = fakeSocket();
    const link = registry.connect(BOX, socket as never);
    expect(() => link.receive(frame(UPDATE), false)).not.toThrow();
    expect(registry.snapshot(BOX.userId, BOX.deviceId).update).toEqual(UPDATE.payload);
  });
});
