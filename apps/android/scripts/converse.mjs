// Time a spoken multi-turn conversation with Bob on a Portal (docs/portal/premium-box-plan.md, U3).
//
//   npm run portal:converse --workspace @bob/android -- [--turns "<line>|<line>|..."] [--volume 0-100] [--gap-s N]
//     [--server prod|local] [--out <file>] [--follow-up] [--force-loud] [--inject] [--dry-run] [--holder <name>]
//     [--force-lock] [--package <id>] [--shots <dir>]
//
// A spoken run takes the Portal's lock (portal.mjs, "one driver at a time"); --dry-run does not.
//
// It measures the PC-Portal clock offset (three `adb shell 'echo $EPOCHREALTIME'` samples; the one with the shortest
// round trip wins), captures Bob's log (`adb logcat -T 1 -v epoch -s BobBox`), and speaks each line from the PC with
// Windows SAPI (System.Speech, rate 0, --volume 60 by default; above 30 is refused 21:00-08:00 unless --force-loud: the
// household sleeps). SAPI renders the line to a temporary WAV that is played and deleted, so the voice's own start and
// end are known (the clip ends ~0.8 s of silence later). After each line it waits for `-> Ready` (with --follow-up: for
// Bob to stop speaking) or 45 s, then --gap-s (1 s). Every line must start with "Hey Bob"; with --follow-up only the
// first must.
// --inject plays nothing on the PC: SAPI renders each line to a 16 kHz mono WAV, which is pushed to the Portal, copied
// into Bob's files dir (run-as) and played into his one mic stream by a debug build's DebugDriver (`--es hear`), so the
// wake word, the verifier, the follow-up window and the server hear it as if spoken in the room, and mic off drops it.
// The line's times then start when the driver took the clip. It needs the debug build installed; the night guard does not
// apply (Bob's own replies still do: set his volume low at night).
// --package drives another build of Bob (default fun.openbob.box; the local test build is fun.openbob.box.local): the driver
// broadcast, run-as and the log, which then holds only that package's lines (by its uid: both Bobs log as BobBox).
// Then it reads the server journal for the run (--server prod: `railway logs`; local: the newest of
// apps/api/data/v2-journal.log and data/v2-journal.log), matches the box's turns to the lines and to the server's turns
// by time, and prints and writes a markdown report (default data/portal/qa/converse-<stamp>.md, Bob's log beside it as
// .log): per turn, box times on the PC clock, journal fields, p50, p95 and max, and a verdict against the plan's targets.
// The report's `Speech end -> picture` is row 42.1's acceptance metric: clip end to the picture's first frame, from the
// box's `picture_shown ms=` line (its epoch is that first frame; `ms=` is the picture message to it), beside the box's
// fetch, decode, bytes and cache (picture_fetch_ms, picture_decode_ms, bytes, cache hit/miss). A turn without a picture
// shows `-`.
// --shots <dir> writes one `case-NN.png` per line (1-based) with `adb exec-out screencap -p`, right after that line's
// turn completes, so the picture (which stays 12 s from its first frame) is in the frame for a later accuracy check; the
// directory is created, a failed shot is noted and the run goes on, and no image content is ever uploaded or printed.
// Only lengths, states and timings are printed or written: never a line, a transcript, reply text, an id or a URL.
// A journal that cannot be read leaves the server columns empty. --dry-run prints the plan and runs nothing. adb is $ADB,
// else WinGet's platform-tools, else ANDROID_HOME's, else PATH's (adb itself honours ANDROID_SERIAL); railway is
// $RAILWAY, else the binary behind npm's railway.cmd, else PATH's. A relative --out is taken from where npm was run.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { broadcastResult, uidOf } from './os-shots.mjs';
import { BOX, debugDrive, firstLine, holdPortalLock, lockKey } from './portal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const LOCAL_JOURNALS = ['apps/api/data/v2-journal.log', 'data/v2-journal.log'];

export const DEFAULT_LINES = [
  'Hey Bob, my favourite colour is green.',
  'Hey Bob, what is my favourite colour?',
  'Hey Bob, tell me a very short joke about that colour.',
];
const TURN_TIMEOUT_MS = 45_000;
/** A line's speech end and its box turn's capture end, and a box turn's Listening and its server turn's start. */
const LINE_TO_BOX_MS = 10_000;
const BOX_TO_SERVER_MS = 5_000;
/** Bob speaking within 1.5 s of the end of speech (p50), the server's first audio within 1.2 s (plan section 2). */
const TARGET_BOX_MS = 1500;
const TARGET_SERVER_MS = 1200;
/** Row 42.1's acceptance metric: clip end to the picture's first frame, p50 at most 2.0 s cold (42.1-plan.md). */
const TARGET_PICTURE_MS = 2000;
const QUIET_VOLUME = 30;
const HEY_BOB = /^hey,?\s+bob\b/i;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (isNum(v) ? v : null);

// --- arguments -----------------------------------------------------------------------------------------------------

