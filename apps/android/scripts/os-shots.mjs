// Drive every Bob screen on a Portal Go or the Android 10 emulator with no server, and capture it: screenshots, a screen
// recording, frame times and Bob's log (docs/plans/portal-bob-os-plan.md, "Validation tooling").
//
//   npm run portal:shots --workspace @bob/android -- install
//   npm run portal:shots --workspace @bob/android -- run <scenario> [--record] [--out <dir>] [--force-loud]
//   npm run portal:shots --workspace @bob/android -- frames <scenario> [--record] [--out <dir>] [--force-loud]
//   npm run portal:shots --workspace @bob/android -- record <seconds> [--out <dir>]
//   npm run portal:shots --workspace @bob/android -- logs [--out <dir>]
//   npm run portal:shots --workspace @bob/android -- link on|off
//   npm run portal:shots --workspace @bob/android -- walk <step...> [--out <dir>]
//   any command: [--serial <id>] (else ANDROID_SERIAL, else adb's one device) [--any] [--package <id>]
//   install, run, frames, link and walk also: [--holder <name>] [--force-lock] (they take the Portal's lock: portal.mjs)
//   run and frames also: [--live]; run also [--pin <epochMs>] (the drift check, plan 41.5: the debug DebugClock pinned to
//   that time before the steps, Bob frozen at phase 0 for each shot and live again after it, unfrozen and unpinned at the end;
//   --pin is for the mock emulator only: it needs --mock --serial emulator-<port>, else run refuses)
//
// <scenario> is a JSON file (a path from where npm ran) or the name of one in scripts/scenarios. Bob is driven through
// the debug build's DebugDriver (an `am broadcast` receiver only adb's shell may call, app/src/debug), so `install` puts
// it on first (npm run install:device, which refuses a build without the Hey Bob model and clears a link-off switch an
// interrupted run left, then the mic on an emulator and a fresh Bob). `run` clears such a switch too, turns Bob's link
// off and restarts him (a fresh Bob at Connecting who reaches no server and whom no sample message can unpair), waits
// until he takes input and runs the steps; then, also when a step failed, it turns the link back on and restarts him
// before it writes an index.md with the shots inline and his log (a log that cannot be read fails the run, with Bob
// already back). `frames` is a run that also reads every frame's time (dumpsys gfxinfo framestats) and judges them
// against the budget (exit 1 when over it); --record films the steps. `record` films the live screen; it refuses while
// a pairing code is showing (his last state in his log is Pairing), and when his log cannot tell what he shows.
// Out: data/portal/qa/os-<scenario>-<yyyymmdd-hhmmss>/ (git-ignored) unless --out.
//
// `walk` is a hand walk over adb of the live Bob (his link stays on, nothing restarts him), each step checked first:
// tap:x,y  hold:x,y,ms  swipe:x1,y1,x2,y2,ms  key:NAME  wait:seconds (at most 60)  shot:name (a screenshot of whoever is
// in front, its time printed)  focus (the focused window)  log (Bob's last 6 lines, without ui frame, control and update
// check lines)  gate (answers the grown-up gate)  gate-confirm:yes|no (the gate, then the confirm card it opens)
// gate-maybe (the gate when its card shows; a gate passed seconds ago stays open, so no card skips instead of failing)
// text:words (typed into the focused field by `input text`, spaces sent as %s; only letters, digits, spaces and . , _ @ +
// = / : - so the device shell never reads it as syntax)  confirm:x,y,yes|no (taps x,y, which opens a confirm card, and
// its yes or no in the same adb shell command, as the card drops a tap from a fresh adb call). It writes index.md
// listing the steps, what each saw and the shots. The gate's sum is random outside a driven run and uiautomator dump fails on the Portal ("could not get idle state"), so `gate` reads it with Windows' own OCR
// (gate-ocr.ps1, ~1 s), taps the answer on the pad in one adb shell command and checks the card closed (gate-<n>.png,
// gate-<n>-after.png), all inside the card's 30 s; a sum it cannot read fails the walk, never a guess. A confirm card
// drops a tap sent from a later adb call, so gate-confirm taps its yes or no in the digits' own shell command.
// Out: data/portal/qa/os-walk-<yyyymmdd-hhmmss>/ unless --out.
//
// --package drives another build of Bob: org.openbob.box.local, the local test build that npm run portal:local installs
// (it is never HOME, so he is always restarted by his own activity, and `install` is portal:local's `up`). --live keeps
// his link on: the server's own messages reach him (a paired local Bob against the PC's server), so the scenario's
// `msg` steps are skipped and listed as such; everything else runs as usual.
//
// It refuses a device that is neither a Portal Go nor an emulator unless --any, and a scenario that makes Bob chime or
// ring from 21:00 to 08:00 unless --force-loud: the household sleeps. run and frames take --mock only with an
// --serial emulator-<port>: the mock emulator has no audio and no household, so it skips the quiet hours, the
// household's volume and brightness give-back and its pending file, and a hardware scenario's real_audio step (one log
// line says so): mock shots are never audio evidence. Any other serial keeps every household rule. adb is found as
// portal:converse finds it ($ADB, else WinGet's platform-tools, else ANDROID_HOME's, else PATH's).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAdb } from './converse.mjs';
import { adbRunner, BOX, component, debugDrive, firstLine, FOCUS, focusOf, holdPortalLock, isObject, listsAlias, lockKey, stampOf, streamVolume } from './portal.mjs';

export { stampOf, streamVolume };

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const APP = resolve(HERE, '..');
export const SCENARIOS = resolve(HERE, 'scenarios');
/** What npm run install:device installs (apps/android/package.json). */
const DEBUG_APK = resolve(APP, 'app/build/outputs/apk/debug/app-debug.apk');
/** npm with no shell, as scripts/bob.mjs runs it: npm_execpath when npm started this script, else the npm node ships. */
const NPM_CLI = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');

/** DebugDriver's answer to a taken input (`am broadcast` prints it); 2 is refused with the reason, 0 nobody answered. */
const TAKEN = 1;
const NO_DRIVER = 'no DebugDriver answered: this Bob is not a debug build with the driver ' +
  '(npm run build --workspace @bob/android, then npm run portal:shots --workspace @bob/android -- install)';
/** DebugBus.EVENTS' names, in its order (os-shots.test.mjs reads DebugBus.kt to keep them equal). */
export const EVENTS = ['tap', 'wake', 'speech_end', 'no_speech', 'playback_drained', 'brighten', 'socket_open', 'socket_closed'];
/** The Portal's 60 Hz: a frame within one refresh at the 95th percentile, and none that misses two. */
export const BUDGET = { p95Ms: 16.7, maxMs: 33 };

const QUERY_HOME = ['shell', 'cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'];
const START_HOME = ['shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'];
/** The Bob this run drives: --package, else the household's. */
const boxOf = (ctx) => ctx.box ?? BOX;
const startMain = (pkg) => ['shell', 'am', 'start', '-n', component(pkg, 'MainActivity')];
const grantMic = (pkg) => ['shell', 'pm', 'grant', pkg, 'android.permission.RECORD_AUDIO'];
/** Android's "Viewing full screen" hint would cover a fresh emulator's shots: pre-confirmed there only (a Portal's settings stay as provision left them). */
const PRECONFIRM = ['shell', 'settings', 'put', 'global', 'policy_control', "'immersive.preconfirms=*'"];
const LOG_FILTER = ['-s', 'BobBox:*', 'AndroidRuntime:E'];

/** `pm list packages -U <pkg>`'s uid for exactly `pkg`, or null when it is not installed. */
export function uidOf(text, pkg) {
  return new RegExp(`^package:${pkg.replaceAll('.', '\\.')} uid:(\\d+)\\s*$`, 'm').exec(text)?.[1] ?? null;
}

/**
 * Bob's log (`args` before the filter: `-t <since>`). Another build (--package) logs under the same tag as the
 * household's Bob, who may run beside it: its lines only, by its app's uid (`-v uid`).
 */
