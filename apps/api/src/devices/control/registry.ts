/**
 * The Bob box control sockets, by device id: one per box, in memory (like the device sessions: a restart forgets
 * them and the box reconnects). A new socket for a box replaces the old one, closed 4001 "replaced". send() writes
 * one command and resolves with the ack that names its id, `timeout` after ACK_TIMEOUT_MS, or `offline` when the
 * box has no open socket or its socket closes first. A socket that sends nothing (no frame, ping or pong) for
 * SILENCE_TIMEOUT_MS is terminated. Every inbound frame is parsed strictly; a bad one is dropped and journaled
 * (`v2.control_dropped`, its reason only), and the BAD_FRAME_LIMIT-th bad frame closes the socket 1008.
 * What the box reported outlives the socket, for the companion API (devices/http.ts): when anything last arrived,
 * the latest `status`, `crashes` and `update`, the last LOG_RING_LINES `log` lines of the last DIAGNOSTICS_TTL_MS
 * (redacted again, numbered with a server seq that only rises for the box), whether a log stream runs (the
 * logs_start/logs_stop acks, the `log` messages, the socket's close) and why the last one ended (its done frame's
 * reason, for the companion API; a new stream or a close clears it), plus the latest diagnostics bundle
 * (POST /v2/device/diagnostics) for DIAGNOSTICS_TTL_MS. `v2.control_logs` journals a stream's start, stop and done:
 * counts only, never a line. A revoke (DELETE /api/devices/:id, account deletion) closes the box's socket 4003
 * (closeDevice), like its voice socket, and forgets everything the box reported; the box's own close or a
 * replacing socket keeps it.
 * Remote sessions (row 15.4, O9/O14): an owner command from afar (anything but ping, remote itself and mirror_stop)
 * opens one when none is open, sending `remote {by, active: true}` first (by: the owner's display name, never an
 * email, else "Someone"); every further command refreshes a REMOTE_QUIET_MS quiet timer (on the injected clock),
 * whose end sends `remote {active: false}` and ends any mirror. A box `remote_stop` closes it at once, without an
 * echo, and the snapshot's `remote.stopped_at_box` tells the web until the next command opens a new one. For
 * REMOTE_STOP_HOLD_MS after that Stop every owner command but ping is refused `stopped_at_box` and nothing reaches
 * the box. The session is the box's, not its socket's: a socket that drops or is replaced leaves it open, and a new
 * socket for the same box (same account) during the quiet window gets `remote {by, active: true}` at once while the
 * quiet timer runs on. A revoke ends it.
 *
 * The live mirror (row 15.2) is part of that session: a `mirror_start` marks the box mirroring at the fps it was
 * asked for from the moment it is written (so the first frame, which may beat the ack over the HTTP route, is
 * accepted), a refused ack clears it, and a `mirror_stop` ack (or the box's own Stop, or the quiet timeout) ends it
 * and drops its last frame. Each frame the box posts to /v2/device/mirror/frame refreshes the quiet clock
 * (refreshRemote), so the notice stays up for as long as the picture keeps coming; the upload route and the owner's
 * frame route both read mirrorState, so a frame is accepted and served only while the mirror is on.
 */
import type { RawData, WebSocket } from 'ws';
import { forgetMirrorFrame } from '../mirror-store.ts';
import { moduleJournal } from '../../platform/logger.ts';
import { clipLabel } from '../../voice/protocol-base.ts';
import {
  CONTROL_COMMAND_RESULTS, FORMAT_CHAR, commandDto, parseBoxMessage, redactLine,
  type BoxErrorCode, type ControlAck, type ControlCommandArgs, type ControlCommandName, type ControlCrash, type ControlLogPayload,
  type ControlResult, type ControlStatusPayload, type ControlUpdatePayload, type LogStopReason,
} from './protocol.ts';

const journal = moduleJournal('devices');

export const ACK_TIMEOUT_MS = 10_000;
export const SILENCE_TIMEOUT_MS = 75_000;
export const LOG_RING_LINES = 2000;
export const DIAGNOSTICS_TTL_MS = 24 * 60 * 60 * 1000;
/** O14: a remote session with no command for this long ends. */
export const REMOTE_QUIET_MS = 2 * 60 * 1000;
/** Row 15.4 trust: after the person at the box taps Stop, owner commands (all but ping) are refused this long. */
export const REMOTE_STOP_HOLD_MS = 2 * 60 * 1000;
const BAD_FRAME_LIMIT = 5;
/** Who the box names when the owner has no display name, or only an email. */
const SOMEONE = 'Someone';