const typedPath = (path) => resolve(process.env.INIT_CWD || process.cwd(), path);
const ranged = (name, min, max, integer) => (text) => {
  const value = Number(text);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}`);
  }
  return value;
};
const PACKAGE = /^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/;
const packageId = (text) => {
  if (!PACKAGE.test(text)) throw new Error('--package must be an Android package id, like fun.openbob.box.local');
  return text;
};
const oneOf = (name, values) => (text) => {
  if (!values.includes(text)) throw new Error(`${name} must be ${values.join(' or ')}`);
  return text;
};
/** --shots: a directory (created on a real run); an empty path would silently mean the working directory. */
const shotsDir = (text) => {
  if (text.trim() === '') throw new Error('--shots must be a directory path');
  return typedPath(text);
};
const OPTIONS = new Map([
  ['--turns', { field: 'lines', value: (text) => text.split('|').map((l) => l.trim()).filter(Boolean) }],
  ['--volume', { field: 'volume', value: ranged('--volume', 0, 100, true) }],
  ['--gap-s', { field: 'gapS', value: ranged('--gap-s', 0, 600, false) }],
  ['--server', { field: 'server', value: oneOf('--server', ['prod', 'local']) }],
  ['--out', { field: 'out', value: typedPath }],
  ['--shots', { field: 'shots', value: shotsDir }],
  ['--follow-up', { field: 'followUp' }],
  ['--force-loud', { field: 'forceLoud' }],
  ['--inject', { field: 'inject' }],
  ['--dry-run', { field: 'dryRun' }],
  ['--holder', { field: 'holder', value: (text) => text }],
  ['--force-lock', { field: 'forceLock' }],
  ['--package', { field: 'pkg', value: packageId }],
]);

export function parseArgs(argv) {
  const opts = { lines: DEFAULT_LINES, volume: 60, gapS: 1, server: 'prod', out: null, followUp: false, forceLoud: false, inject: false,
    dryRun: false, holder: undefined, forceLock: false, pkg: BOX, shots: null };
  for (let i = 0; i < argv.length; i++) {
    const option = OPTIONS.get(argv[i]);
    if (!option || (option.value && argv[i + 1] === undefined)) throw new Error(`unknown option ${argv[i]}`);
    opts[option.field] = option.value ? option.value(argv[++i]) : true;
  }
  return opts;
}

/** Each line wakes Bob with "Hey Bob"; with --follow-up the lines after the first may ride the follow-up window. */
export function checkLines(lines, followUp) {
  if (lines.length === 0) throw new Error('no lines to speak: pass --turns "Hey Bob, ...|..."');
  lines.forEach((line, i) => {
    if (HEY_BOB.test(line) || (followUp && i > 0)) return;
    throw new Error(`line ${i + 1} does not start with "Hey Bob"${i > 0 ? ': pass --follow-up to omit it' : ''}`);
  });
}

/** The household sleeps from 21:00 to 08:00 (local time): no more than volume 30 then, unless --force-loud. */
export function quietHours(volume, now, forceLoud) {
  const hour = now.getHours();
  if (forceLoud || volume <= QUIET_VOLUME || (hour >= 8 && hour < 21)) return;
  const clock = `${String(hour).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  throw new Error(`it is ${clock} and the household sleeps: use --volume ${QUIET_VOLUME} or lower, or --force-loud`);
}

/** --inject plays nothing on the PC: only a spoken run can wake the household. */
export function nightGuard(opts, now) {
  if (!opts.inject) quietHours(opts.volume, now, opts.forceLoud);
}

const firstOf = (candidates, exists, fallback) => candidates.find((path) => path && exists(path)) ?? fallback;

export function findAdb({ env = process.env, exists = existsSync, platform = process.platform } = {}) {
  const exe = platform === 'win32' ? 'adb.exe' : 'adb';
  return firstOf([env.ADB,
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Microsoft/WinGet/Packages/Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe/platform-tools/adb.exe'),
    env.ANDROID_HOME && join(env.ANDROID_HOME, 'platform-tools', exe)], exists, 'adb');
}

/** npm's railway shim is a .cmd that spawn cannot run without a shell (which would break the filter's quoting): its binary. */
export const findRailway = ({ env = process.env, exists = existsSync } = {}) =>
  firstOf([env.RAILWAY, env.APPDATA && join(env.APPDATA, 'npm/node_modules/@railway/cli/bin/railway.exe')], exists, 'railway');

// --- clock offset --------------------------------------------------------------------------------------------------

/** `echo $EPOCHREALTIME` from the Portal's shell (seconds with a fraction) as epoch ms. */
export function parseEpochRealtime(text) {
  const value = text.trim();
  if (!/^\d+\.\d+$/.test(value)) throw new Error("the Portal's shell did not answer $EPOCHREALTIME with a time");
  return Number(value) * 1000;
}

/** Portal clock minus PC clock, from the sample with the shortest round trip (its midpoint is the best guess). */
export function estimateOffset(samples) {
  if (samples.length === 0) throw new Error('no clock sample from the Portal');
  const best = samples.reduce((a, b) => (b.afterMs - b.beforeMs < a.afterMs - a.beforeMs ? b : a));
  return { offsetMs: Math.round(best.portalMs - (best.beforeMs + best.afterMs) / 2), rttMs: best.afterMs - best.beforeMs };
}

// --- spoken audio --------------------------------------------------------------------------------------------------

/** The chunks of a RIFF WAV as { id: { at, len } }; null when it is not one. */
function wavChunks(buffer) {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  const chunks = {};
  for (let at = 12; at + 8 <= buffer.length; at += 8 + buffer.readUInt32LE(at + 4) + (buffer.readUInt32LE(at + 4) % 2)) {
    chunks[buffer.toString('ascii', at, at + 4)] = { at: at + 8, len: buffer.readUInt32LE(at + 4) };
  }
  return chunks;
}