export function bobLog(ctx, args = []) {
  const box = boxOf(ctx);
  if (box === BOX) return ctx.adb(['logcat', '-d', ...args, ...LOG_FILTER]);
  const uid = uidOf(ctx.adb(['shell', 'pm', 'list', 'packages', '-U', box]), box);
  if (!uid) throw new Error(`${box} is not installed`);
  const lines = ctx.adb(['logcat', '-d', '-v', 'uid', ...args, ...LOG_FILTER]).split(/\r?\n/);
  return lines.filter((line) => new RegExp(`^\\S+ \\S+\\s+${uid}\\s`).test(line)).map((line) => `${line}\n`).join('');
}
const MISMATCH = /INSTALL_FAILED_UPDATE_INCOMPATIBLE/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
/** framestats keeps only the last 120 frames (2 s at 60 fps): a run reads it at least this often. */
const FRAME_READ_MS = 1000;
/** Bob takes input this long after his restart at the latest (the wake models load first); asked every PROBE_MS. */
const START_WAIT_MS = 20_000;
const PROBE_MS = 300;
/** A live run's Bob is welcomed by his server this long after his restart at the latest. */
const WELCOME_WAIT_MS = 30_000;
/** Then his first frames and the full-screen switch settle before the first step, the film and the frame count. */
const SETTLE_MS = 1500;
const DEVICE_TMP = '/data/local/tmp';
const BIT_RATE = '4M';
/** screenrecord's own cap: a longer run films its first 180 s. */
const MAX_RECORD_S = 180;

const pad = (n) => String(n).padStart(2, '0');
/** One word for the device's shell, which re-splits what adb sends. */
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const shownPath = (path) => (path.startsWith(ROOT) ? relative(ROOT, path) : path);
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

// --- arguments -----------------------------------------------------------------------------------------------------

const USAGE = 'usage: os-shots.mjs install | run <scenario> [--record] [--out <dir>] [--force-loud] [--mock] | ' +
  'frames <scenario> [--record] [--out <dir>] [--force-loud] [--mock] | record <seconds> [--out <dir>] | logs [--out <dir>] | link on|off | ' +
  'walk <step...> [--out <dir>] (tap:x,y hold:x,y,ms swipe:x1,y1,x2,y2,ms key:NAME wait:seconds shot:name text:words focus log gate gate-maybe gate-confirm:yes|no confirm:x,y,yes|no); ' +
  'any of them: [--serial <id>] [--any] [--package <id>]; run and frames also [--live]; install, run, frames, link and walk also [--holder <name>] [--force-lock]';

/** A scenario the user typed: a path from where npm ran, else the name of a shipped one. */
export function scenarioPath(arg, cwd) {
  const typed = resolve(cwd, arg);
  if (existsSync(typed)) return typed;
  const shipped = resolve(SCENARIOS, `${arg}.json`);
  return existsSync(shipped) ? shipped : typed;
}

function wholeSeconds(text) {
  const seconds = Number(text);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_RECORD_S) throw new Error(`seconds must be a whole number from 1 to ${MAX_RECORD_S}`);
  return seconds;
}

function onOff(text) {
  if (text !== 'on' && text !== 'off') throw new Error('link must be on or off');
  return text === 'on';
}

/** Each command's one argument (and how it is read), and the options it takes besides --serial and --any. */
const COMMANDS = new Map([
  ['install', { options: ['--holder', '--force-lock'] }],
  ['run', { arg: 'a scenario', read: (text, cwd) => ({ scenario: scenarioPath(text, cwd) }), options: ['--record', '--out', '--force-loud', '--live', '--holder', '--force-lock', '--mock', '--pin'] }],
  ['frames', { arg: 'a scenario', read: (text, cwd) => ({ scenario: scenarioPath(text, cwd) }), options: ['--record', '--out', '--force-loud', '--live', '--holder', '--force-lock', '--mock'] }],
  ['record', { arg: 'seconds', read: (text) => ({ seconds: wholeSeconds(text) }), options: ['--out'] }],
  ['logs', { options: ['--out'] }],
  ['link', { arg: 'on or off', read: (text) => ({ on: onOff(text) }), options: ['--holder', '--force-lock'] }],
  ['walk', { arg: 'steps', many: true, read: (texts) => ({ steps: parseWalk(texts) }), options: ['--out', '--holder', '--force-lock'] }],
]);
/** The commands that change the Portal take its lock (portal.mjs, "one driver at a time"); logs and record only read. */
export const takesLock = (opts) => COMMANDS.get(opts.command).options.includes('--force-lock');
const OPTIONS = new Map([
  ['--serial', { field: 'serial', value: (text) => text }],
  ['--any', { field: 'any' }],
  ['--out', { field: 'out', value: (text, cwd) => resolve(cwd, text) }],
  ['--record', { field: 'record' }],
  ['--force-loud', { field: 'forceLoud' }],
  ['--live', { field: 'live' }],
  ['--package', { field: 'box', value: (text) => packageName(text) }],
  ['--holder', { field: 'holder', value: (text) => text }],
  ['--force-lock', { field: 'forceLock' }],
  ['--mock', { field: 'mock' }],
  ['--pin', { field: 'pin', value: (text) => epochMs(text) }],
]);

/** --pin's value: an epoch time in ms, as DebugClock's `pin` takes it. */
function epochMs(text) {
  if (!/^\d{1,15}$/.test(text)) throw new Error(`--pin ${text} is not an epoch time in ms`);
  return Number(text);
}

/** An Android package name, so it is safe as one word in the device's shell. */
function packageName(text) {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i.test(text)) throw new Error(`--package ${text} is not a package name`);
  return text;
}

/** `cwd` is where npm was run (npm passes it as INIT_CWD; the script itself runs in apps/android). */
export function parseArgs(argv, { cwd = process.env.INIT_CWD || process.cwd() } = {}) {
  const [command, ...rest] = argv;
  const spec = COMMANDS.get(command);
  if (!spec) throw new Error(USAGE);
  const opts = { command, frames: command === 'frames', record: false, forceLoud: false, live: false, any: false, serial: undefined, out: null, box: BOX,
    holder: undefined, forceLock: false, mock: false };
  const args = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) args.push(rest[i]);
    else i = readOption(opts, spec, rest, i, cwd);
  }
  if (!spec.arg && args.length > 0) throw new Error(`unknown argument ${args[0]} for ${command}`);
  checkMockOnly(opts);
  if (!spec.arg) return opts;
  if (spec.many ? args.length === 0 : args.length !== 1) throw new Error(`${command} needs ${spec.arg}`);
  return { ...opts, ...spec.read(spec.many ? args : args[0], cwd) };
}

/** --mock and --pin run on the mock emulator only. */
function checkMockOnly(opts) {
  const onEmulator = opts.serial?.startsWith('emulator-');
  if (opts.mock && !onEmulator) {
    throw new Error(`--mock is for the mock emulator only: it needs --serial emulator-<port>, not ${opts.serial ?? 'none'}`);
  }
  // --pin rewrites Bob's clock: never on the household's Portal (lifting it for Portal references is an owner-approved unit).
  if (opts.pin !== undefined && !(opts.mock && onEmulator)) {
    throw new Error(`--pin is for the mock emulator only: it needs --mock --serial emulator-<port>, not ${opts.serial ?? 'none'}`);
  }
}

/** Reads the option at `rest[i]` into `opts`; the index of the last argument it took. */
function readOption(opts, spec, rest, i, cwd) {
  const name = rest[i];
  const option = OPTIONS.get(name);
  if (!option || !(['--serial', '--any', '--package'].includes(name) || spec.options.includes(name))) throw new Error(`unknown option ${name} for ${opts.command}`);
  if (!option.value) {
    opts[option.field] = true;
    return i;
  }
  if (rest[i + 1] === undefined) throw new Error(`${name} needs a value`);
  opts[option.field] = option.value(rest[i + 1], cwd);
  return i + 1;
}

// --- the device ----------------------------------------------------------------------------------------------------

/**
 * `npm run <name>` of apps/android's package.json on `serial` (as ANDROID_SERIAL), with `adb`'s folder first on PATH, as
 * its scripts call plain adb. A failure names the signature mismatch, else the first line it printed to stderr. `spawn`
 * is for tests.
 */
export function npmScript(name, { adb, serial, env = process.env, spawn = spawnSync }) {
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const path = isAbsolute(adb) ? [dirname(adb), env[pathKey]].filter(Boolean).join(delimiter) : env[pathKey];
  const run = spawn(process.execPath, [NPM_CLI, 'run', name],
    { cwd: APP, encoding: 'utf8', env: { ...env, [pathKey]: path, ...(serial ? { ANDROID_SERIAL: serial } : {}) } });
  if (run.status === 0) return;
  const why = MISMATCH.exec(`${run.stdout ?? ''}\n${run.stderr ?? ''}`)?.[0] ?? firstLine(run.stderr);
  throw new Error(`npm run ${name} failed (exit ${run.status ?? run.error?.code}): ${why}`);
}

/** `adb shell getprop` as { name: value }. */
export function parseProps(text) {
  return Object.fromEntries([...text.matchAll(/^\[([^\]]+)\]: \[(.*)\]\r?$/gm)].map((m) => [m[1], m[2]]));
}