/** The timer the remote session's quiet clock runs on (tests inject a manual one). */
export interface ControlClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
const realClock: ControlClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The name the box shows: trimmed, at most 40 characters (never half an emoji), never an email; any control or
 *  format character (a newline, a bidi override) makes it "Someone", so the strict notice schema never refuses it. */
function remoteDisplayName(name: string | undefined): string {
  const trimmed = clipLabel(name?.trim() ?? '', 40).trim();
  const unsafe = /[\u0000-\u001f\u007f]/.test(trimmed) || FORMAT_CHAR.test(trimmed);
  return trimmed === '' || trimmed.includes('@') || unsafe ? SOMEONE : trimmed;
}
const OPEN = 1;
/** The contract's revoke close code. */
const REVOKED = 4003;

/** What the registry needs of a `ws` socket. */
type ControlSocket = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'terminate'>;

type ControlFailure = { ok: false; error: { code: BoxErrorCode | 'offline' | 'timeout' | 'stopped_at_box'; message: string } };

export type ControlOutcome = { ok: true; result: ControlResult } | ControlFailure;

const OFFLINE: ControlFailure = { ok: false, error: { code: 'offline', message: "Bob's box isn't connected right now." } };
const TIMEOUT: ControlFailure = { ok: false, error: { code: 'timeout', message: "Bob's box didn't answer in time." } };
const STOPPED_AT_BOX: ControlFailure = {
  ok: false, error: { code: 'stopped_at_box', message: 'Stopped at the box. You can try again in 2 minutes.' },
};
const UNEXPECTED: ControlFailure = { ok: false, error: { code: 'failed', message: "Bob's box gave an answer I didn't expect." } };

/** One socket's events, forwarded by the transport. */
export interface ControlLink {
  /** Every inbound message. */
  receive(raw: RawData, isBinary: boolean): void;
  /** A ping or pong: proof of life with nothing to parse. */
  touch(): void;
  /** The socket closed. */
  closed(): void;
}

interface ControlSnapshot {
  online: boolean;
  /** When anything last arrived on the box's control socket (ISO), null if never since the server started. */
  last_seen: string | null;
  status: ControlStatusPayload | null;
  crashes: ControlCrash[];
  update: ControlUpdatePayload | null;
  /** The live diagnostics bundle: when it arrived (ISO) and its stored size. */
  diagnostics: { received_at: string; bytes: number } | null;
  logs: { streaming: boolean };
  /** Whether a remote session is open, and when the person at the box last stopped one (ISO; null once a new one opens). */
  remote: { active: boolean; stopped_at_box: string | null };
  /** Whether the box is mirroring (a mirror_start acked ok and no stop since), and at what fps. */
  mirror: { active: boolean; fps: number | null };
}

interface ControlLogLine {
  seq: number;
  text: string;
}

/** The kept log lines after a seq, the seq to ask after next (the last line's, else the newest seq, which is
 *  below `after` when the server restarted since, so the reader starts over), whether the stream still runs, and
 *  why the last one ended (null before one has, and for a box that reports none). */
interface ControlLogPage {
  lines: ControlLogLine[];
  streaming: boolean;
  reason: LogStopReason | null;
  next: number;
}