/**
 * Where the voice starts and ends in the PCM16 WAV SAPI rendered, and the clip's length, in ms. SAPI pads a clip with
 * silence (about 0.8 s after a full stop), so the clip's end is not the speech's end. The threshold follows the peak.
 */
export function voicedSpan(buffer) {
  const chunks = wavChunks(buffer);
  const fmt = chunks?.['fmt '];
  const data = chunks?.data;
  if (!fmt || !data || buffer.readUInt16LE(fmt.at) !== 1 || buffer.readUInt16LE(fmt.at + 14) !== 16) throw new Error('the clip is not a PCM16 WAV');
  const channels = buffer.readUInt16LE(fmt.at + 2);
  const rate = buffer.readUInt32LE(fmt.at + 4);
  const count = Math.floor(Math.min(data.len, buffer.length - data.at) / 2);
  const level = (k) => Math.abs(buffer.readInt16LE(data.at + 2 * k));
  let peak = 0;
  for (let k = 0; k < count; k++) peak = Math.max(peak, level(k));
  const threshold = Math.max(64, peak / 20);
  if (peak < 64) throw new Error('the clip SAPI rendered is silent');
  let first = 0;
  while (level(first) <= threshold) first++;
  let last = count - 1;
  while (level(last) <= threshold) last--;
  const ms = (k) => (1000 * Math.floor(k / channels)) / rate;
  return { startMs: ms(first), endMs: ms(last + channels), totalMs: ms(count) };
}

// --- box log -------------------------------------------------------------------------------------------------------

const LOGCAT = /^\s*(\d+\.\d+)\s+\d+\s+\d+\s+[VDIWEF]\s+BobBox\s*:\s(.*)$/;
/** The same with `-v epoch -v uid`: the app's uid before the pid. */
const LOGCAT_UID = /^\s*(\d+\.\d+)\s+(\S+)\s+\d+\s+\d+\s+[VDIWEF]\s+BobBox\s*:\s(.*)$/;
const WAKE = /^wake word heard(?: verified=(\w+) took_ms=(\d+))?/;
const STATE = /^state (\w+) -> (\w+)/;
const CAPTURE = /^turn capture ended by=(\w+)/;
/** The picture's first frame; its epoch is that frame, `ms` is the picture message to it (row 42.1). */
const PICTURE_SHOWN = /^picture_shown ms=(\d+)\b/;
/** The picture closed without ever drawing. */
const PICTURE_FAILED = /^picture_failed\b/;
/** The box's fetch and decode of the picture, with its size and whether its cache had it. */
const PICTURE_FETCH = /^picture_fetch_ms=(\d+) picture_decode_ms=(\d+) bytes=(\d+) cache=(hit|miss)\b/;
const PICTURE_KINDS = new Set(['picture_shown', 'picture_failed', 'picture_fetch']);

function boxEvent(ms, message) {
  const wake = WAKE.exec(message);
  if (wake) return { ms, kind: 'wake', verified: wake[1] ? wake[1] === 'true' : null, tookMs: wake[2] ? Number(wake[2]) : null };
  const state = STATE.exec(message);
  if (state) return { ms, kind: 'state', from: state[1], to: state[2] };
  const capture = CAPTURE.exec(message);
  if (capture) return { ms, kind: 'capture', by: capture[1] };
  const shown = PICTURE_SHOWN.exec(message);
  if (shown) return { ms, kind: 'picture_shown', shownMs: Number(shown[1]) };
  if (PICTURE_FAILED.test(message)) return { ms, kind: 'picture_failed' };
  const fetch = PICTURE_FETCH.exec(message);
  return fetch ? { ms, kind: 'picture_fetch', fetchMs: Number(fetch[1]), decodeMs: Number(fetch[2]), bytes: Number(fetch[3]),
    cache: fetch[4] } : null;
}

/**
 * Bob's wake, capture-end, state and picture lines from `logcat -v epoch -s BobBox`, with epoch ms on the Portal's clock.
 * With `uid` the log is `-v epoch -v uid` and only that app's lines count.
 */
export function parseBoxLog(text, uid = null) {
  const lines = text.split(/\r?\n/);
  const matches = uid === null ? lines.map((line) => LOGCAT.exec(line))
    : lines.map((line) => LOGCAT_UID.exec(line)).map((m) => (m && m[2] === String(uid) ? [m[0], m[1], m[3]] : null));
  return matches.map((m) => m && boxEvent(Math.round(Number(m[1]) * 1000), m[2])).filter(Boolean);
}

/** A verified wake, or Listening without one (a follow-up), opens a turn once the last one is done with it. */
function opensTurn(turn, e) {
  const done = !turn || turn.readyMs !== null;
  if (e.kind === 'wake') return e.verified !== false && (done || turn.listeningMs !== null);
  return e.kind === 'state' && e.to === 'Listening' && (done || turn.thinkingMs !== null);
}

const newTurn = (e) => ({ wakeMs: e.kind === 'wake' ? e.ms : null, verifyMs: e.kind === 'wake' ? e.tookMs : null, listeningMs: null,
  captureEndMs: null, captureBy: null, thinkingMs: null, speakingMs: null, speakEndMs: null, readyMs: null,
  pictureMs: null, pictureShownMs: null, pictureFailed: null, pictureFetchMs: null, pictureDecodeMs: null, pictureBytes: null,
  pictureCache: null });