/** What the device is: a Portal Go, an emulator, or (only with `any`) anything else. */
export function deviceOf(props, any) {
  const model = props['ro.product.model'] ?? 'an unknown model';
  const emulator = props['ro.kernel.qemu'] === '1' || props['ro.boot.qemu'] === '1';
  const kind = model === 'PortalGo' ? 'portal' : emulator ? 'emulator' : 'other';
  if (kind === 'other' && !any) throw new Error(`refusing ${model}: os-shots drives a Portal Go or an emulator; pass --any for another device`);
  return { kind, model, release: props['ro.build.version.release'] ?? '?' };
}

/**
 * Bob restarted: through HOME when his HOME alias is on (provisioned), so only the HOME Bob ever runs. Another build
 * (--package) is never HOME: its own activity.
 */
function restartBob(ctx) {
  const box = boxOf(ctx);
  const home = box === BOX && listsAlias(ctx.adb(QUERY_HOME));
  ctx.adb(['shell', 'am', 'force-stop', box]);
  ctx.adb(home ? START_HOME : startMain(box));
}

function prepare(ctx) {
  if (ctx.device.kind === 'emulator') ctx.adb(PRECONFIRM);
}

// --- the driver ----------------------------------------------------------------------------------------------------

/** A server message as JSON for the device shell, ASCII only: any other character as \uXXXX, which JSON reads back. */
const asciiJson = (value) => JSON.stringify(value).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * The `adb shell` arguments that hand Bob (package `box`) one input: `msg`, `event`, `os`, `linkOff` (true or false;
 * false also ends `realAudio`), `realAudio` (true: a driven run moves the real speaker), or `clock` (a DebugClock command:
 * `pin <epochMs>`, `unpin`, `freeze`, `unfreeze`).
 */
export function driveArgs(input, box = BOX) {
  const drive = debugDrive(box);
  if ('linkOff' in input) return [...drive, '--ez', 'link_off', String(input.linkOff)];
  if ('realAudio' in input) return [...drive, '--ez', 'real_audio', String(input.realAudio)];
  if ('msg' in input) return [...drive, '--es', 'msg', quoted(asciiJson(input.msg))];
  if ('os' in input) return [...drive, '--es', 'os', quoted(input.os)];
  if ('clock' in input) return [...drive, '--es', 'clock', quoted(input.clock)];
  return [...drive, '--es', 'event', input.event];
}

/** What the driver answered, from `am broadcast`'s output: { code, data }, or null when the broadcast did not complete. */
export function broadcastResult(text) {
  const m = /Broadcast completed: result=(-?\d+)(?:, data="(.*)")?/.exec(text);
  return m ? { code: Number(m[1]), data: m[2] ?? null } : null;
}

function drive(ctx, input) {
  const text = ctx.adb(['shell', ...driveArgs(input, boxOf(ctx))]);
  const result = broadcastResult(text);
  if (result?.code === TAKEN) return;
  if (!result) throw new Error(`am broadcast did not complete: ${firstLine(text)}`);
  if (result.code === 0) throw new Error(NO_DRIVER);
  throw new Error(`Bob refused it: ${result.data ?? `result ${result.code}`}`);
}

/** A link-off switch an interrupted run left, cleared: Bob's next connect goes online. A build without the driver has none. */
function clearLinkOff(ctx) {
  try {
    drive(ctx, { linkOff: false });
  } catch (error) {
    if (error.message !== NO_DRIVER) throw error;
  }
}

/** Until Bob takes input (the probe is a brighten, which only lifts night calm), then SETTLE_MS more. */
async function waitForBob(ctx) {
  for (let waited = 0; ; waited += PROBE_MS) {
    try {
      drive(ctx, { event: 'brighten' });
      await ctx.sleep(SETTLE_MS);
      return;
    } catch (error) {
      if (!/Bob is not started/.test(error.message) || waited >= START_WAIT_MS) throw error;
    }
    await ctx.sleep(PROBE_MS);
  }
}

/** A live Bob's welcome since `since`: his first Ready, which the server's welcome brings (a slow device takes seconds). */
async function waitForWelcome(ctx, since) {
  for (let waited = 0; ; waited += PROBE_MS) {
    if (/\bstate \S+ -> Ready\b/.test(bobLog(ctx, ['-t', since]))) return;
    if (waited >= WELCOME_WAIT_MS) throw new Error(`Bob reached no Ready within ${WELCOME_WAIT_MS / 1000} s of his restart: is he paired, and is his server up?`);
    await ctx.sleep(PROBE_MS);
  }
}

// --- scenarios -----------------------------------------------------------------------------------------------------

const SHOT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/**
 * A Bob OS move, as OsController.command reads it: `go <target> [value]` to a catalog target (`go app:timers`,
 * `go qs:volume 4`; also `go:home`), or `back`. The box itself refuses a target it does not know.
 */
export const OS_MOVE = /^(?:back|go[: ][a-z][a-z0-9_]*(?:[:.-][a-z0-9_]+)*(?: \S.*)?)$/;
const naturals = (count) => (value) => Array.isArray(value) && value.length === count && value.every((n) => Number.isInteger(n) && n >= 0);
const keyName = (key) => (key.startsWith('KEYCODE_') || /^\d+$/.test(key) ? key : `KEYCODE_${key}`);

/** Each step kind: what it takes (`ok`, else `hint`), what it does, and how index.md lists it. */
const STEPS = new Map([
  ['note', { ok: (v) => typeof v === 'string', hint: 'text', run: () => {}, show: (v) => v }],
  ['msg', { ok: (v) => isObject(v) && typeof v.type === 'string', hint: 'a server message: an object with a string type',
    run: (ctx, v) => drive(ctx, { msg: v }), show: (v) => `msg \`${v.type}\`` }],
  ['event', { ok: (v) => EVENTS.includes(v), hint: `one of ${EVENTS.join(', ')}`, run: (ctx, v) => drive(ctx, { event: v }), show: (v) => `event \`${v}\`` }],
  ['os', { ok: (v) => typeof v === 'string' && OS_MOVE.test(v), hint: 'a Bob OS move: go <target> [value] (go app:timers, go qs:volume 4) or back',
    run: (ctx, v) => drive(ctx, { os: v }), show: (v) => `os \`${v}\`` }],
  ['tap', { ok: naturals(2), hint: '[x, y]', run: (ctx, v) => ctx.adb(['shell', 'input', 'tap', ...v.map(String)]), show: (v) => `tap ${v.join(', ')}` }],
  ['swipe', { ok: naturals(5), hint: '[x1, y1, x2, y2, ms]', run: (ctx, v) => ctx.adb(['shell', 'input', 'swipe', ...v.map(String)]),
    show: (v) => `swipe ${v.join(', ')}` }],
  ['key', { ok: (v) => typeof v === 'string' && /^[A-Z0-9_]+$/.test(v), hint: 'an Android key such as BACK or KEYCODE_HOME',
    run: (ctx, v) => ctx.adb(['shell', 'input', 'keyevent', keyName(v)]), show: (v) => `key ${keyName(v)}` }],
  ['wait', { ok: (v) => Number.isInteger(v) && v >= 0 && v <= 60_000, hint: 'ms from 0 to 60000', run: (ctx, v) => waitFor(ctx, v),
    show: (v) => `wait ${v} ms` }],
  ['shot', { ok: (v) => typeof v === 'string' && SHOT_NAME.test(v), hint: 'a file name: letters, digits, . _ -', run: (ctx, v) => frozen(ctx, () => shoot(ctx, v)),
    show: (v) => `shot \`${v}\`` }],
  // What Bob opened over himself (the Wi-Fi panel, Portal settings with the privacy dot over it): whoever is in front.
  ['over', { ok: (v) => typeof v === 'string' && SHOT_NAME.test(v), hint: 'a file name: letters, digits, . _ -',
    run: (ctx, v) => shoot(ctx, v, { anyFront: true }), show: (v) => `shot over Bob \`${v}\`` }],
]);

/** One step `{ kind: value }`, checked; `shots` holds the shot names so far (each is a file, so names are unique). */
function readStep(step, n, shots) {
  const keys = isObject(step) ? Object.keys(step) : [];
  const spec = keys.length === 1 ? STEPS.get(keys[0]) : undefined;
  if (!spec) throw new Error(`step ${n}: ${JSON.stringify(step)} is not one of ${[...STEPS.keys()].join(', ')} (one per step)`);
  const [kind] = keys;
  const value = step[kind];
  if (!spec.ok(value)) throw new Error(`step ${n}: bad ${kind} ${JSON.stringify(value)}: ${spec.hint}`);
  const shot = kind === 'shot' || kind === 'over';
  if (shot && shots.has(value)) throw new Error(`step ${n}: shot ${value} twice`);
  if (shot) shots.add(value);
  return { kind, value };
}

