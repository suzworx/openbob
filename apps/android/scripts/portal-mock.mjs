// The mock Portal: the Android 10 emulator AVD `portal_go` (API 29 x86_64, 1280x800, 160 dpi, landscape), booted
// headless as a stand-in for the Meta Portal Go (docs/plans/portal-bob-os-plan.md section 41).
//
//   npm run portal:mock:up   --workspace @bob/android -- [--holder <name>] [--avd <name>] [--reuse] [--dry-run]
//   npm run portal:mock:down --workspace @bob/android -- [--holder <name>] [--dry-run]
//   npm run portal:mock:install --workspace @bob/android -- [--apk <file>] [--holder <name>] [--dry-run]
//   npm run portal:mock:shots --workspace @bob/android -- <scenario|all> [--holder <name>] [--dry-run]
//   npm run portal:mock:drift --workspace @bob/android -- [<scenario|all>] [--ref <dir>] [--pin <epochMs>]
//     [--holder <name>] [--dry-run]
//
// install and shots run only for the holder of the emulator lock (`up` with the same --holder); else they refuse (exit
// 3). install builds the debug APK (`node scripts/gradlew.mjs assembleDebug`, skipped with --apk), installs it with
// `portal.mjs install --serial emulator-5554` (its checks and steps, emulator only) and makes Bob HOME again as `up`
// does. install and shots also refuse unless the lock is for emulator-5554 and adb devices lists it attached. shots
// runs `os-shots.mjs run <scenario> --serial emulator-5554 --mock` for one scenario or every one in scripts/scenarios
// (all; --mock: no quiet hours, no household volume give-back, no qa pending file, no real_audio step), each into
// data/portal/mock-shots/<yyyy-mm-dd>/<scenario>-<hhmmss>/ (git-ignored), never the Portal's qa folders. drift (plan
// 41.5) is shots (default all) with `--pin` (DRIFT_PIN unless --pin): Bob's clock pinned before each scenario, frozen
// for each shot, unpinned at the end, into data/portal/qa/drift/<yyyy-mm-dd>/<hhmmss>/mock/<scenario>/; with --ref
// <dir> (<scenario>/<shot>.png, e.g. an earlier drift run's mock/) it then runs tools/visual-gate/drift.py, which
// scores each shot by SSIM against the reference with docs/plans/evidence/41.5/masks.json, writes report.json and
// contact sheets beside mock/, and fails (exit 1) when any shot is below the masks' threshold. One drift call (all or
// one scenario) writes every scenario under that one stamp. --ref defaults to the newest earlier drift run's mock/ (the
// log line says so); with no earlier run there is no compare and the run is a reference (exit 0).
//
// One user of the emulator at a time: `up` takes D:/bob-os-scratch/emulator.lock (EMULATOR_LOCK overrides) and refuses
// with exit 3 while ANY lock is there, the same holder name included; an unreadable lock is "held by unknown". Only a
// stale lock (it says `started` but its emulator and qemu pids are both gone, or now run another program) is taken
// over; a lock path that is a directory or not a lock record is "held by unknown" too. Every `up` writes a fresh lock
// record.
//
// Before a boot it makes the AVD match the Portal's app area (1280x800, no navigation bar): it sets every `hw.mainKeys`
// line to `hw.mainKeys=yes` in <ANDROID_AVD_HOME>/portal_go.avd/config.ini (only that AVD, only when a line says
// otherwise; written to a temp file, then renamed over it). The change is PERSISTENT: the AVD keeps it after `down`,
// for every later boot by anyone. So is Bob as HOME after a cold boot: portal_go is the mock's own AVD, and `down`
// gives HOME back only after `--reuse` took over an emulator someone else started. A missing config.ini stops `up`
// with "AVD portal_go not found". The Portal's 60 px
// top stable inset (Meta's status area) is not mocked: the stock status bar stays 24 dp
// (docs/plans/evidence/41.1/mock-display-2026-12-02.md says why). A reused emulator keeps the config it booted with.
//
// With no emulator-5554 running it boots the AVD headless (-no-window -no-audio -no-boot-anim -no-snapshot) detached,
// records the emulator's pid and its qemu-system child's pid, and waits up to 5 minutes for sys.boot_completed (it
// stops early when the emulator exits). An emulator-5554 it did not start belongs to someone else: `up` refuses unless
// --reuse (and the AVD must be the same). With --reuse it prints the HOME it replaces, records it in the lock
// (`chooser` when there was no single default) and `down` gives it back: that HOME again, then Bob's alias off (for the
// chooser only the alias off, so Android asks again), as portal:restore does; a HOME that is already Bob is left alone.
//
// It installs nothing: with org.openbob.box there it turns Bob's HOME alias on and makes it the home activity (`cmd
// package set-home-activity org.openbob.box/.HomeAlias`, as portal:provision does), under portal.mjs's device lock for
// the emulator (keyed by portal.mjs's deviceKey: its hardware serial, as every Portal command keys it); else it says
// "install first". Last a ready line: `portal mock ready serial=emulator-5554 avd=portal_go started=true|false
// home=bob|stock`.
//
// `down` stops only an emulator this script started: `adb -s <serial> emu kill`, then, if it outlives 60 s, its own
// recorded qemu and emulator pids, each only while tasklist still names it emulator.exe or qemu-system-*.exe (a pid can
// be reused); never a process by name. A reused emulator is left running with its previous HOME back. Then it releases
// the lock; another holder's lock refuses (exit 3). --dry-run prints the commands and runs nothing but read-only adb
// queries. The emulator is found at ANDROID_HOME (default D:/Android/sdk)/emulator/emulator.exe, the AVDs at
// ANDROID_AVD_HOME (default D:/Android/avd); adb as portal:converse finds it.
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findAdb } from './converse.mjs';
import { adbRunner, BOX, deviceKey, HOME_ALIAS, holdPortalLock, isComponent, setAlias, shellWord } from './portal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