/** The first of each moment wins; a picture shown just after Ready still belongs to the turn it answers. */
function record(turn, e) {
  if (e.kind === 'capture') {
    turn.captureEndMs ??= e.ms;
    turn.captureBy ??= e.by;
  }
  if (e.kind === 'picture_shown') {
    turn.pictureMs ??= e.ms;
    turn.pictureShownMs ??= e.shownMs;
    return;
  }
  if (e.kind === 'picture_failed') {
    turn.pictureFailed ??= true;
    return;
  }
  if (e.kind === 'picture_fetch') {
    turn.pictureFetchMs ??= e.fetchMs;
    turn.pictureDecodeMs ??= e.decodeMs;
    turn.pictureBytes ??= e.bytes;
    turn.pictureCache ??= e.cache;
    return;
  }
  if (e.kind !== 'state') return;
  const field = { Listening: 'listeningMs', Thinking: 'thinkingMs', Speaking: 'speakingMs', Ready: 'readyMs' }[e.to];
  if (field) turn[field] ??= e.ms;
  if (e.from === 'Speaking') turn.speakEndMs ??= e.ms;
}

/**
 * The box's turns: each from its wake (or follow-up Listening) to its `-> Ready`, times on the Portal's clock. A
 * follow-up window that never reached Thinking (it heard nothing) is the tail of the turn before it, which ends at its Ready.
 */
export function boxTurns(events) {
  const turns = [];
  let turn = null;
  for (const e of events) {
    if (turn && (turn.readyMs === null || PICTURE_KINDS.has(e.kind))) record(turn, e);
    if (!opensTurn(turn, e)) continue;
    turn = newTurn(e);
    turns.push(turn);
    record(turn, e);
  }
  const kept = [];
  for (const t of turns) {
    const before = kept.at(-1);
    if (before && t.wakeMs === null && t.thinkingMs === null) before.readyMs ??= t.readyMs;
    else kept.push(t);
  }
  return kept;
}

/** Whether the box finished the turn after `sinceMs` (Portal clock): Ready, or with --follow-up Bob done speaking. */
export const doneSince = (events, sinceMs, followUp) => events.some((e) => e.ms >= sinceMs && e.kind === 'state'
  && (e.to === 'Ready' || (followUp && e.from === 'Speaking')));

// --- server journal ------------------------------------------------------------------------------------------------

/** What each journal event adds to its turn (docs/log-reference.md); a later agent run replaces an earlier one. */
const READERS = {
  'v2.turn_started': (t, e) => { t.startMs = Date.parse(e.ts); },
  'v2.turn_end_of_turn': (t, e) => {
    if (t.eotSent && e.sent !== true) return;
    t.eotSent = e.sent === true;
    Object.assign(t, { audioMs: num(e.audio_ms), silenceMs: num(e.silence_ms) });
  },
  'v2.turn_stage_stt_completed': (t, e) => { t.sttMs = num(e.duration_ms); },
  'v2.turn_stage_agent_completed': (t, e) => Object.assign(t, { prepMs: num(e.prep_ms), modelMs: num(e.model_ms),
    agentMs: num(e.duration_ms), replyChars: num(e.reply_chars) }),
  'v2.turn_completed': (t, e) => Object.assign(t, { firstTokenMs: num(e.first_token_ms), firstAudioMs: num(e.first_audio_ms),
    speculation: typeof e.speculation === 'string' ? e.speculation : null, savedMs: num(e.saved_ms), toolCalls: num(e.tool_calls) }),
};
export const JOURNAL_EVENTS = Object.keys(READERS);

const emptyServerTurn = () => ({ startMs: null, audioMs: null, silenceMs: null, sttMs: null, prepMs: null, modelMs: null, agentMs: null,
  replyChars: null, firstTokenMs: null, firstAudioMs: null, speculation: null, savedMs: null, toolCalls: null });

function parseLine(line) {
  try {
    const entry = JSON.parse(line);
    return entry && typeof entry === 'object' && typeof entry.turn_id === 'string' && READERS[entry.event] ? entry : null;
  } catch {
    return null;
  }
}

/**
 * The server's turns in a journal (JSON lines: the local file or `railway logs --json`), in start order. Only the numbers
 * the report needs are read: never an id beyond grouping, a user, text or a URL.
 */
export function parseJournal(text) {
  const turns = new Map();
  for (const entry of text.split(/\r?\n/).filter((l) => l.includes('turn_id')).map(parseLine).filter(Boolean)) {
    if (!turns.has(entry.turn_id)) turns.set(entry.turn_id, { ...emptyServerTurn(), eotSent: false });
    READERS[entry.event](turns.get(entry.turn_id), entry);
  }
  return [...turns.values()].filter((t) => isNum(t.startMs)).sort((a, b) => a.startMs - b.startMs)
    .map(({ eotSent, ...turn }) => turn);
}

// --- matching and the report ---------------------------------------------------------------------------------------