export interface ControlRegistry {
  connect(
    device: { userId: string; deviceId: string },
    socket: ControlSocket,
    /** What the transport wants of each inbound message (row 27.1: a failed health report goes to the release store). */
    hooks?: { update?(deviceId: string, payload: ControlUpdatePayload): void },
  ): ControlLink;
  /** `by` is the owner's display name for the remote notice (made safe here). */
  send<N extends ControlCommandName>(
    userId: string, deviceId: string, name: N, args: ControlCommandArgs<N>, by?: string,
  ): Promise<ControlOutcome>;
  snapshot(userId: string, deviceId: string): ControlSnapshot;
  logs(userId: string, deviceId: string, after: number): ControlLogPage;
  /** Whether the box is mirroring (a mirror_start was written and not refused, stopped or timed out), and at what fps. */
  mirrorState(userId: string, deviceId: string): { active: boolean; fps: number | null };
  /** A frame arrived from the box: while it is mirroring, the picture keeps the remote session (and its notice) alive. */
  refreshRemote(userId: string, deviceId: string): void;
  /** Keeps the box's diagnostics bundle (the JSON to download) in place of its last one; answers its size in bytes. */
  putDiagnostics(device: { userId: string; deviceId: string }, json: string): number;
  /** The box's live diagnostics bundle; null when none, expired, or another account's. */
  diagnostics(userId: string, deviceId: string): { receivedAt: number; json: string } | null;
  /** Closes the box's control socket, if any (a revoke: 4003): its waiting commands answer offline and it is
   *  offline at once, without waiting for the closing handshake. A revoke also forgets everything the box
   *  reported, socket or not: nobody can read it again (a re-pair mints a new device id). */
  closeDevice(deviceId: string, code: number, reason: string): void;
}

interface Waiting {
  name: ControlCommandName;
  resolve: (outcome: ControlOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Connection {
  socket: ControlSocket;
  waiting: Map<string, Waiting>;
  silence: ReturnType<typeof setTimeout>;
  badFrames: number;
}

interface LogRing {
  /** Oldest first, each with when it arrived. */
  lines: Array<ControlLogLine & { at: number }>;
  /** The newest line's server seq (0 before any). */
  lastSeq: number;
  streaming: boolean;
  /** Why the last stream ended, from its done frame; null before one ends and after a reset or close. */
  reason: LogStopReason | null;
  /** The current stream's counts, for its `done` journal line. */
  stream: { lines: number; bytes: number };
}

interface Diagnostics {
  receivedAt: number;
  json: string;
  bytes: number;
}

interface Entry {
  userId: string;
  connection: Connection | null;
  status: ControlStatusPayload | null;
  lastSeen: number | null;
  crashes: ControlCrash[];
  update: ControlUpdatePayload | null;
  log: LogRing;
  diagnostics: Diagnostics | null;
  remoteStoppedAt: number | null;
  /** The open remote session (who, and its quiet timer), null when none is open. Outlives the socket. */
  remote: { by: string; cancelQuiet: () => void } | null;
  /** The live mirror, from its command acks: fps while the box is mirroring, null when it is not. */
  mirror: { fps: number } | null;
  /** True for REMOTE_STOP_HOLD_MS after a box remote_stop: owner commands but ping are refused. */
  remoteHeld: boolean;
}

const newEntry = (userId: string): Entry => ({
  userId, connection: null, status: null, lastSeen: null, crashes: [], update: null, diagnostics: null, remoteStoppedAt: null, remote: null,
  mirror: null, remoteHeld: false,
  log: { lines: [], lastSeq: 0, streaming: false, reason: null, stream: { lines: 0, bytes: 0 } },
});

/** The ack as the outcome of the command it answers: an ok result must be that command's own. */
function outcomeOf(name: ControlCommandName, ack: ControlAck): ControlOutcome {
  if (!ack.ok) return { ok: false, error: ack.error };
  const result = CONTROL_COMMAND_RESULTS[name].safeParse(ack.result);
  return result.success ? { ok: true, result: result.data } : UNEXPECTED;
}

/** Ends the box's remote session and any mirror, if any, without telling the box; drops the mirror's last frame.
 *  Idempotent. */
function closeRemote(entry: Entry, deviceId: string): void {
  entry.remote?.cancelQuiet();
  entry.remote = null;
  entry.mirror = null;
  forgetMirrorFrame(deviceId);
}

/** Stops a connection's clocks and answers every command still waiting on it offline. Idempotent. */
function end(connection: Connection): void {
  clearTimeout(connection.silence);
  for (const waiting of connection.waiting.values()) {
    clearTimeout(waiting.timer);
    waiting.resolve(OFFLINE);
  }
  connection.waiting.clear();
}

/** Takes the connection off its entry, while it is still the entry's, and ends it. Idempotent. */
function detach(entry: Entry, connection: Connection): void {
  if (entry.connection === connection) {
    entry.connection = null;
    entry.log.streaming = false;
    // A close is a reset: the last stream's end reason goes with it, as its streaming flag does.
    entry.log.reason = null;
  }
  end(connection);
}

/** Drops the ring's lines older than a day, the diagnostics bundle's window. */
function pruneLog(log: LogRing, now: number): void {
  const fresh = log.lines.findIndex((line) => line.at + DIAGNOSTICS_TTL_MS > now);
  log.lines.splice(0, fresh === -1 ? log.lines.length : fresh);
}

/** Appends one `log` batch to the ring, redacted. Box seq 0 starts a new stream's counts and clears the last end
 *  reason; done ends the stream and keeps why. */
function takeLog(deviceId: string, log: LogRing, payload: ControlLogPayload): void {
  const now = Date.now();
  if (payload.seq === 0) {
    log.stream = { lines: 0, bytes: 0 };
    log.reason = null;
  }
  for (const line of payload.lines) {
    log.stream.lines += 1;
    log.stream.bytes += Buffer.byteLength(line);
    log.lastSeq += 1;
    log.lines.push({ seq: log.lastSeq, text: redactLine(line), at: now });
  }
  pruneLog(log, now);
  if (log.lines.length > LOG_RING_LINES) log.lines.splice(0, log.lines.length - LOG_RING_LINES);
  log.streaming = !payload.done;
  if (payload.done) {
    // The companion reads why the stream ended: counts alone go to the journal, never a line.
    log.reason = payload.reason;
    journal('v2.control_logs', { device_id: deviceId, action: 'done', reason: payload.reason, ...log.stream });
  }
}

/** A logs_start or logs_stop ack: the streaming flag follows it, and a new stream clears the last end reason. */
function settleLogs(deviceId: string, log: LogRing, name: 'logs_start' | 'logs_stop'): void {
  log.streaming = name === 'logs_start';
  // A new stream is a reset: the last one's end reason is no longer the page's answer.
  if (name === 'logs_start') log.reason = null;
  journal('v2.control_logs', { device_id: deviceId, action: log.streaming ? 'start' : 'stop' });
}

/** The entry's diagnostics bundle while it is live; an expired one is dropped. */
function liveDiagnostics(entry: Entry, now: number): Diagnostics | null {
  if (entry.diagnostics !== null && entry.diagnostics.receivedAt + DIAGNOSTICS_TTL_MS <= now) entry.diagnostics = null;
  return entry.diagnostics;
}

/** Writes one command on an open socket; resolves with its ack, or TIMEOUT after ACK_TIMEOUT_MS. */
function write<N extends ControlCommandName>(connection: Connection, name: N, args: ControlCommandArgs<N>): Promise<ControlOutcome> {
  const command = commandDto(name, args);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      connection.waiting.delete(command.id);
      resolve(TIMEOUT);
    }, ACK_TIMEOUT_MS);
    connection.waiting.set(command.id, { name, resolve, timer });
    connection.socket.send(JSON.stringify(command));
  });
}