export const AVD = 'portal_go';
export const PORT = 5554;
export const DEFAULT_LOCK = 'D:/bob-os-scratch/emulator.lock';
export const EMULATOR_FLAGS = ['-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-gpu', 'swangle_indirect'];
export const BOOT_TIMEOUT_MS = 5 * 60_000;
export const KILL_TIMEOUT_MS = 60_000;
/** Exit code for a lock someone else holds (as portal.mjs's Portal lock). */
export const HELD = 3;
/** The images `down` may stop by pid: the emulator and its qemu child. */
export const EMULATOR_IMAGE = /^(emulator|qemu-system-[\w-]+)\.exe$/i;

const usage = 'usage: node scripts/portal-mock.mjs up|down|install|shots|drift [<scenario|all>] [--holder <name>] [--avd <name>] ' +
  '[--reuse] [--apk <file>] [--ref <dir>] [--pin <epochMs>] [--dry-run]';
export const COMMANDS = ['up', 'down', 'install', 'shots', 'drift'];
/** The drift run's fixed clock: 2026-12-02 15:30 UTC. */
export const DRIFT_PIN = Date.UTC(2026, 11, 2, 15, 30);
/** Where drift runs go (git-ignored). */
export const DRIFT_ROOT = resolve(ROOT, 'data/portal/qa/drift');
/** Where the mock's shots go: never the Portal's data/portal/qa evidence. */
export const MOCK_SHOTS = resolve(ROOT, 'data/portal/mock-shots');
export const SCENARIOS = resolve(HERE, 'scenarios');

/** The scenario a command names and the arguments after it. */
function splitScenario(command, args) {
  if (command === 'shots') {
    const scenario = args[0];
    if (!scenario || scenario.startsWith('--')) throw new Error(`shots needs a scenario name or all\n${usage}`);
    return { scenario, rest: args.slice(1) };
  }
  if (command === 'drift') {
    const scenario = args[0] && !args[0].startsWith('--') ? args[0] : 'all';
    return { scenario, rest: scenario === args[0] ? args.slice(1) : args };
  }
  return { scenario: null, rest: args };
}

/** Whether `arg` is an option that takes a value for `command`. */
function takesValue(arg, command) {
  if (arg === '--holder' || arg === '--avd') return true;
  if (arg === '--apk') return command === 'install';
  return (arg === '--ref' || arg === '--pin') && command === 'drift';
}