/** For each of `as` in order, the nearest unused one of `bs` within `maxMs` by their keys, or null. */
export function pairNearest(as, bs, keyA, keyB, maxMs) {
  const used = new Set();
  return as.map((a) => {
    const at = a == null ? null : keyA(a);
    if (!isNum(at)) return null;
    let best = -1;
    bs.forEach((b, i) => {
      const gap = Math.abs(keyB(b) - at);
      if (!used.has(i) && gap <= maxMs && (best < 0 || gap < Math.abs(keyB(bs[best]) - at))) best = i;
    });
    if (best < 0) return null;
    used.add(best);
    return bs[best];
  });
}

const between = (from, to) => (isNum(from) && isNum(to) ? Math.round(to - from) : null);
const boxKey = (t) => t.captureEndMs ?? t.thinkingMs ?? t.listeningMs;

function row(spoken, i, box, server, offsetMs) {
  const pc = (ms) => (isNum(ms) ? ms - offsetMs : null);
  return { turn: i + 1, chars: spoken.chars, verifyMs: box?.verifyMs ?? null,
    endToEot: between(spoken.endMs, pc(box?.captureEndMs)), captureBy: box ? box.captureBy : 'not heard',
    serverFirstAudio: server?.firstAudioMs ?? null, thinkToSpeak: between(box?.thinkingMs, box?.speakingMs),
    endToSpeak: between(spoken.endMs, pc(box?.speakingMs)), speaking: between(box?.speakingMs, box?.speakEndMs),
    endToPicture: between(spoken.endMs, pc(box?.pictureMs)), picture: box?.pictureMs != null ? 'shown' : box?.pictureFailed ? 'failed' : null,
    pictureShownMs: box?.pictureShownMs ?? null, pictureFetchMs: box?.pictureFetchMs ?? null,
    pictureDecodeMs: box?.pictureDecodeMs ?? null, pictureBytes: box?.pictureBytes ?? null, pictureCache: box?.pictureCache ?? null,
    wakeToReady: between(box?.wakeMs ?? box?.listeningMs, box?.readyMs), server };
}

/**
 * One row per spoken line: `spoken` on the PC clock, `box` turns on the Portal's (offsetMs = Portal minus PC), `server`
 * turns on the server's. A line meets the box turn whose capture ended nearest its speech end; a box turn meets the
 * server turn that started nearest its Listening (the Portal and the server both keep network time).
 */
export function turnRows({ spoken, box, server, offsetMs }) {
  const boxFor = pairNearest(spoken, box, (s) => s.endMs + offsetMs, boxKey, LINE_TO_BOX_MS);
  const serverFor = pairNearest(boxFor, server, (t) => t.listeningMs, (s) => s.startMs, BOX_TO_SERVER_MS);
  return spoken.map((s, i) => row(s, i, boxFor[i], serverFor[i], offsetMs));
}