/**
 * A scenario file's text: { name, about, steps, hardware }. Everything is checked before anything reaches the device.
 * `"hardware": true` lets the run move the real speaker (Bob's volume, which a driven run otherwise only models), and
 * gives the household's volume and brightness back after it, always.
 */
export function parseScenario(text, name) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`scenario ${name} is not JSON`);
  }
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  if (steps.length === 0) throw new Error(`scenario ${name} has no steps`);
  const shots = new Set();
  if ('hardware' in data && typeof data.hardware !== 'boolean') throw new Error(`scenario ${name}: hardware is true or false`);
  return { name, about: typeof data.about === 'string' ? data.about : '', steps: steps.map((step, i) => readStep(step, i + 1, shots)),
    hardware: data.hardware === true };
}

function loadScenario(path) {
  if (!existsSync(path)) throw new Error(`no scenario at ${path}: name one in apps/android/scripts/scenarios, or give its path`);
  return parseScenario(readFileSync(path, 'utf8'), basename(path).replace(/\.json$/, ''));
}

/**
 * Whether the steps make Bob sound: the wake chime, or a timer or alarm ringing; in a hardware run also the volume's
 * tick (a driven run that holds the speaker makes none).
 */
const sounding = (steps, hardware = false) => steps.some(({ kind, value }) => (kind === 'event' && value === 'wake') ||
  (hardware && kind === 'os' && /^go[: ]qs:volume\b/.test(value)) ||
  (kind === 'msg' && value.type === 'announce' && value.payload?.ring === true));

/** From 21:00 to 08:00 (the PC's clock) a scenario that makes Bob sound needs `forceLoud`: the household sleeps. */
export function quietHours(steps, now, forceLoud, hardware = false) {
  const hour = now.getHours();
  if (forceLoud || (hour >= 8 && hour < 21) || !sounding(steps, hardware)) return;
  throw new Error(`it is ${pad(hour)}:${pad(now.getMinutes())} and the household sleeps: this scenario makes Bob chime or ring; ` +
    'run it from 08:00 to 21:00, or pass --force-loud');
}

export const outDir = (name, at) => resolve(ROOT, `data/portal/qa/os-${name}-${stampOf(at)}`);

/** How long a `clock freeze` takes to reach the screen (one recomposition and a frame) before the shot. */
export const FREEZE_SETTLE_MS = 400;

/** A --pin run's shot: Bob frozen at phase 0 in the state the steps drove, the shot, then live again. Else just the shot. */
async function frozen(ctx, shot) {
  if (ctx.pin === undefined) return shot();
  drive(ctx, { clock: 'freeze' });
  await waitFor(ctx, FREEZE_SETTLE_MS);
  try {
    return shot();
  } finally {
    drive(ctx, { clock: 'unfreeze' });
  }
}

async function waitFor(ctx, ms) {
  for (let left = ms; left > 0; left -= FRAME_READ_MS) {
    await ctx.sleep(Math.min(left, FRAME_READ_MS));
    ctx.frames?.tick();
  }
}

/** The activity in front, from `dumpsys activity activities` (`package/.Activity`), or null when the answer names none. */
export function frontActivity(text) {
  return /(?:mResumedActivity|topResumedActivity)[:=]\s*ActivityRecord\{\S+ \S+ (\S+)/.exec(text)?.[1] ?? null;
}

/**
 * A shot is Bob's only while he is in front: a key or a tap that closed him (Back at his home) fails the step. An `over`
 * shot ([anyFront]) is of what Bob opened over himself, whoever is in front.
 */
function shoot(ctx, name, { anyFront = false } = {}) {
  const front = anyFront ? null : frontActivity(ctx.adb(['shell', 'dumpsys', 'activity', 'activities']));
  if (front && !front.startsWith(`${boxOf(ctx)}/`)) throw new Error(`Bob is not in front: ${front}`);
  const png = ctx.adb(['exec-out', 'screencap', '-p'], { binary: true });
  if (!Buffer.isBuffer(png) || !png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) throw new Error('screencap returned no PNG');
  writeFileSync(join(ctx.out, `${name}.png`), png);
}

/**
 * Runs the steps in order; each one goes into `done`, with its error when it failed (the run then stops). A live run
 * (`ctx.live`) skips the `msg` steps: the server sends its own.
 */
async function play(steps, ctx, done) {
  for (const [i, step] of steps.entries()) {
    const spec = STEPS.get(step.kind);
    if (ctx.live && step.kind === 'msg') {
      ctx.log(`  ${i + 1}. ${spec.show(step.value)}: skipped (live: the server sends its own)`);
      done.push({ step, skipped: true });
      continue;
    }
    ctx.log(`  ${i + 1}. ${spec.show(step.value)}`);
    try {
      await spec.run(ctx, step.value);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      done.push({ step, error: why });
      throw new Error(`step ${i + 1} (${spec.show(step.value)}): ${why}`);
    }
    done.push({ step });
    if (step.kind !== 'wait') ctx.frames?.tick();
  }
}

// --- frame times ---------------------------------------------------------------------------------------------------

/** Bob's process in a gfxinfo dump (any other process's section is left out). */
function bobSection(text, box = BOX) {
  return text.split('** Graphics info for pid ').find((part) => part.includes(`[${box}] **`)) ?? text;
}

function rowsOf([header = '', ...lines]) {
  const names = header.split(',');
  const [flags, vsync, done, dequeue] = ['Flags', 'IntendedVsync', 'FrameCompleted', 'DequeueBufferDuration'].map((name) => names.indexOf(name));
  if (Math.min(flags, vsync, done) < 0) return [];
  return lines.map((line) => {
    const cells = line.split(',').map(Number);
    return { key: line, flags: cells[flags], ms: (cells[done] - cells[vsync]) / 1e6, dequeueMs: dequeue < 0 ? 0 : cells[dequeue] / 1e6 };
  });
}

/**
 * Each frame row of `dumpsys gfxinfo <pkg> framestats` (every window's): its text, its Flags, FrameCompleted -
 * IntendedVsync in ms, and how long it waited for a buffer from the compositor (DequeueBufferDuration).
 */
export function profileRows(text, box = BOX) {
  const blocks = bobSection(text, box).split('---PROFILEDATA---').filter((_, i) => i % 2 === 1);
  return blocks.flatMap((block) => rowsOf(block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)));
}

/**
 * The dump's own summary since the reset: frames, janky frames, percentiles (whole ms), and the frames Android blames
 * on the app's own threads (a slow UI thread, bitmap upload or draw).
 */
export function gfxSummary(text, box = BOX) {
  const section = bobSection(text, box);
  const num = (re) => {
    const m = re.exec(section);
    return m ? Number(m[1]) : null;
  };
  return { total: num(/Total frames rendered: (\d+)/), janky: num(/Janky frames: (\d+)/), jankyPct: num(/Janky frames: \d+ \(([\d.]+)%\)/),
    p50: num(/50th percentile: (\d+)ms/), p90: num(/90th percentile: (\d+)ms/), p95: num(/95th percentile: (\d+)ms/), p99: num(/99th percentile: (\d+)ms/),
    slowUi: num(/Number Slow UI thread: (\d+)/), slowBitmap: num(/Number Slow bitmap uploads: (\d+)/), slowDraw: num(/Number Slow issue draw commands: (\d+)/) };
}

const round1 = (ms) => Math.round(ms * 10) / 10;
/** Nearest rank of sorted `values`, to 0.1 ms; null when there are none. */
const rank = (values, q) => (values.length > 0 ? round1(values[Math.ceil((q / 100) * values.length) - 1]) : null);

/**
 * Frame times in ms. A row whose Flags is not 0 (a window change, say) is anomalous by Android's word: counted apart.
 * dequeueP50 is the typical wait for a buffer: high with no slow frames of Bob's own, the display held the frames.
 */
export function frameStats(rows) {
  const kept = rows.filter((row) => row.flags === 0);
  const times = kept.map((row) => row.ms).sort((a, b) => a - b);
  return { count: times.length, flagged: rows.length - times.length, p50: rank(times, 50), p90: rank(times, 90), p95: rank(times, 95),
    p99: rank(times, 99), max: rank(times, 100), over16_7ms: times.filter((ms) => ms > BUDGET.p95Ms).length,
    over33ms: times.filter((ms) => ms > BUDGET.maxMs).length, dequeueP50: rank(kept.map((row) => row.dequeueMs ?? 0).sort((a, b) => a - b), 50) };
}