export function parseArgs(argv, env = process.env) {
  const [command, ...args] = argv;
  if (!COMMANDS.includes(command)) throw new Error(usage);
  const { scenario, rest } = splitScenario(command, args);
  const opts = defaultOpts(command, scenario, env);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--reuse') opts.reuse = true;
    else if (takesValue(arg, command)) {
      const value = rest[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value\n${usage}`);
      opts[arg.slice(2)] = value;
      i += 1;
    } else throw new Error(`unknown argument ${arg}\n${usage}`);
  }
  return opts;
}

/** parseArgs' options before any flag. */
function defaultOpts(command, scenario, env) {
  return {
    command,
    avd: AVD,
    serial: `emulator-${PORT}`,
    holder: basename(ROOT),
    lock: env.EMULATOR_LOCK || DEFAULT_LOCK,
    sdk: env.ANDROID_HOME || 'D:/Android/sdk',
    avdHome: env.ANDROID_AVD_HOME || 'D:/Android/avd',
    reuse: false,
    dryRun: false,
    apk: null,
    ref: null,
    pin: String(DRIFT_PIN),
    scenario,
  };
}

/** The config.ini line that hides the navigation bar (Android's qemu.hw.mainkeys=1), as the Portal has none. */
export const MAIN_KEYS = 'hw.mainKeys=yes';

/** `text` with every hw.mainKeys line set to yes (replaced in place, else appended), or null when all say yes. */
export function withMainKeys(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\n/);
  const keys = lines.flatMap((l, i) => (/^hw\.mainKeys[ \t]*=/.test(l) ? [i] : []));
  const wrong = keys.filter((i) => !/^hw\.mainKeys[ \t]*=[ \t]*yes[ \t]*\r?$/.test(lines[i]));
  if (keys.length > 0 && wrong.length === 0) return null;
  for (const i of wrong) lines[i] = MAIN_KEYS + (lines[i].endsWith('\r') ? '\r' : '');
  if (keys.length > 0) return lines.join('\n');
  return `${text}${text === '' || text.endsWith('\n') ? '' : eol}${MAIN_KEYS}${eol}`;
}

/** Writes `text` to `path` atomically: a temp file beside it, then a rename over it (no half-written config.ini). */
export function writeAtomic(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** The AVD's config.ini path; null for any AVD but the mock's own, which `up` never edits. */
export const avdConfig = (opts) => (opts.avd === AVD ? join(opts.avdHome, `${AVD}.avd`, 'config.ini') : null);

/** The emulator binary and its arguments for `up`. */
export const emulatorCommand = (opts) => ({
  exe: join(opts.sdk, 'emulator', process.platform === 'win32' ? 'emulator.exe' : 'emulator'),
  args: ['-avd', opts.avd, '-port', String(PORT), ...EMULATOR_FLAGS],
});

/** The adb steps that make Bob HOME: his alias on, then the home activity (portal:provision's two HOME steps). */
export const HOME_STEPS = [setAlias(true), ['shell', 'cmd', 'package', 'set-home-activity', HOME_ALIAS]];
export const RESOLVE_HOME = ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.HOME', '-a', 'android.intent.action.MAIN'];
const setHome = (component) => ['shell', 'cmd', 'package', 'set-home-activity', shellWord(component)];
/** The previousHome a --reuse records when HOME was the chooser (no single default). */
export const CHOOSER = 'chooser';
/**
 * The adb steps that give a reused emulator its HOME back: that HOME (none for the chooser or for a value that is not
 * a component, as portal.mjs's restoreSteps checks it), then Bob's alias off.
 */
export const restoreHomeSteps = (previous) => [...(isComponent(previous) ? [setHome(previous)] : []), setAlias(false)];

/** The component `resolve-activity --brief` names (its last line), or '' when it names none or only the chooser. */
export function homeOf(text) {
  const last = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? '';
  return /^[\w.]+\/[\w.$]+$/.test(last) && !last.includes('ResolverActivity') ? last : '';
}
const isBob = (home) => home === HOME_ALIAS || home.startsWith(`${BOX}/`);

/** The image name in `tasklist /FI "PID eq <pid>" /FO CSV /NH` output, or '' when no such process. */
export function imageFromTasklist(text) {
  const match = /^"([^"]+)","(\d+)"/m.exec(text);
  return match ? match[1] : '';
}

export class HeldError extends Error {
  constructor(lock, path) {
    super(`the emulator is held by "${lock?.holder ?? 'unknown'}"${lock?.at ? ` since ${lock.at}` : ''} (${path}); ` +
      'wait for it, or ask that holder to run portal:mock:down');
    this.exitCode = HELD;
  }
}

/** The lock file as the store reads it: null when absent, { unreadable: true } when it is not a lock record. */
export function parseLockText(text) {
  if (text === null) return null;
  try {
    const lock = JSON.parse(text);
    return lock && typeof lock === 'object' && typeof lock.holder === 'string' ? lock : { unreadable: true };
  } catch {
    return { unreadable: true };
  }
}

/** The emulator lock file; a path it cannot read as a file (a directory, say) is unreadable, never a throw. */
export const fileLock = (path) => ({
  read: () => {
    if (!existsSync(path)) return null;
    try { return parseLockText(readFileSync(path, 'utf8')); } catch { return { unreadable: true }; }
  },
  write: (record) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`); },
  remove: () => rmSync(path, { force: true }),
});