export function median(values) {
  const sorted = values.filter(isNum).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
/** The nearest-rank 95th percentile of the non-null `values` (the value at ceil(95 n / 100)), or null when there are none. */
export function p95(values) {
  const sorted = values.filter(isNum).sort((a, b) => a - b);
  return sorted.length === 0 ? null : sorted[Math.ceil((95 * sorted.length) / 100) - 1];
}
const max = (values) => (values.some(isNum) ? Math.max(...values.filter(isNum)) : null);

/** [heading, read, summarised (p50, p95 and max)] */
const TIMING = [
  ['Turn', (r) => r.turn], ['Chars', (r) => r.chars], ['Wake verify', (r) => r.verifyMs],
  ['Speech end -> EOT', (r) => r.endToEot, true], ['EOT by', (r) => r.captureBy],
  ['Server first audio', (r) => r.serverFirstAudio, true], ['Think -> speak', (r) => r.thinkToSpeak, true],
  ['Speech end -> Bob speaks', (r) => r.endToSpeak, true], ['Speaking', (r) => r.speaking, true],
  ['Speech end -> picture', (r) => r.endToPicture, true], ['Picture', (r) => r.picture],
  ['Message -> frame', (r) => r.pictureShownMs, true], ['Fetch', (r) => r.pictureFetchMs, true],
  ['Decode', (r) => r.pictureDecodeMs, true], ['Bytes', (r) => r.pictureBytes], ['Cache', (r) => r.pictureCache],
  ['Wake -> Ready', (r) => r.wakeToReady, true],
];
const fromServer = (field) => (r) => r.server?.[field] ?? null;
const JOURNAL = [
  ['Turn', (r) => r.turn],
  ...[['Audio', 'audioMs'], ['Silence', 'silenceMs'], ['STT', 'sttMs'], ['Prep', 'prepMs'], ['Model', 'modelMs'], ['Agent', 'agentMs'],
    ['First token', 'firstTokenMs'], ['First audio', 'firstAudioMs']].map(([heading, field]) => [heading, fromServer(field), true]),
  ['Speculation', fromServer('speculation')], ['Saved', fromServer('savedMs'), true], ['Reply chars', fromServer('replyChars'), true],
  ['Tool calls', fromServer('toolCalls')],
];

const cell = (value) => {
  if (value == null) return '-';
  return typeof value === 'number' ? String(Math.round(value)) : value;
};
const tableRow = (cells) => `| ${cells.join(' | ')} |`;
function table(columns, rows) {
  const summary = (name, of) => tableRow(columns.map(([, read, summarised], i) => {
    if (i === 0) return name;
    return summarised ? cell(of(rows.map(read))) : '';
  }));
  return [tableRow(columns.map(([heading]) => heading)), tableRow(columns.map(() => '---')),
    ...rows.map((r) => tableRow(columns.map(([, read]) => cell(read(r))))), summary('p50', median), summary('p95', p95),
    summary('max', max)].join('\n');
}

const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
const against = (ms, target) => `${seconds(ms)}, target <= ${target / 1000} s: ${ms <= target ? 'MET' : 'MISSED'}`;

export function verdict(rows) {
  const box = median(rows.map((r) => r.endToSpeak));
  if (box === null) return 'Verdict: Bob never started speaking, so there is nothing to compare with the 1.5 s target.';
  const server = median(rows.map((r) => r.serverFirstAudio));
  const picture = median(rows.map((r) => r.endToPicture));
  const shown = rows.filter((r) => isNum(r.endToPicture)).length;
  const pictureVerdict = picture === null ? '' : `; speech end -> picture p50 ${against(picture, TARGET_PICTURE_MS)} (${shown} shown)`;
  return `Verdict: speech end -> Bob speaking p50 ${against(box, TARGET_BOX_MS)}; server first audio p50 ` +
    `${server === null ? 'unknown' : against(server, TARGET_SERVER_MS)}${pictureVerdict}.`;
}

export function formatReport(rows, { stamp, server, volume, followUp, offset, shots }) {
  return [`# Bob conversation timing, ${stamp}`, '',
    `Server ${server}; ${rows.length} line(s) at volume ${volume}; follow-up ${followUp ? 'on' : 'off'}; PC-Portal clock offset ` +
    `${offset.offsetMs} ms (Portal minus PC, shortest round trip ${offset.rttMs} ms). Box times are on the PC clock, all in ms. ` +
    'Server first audio is the journal\'s first_audio_ms: turn end at the server to its first audio frame. Speech end -> picture ' +
    'is clip end to the picture\'s first frame (the box\'s picture_shown line); Message -> frame is that line\'s ms, the picture ' +
    'message to its first frame; Fetch, Decode, Bytes and Cache are the box\'s picture_fetch_ms, picture_decode_ms, bytes and ' +
    'hit/miss. p50 and p95 summarise the non-empty cells, max is the largest.',
    ...(shots ? [`Screenshots: ${shots} (case-NN.png after each turn's wait; the picture stays 12 s from its first frame).`] : []), '',
    table(TIMING, rows), '', '## Server journal (ms)', '', table(JOURNAL, rows), '', verdict(rows), ''].join('\n');
}

// --- the run -------------------------------------------------------------------------------------------------------

const shown = (args) => args.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ');
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const EPOCH = ['shell', 'echo $EPOCHREALTIME'];
/** Bob's log from now on; `-v epoch -v uid` so the run keeps only its package's lines (parseBoxLog). */
export const LOGCAT_ARGS = ['logcat', '-T', '1', '-v', 'epoch', '-v', 'uid', '-s', 'BobBox'];
const stampOf = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('') + '-' +
  [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
const railwayArgs = (sinceMs) => ['logs', '-s', 'bob', '--json', '--since', new Date(sinceMs).toISOString(), '-n', '2000',
  '--filter', JOURNAL_EVENTS.map((e) => `@event:${e}`).join(' OR ')];
const waitFor = (followUp) => (followUp ? 'Bob to stop speaking' : '-> Ready');

function plan(opts, out) {
  return ['dry run: nothing runs; the plan is', `$ adb ${shown(EPOCH)}   (3 times; the shortest round trip sets the clock offset)`,
    `$ adb ${shown(UID_OF(opts.pkg))}   (${opts.pkg}'s uid: the log keeps only its lines)`,
    `$ adb ${shown(LOGCAT_ARGS)}`,
    ...opts.lines.map((line, i) => `line ${i + 1} (${line.length} chars): ${opts.inject ? `render a 16 kHz clip at volume ${opts.volume}, ` +
      "play it into Bob's mic" : `speak at volume ${opts.volume}`}, then wait for ${waitFor(opts.followUp)} (${TURN_TIMEOUT_MS / 1000} s ` +
      `at most), then ${opts.gapS} s`),
    ...(opts.inject ? [`$ adb ${shown(PUSH('<clip>'))}`, `$ adb ${shown(copyIn(opts.pkg))}`, `$ adb ${shown(injectArgs(CLIP, opts.pkg))}`, '(for each line)'] : []),
    ...(opts.shots ? [`$ adb ${shown(SHOT_ARGS)} > ${relative(ROOT, opts.shots).replaceAll('\\', '/')}/case-NN.png   (after each ` +
      "line's turn completes; the picture stays 12 s from its first frame)"] : []),
    opts.server === 'prod' ? `$ ${shown(['railway', ...railwayArgs(Date.now() - 60_000)])}` : `read the newest of ${LOCAL_JOURNALS.join(', ')}`,
    `would write ${relative(ROOT, out)} and Bob's log beside it${opts.shots ? `, and screenshots in ${relative(ROOT, opts.shots)}` : ''}`];
}

function adbSync(adb, args) {
  const run = spawnSync(adb, args, { encoding: 'utf8' });
  if (run.error) throw new Error(`adb not found (${run.error.code}): set ADB to adb.exe or install Android platform-tools`);
  if (run.status !== 0) throw new Error(`adb ${shown(args)} failed (exit ${run.status}): ${(run.stderr || '').trim().split(/\r?\n/)[0]}`);
  return run.stdout;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
export const SHOT_ARGS = ['exec-out', 'screencap', '-p'];
export const shotName = (n) => `case-${String(n).padStart(2, '0')}.png`;

/**
 * --shots: `adb exec-out screencap -p` into `dir` as case-NN.png, for a reviewer's accuracy check. Its bytes are kept
 * local: never uploaded or printed. Null when the Portal gave no PNG, so the run goes on with a note.
 */
export function screenshot(adb, dir, n, run = spawnSync) {
  let shot;
  try {
    shot = run(adb, SHOT_ARGS, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
  const png = shot.stdout;
  if (shot.error || shot.status !== 0 || !Buffer.isBuffer(png) || !png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return null;
  const file = join(dir, shotName(n));
  try {
    writeFileSync(file, png);
  } catch {
    return null;
  }
  return file;
}

function measureOffset(adb) {
  const samples = [0, 1, 2].map(() => {
    const beforeMs = Date.now();
    const portalMs = parseEpochRealtime(adbSync(adb, EPOCH));
    return { beforeMs, portalMs, afterMs: Date.now() };
  });
  return estimateOffset(samples);
}

/**
 * SAPI renders the line (passed in the environment, never on a command line) to a WAV, which is then played; it prints
 * the PC ms the playback started. Speak() itself returns only after the clip's trailing silence.
 */
const RENDER = 'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = 0; ' +
  '$s.Volume = [int]$env:CONVERSE_VOLUME; ';
const SAPI = RENDER + '$s.SetOutputToWaveFile($env:CONVERSE_WAV); $s.Speak($env:CONVERSE_LINE); $s.Dispose(); ' +
  '$p = New-Object System.Media.SoundPlayer($env:CONVERSE_WAV); $p.Load(); $a = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); ' +
  '$p.PlaySync(); $p.Dispose(); "played $a"';
/** --inject: the same voice rendered as Bob's mic stream hears (16 kHz mono PCM16), never played on the PC. */
const SAPI_16K = RENDER + '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, ' +
  '[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); ' +
  '$s.SetOutputToWaveFile($env:CONVERSE_WAV, $f); $s.Speak($env:CONVERSE_LINE); $s.Dispose(); "rendered"';

/** Where --inject puts each clip: pushed to the shell's tmp, then copied into Bob's files dir, which the driver reads. */
const DEVICE_TMP = '/data/local/tmp/bob-hear.wav';
const CLIP = 'bob-hear.wav';
const PUSH = (file) => ['push', file, DEVICE_TMP];
export const copyIn = (pkg = BOX) => ['shell', 'run-as', pkg, 'cp', DEVICE_TMP, `files/${CLIP}`];
/** The `adb` arguments that play the clip at `path` (in package `pkg`'s files dir) into his mic stream. */
export const injectArgs = (path, pkg = BOX) => ['shell', ...debugDrive(pkg), '--es', 'hear', path];
const UID_OF = (pkg) => ['shell', 'pm', 'list', 'packages', '-U', pkg];

/** Throws unless a debug build's driver took the clip, from `am broadcast`'s output. */
export function injected(text) {
  const result = broadcastResult(text);
  if (!result) throw new Error(`am broadcast did not complete: ${firstLine(text)}`);
  if (result.code === 0) throw new Error('no debug build answered: install one (npm run portal:install -- --apk <debug apk>)');
  if (result.code !== 1) throw new Error(`Bob refused the clip: ${result.data ?? 'no reason'}`);
}

/**
 * Runs a SAPI script on line `n` with its WAV at a temporary path; `use(stdout, file, code)` reads the result before the WAV
 * is deleted.
 */
function sapi(script, line, volume, n, use) {
  const file = join(tmpdir(), `bob-converse-${process.pid}-${n}.wav`);
  return new Promise((done, fail) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, CONVERSE_LINE: line, CONVERSE_VOLUME: String(volume), CONVERSE_WAV: file } });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.on('error', (error) => fail(new Error(`PowerShell could not start (${error.code}): SAPI needs Windows`)));
    child.on('close', (code) => {
      try {
        done(use(stdout, file, code));
      } catch (error) {
        fail(error);
      } finally {
        rmSync(file, { force: true });
      }
    });
  });
}

/** Speaks a line; its start and end are the voice's, on the PC clock (the PC's own output latency is not measured). */
const speak = (line, volume, n) => sapi(SAPI, line, volume, n, (stdout, file, code) => {
  const m = /played (\d+)/.exec(stdout);
  if (!m) throw new Error(`SAPI did not speak line ${n} (exit ${code})`);
  const span = voicedSpan(readFileSync(file));
  return { chars: line.length, startMs: Number(m[1]) + span.startMs, endMs: Number(m[1]) + span.endMs };
});

/**
 * --inject: plays a line into Bob's mic stream through the debug driver; its start and end are the voice's from the moment
 * the driver took the clip (on the PC clock; the clip starts at the stream's next 10 ms chunk).
 */
const inject = (line, volume, n, adb, pkg) => sapi(SAPI_16K, line, volume, n, (stdout, file, code) => {
  if (!/rendered/.test(stdout)) throw new Error(`SAPI did not render line ${n} (exit ${code})`);
  const span = voicedSpan(readFileSync(file));
  adbSync(adb, PUSH(file));
  adbSync(adb, copyIn(pkg));
  injected(adbSync(adb, injectArgs(CLIP, pkg)));
  const tookMs = Date.now();
  return { chars: line.length, startMs: tookMs + span.startMs, endMs: tookMs + span.endMs };
});

function readJournal(opts, sinceMs) {
  if (opts.server === 'prod') {
    const run = spawnSync(findRailway(), railwayArgs(sinceMs), { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (run.error || run.status !== 0) throw new Error(`railway logs failed (${run.error?.code ?? `exit ${run.status}`}): is the CLI logged in and linked?`);
    return run.stdout;
  }
  const found = LOCAL_JOURNALS.map((p) => resolve(ROOT, p)).filter(existsSync).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (found.length === 0) throw new Error(`no local journal at ${LOCAL_JOURNALS.join(' or ')}: is the local server running from this checkout?`);
  return readFileSync(found[0], 'utf8');
}

/**
 * Railway shows a line a few seconds after it is written: read again (up to 3 times) until every heard turn is there.
 * A journal that cannot be read leaves the server columns empty rather than losing the box's run.
 */
async function serverTurns(opts, sinceMs, heard) {
  let turns = [];
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (opts.server === 'prod') await sleep(10_000);
      turns = parseJournal(readJournal(opts, sinceMs)).filter((t) => t.startMs >= sinceMs);
      if (opts.server === 'local' || turns.filter((t) => t.firstAudioMs !== null).length >= heard) break;
    }
  } catch (error) {
    console.error(`portal: ${error.message}; the report has no server columns`);
  }
  return turns;
}

async function speakAll(opts, offset, boxLog, adb, uid) {
  const spoken = [];
  for (const [i, line] of opts.lines.entries()) {
    const said = await (opts.inject ? inject(line, opts.volume, i + 1, adb, opts.pkg) : speak(line, opts.volume, i + 1));
    spoken.push(said);
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    while (!doneSince(parseBoxLog(boxLog(), uid), said.startMs + offset.offsetMs, opts.followUp) && Date.now() < deadline) await sleep(250);
    const waited = Date.now() >= deadline ? `no ${waitFor(opts.followUp)} within ${TURN_TIMEOUT_MS / 1000} s; going on` : 'box done';
    const shot = opts.shots ? screenshot(adb, opts.shots, i + 1) : null;
    const shotNote = opts.shots ? `; ${shot ? `screenshot ${shotName(i + 1)}` : 'screenshot failed, going on'}` : '';
    console.log(`line ${i + 1}/${opts.lines.length} (${said.chars} chars): spoken in ${seconds(said.endMs - said.startMs)}; ${waited}${shotNote}`);
    await sleep(opts.gapS * 1000);
  }
  return spoken;
}

async function converse(opts, adb, out) {
  if (opts.shots) mkdirSync(opts.shots, { recursive: true });
  const uid = uidOf(adbSync(adb, UID_OF(opts.pkg)), opts.pkg);
  if (!uid) throw new Error(`${opts.pkg} is not installed`);
  const offset = measureOffset(adb);
  console.log(`PC-Portal clock offset ${offset.offsetMs} ms (shortest round trip ${offset.rttMs} ms)`);
  const startMs = Date.now();
  const logcat = spawn(adb, LOGCAT_ARGS);
  logcat.on('error', (error) => console.error(`portal: adb logcat failed (${error.code})`));
  const stopLogcat = () => logcat.kill();
  process.on('exit', stopLogcat);
  let log = '';
  logcat.stdout.on('data', (chunk) => { log += chunk; });
  await sleep(1000);
  let spoken;
  try {
    spoken = await speakAll(opts, offset, () => log, adb, uid);
  } finally {
    stopLogcat();
  }
  const box = boxTurns(parseBoxLog(log, uid).filter((e) => e.ms >= startMs + offset.offsetMs));
  const server = await serverTurns(opts, startMs - 5000, box.filter((t) => t.speakingMs !== null).length);
  const report = formatReport(turnRows({ spoken, box, server, offsetMs: offset.offsetMs }),
    { stamp: new Date(startMs).toLocaleString(), server: opts.server, volume: opts.volume, followUp: opts.followUp, offset,
      shots: opts.shots });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, report);
  writeFileSync(out.replace(/\.md$/, '') + '.log', log);
  console.log(`\n${report}\nwrote ${relative(ROOT, out)} and Bob's log beside it` +
    `${opts.shots ? `; screenshots in ${relative(ROOT, opts.shots)}` : ''}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  checkLines(opts.lines, opts.followUp);
  nightGuard(opts, new Date());
  const out = opts.out ?? resolve(ROOT, `data/portal/qa/converse-${stampOf(new Date())}.md`);
  if (opts.dryRun) {
    for (const line of plan(opts, out)) console.log(line);
    return;
  }
  const adb = findAdb();
  // A spoken run drives the Portal: it takes the lock (portal.mjs, "one driver at a time"); a dry run does not.
  const hardware = adbSync(adb, ['shell', 'getprop', 'ro.serialno']).trim();
  holdPortalLock({ key: lockKey(hardware, process.env.ANDROID_SERIAL), holder: opts.holder, command: 'converse.mjs', force: opts.forceLock });
  await converse(opts, adb, out);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`portal: ${error.message}`);
    process.exit(error.exitCode ?? 1);
  });
}