export function frameVerdict(stats, summary) {
  if (stats.count === 0) return { pass: false, line: 'frames: no frames counted: was Bob in front, and drawing? FAIL' };
  const pass = stats.p95 <= BUDGET.p95Ms && stats.over33ms === 0;
  const counted = typeof summary?.janky === 'number'
    ? `; janky ${summary.janky} of ${summary.total} (${summary.jankyPct}%), slow UI thread ${summary.slowUi}, slow draw ${summary.slowDraw}` : '';
  return { pass, line: `frames: ${stats.count} p50 ${stats.p50} ms p95 ${stats.p95} ms max ${stats.max} ms; ${stats.over16_7ms} over 16.7 ms, ` +
    `${stats.over33ms} over 33 ms; dequeue p50 ${stats.dequeueP50} ms${counted}: ${pass ? 'PASS' : 'FAIL'} (budget p95 <= 16.7 ms, none over 33 ms)` };
}

/** Counts Bob's frames from now: every row is kept by its text, since each dump repeats the last 120 frames. */
function frameCounter(ctx) {
  const rows = new Map();
  let last = '';
  const box = boxOf(ctx);
  ctx.adb(['shell', 'dumpsys', 'gfxinfo', box, 'reset']);
  let readAt = ctx.now().getTime();
  const read = () => {
    last = ctx.adb(['shell', 'dumpsys', 'gfxinfo', box, 'framestats']);
    readAt = ctx.now().getTime();
    for (const row of profileRows(last, box)) rows.set(row.key, row);
  };
  return {
    tick: () => {
      if (ctx.now().getTime() - readAt >= FRAME_READ_MS) read();
    },
    finish: (out, scenario) => {
      read();
      const frames = frameStats([...rows.values()]);
      const summary = gfxSummary(last, box);
      const verdict = frameVerdict(frames, summary);
      writeFileSync(join(out, 'gfxinfo.txt'), last);
      const record = { scenario, device: ctx.device, frames, summary, budget: BUDGET, pass: verdict.pass };
      writeFileSync(join(out, 'frames.json'), `${JSON.stringify(record, null, 2)}\n`);
      return verdict;
    },
  };
}

// --- recording -----------------------------------------------------------------------------------------------------

const filmName = (ctx) => `os-shots-${process.pid}-${ctx.now().getTime()}`;

/** Best effort: a clip never stays on the household's storage unsaid; the caller's own error is the one thrown. */
function removeFilm(ctx, remote) {
  try {
    ctx.adb(['shell', 'rm', '-f', remote]);
  } catch {
    ctx.log(`film left on the device: ${remote} (remove it with adb shell rm -f ${remote})`);
  }
}

function pullFilm(ctx, remote, out) {
  const local = join(out, 'screen.mp4');
  try {
    ctx.adb(['pull', remote, local]);
  } finally {
    removeFilm(ctx, remote);
  }
  return local;
}

/** screenrecord in the background from now; stop() ends it early with SIGINT (so the MP4 is finished) and pulls it. */
function startFilm(ctx) {
  const name = filmName(ctx);
  const remote = `${DEVICE_TMP}/${name}.mp4`;
  const child = ctx.spawnAdb(['shell', 'screenrecord', '--time-limit', String(MAX_RECORD_S), '--bit-rate', BIT_RATE, remote]);
  return {
    stop: async (out) => {
      // `[.]` keeps the pattern from matching the shell this pkill runs in; no match means it already ended (`|| true`).
      // A failed pkill (an adb restart) still pulls and removes the clip; the first error is the one thrown.
      let failure = null;
      try {
        ctx.adb(['shell', 'pkill', '-l', 'INT', '-f', quoted(`${name}[.]mp4`), '||', 'true']);
      } catch (error) {
        failure = error;
      }
      await child.done;
      let local = null;
      try {
        local = pullFilm(ctx, remote, out);
      } catch (error) {
        failure ??= error;
      }
      if (failure) throw failure;
      return local;
    },
  };
}

/** adb in the background (a run's screenrecord), killed if it outlives screenrecord's own cap. */
function spawnBackground(adb, serial, args) {
  const child = spawn(adb, [...(serial ? ['-s', serial] : []), ...args], { stdio: 'ignore', timeout: (MAX_RECORD_S + 30) * 1000 });
  return { done: new Promise((settle) => { child.on('close', settle); child.on('error', () => settle(-1)); }) };
}

// --- commands ------------------------------------------------------------------------------------------------------

/** npm run install:device (adb install -r keeps his pairing, the overlay grant, Bob started); `apk` is for tests. */
export async function install({ apk = DEBUG_APK }, ctx) {
  if (boxOf(ctx) !== BOX) throw new Error(`install puts the household's Bob on; ${boxOf(ctx)} goes on with npm run portal:local --workspace @bob/android -- up`);
  if (!existsSync(apk)) throw new Error(`no APK at ${apk}: build one with npm run build --workspace @bob/android`);
  try {
    ctx.npm('install:device');
  } catch (error) {
    if (!MISMATCH.test(error.message)) throw error;
    throw new Error("Bob there was signed with another machine's key: npm run portal:install --workspace @bob/android reinstalls him and keeps his pairing");
  }
  // The mic at once on an emulator, so no prompt covers a shot; a Portal asks for it (and the camera) himself.
  if (ctx.device.kind === 'emulator') ctx.adb(grantMic(BOX));
  prepare(ctx);
  restartBob(ctx);
  ctx.log(`installed ${shownPath(apk)} (npm run install:device) and restarted Bob`);
}

/**
 * The steps, filmed and their frames counted when asked; the film and the verdict go into `report`. A step's own error
 * wins over one in the frames read or the film after it (those ride along in `error.after`), so `run` decides a rerun
 * from what the step hit, never from what its end hit.
 */
async function capture(scenario, ctx, opts, report) {
  const film = opts.record ? startFilm(ctx) : null;
  const frames = opts.frames ? frameCounter(ctx) : null;
  let stepError = null;
  try {
    await play(scenario.steps, { ...ctx, frames }, report.done);
    // Every step played: an adb restart in the frames read or the film below never reruns the scenario (Bob would chime twice).
    report.stepsDone = true;
  } catch (error) {
    stepError = error instanceof Error ? error : new Error(String(error));
  }
  const after = [];
  try {
    if (frames) report.verdict = frames.finish(ctx.out, scenario.name);
  } catch (error) {
    after.push(`frames: ${error.message}`);
  }
  try {
    if (film) report.film = await film.stop(ctx.out);
  } catch (error) {
    after.push(`film: ${error.message}`);
  }
  if (stepError) throw Object.assign(stepError, { after });
  if (after.length) throw new Error(after.join('; '));
}

function indexOf(report, device) {
  const { scenario, done, film, verdict, failure } = report;
  const lines = [`# ${scenario.name}`, '', scenario.about, '',
    `- Device: ${device.model} (${device.kind}), Android ${device.release}`,
    `- Run: ${report.startedAt.toLocaleString()}; ${report.live ? "Bob's link on (the server's own messages; the scenario's msg steps skipped)"
      : "Bob's link off (driven input only), back on afterwards"}`,
    ...(report.box !== BOX ? [`- Package: ${report.box}`] : []),
    ...(film ? ['- Recording: [screen.mp4](screen.mp4)'] : []),
    ...(verdict ? [`- ${verdict.line} ([frames.json](frames.json))`] : []),
    "- Bob's log: [bob.log](bob.log)",
    ...(failure ? [`- **Failed:** ${failure}`] : []),
    '', '## Steps', ''];
  for (const [i, { step, error, skipped }] of done.entries()) {
    lines.push(`${i + 1}. ${STEPS.get(step.kind).show(step.value)}${error ? ` (failed: ${error})` : ''}${skipped ? ' (skipped: live)' : ''}`);
    if ((step.kind === 'shot' || step.kind === 'over') && !error) lines.push('', `   ![${step.value}](${step.value}.png)`, '');
  }
  return `${lines.join('\n')}\n`;
}

/** A hardware run's speaker released (never under --live, where it is never held), and Ctrl+C's give-back; its undo. */
function hardwareRun(ctx, name, household, live) {
  if (!live) drive(ctx, { realAudio: true });
  ctx.log(`${name}: hardware run, the speaker moves; the household's volume ${household.volume} comes back after`);
  return ctx.onInterrupt?.(() => giveBackHousehold(ctx, household)) ?? null;
}