/** What adb devices lists as attached, by serial. */
export const attached = (text) => new Set(text.split(/\r?\n/).map((l) => l.trim().split(/\s+/))
  .filter(([serial, state]) => serial && state === 'device').map(([serial]) => serial));

/**
 * Runs exe (no shell) and returns its exit code. With log, tees stdout and stderr live to the console and appends each
 * chunk to log (so it survives Ctrl+C), resolving the exit code, `signal <name>` when killed, or 1 on a spawn error.
 */
export function runChild(exe, args, log) {
  if (!log) return spawnSync(exe, args, { stdio: 'inherit' }).status ?? 1;
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, '');
  return new Promise((done) => {
    let settled = false;
    const finish = (result) => { if (!settled) { settled = true; done(result); } };
    const child = spawnChild(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const tee = (out) => (chunk) => { out.write(chunk); appendFileSync(log, chunk); };
    child.stdout.on('data', tee(process.stdout));
    child.stderr.on('data', tee(process.stderr));
    child.on('error', (error) => { tee(process.stderr)(`${error.message}\n`); finish(1); });
    child.on('close', (code, signal) => finish(code ?? (signal ? `signal ${signal}` : 1)));
  });
}

const realIo = (opts) => {
  const adbPath = findAdb();
  return {
    lock: fileLock(opts.lock),
    adb: adbRunner({ adb: adbPath, serial: opts.serial, dryRun: opts.dryRun }),
    devices: () => spawnSync(adbPath, ['devices'], { encoding: 'utf8' }).stdout ?? '',
    startEmulator: ({ exe, args }) => {
      const child = spawnChild(exe, args, { detached: true, stdio: 'ignore', env: { ...process.env, ANDROID_AVD_HOME: opts.avdHome }, windowsHide: true });
      child.unref();
      return child.pid;
    },
    qemuChild: (pid) => {
      const run = spawnSync('powershell', ['-NoProfile', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${Number(pid)} AND Name LIKE 'qemu-system%'").ProcessId`], { encoding: 'utf8' });
      const found = Number.parseInt((run.stdout ?? '').trim().split(/\s+/)[0], 10);
      return Number.isInteger(found) ? found : null;
    },
    readFile: (path) => readFileSync(path, 'utf8'),
    writeFile: writeAtomic,
    imageOf: (pid) => imageFromTasklist(spawnSync('tasklist', ['/FI', `PID eq ${Number(pid)}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout ?? ''),
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } },
    kill: (pid) => process.kill(pid),
    portalLock: (key, command) => holdPortalLock({ key, holder: opts.holder, command }),
    run: runChild,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log: (line) => console.log(line),
  };
};

const tryRead = (adb, args) => { try { return adb(args, { read: true, probe: true }).trim(); } catch { return ''; } };

async function waitFor(io, check, timeoutMs, what, abort = () => null) {
  const until = io.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    const why = abort();
    if (why) throw new Error(`${why} while waiting for ${what}`);
    if (io.now() >= until) throw new Error(`timed out waiting for ${what}`);
    await io.sleep(2000);
  }
}

/** Runs `fn` under portal.mjs's device lock for the emulator, keyed as portal.mjs keys it (the rule for any HOME change). */
function underDeviceLock(opts, io, command, fn) {
  if (opts.dryRun) return fn();
  const release = io.portalLock(deviceKey(opts, io.adb), command);
  try {
    return fn();
  } finally {
    release();
  }
}

/** Sets hw.mainKeys=yes in the mock AVD's config.ini before a boot: idempotent, never another AVD's file. */
function ensureMainKeys(opts, io) {
  const path = avdConfig(opts);
  if (!path) { io.log(`not touching ${opts.avd}'s config.ini: only ${AVD} is the mock (it may show a navigation bar)`); return; }
  let text;
  try { text = io.readFile(path); } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`AVD ${AVD} not found: no ${path} (ANDROID_AVD_HOME=${opts.avdHome})`);
    throw error;
  }
  const next = withMainKeys(text);
  if (next === null) return;
  io.log(`$ set ${MAIN_KEYS} in ${path} (persistent: the AVD keeps it after down)`);
  if (!opts.dryRun) io.writeFile(path, next);
}

/**
 * `pid` is alive and still an emulator or qemu image (a reused pid runs another program), as stopOwn checks it. An
 * unknown image ('': tasklist failed) counts as the emulator's, so the lock stays held: it fails safe.
 */
const isOwnImage = (io, pid) => {
  if (!Number.isInteger(pid) || !io.alive(pid)) return false;
  const image = io.imageOf(pid);
  return image === '' || EMULATOR_IMAGE.test(image);
};
/** A lock `up` may take over: it started an emulator whose pid and qemu pid (when recorded) are both gone or reused. */
const isStale = (lock, io) => lock.started === true && Number.isInteger(lock.pid) && !isOwnImage(io, lock.pid) &&
  !isOwnImage(io, lock.qemuPid);

/** Throws unless the emulator lock is free or stale. */
function takeLock(opts, io) {
  const held = io.lock.read();
  if (held?.unreadable) throw new HeldError(null, opts.lock);
  if (held && !isStale(held, io)) throw new HeldError(held, opts.lock);
  if (held) io.log(`taking over a stale emulator lock: "${held.holder}" started pid ${held.pid}, which is gone with its qemu`);
}

/** Whether the emulator is already running; throws unless that is allowed (--reuse) and it runs our AVD. */
function checkRunning(opts, io) {
  if (!attached(io.devices()).has(opts.serial)) return false;
  if (!opts.reuse) {
    throw new Error(`${opts.serial} is already running and this script did not start it (someone else's?); ` +
      'pass --reuse to use it (down then gives its HOME back and leaves it running), or stop it first');
  }
  const runningAvd = tryRead(io.adb, ['emu', 'avd', 'name']).split(/\r?\n/)[0].trim();
  if (runningAvd !== opts.avd) throw new Error(`${opts.serial} is running "${runningAvd || 'unknown'}", not ${opts.avd}; stop it first`);
  return true;
}

export async function up(opts, io = realIo(opts)) {
  takeLock(opts, io);
  const running = checkRunning(opts, io);
  // A fresh record on every up: never a started:true carried over from an earlier run.
  let record = { holder: opts.holder, serial: opts.serial, avd: opts.avd, started: false, pid: null, qemuPid: null, previousHome: null,
    at: new Date(io.now()).toISOString() };
  const save = (next) => { if (!opts.dryRun) io.lock.write(next); return next; };
  save(record);
  try {
    if (running) io.log(`--reuse: using ${opts.serial} (${opts.avd}), already running; down leaves it running`);
    else record = startEmulator(opts, io, record, save);
    if (!opts.dryRun) record = await waitForBoot(opts, io, record, save);
    let home = 'stock';
    if (tryRead(io.adb, ['shell', 'pm', 'path', BOX]).startsWith('package:')) ({ record, home } = makeBobHome(opts, io, record, save));
    else io.log(`${BOX} is not installed on ${opts.serial}: install first (D-41.3-a), then run up again for HOME`);
    io.log(`portal mock ready serial=${opts.serial} avd=${opts.avd} started=${record.started} home=${opts.dryRun ? 'dry-run' : home}`);
    return record;
  } catch (error) {
    // A failed up leaves nothing behind: stop what this run started, give HOME and the lock back.
    if (!opts.dryRun) await down(opts, io).catch(() => {});
    throw error;
  }
}

/** Starts the emulator (unless --dry-run); the record with its pid. */
function startEmulator(opts, io, record, save) {
  ensureMainKeys(opts, io);
  const command = emulatorCommand(opts);
  io.log(`$ ${command.exe} ${command.args.join(' ')}`);
  if (opts.dryRun) return record;
  return save({ ...record, started: true, pid: io.startEmulator(command) });
}

/** Waits for the emulator in adb and for boot_completed; the record with its qemu pid when this run started it. */
async function waitForBoot(opts, io, record, save) {
  let current = record;
  const died = () => (current.started && !io.alive(current.pid) ? `the emulator (pid ${current.pid}) exited` : null);
  await waitFor(io, () => attached(io.devices()).has(opts.serial), BOOT_TIMEOUT_MS, `${opts.serial} in adb devices`, died);
  if (current.started) current = save({ ...current, qemuPid: io.qemuChild(current.pid) });
  await waitFor(io, () => tryRead(io.adb, ['shell', 'getprop', 'sys.boot_completed']) === '1', BOOT_TIMEOUT_MS, 'sys.boot_completed', died);
  return current;
}

/** Makes Bob the emulator's HOME (recording a reused emulator's own HOME first); the record and 'bob' or 'stock'. */
function makeBobHome(opts, io, record, save) {
  const before = homeOf(tryRead(io.adb, RESOLVE_HOME));
  if (isBob(before)) return { record, home: 'bob' };
  let current = record;
  if (!current.started) {
    io.log(`*** --reuse: replacing this emulator's HOME ${before || '(none or the chooser)'} with Bob; down gives it back ***`);
    current = save({ ...current, previousHome: before || CHOOSER });
  }
  underDeviceLock(opts, io, 'portal-mock up', () => { for (const step of HOME_STEPS) io.adb(step); });
  const after = opts.dryRun ? '' : homeOf(tryRead(io.adb, RESOLVE_HOME));
  const home = isBob(after) ? 'bob' : 'stock';
  if (!opts.dryRun && home !== 'bob') io.log(`warning: HOME resolves to ${after || 'nothing'}, not Bob`);
  return { record: current, home };
}

/** Stops `pid` only while it is still an emulator or qemu image: a pid can be reused by another program. */
function stopOwn(io, pid, what) {
  if (!Number.isInteger(pid) || !io.alive(pid)) return;
  const image = io.imageOf(pid);
  if (!EMULATOR_IMAGE.test(image)) { io.log(`not stopping pid ${pid}: it is now "${image || 'gone'}", not the ${what}`); return; }
  io.log(`emu kill did not stop it; stopping its own ${what} pid ${pid} (${image})`);
  io.kill(pid);
}

/** Stops the emulator `up` started: emu kill, then its own pids if it outlives the timeout. */
async function stopStarted(opts, io, held) {
  io.adb(['emu', 'kill']);
  if (!opts.dryRun) {
    const pids = [held.qemuPid, held.pid].filter(Number.isInteger);
    const gone = () => !attached(io.devices()).has(held.serial) && !pids.some((pid) => io.alive(pid));
    try {
      await waitFor(io, gone, KILL_TIMEOUT_MS, `${held.serial} to stop`);
    } catch {
      stopOwn(io, held.qemuPid, 'qemu');
      stopOwn(io, held.pid, 'emulator');
    }
  }
  io.log(`stopped ${held.serial} (${held.avd})`);
}

/** A reused emulator stays running: only its own HOME is given back. */
function leaveRunning(opts, io, held) {
  if (held.previousHome) {
    io.log(`giving ${held.serial} its HOME back: ${held.previousHome}`);
    if (held.previousHome !== CHOOSER && !isComponent(held.previousHome)) {
      io.log(`previousHome "${held.previousHome}" is not a component: only turning Bob's alias off`);
    }
    underDeviceLock(opts, io, 'portal-mock down', () => { for (const step of restoreHomeSteps(held.previousHome)) io.adb(step); });
  }
  io.log(`${held.serial} was running before up, so it is left running`);
}

export async function down(opts, io = realIo(opts)) {
  const held = io.lock.read();
  if (!held) { io.log(`no emulator lock at ${opts.lock}; nothing to stop`); return; }
  if (held.unreadable) throw new HeldError(null, opts.lock);
  if (held.holder !== opts.holder) throw new HeldError(held, opts.lock);
  if (held.started) await stopStarted(opts, io, held);
  else leaveRunning(opts, io, held);
  if (!opts.dryRun) io.lock.remove();
  io.log(`emulator lock released (${opts.lock})`);
}

// --- install and shots: the mock's own driver, only for the emulator lock's holder ----------------------------------

/** Throws unless this holder took the emulator lock with `up`: install and shots never drive an emulator someone else holds. */
export function assertHolder(opts, lock) {
  if (!lock) {
    const error = new Error(`no emulator lock at ${opts.lock}: start the mock first ` +
      `(npm run portal:mock:up --workspace @bob/android -- --holder ${opts.holder})`);
    error.exitCode = HELD;
    throw error;
  }
  if (lock.unreadable) throw new HeldError(null, opts.lock);
  if (lock.holder !== opts.holder) throw new HeldError(lock, opts.lock);
}

const nodeStep = (name, args) => ({ exe: process.execPath, args: [join(HERE, name), ...args] });
const shown = ({ exe, args }) => `$ ${basename(exe)} ${args.join(' ')}`;

/** install's commands: the debug build (unless --apk), then portal.mjs install on the emulator only. */
export function installCommands(opts) {
  const build = opts.apk ? [] : [nodeStep('gradlew.mjs', ['assembleDebug'])];
  const apk = opts.apk ? ['--apk', resolve(opts.apk)] : [];
  return [...build, nodeStep('portal.mjs', ['install', '--serial', opts.serial, '--holder', opts.holder, ...apk])];
}

/** The scenario names `shots` runs: every scripts/scenarios JSON for all, else the one named. */
export function scenarioNames(scenario, list = () => readdirSync(SCENARIOS)) {
  if (scenario !== 'all') return [scenario];
  return list().filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

const pad = (n) => String(n).padStart(2, '0');
/** The date folder and time suffix of a shots run, in local time: ['2026-12-02', '153012']. */
export const shotsStamp = (date) => [`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
  `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`];

/**
 * shots' commands: os-shots run per scenario on the emulator, each into its own mock-shots folder, each with its name.
 * --mock: the emulator has no household (no audio, nobody asleep), so os-shots skips its quiet hours and volume give-back.
 */
export function shotsCommands(opts, names, [day, time], root = MOCK_SHOTS, { dir = (name) => join(root, day, `${name}-${time}`), extra = [] } = {}) {
  return names.map((name) => ({ name, out: dir(name), ...nodeStep('os-shots.mjs', ['run', name, '--serial', opts.serial, '--holder', opts.holder,
    '--mock', ...extra, '--out', dir(name)]) }));
}

/** Runs each os-shots step, its output in <out>/os-shots.log; returns the failed ones as "<scenario> (exit 3)" or "(signal X)". */
async function runShots(opts, io, steps) {
  const failed = [];
  for (const step of steps) {
    io.log(shown(step));
    if (opts.dryRun) continue;
    const status = await io.run(step.exe, step.args, join(step.out, 'os-shots.log'));
    if (status !== 0) failed.push(`${step.name} (${typeof status === 'number' ? `exit ${status}` : status})`);
  }
  return failed;
}

const dirsOf = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);
const reportOf = (file) => {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { unreadable: true }; }
};
/** A report.json that bars its run from being the reference: unreadable, a failure, nothing scored or a missing shot. */
const badReport = (r) => Boolean(r && (r.unreadable || r.failed?.length || r.scored === 0 || r.shots?.some((s) => s.verdict === 'missing')));

/**
 * The newest drift run's mock/ folder before [day, time] under root that can be the reference, or null when there is none.
 * A run whose report.json is unreadable, recorded a failure, scored nothing or listed a missing shot, or whose mock/ lacks
 * one of names, is skipped, so slow drift never creeps past
 * the gate by comparing each run to a near-identical failed one. ls lists directories only; report reads a report.json or null.
 */
export function previousDrift(root, [day, time], names = [], { ls = dirsOf, report = reportOf } = {}) {
  const now = `${day}/${time}`;
  const usable = (run) => ls(join(root, run)).includes('mock') && !badReport(report(join(root, run, 'report.json')))
    && names.every((name) => ls(join(root, run, 'mock')).includes(name));
  const runs = ls(root).flatMap((d) => ls(join(root, d)).map((t) => `${d}/${t}`)).filter((run) => run < now).sort();
  const ref = runs.findLast(usable);
  return ref ? join(root, ref, 'mock') : null;
}

/** drift's folder, its os-shots runs (shots with --pin, each into <dir>/mock/<scenario>) and, with --ref, the compare. */
export function driftCommands(opts, names, [day, time], root = DRIFT_ROOT) {
  const dir = join(root, day, time);
  const runs = shotsCommands(opts, names, [day, time], root, { dir: (name) => join(dir, 'mock', name), extra: ['--pin', opts.pin] });
  const compare = opts.ref ? [{ name: 'compare', exe: 'py', args: ['-3.11', '-I', join(ROOT, 'tools/visual-gate/drift.py'),
    '--ref', resolve(opts.ref), '--cand', join(dir, 'mock'), '--out', dir] }] : [];
  return { dir, runs, compare };
}

/** Throws unless the lock is this target's and the emulator is attached: install and shots never drive another device. */
export function assertTarget(opts, lock, devicesText) {
  if (lock.serial !== opts.serial) {
    throw new Error(`the emulator lock is for ${lock.serial ?? 'no serial'}, not ${opts.serial}: run portal:mock:up again`);
  }
  if (!attached(devicesText).has(opts.serial)) {
    throw new Error(`${opts.serial} is not attached (adb devices): start it with npm run portal:mock:up --workspace @bob/android`);
  }
}

/** The lock and target checks both share; a dry run only notes a missing lock. */
function checkHolder(opts, io) {
  const lock = io.lock.read();
  if (opts.dryRun && !lock) {
    io.log('dry run: no emulator lock held (a real run refuses)');
    return;
  }
  assertHolder(opts, lock);
  assertTarget(opts, lock, io.devices());
}

export async function install(opts, io = realIo(opts)) {
  checkHolder(opts, io);
  for (const step of installCommands(opts)) {
    io.log(shown(step));
    if (opts.dryRun) continue;
    const status = io.run(step.exe, step.args);
    if (status !== 0) throw new Error(`${basename(step.args[0])} exited ${status}`);
  }
  underDeviceLock(opts, io, 'portal-mock install', () => { for (const step of HOME_STEPS) io.adb(step); });
  const after = opts.dryRun ? '' : homeOf(tryRead(io.adb, RESOLVE_HOME));
  if (!opts.dryRun && !isBob(after)) throw new Error(`HOME resolves to ${after || 'nothing'}, not Bob`);
  io.log(`portal mock installed serial=${opts.serial} home=${opts.dryRun ? 'dry-run' : 'bob'}`);
}

export async function shots(opts, io = realIo(opts)) {
  checkHolder(opts, io);
  const steps = shotsCommands(opts, scenarioNames(opts.scenario), shotsStamp(new Date(io.now())));
  const failed = await runShots(opts, io, steps);
  if (failed.length) throw new Error(`scenarios failed: ${failed.join(', ')}`);
}

export async function drift(opts, io = realIo(opts)) {
  checkHolder(opts, io);
  const stamp = shotsStamp(new Date(io.now()));
  const names = scenarioNames(opts.scenario);
  if (!opts.ref) {
    const ref = (io.previousDrift ?? previousDrift)(DRIFT_ROOT, stamp, names);
    io.log(ref ? `--ref defaults to the previous drift run: ${ref}` : 'no previous drift run: this run is the reference');
    opts = { ...opts, ref };
  }
  const { dir, runs, compare } = driftCommands(opts, names, stamp);
  const failed = await runShots(opts, io, runs);
  for (const step of compare) {
    io.log(shown(step));
    if (!opts.dryRun && io.run(step.exe, step.args) !== 0) failed.push('drift over threshold (report.json)');
  }
  io.log(`portal mock drift ${opts.ref ? 'compared' : 'reference'} dir=${dir}`);
  if (failed.length) throw new Error(`drift failed: ${failed.join(', ')}`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    await ({ up, down, install, shots, drift })[opts.command](opts);
  } catch (error) {
    console.error(error.message);
    process.exit(error.exitCode ?? 1);
  }
}