export function createControlRegistry({ clock = realClock }: { clock?: ControlClock } = {}): ControlRegistry {
  const devices = new Map<string, Entry>();

  /** The entry's mirror state; the upload and owner frame routes read it, so nothing is carried when it is off. */
  const mirrorStateOf = (entry: Entry): { active: boolean; fps: number | null } =>
    ({ active: entry.mirror !== null, fps: entry.mirror?.fps ?? null });

  /** Starts (or restarts) the remote session's quiet clock. Its end ends the mirror, drops its frame and tells the
   *  box, if it still has a socket. */
  function armQuiet(entry: Entry, by: string, deviceId: string): void {
    entry.remote?.cancelQuiet();
    const quiet = clock.setTimeout(() => {
      closeRemote(entry, deviceId);
      const now = entry.connection;
      if (now !== null && now.socket.readyState === OPEN) void write(now, 'remote', { active: false });
    }, REMOTE_QUIET_MS);
    entry.remote = { by, cancelQuiet: () => clock.clearTimeout(quiet) };
  }

  /** A mirror command's ack: a refused start clears the pending mirror; an ok stop ends it and its session. */
  function settleMirror(entry: Entry, connection: Connection, name: ControlCommandName, deviceId: string, ok: boolean): void {
    if (name === 'mirror_start') {
      if (!ok) entry.mirror = null;
      return;
    }
    if (name !== 'mirror_stop' || !ok) return;
    if (entry.remote === null) {
      entry.mirror = null;
      forgetMirrorFrame(deviceId);
      return;
    }
    closeRemote(entry, deviceId);
    if (connection.socket.readyState === OPEN) void write(connection, 'remote', { active: false });
  }

  /** Opens the remote session on the first owner command from afar, or refreshes its quiet clock; false when the
   *  person at the box held commands after its Stop. Ping, the notice itself and mirror_stop never open one. */
  function showRemote(
    entry: Entry, connection: Connection, name: ControlCommandName, by: string | undefined, deviceId: string,
  ): boolean {
    if (name === 'ping' || name === 'remote' || name === 'mirror_stop') return true;
    // Stop at the box means stop: nothing from afar reaches it for REMOTE_STOP_HOLD_MS.
    if (entry.remoteHeld) return false;
    const shown = entry.remote?.by ?? remoteDisplayName(by);
    if (entry.remote === null) {
      entry.remoteStoppedAt = null;
      void write(connection, 'remote', { by: shown, active: true });
    }
    armQuiet(entry, shown, deviceId);
    return true;
  }

  const entryFor = ({ userId, deviceId }: { userId: string; deviceId: string }): Entry => {
    const entry = devices.get(deviceId) ?? newEntry(userId);
    devices.set(deviceId, entry);
    return entry;
  };
  /** The box's entry as this account sees it: a blank one when it is unknown or another account's. */
  const owned = (userId: string, deviceId: string): Entry => {
    const entry = devices.get(deviceId);
    return entry?.userId === userId ? entry : newEntry(userId);
  };

  function link(
    deviceId: string,
    entry: Entry,
    connection: Connection,
    hooks?: { update?(deviceId: string, payload: ControlUpdatePayload): void },
  ): ControlLink {
    const current = (): boolean => entry.connection === connection;
    const touch = (): void => {
      if (!current()) return;
      entry.lastSeen = Date.now();
      clearTimeout(connection.silence);
      connection.silence = setTimeout(() => connection.socket.terminate(), SILENCE_TIMEOUT_MS);
    };
    const drop = (reason: string, bad: boolean): void => {
      journal('v2.control_dropped', { device_id: deviceId, reason });
      if (!bad) return;
      connection.badFrames += 1;
      if (connection.badFrames >= BAD_FRAME_LIMIT) connection.socket.close(1008, 'bad_frames');
    };
    const answer = (ack: ControlAck): void => {
      const waiting = connection.waiting.get(ack.command_id);
      // An ack for no waiting command (it timed out, or was never sent): not garbage, but nothing to answer.
      if (waiting === undefined) return drop('unmatched_ack', false);
      clearTimeout(waiting.timer);
      connection.waiting.delete(ack.command_id);
      const outcome = outcomeOf(waiting.name, ack);
      if (outcome.ok && (waiting.name === 'logs_start' || waiting.name === 'logs_stop')) settleLogs(deviceId, entry.log, waiting.name);
      waiting.resolve(outcome);
    };
    return {
      receive(raw, isBinary) {
        if (!current()) return;
        touch();
        const parsed = parseBoxMessage(raw, isBinary);
        if (!parsed.ok) return drop(parsed.reason, true);
        const { message } = parsed;
        switch (message.type) {
          case 'status':
            entry.status = message.payload;
            return;
          case 'crashes':
            entry.crashes = message.payload.items;
            return;
          case 'update':
            entry.update = message.payload;
            hooks?.update?.(deviceId, message.payload);
            return;
          case 'log':
            return takeLog(deviceId, entry.log, message.payload);
          case 'ack':
            return answer(message.payload);
          case 'remote_stop':
            // The person at the box tapped Stop: closed at once, no `active: false` echo; the web reads it from the snapshot.
            // A stop with no session open (a late tap, a replay) changes nothing.
            if (entry.remote === null) return;
            closeRemote(entry, deviceId);
            entry.remoteStoppedAt = Date.now();
            entry.remoteHeld = true;
            clock.setTimeout(() => { entry.remoteHeld = false; }, REMOTE_STOP_HOLD_MS);
            journal('v2.control_remote', { device_id: deviceId, action: 'stopped_at_box' });
            return;
        }
      },
      touch,
      closed() {
        detach(entry, connection);
      },
    };
  }

  return {
    connect(device, socket, hooks) {
      const entry = entryFor(device);
      if (entry.connection) {
        end(entry.connection);
        entry.connection.socket.close(4001, 'replaced');
      }
      const connection: Connection = {
        socket, waiting: new Map(), badFrames: 0, silence: setTimeout(() => socket.terminate(), SILENCE_TIMEOUT_MS),
      };
      entry.connection = connection;
      entry.lastSeen = Date.now();
      // A new socket runs no stream the server knows of; the box's next `log` batch says otherwise.
      entry.log.streaming = false;
      entry.log.reason = null;
      // Row 15.4 privacy: a box back during its remote session shows the notice again at once; the quiet clock runs on.
      // Never another account's: a socket for another owner ends the session instead.
      if (entry.remote !== null) {
        if (entry.userId === device.userId) void write(connection, 'remote', { by: entry.remote.by, active: true });
        else closeRemote(entry, device.deviceId);
      }
      return link(device.deviceId, entry, connection, hooks);
    },

    send(userId, deviceId, name, args, by) {
      const entry = devices.get(deviceId);
      const connection = entry?.userId === userId ? entry.connection : null;
      if (!entry || !connection || connection.socket.readyState !== OPEN) return Promise.resolve(OFFLINE);
      if (!showRemote(entry, connection, name, by, deviceId)) return Promise.resolve(STOPPED_AT_BOX);
      // The mirror is on from the write, so a first frame that beats the ack over the HTTP route is accepted; a
      // refused ack (settleMirror) or the session's end clears it.
      if (name === 'mirror_start') entry.mirror = { fps: (args as { fps: number }).fps };
      return write(connection, name, args).then((outcome) => {
        settleMirror(entry, connection, name, deviceId, outcome.ok);
        return outcome;
      });
    },

    snapshot(userId, deviceId) {
      const entry = owned(userId, deviceId);
      const diagnostics = liveDiagnostics(entry, Date.now());
      return {
        online: entry.connection?.socket.readyState === OPEN,
        last_seen: entry.lastSeen === null ? null : new Date(entry.lastSeen).toISOString(),
        status: entry.status,
        crashes: entry.crashes,
        update: entry.update,
        diagnostics: diagnostics === null ? null : { received_at: new Date(diagnostics.receivedAt).toISOString(), bytes: diagnostics.bytes },
        logs: { streaming: entry.log.streaming },
        remote: {
          active: entry.remote !== null,
          stopped_at_box: entry.remoteStoppedAt === null ? null : new Date(entry.remoteStoppedAt).toISOString(),
        },
        mirror: mirrorStateOf(entry),
      };
    },

    mirrorState(userId, deviceId) {
      return mirrorStateOf(owned(userId, deviceId));
    },

    refreshRemote(userId, deviceId) {
      const entry = devices.get(deviceId);
      if (entry?.userId !== userId || entry.remote === null || entry.mirror === null) return;
      armQuiet(entry, entry.remote.by, deviceId);
    },

    logs(userId, deviceId, after) {
      const { log } = owned(userId, deviceId);
      pruneLog(log, Date.now());
      const lines = log.lines.filter((line) => line.seq > after).map(({ seq, text }) => ({ seq, text }));
      return { lines, streaming: log.streaming, reason: log.reason, next: lines.at(-1)?.seq ?? log.lastSeq };
    },

    putDiagnostics(device, json) {
      const now = Date.now();
      // At most one bundle per box, and none kept past its day.
      for (const entry of devices.values()) liveDiagnostics(entry, now);
      const bytes = Buffer.byteLength(json);
      entryFor(device).diagnostics = { receivedAt: now, json, bytes };
      return bytes;
    },

    diagnostics(userId, deviceId) {
      const live = liveDiagnostics(owned(userId, deviceId), Date.now());
      return live === null ? null : { receivedAt: live.receivedAt, json: live.json };
    },

    closeDevice(deviceId, code, reason) {
      const entry = devices.get(deviceId);
      if (code === REVOKED) {
        devices.delete(deviceId);
        if (entry) closeRemote(entry, deviceId);
        // A revoked box's frame is nobody's to read again, even if it re-paired under a new id.
        forgetMirrorFrame(deviceId);
      }
      const connection = entry?.connection;
      if (!entry || !connection) return;
      detach(entry, connection);
      connection.socket.close(code, reason);
    },
  };
}

/** The process's one registry: the control socket attaches boxes, the companion API sends to them. */
export const controlRegistry = createControlRegistry();