/** A run's end, each step tried on its own: the link on, the household's values back, a fresh Bob. What failed, said. */
function endRun(ctx, household, stopInterrupt, pinned = false) {
  const failed = [];
  const attempt = (what, fn) => {
    try {
      fn();
    } catch (error) {
      failed.push(`${what}: ${error.message}`);
    }
  };
  if (pinned) attempt('unpin', () => { drive(ctx, { clock: 'unfreeze' }); drive(ctx, { clock: 'unpin' }); });
  attempt('link on', () => drive(ctx, { linkOff: false }));
  if (household) attempt('give back', () => giveBackHousehold(ctx, household));
  stopInterrupt?.();
  attempt('restart', () => restartBob(ctx));
  return failed;
}

/** adb's server restarting under a run ("daemon not running; starting now", "daemon still not running"; 2026-12-02). */
const ADB_RESTART = /daemon (still )?not running/;

/**
 * `run` and `frames`: the report (its verdict when frames were counted). A run whose scenario itself stopped while adb's
 * server restarted runs once more (its own end, or the rerun's pending give-back, puts Bob's link and the household's
 * values back, so a rerun is safe); a restart only in its end or its log never reruns a scenario that ran.
 */
export async function run(opts, ctx) {
  try {
    return await runOnce(opts, ctx);
  } catch (error) {
    if (!error.adbRestart) throw error;
    ctx.log(`os-shots retry scenario=${basename(opts.scenario, '.json')} reason=adb-daemon-restart`);
    return runOnce(opts, ctx);
  }
}

/** A run's setup, before any step plays: an adb restart here is always safe to rerun (the rerun gives back what it kept). */
function setUp(opts, ctx) {
  const scenario = loadScenario(opts.scenario);
  // The mock emulator (--mock, emulator serials only) has no household: no quiet hours, nothing to give back.
  const hasHousehold = !opts.mock;
  // Mock shots are never audio evidence: a hardware scenario's real_audio step is skipped, and the log says so.
  if (opts.mock && scenario.hardware) ctx.log(`${scenario.name}: --mock: real_audio skipped (mock shots are never audio evidence)`);
  if (hasHousehold) quietHours(scenario.steps, ctx.now(), opts.forceLoud, scenario.hardware);
  const out = opts.out ?? outDir(scenario.name, ctx.now());
  mkdirSync(out, { recursive: true });
  // First, so a switch never outlives its run: even when this one stops before its own; and the household's values an
  // interrupted hardware run kept, given back.
  clearLinkOff(ctx);
  if (hasHousehold) givePendingBack(ctx);
  prepare(ctx);
  // The device's clock to the ms (logcat -t), so the log starts with this run; parseFloat keeps the seconds without %N.
  const since = (Math.floor(Number.parseFloat(ctx.adb(['shell', 'date', '+%s.%N'])) * 1000) / 1000).toFixed(3);
  // A hardware run: the household's volume and brightness first, kept in out/household.json and a pending copy (the
  // next run gives them back if this one dies); one that cannot be read stops here, the link still on. A live run keeps
  // the link on, where the speaker is never held: it still saves and gives back.
  const household = scenario.hardware && hasHousehold ? keepHousehold(ctx, out) : null;
  // Before Bob is touched: a build without the driver stops here. A live run keeps the link on (cleared above).
  if (!opts.live) drive(ctx, { linkOff: true });
  const stopInterrupt = household ? hardwareRun(ctx, scenario.name, household, opts.live === true) : null;
  return { scenario, out, since, household, stopInterrupt };
}

async function runOnce(opts, ctx) {
  let setup;
  try {
    setup = setUp(opts, ctx);
  } catch (error) {
    if (ADB_RESTART.test(error.message)) error.adbRestart = true;
    throw error;
  }
  const { scenario, out, since, household, stopInterrupt } = setup;
  const report = { scenario, done: [], stepsDone: false, startedAt: ctx.now(), film: null, verdict: null, failure: null, live: opts.live === true, box: boxOf(ctx) };
  ctx.log(`${scenario.name}: Bob's link is ${opts.live ? 'on (live)' : 'off'}; restarting him`);
  // Set only when the setup or a step stopped on adb's server restarting, never after the steps played: what `run` reruns.
  let adbRestart = false;
  try {
    restartBob(ctx);
    await waitForBob(ctx);
    if (opts.live) await waitForWelcome(ctx, since);
    // --pin (the drift check, plan 41.5): the fresh Bob's clock pinned before any step, so every run shows the same time.
    if (opts.pin !== undefined) drive(ctx, { clock: `pin ${opts.pin}` });
    await capture(scenario, { ...ctx, out, live: opts.live === true, pin: opts.pin }, opts, report);
  } catch (error) {
    // The step's own message decides the rerun; a frames read or film that failed after it is only noted.
    report.failure = [error.message, ...(error.after ?? [])].join('; ');
    adbRestart = !report.stepsDone && ADB_RESTART.test(error.message);
  } finally {
    // Bob first, whatever happened: his link on (which ends the real speaker too), the household's volume and brightness
    // back, and a fresh Bob (who adopts that volume) before anything else can fail (a log that cannot be read). Each
    // step on its own, so one that fails never skips the next.
    const failed = endRun(ctx, household, stopInterrupt, opts.pin !== undefined);
    if (failed.length) report.failure = [report.failure, ...failed].filter(Boolean).join('; ');
  }
  writeFileSync(join(out, 'index.md'), indexOf(report, ctx.device));
  writeFileSync(join(out, 'bob.log'), bobLog(ctx, ['-t', since]));
  if (report.verdict) ctx.log(report.verdict.line);
  ctx.log(`${report.failure ? 'stopped' : 'done'}; ${opts.live ? 'Bob restarted' : "Bob's link is back on"}. ${shownPath(join(out, 'index.md'))}`);
  if (report.failure) throw Object.assign(new Error(report.failure), { adbRestart });
  return report;
}

const MUSIC = ['--stream', '3'];

/** The household's own volume (the music stream's index) and screen brightness and its mode, before a hardware run. */
export function readHousehold(ctx) {
  const volume = streamVolume(ctx.adb(['shell', 'media', 'volume', ...MUSIC, '--get']));
  if (volume === null) throw new Error("can't read the speaker's volume (media volume --get): a hardware run would not know what to give back");
  const setting = (name) => ctx.adb(['shell', 'settings', 'get', 'system', name]).trim();
  return { volume, brightness: setting('screen_brightness'), mode: setting('screen_brightness_mode') };
}

/** The household's volume and brightness as they were before the run; the pending copy goes once they are back. */
export function giveBackHousehold(ctx, { volume, brightness, mode }) {
  ctx.adb(['shell', 'media', 'volume', ...MUSIC, '--set', String(volume)]);
  if (/^\d+$/.test(mode)) ctx.adb(['shell', 'settings', 'put', 'system', 'screen_brightness_mode', mode]);
  if (/^\d+$/.test(brightness)) ctx.adb(['shell', 'settings', 'put', 'system', 'screen_brightness', brightness]);
  rmSync(pendingFile(ctx), { force: true });
  ctx.log(`gave the household's volume ${volume} and brightness ${brightness} back`);
}

/** Where a hardware run keeps the household's values until they are back: one per device (its serial or model). */
export const pendingFile = (ctx) => ctx.pending ?? resolve(ROOT, `data/portal/qa/household-${(ctx.serial ?? ctx.device.model).replace(/[^\w.-]/g, '_')}.json`);

/** Read before anything changes, then written to out/household.json and the pending copy. */
function keepHousehold(ctx, out) {
  const household = readHousehold(ctx);
  const text = `${JSON.stringify(household, null, 2)}\n`;
  writeFileSync(join(out, 'household.json'), text);
  mkdirSync(dirname(pendingFile(ctx)), { recursive: true });
  writeFileSync(pendingFile(ctx), text);
  return household;
}

/** An interrupted hardware run's values, given back at the start of the next run. */
function givePendingBack(ctx) {
  const file = pendingFile(ctx);
  if (!existsSync(file)) return;
  ctx.log('a hardware run was interrupted: giving the household its volume and brightness back first');
  giveBackHousehold(ctx, JSON.parse(readFileSync(file, 'utf8')));
}

/** Bob's live state: the last `state A -> B` in his log, or null when it has none. */
const liveState = (log) => [...log.matchAll(/\bstate \S+ -> (\S+)\s*$/gm)].at(-1)?.[1] ?? null;

export async function record(opts, ctx) {
  // A film of the live screen could show his pairing code, so not knowing counts as not safe; a run only shows a sample.
  const state = liveState(boxOf(ctx) === BOX ? ctx.adb(['logcat', '-d', '-s', 'BobBox']) : bobLog(ctx));
  if (state === 'Pairing') throw new Error('Bob is showing a live pairing code: pair him or film inside a run');
  if (state === null) throw new Error("Can't tell what Bob is showing: film inside a run");
  const out = opts.out ?? outDir('record', ctx.now());
  mkdirSync(out, { recursive: true });
  const remote = `${DEVICE_TMP}/${filmName(ctx)}.mp4`;
  try {
    ctx.adb(['shell', 'screenrecord', '--time-limit', String(opts.seconds), '--bit-rate', BIT_RATE, remote], { timeoutMs: (opts.seconds + 30) * 1000 });
  } catch (error) {
    // An adb restart or the timeout can leave a partial clip: removed before the error goes on (pullFilm removes it otherwise).
    removeFilm(ctx, remote);
    throw error;
  }
  ctx.log(`wrote ${shownPath(pullFilm(ctx, remote, out))}`);
}

export async function logs(opts, ctx) {
  const out = opts.out ?? outDir('logs', ctx.now());
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'bob.log'), bobLog(ctx));
  ctx.log(`wrote ${shownPath(join(out, 'bob.log'))}`);
}

/** The link knob by hand (an interrupted run, or a session of manual broadcasts), then a fresh Bob who reads it. */
export async function link(opts, ctx) {
  drive(ctx, { linkOff: !opts.on });
  restartBob(ctx);
  ctx.log(opts.on ? "Bob restarted with his link on" : "Bob restarted with his link off (until link on, or 30 minutes and his next restart)");
}

// --- walk ----------------------------------------------------------------------------------------------------------

const WALK_HINT = 'tap:x,y hold:x,y,ms swipe:x1,y1,x2,y2,ms key:NAME wait:seconds shot:name text:words focus log gate gate-maybe gate-confirm:yes|no confirm:x,y,yes|no';
/** Each `kind:arg` walk step as the scenario step it is (checked by readStep): `numbers` whole numbers, else the text. */
const WALK_FORMS = new Map([
  ['tap', { numbers: 2, step: (n) => ({ tap: n }) }],
  ['hold', { numbers: 3, step: ([x, y, ms]) => ({ swipe: [x, y, x, y, ms] }) }],
  ['swipe', { numbers: 5, step: (n) => ({ swipe: n }) }],
  ['key', { step: (text) => ({ key: text }) }],
  ['wait', { step: (text) => ({ wait: /^\d+(\.\d+)?$/.test(text) ? Math.round(Number(text) * 1000) : -1 }) }],
  // Whoever is in front: a walk goes where a person goes (Portal settings, the Wi-Fi panel).
  ['shot', { step: (text) => ({ over: text }) }],
]);
/** The walk's looks, which change nothing: the focused window, and Bob's last lines. */
const LOOKS = ['focus', 'log'];
/** Bob's lines a walk's `log` leaves out: every frame, every control message, every update check. */
const CHATTER = /ui frame|control |update check|^-+ beginning of/;

/** What `text:` may type: nothing the device shell reads as syntax, and no % (input text's own escape). */
const TYPABLE = /^[A-Za-z0-9 .,_@+=/:-]+$/;

/**
 * A step only a walk has (no scenario step): a look, the gate (its shots named by step number `n`; gate-maybe skips when
 * no card shows), text to type, or a tap that opens a confirm card with its answer; else null.
 */
function walkOnly(text, n) {
  if (LOOKS.includes(text)) return { text, kind: text };
  if (text === 'gate-maybe') return { text, kind: 'gate', value: { n, confirm: null, maybe: true } };
  const gate = /^gate(?:-confirm:(yes|no))?$/.exec(text);
  if (gate) return { text, kind: 'gate', value: { n, confirm: gate[1] ?? null } };
  const confirm = /^confirm:(\d+),(\d+),(yes|no)$/.exec(text);
  if (confirm) return { text, kind: 'confirm', value: { at: [Number(confirm[1]), Number(confirm[2])], answer: confirm[3] } };
  if (!text.startsWith('text:')) return null;
  const words = text.slice('text:'.length);
  if (!TYPABLE.test(words)) throw new Error(`walk step ${n}: text needs letters, digits, spaces or . , _ @ + = / : - (got "${words}")`);
  return { text, kind: 'text', value: words };
}

/** The walk's steps as typed, each checked as its scenario step is before anything reaches the device: { text, kind, value }. */
export function parseWalk(texts) {
  const shots = new Set();
  return texts.map((text, i) => {
    const own = walkOnly(text, i + 1);
    if (own) return own;
    const at = text.indexOf(':');
    const form = at > 0 ? WALK_FORMS.get(text.slice(0, at)) : undefined;
    if (!form) throw new Error(`walk step ${i + 1}: ${text} is not one of ${WALK_HINT}`);
    const arg = text.slice(at + 1);
    const numbers = form.numbers ? arg.split(',').map((n) => (/^\d+$/.test(n) ? Number(n) : -1)) : null;
    if (numbers && (numbers.length !== form.numbers || numbers.includes(-1))) {
      throw new Error(`walk step ${i + 1}: ${text} needs ${form.numbers} whole numbers after the colon`);
    }
    return { text, ...readStep(form.step(numbers ?? arg), i + 1, shots) };
  });
}

/** Bob's last `count` lines from his log, without the chatter, each cut at 150 characters. */
export const lastLines = (log, count = 6) => log.split(/\r?\n/).filter((line) => line.trim() && !CHATTER.test(line)).slice(-count)
  .map((line) => line.slice(0, 150));

// --- the grown-up gate ---

/** The gate pad's keys on the 1280x800 screen (portal-device-ops' pad map); the second digit answers, no OK key. */
export const GATE_PAD = { 1: [484, 376], 2: [640, 376], 3: [796, 376], 4: [484, 460], 5: [640, 460], 6: [796, 460],
  7: [484, 544], 8: [640, 544], 9: [796, 544], 0: [640, 628] };
/** The confirm card's buttons (QsSheetMap), tapped in the same adb shell command as the digit that opens the card. */
export const CONFIRM = { yes: [816, 455], no: [464, 455] };
/** The sums (OsModel's Sums, decision D28): a 4..9 times b 3..9, so every answer has two digits. */
const GATE_A = [4, 9];
const GATE_B = [3, 9];
/** One operand as OCR reads it: a digit, or O/o for a 0; the sign as x, X, × or *. Nothing glued to either side. */
const GATE_SUM = /(?<![A-Za-z0-9])([0-9Oo])\s*[x×X*]\s*([0-9Oo])(?![A-Za-z0-9])/g;
/** The card's title line or its sum: either means the gate is still in front. */
const GATE_SHOWING = /what\s*is|(?<![A-Za-z0-9])[0-9Oo]\s*[x×X*]\s*[0-9Oo](?![A-Za-z0-9])/i;
/** After the digits (and the confirm tap) the card has closed by this long. */
const GATE_SETTLE_MS = 1500;
/** The card fades in over ~0.3-1.5 s and reads "" (or half a sum) until then: re-shot, GATE_POLL_MS between reads, for up to this long. */
const GATE_FADE_IN_MS = 2000;
const GATE_POLL_MS = 250;
const GATE_OCR = resolve(HERE, 'gate-ocr.ps1');
/** What gate-maybe saw when no card showed (the gate passed seconds ago is still open). */
const GATE_SKIPPED = 'no gate card, skipped';
const oneLineOf = (text) => text.replace(/\s+/g, ' ').trim();

/**
 * The gate's sum from the OCR of its card ("What is 7 × 6?"): { a, b, answer }. It never guesses: no sum, two sums, or a
 * factor outside the gate's tables throws with what the OCR read.
 */
export function gateSum(text) {
  const read = oneLineOf(text ?? '');
  const found = [...read.matchAll(GATE_SUM)];
  if (found.length !== 1) throw new Error(`OCR read ${found.length === 0 ? 'no' : 'more than one'} "a x b" in "${read}"`);
  const [a, b] = found[0].slice(1, 3).map((d) => Number(d.replace(/[Oo]/, '0')));
  if (a < GATE_A[0] || a > GATE_A[1] || b < GATE_B[0] || b > GATE_B[1]) {
    throw new Error(`OCR read ${a} x ${b} in "${read}", not a gate sum (${GATE_A.join('..')} x ${GATE_B.join('..')})`);
  }
  return { a, b, answer: a * b };
}

/** Whether the OCR of the sum's band still shows the gate. */
export const gateShowing = (text) => GATE_SHOWING.test(text ?? '');

/** The confirm card's button tapped 1.5 s after `command` (which opens the card), in that same shell command. */
const thenConfirm = (command, confirm) => (confirm ? `${command}; sleep 1.5; input tap ${CONFIRM[confirm].join(' ')}` : command);

/** The one shell command that answers: each digit's tap 0.3 s apart, then (confirm) the confirm card's button 1.5 s later. */
export function gateTaps(answer, confirm = null) {
  return thenConfirm([...String(answer)].map((d) => `input tap ${GATE_PAD[d].join(' ')}`).join('; sleep 0.3; '), confirm);
}

/** Windows' OCR of a screenshot's sum band (gate-ocr.ps1): its text, or a thrown reason. */
export function gateOcr(png, { run = spawnSync } = {}) {
  if (process.platform !== 'win32') throw new Error('the gate step reads the sum with Windows OCR: run it on Windows');
  const ran = run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', GATE_OCR, png], { encoding: 'utf8', timeout: 15_000 });
  if (ran.error || ran.status !== 0) throw new Error(`gate-ocr.ps1 failed: ${ran.error?.message ?? firstLine(ran.stderr)}`);
  return ran.stdout;
}

/** A screenshot into the walk's folder, then its sum band's OCR text. */
function gateRead(ctx, name) {
  const png = ctx.adb(['exec-out', 'screencap', '-p'], { binary: true });
  if (!Buffer.isBuffer(png) || !png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) throw new Error('screencap returned no PNG');
  const path = join(ctx.out, `${name}.png`);
  writeFileSync(path, png);
  return (ctx.ocr ?? gateOcr)(path);
}

const gateParses = (text) => {
  try {
    gateSum(text);
    return true;
  } catch {
    return false;
  }
};

/** gateRead, shot again (GATE_POLL_MS between reads) until its sum parses, for at most GATE_FADE_IN_MS; the last read. */
async function gateReadShowing(ctx, name) {
  const until = ctx.now().getTime() + GATE_FADE_IN_MS;
  let text = gateRead(ctx, name);
  while (!gateParses(text) && ctx.now().getTime() < until) {
    await ctx.sleep(GATE_POLL_MS);
    text = gateRead(ctx, name);
  }
  return text;
}

/**
 * The walk's `gate` step: reads the sum (shot gate-<n>.png), taps the answer in one adb shell command (with the confirm
 * card's yes or no in that same command for gate-confirm), and checks the gate closed (shot gate-<n>-after.png). The
 * card closes itself after 30 s, so this all runs in one step. It fails, never guesses, when the sum cannot be read.
 */
async function solveGate(ctx, { n, confirm, maybe = false }) {
  const before = await gateReadShowing(ctx, `gate-${n}`);
  if (maybe && !gateShowing(before)) return GATE_SKIPPED;
  const { a, b, answer } = gateSum(before);
  ctx.adb(['shell', gateTaps(answer, confirm)]);
  await ctx.sleep(GATE_SETTLE_MS);
  const after = gateRead(ctx, `gate-${n}-after`);
  if (gateShowing(after)) throw new Error(`the gate still shows "${oneLineOf(after)}" after answering ${answer}`);
  return `${a} x ${b} = ${answer}${confirm ? `, confirm ${confirm}` : ''}`;
}

const clockOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** One walk step; what it saw, for the console and index.md (a shot's time, the focus, Bob's lines), or null. */
async function walkStep(ctx, step) {
  if (step.kind === 'focus') return focusOf(ctx.adb(FOCUS)) ?? 'none';
  if (step.kind === 'log') return lastLines(bobLog(ctx)).join('\n');
  if (step.kind === 'gate') return solveGate(ctx, step.value);
  if (step.kind === 'text') {
    ctx.adb(['shell', `input text ${step.value.replaceAll(' ', '%s')}`]);
    return `typed ${step.value.length} characters`;
  }
  if (step.kind === 'confirm') {
    ctx.adb(['shell', thenConfirm(`input tap ${step.value.at.join(' ')}`, step.value.answer)]);
    return `tapped ${step.value.at.join(',')}, then ${step.value.answer}`;
  }
  await STEPS.get(step.kind).run(ctx, step.value);
  return step.kind === 'over' ? clockOf(ctx.now()) : null;
}

/** A step's shots inline in index.md: a shot that was taken, and a gate's two (before and after its answer; one if skipped). */
function shotLines(step, error, saw) {
  if (step.kind === 'over' && !error) return ['', `   ![${step.value}](${step.value}.png)`, ''];
  if (step.kind === 'gate' && saw === GATE_SKIPPED) return ['', `   ![gate](gate-${step.value.n}.png)`, ''];
  if (step.kind === 'gate') return ['', `   ![gate](gate-${step.value.n}.png) ![after](gate-${step.value.n}-after.png)`, ''];
  return [];
}

function walkIndex(done, device, startedAt, failure) {
  const lines = ['# walk', '', `- Device: ${device.model} (${device.kind}), Android ${device.release}`, `- Run: ${startedAt.toLocaleString()}`,
    ...(failure ? [`- **Failed:** ${failure}`] : []), '', '## Steps', ''];
  for (const [i, { step, saw, error }] of done.entries()) {
    const multi = typeof saw === 'string' && saw.includes('\n');
    lines.push(`${i + 1}. \`${step.text}\`${error ? ` (failed: ${error})` : ''}${saw && !multi ? `: ${saw}` : ''}`);
    if (multi) lines.push('', '   ```', ...saw.split('\n').map((line) => `   ${line}`), '   ```', '');
    lines.push(...shotLines(step, error, saw));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * A hand walk over adb: the steps in order, each printed with what it saw, then index.md with the shots inline. Bob is
 * left as he is (his link on, no restart); a failed step stops the walk, after index.md is written.
 */
export async function walk(opts, ctx) {
  const out = opts.out ?? outDir('walk', ctx.now());
  mkdirSync(out, { recursive: true });
  const at = { ...ctx, out };
  const startedAt = ctx.now();
  const done = [];
  let failure = null;
  for (const [i, step] of opts.steps.entries()) {
    try {
      const saw = await walkStep(at, step);
      done.push({ step, saw });
      ctx.log(`  ${i + 1}. ${step.text}${saw === null ? '' : saw.includes('\n') ? `\n${saw}` : `: ${saw}`}`);
    } catch (error) {
      done.push({ step, error: error.message });
      failure = `step ${i + 1} (${step.text}): ${error.message}`;
      break;
    }
  }
  writeFileSync(join(out, 'index.md'), walkIndex(done, ctx.device, startedAt, failure));
  ctx.log(`${failure ? 'stopped' : 'done'}. ${shownPath(join(out, 'index.md'))}`);
  if (failure) throw new Error(failure);
}

const RUNNERS = { install, run, frames: run, record, logs, link, walk };

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const adbPath = findAdb();
  const runAdb = adbRunner({ adb: adbPath, serial: opts.serial, quiet: true });
  const adb = (args, options) => runAdb(args, { read: true, ...options });
  // The first adb call (2026-12-02: "getprop ... daemon still not running"): nothing has run yet, so once more is safe.
  const getprop = () => parseProps(adb(['shell', 'getprop']));
  let props;
  try {
    props = getprop();
  } catch (error) {
    if (!ADB_RESTART.test(error.message)) throw error;
    console.log('os-shots retry getprop reason=adb-daemon-restart');
    props = getprop();
  }
  const device = deviceOf(props, opts.any);
  if (takesLock(opts)) {
    const what = opts.scenario ? ` ${basename(opts.scenario, '.json')}` : '';
    holdPortalLock({ key: lockKey(props['ro.serialno'], opts.serial), holder: opts.holder, command: `os-shots.mjs ${opts.command}${what}`, force: opts.forceLock });
  }
  // Ctrl+C in a hardware run: the household's values back first, then out (the next run's start covers a harder stop).
  const onInterrupt = (fn) => {
    const handler = () => { try { fn(); } finally { process.exit(130); } };
    process.once('SIGINT', handler);
    return () => process.removeListener('SIGINT', handler);
  };
  const ctx = { adb, device, box: opts.box, serial: opts.serial, onInterrupt, sleep, now: () => new Date(), log: (line) => console.log(line),
    spawnAdb: (args) => spawnBackground(adbPath, opts.serial, args), npm: (name) => npmScript(name, { adb: adbPath, serial: opts.serial }) };
  const report = await RUNNERS[opts.command](opts, ctx);
  if (report?.verdict && !report.verdict.pass) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`os-shots: ${error.message}`);
    process.exit(error.exitCode ?? 1);
  });
}
