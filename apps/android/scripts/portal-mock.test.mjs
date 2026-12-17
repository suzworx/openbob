import { describe, expect, test, vi } from 'vitest';
import { assertHolder, CHOOSER, fileLock, restoreHomeSteps, drift, driftCommands, DRIFT_PIN, previousDrift, install, installCommands, runChild, scenarioNames, shots, shotsCommands, shotsStamp } from './portal-mock.mjs';
import { attached, AVD, avdConfig, MAIN_KEYS, withMainKeys, DEFAULT_LOCK, down, EMULATOR_FLAGS, emulatorCommand, HELD, homeOf, HOME_STEPS, imageFromTasklist, parseArgs,
  parseLockText, RESOLVE_HOME, up, writeAtomic } from './portal-mock.mjs';
import { HOME_ALIAS, setAlias } from './portal.mjs';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const DEVICES = 'List of devices attached\r\nPORTALSERIAL01\tdevice\r\nemulator-5554\tdevice\r\n\r\n';
const NO_EMU = 'List of devices attached\r\nPORTALSERIAL01\tdevice\r\n\r\n';
const LAUNCHER = 'com.google.android.apps.nexuslauncher/.NexusLauncherActivity';
/** The emulator's hardware serial (ro.serialno): portal.mjs's deviceKey, the device lock's key. */
const HW = 'EMULATOR30X1X1X0';
const START = `START -avd portal_go -port 5554 ${EMULATOR_FLAGS.join(' ')}`;

/**
 * A scripted emulator, PC and lock: adb calls, starts, kills and device-lock takes are recorded in `calls`.
 * `running`: emulator-5554 attached before up; `avd`: its `emu avd name`; `installed`: Bob there; `home`: what HOME
 * resolves to before the switch; `live`: the pids that are alive; `images`: tasklist's image per pid; `dies`: the started
 * emulator exits during boot; `killWorks`: emu kill stops it; `config`: the AVD's config.ini (reads and writes recorded).
 */
function fake({ running = false, avd = AVD, installed = true, home = LAUNCHER, lock = null, live = [], images = {}, dies = false,
  killWorks = true, config = 'hw.lcd.width=1280\nhw.mainKeys=no\nhw.ramSize=3072\n' } = {}) {
  const calls = [];
  const lines = [];
  const store = { lock, config, writes: [] };
  const alive = new Set(live);
  let attachedNow = running;
  let homeNow = home;
  const io = {
    lock: { read: () => store.lock, write: (r) => { store.lock = r; }, remove: () => { store.lock = null; } },
    adb: (args) => {
      const key = args.join(' ');
      calls.push(key);
      if (key === 'emu kill' && killWorks) { attachedNow = false; alive.clear(); }
      if (key.includes('set-home-activity')) homeNow = args.at(-1);
      const answers = {
        'emu avd name': () => `${avd}\r\nOK\r\n`,
        'shell getprop sys.boot_completed': () => '1\r\n',
        'shell getprop ro.serialno': () => `${HW}\r\n`,
        'shell pm path org.openbob.box': () => (installed ? 'package:/data/app/base.apk\r\n' : ''),
        [RESOLVE_HOME.join(' ')]: () => `priority=0 preferredOrder=0\r\n${homeNow}\r\n`,
      };
      return Object.hasOwn(answers, key) ? answers[key]() : '';
    },
    devices: () => (attachedNow ? DEVICES : NO_EMU),
    startEmulator: (command) => {
      calls.push(`START ${command.args.join(' ')}`);
      if (!dies) { attachedNow = true; alive.add(4242); alive.add(4343); }
      return 4242;
    },
    qemuChild: () => 4343,
    readFile: (path) => {
      calls.push(`READ ${path}`);
      if (store.config === null) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      return store.config;
    },
    writeFile: (path, text) => { calls.push(`WRITE ${path}`); store.writes.push(path); store.config = text; },
    imageOf: (pid) => images[pid] ?? '',
    alive: (pid) => alive.has(pid),
    kill: (pid) => { calls.push(`KILL ${pid}`); alive.delete(pid); },
    portalLock: (serial, command) => { calls.push(`LOCK ${serial} ${command}`); return () => calls.push(`UNLOCK ${serial}`); },
    sleep: async () => {},
    now: () => 0,
    log: (line) => lines.push(line),
  };
  return { io, calls, lines, store };
}

const opts = (over = {}) => ({ ...parseArgs(['up', '--holder', 'me'], {}), ...over });
const downOpts = (over = {}) => opts({ command: 'down', ...over });
const CONFIG = avdConfig(opts());
const locked = (command, steps) => ['shell getprop ro.serialno', `LOCK ${HW} ${command}`, ...steps.map((s) => s.join(' ')), `UNLOCK ${HW}`];
const HOME_CALLS = locked('portal-mock up', HOME_STEPS);

describe('parseArgs', () => {
  test('defaults', () => {
    expect(parseArgs(['up'], {})).toMatchObject({ command: 'up', avd: 'portal_go', serial: 'emulator-5554', lock: DEFAULT_LOCK,
      sdk: 'D:/Android/sdk', avdHome: 'D:/Android/avd', reuse: false, dryRun: false });
  });
  test('flags and env', () => {
    expect(parseArgs(['up', '--holder', 'unit-x', '--avd', 'other', '--reuse', '--dry-run'], { EMULATOR_LOCK: 'x.lock', ANDROID_HOME: 'S' }))
      .toMatchObject({ command: 'up', holder: 'unit-x', avd: 'other', reuse: true, dryRun: true, lock: 'x.lock', sdk: 'S' });
  });
  test('refuses an unknown command, flag or missing value', () => {
    expect(() => parseArgs([], {})).toThrow(/usage/);
    expect(() => parseArgs(['boot'], {})).toThrow(/usage/);
    expect(() => parseArgs(['up', '--force'], {})).toThrow(/unknown argument --force/);
    expect(() => parseArgs(['up', '--holder'], {})).toThrow(/--holder needs a value/);
  });
});

test('emulatorCommand boots the AVD headless on 5554', () => {
  const { exe, args } = emulatorCommand(opts({ sdk: 'D:/Android/sdk' }));
  expect(exe).toMatch(/D:[/\\]Android[/\\]sdk[/\\]emulator[/\\]emulator/);
  expect(args).toEqual(['-avd', 'portal_go', '-port', '5554', ...EMULATOR_FLAGS]);
  expect(EMULATOR_FLAGS).toEqual(expect.arrayContaining(['-no-window', '-no-audio', '-no-boot-anim']));
});

test('parsers: adb devices, resolve-activity, tasklist and the lock file', () => {
  expect([...attached('List of devices attached\nemulator-5554\toffline\nX\tdevice\n')]).toEqual(['X']);
  expect(homeOf(`priority=0\r\n${LAUNCHER}\r\n`)).toBe(LAUNCHER);
  expect(homeOf('priority=0\r\nandroid/com.android.internal.app.ResolverActivity\r\n')).toBe('');
  expect(homeOf('No activity found\r\n')).toBe('');
  expect(imageFromTasklist('"qemu-system-x86_64-headless.exe","3644","Console","2","1,024 K"\r\n')).toBe('qemu-system-x86_64-headless.exe');
  expect(imageFromTasklist('INFO: No tasks are running which match the specified criteria.\r\n')).toBe('');
  expect(parseLockText(null)).toBeNull();
  expect(parseLockText('{not json')).toEqual({ unreadable: true });
  expect(parseLockText('[]')).toEqual({ unreadable: true });
  expect(parseLockText('{"holder":"a"}')).toEqual({ holder: 'a' });
});

test('withMainKeys replaces, appends or leaves the line, keeping line endings', () => {
  expect(withMainKeys('a=1\nhw.mainKeys=no\nb=2\n')).toBe('a=1\nhw.mainKeys=yes\nb=2\n');
  expect(withMainKeys('a=1\r\nhw.mainKeys = no\r\n')).toBe('a=1\r\nhw.mainKeys=yes\r\n');
  expect(withMainKeys('a=1\nhw.mainKeys=yes\n')).toBeNull();
  expect(withMainKeys('a=1\r\nhw.mainKeys=yes\r\n')).toBeNull();
  expect(withMainKeys('a=1\n')).toBe('a=1\nhw.mainKeys=yes\n');
  expect(withMainKeys('a=1')).toBe('a=1\nhw.mainKeys=yes\n');
  expect(withMainKeys('a=1\r\nb=2')).toBe('a=1\r\nb=2\r\nhw.mainKeys=yes\r\n');
  expect(withMainKeys('hw.mainKeysX=no\n')).toBe('hw.mainKeysX=no\nhw.mainKeys=yes\n');
});

test('withMainKeys fixes every duplicate hw.mainKeys line, not only the first', () => {
  expect(withMainKeys('hw.mainKeys=yes\na=1\nhw.mainKeys=no\n')).toBe('hw.mainKeys=yes\na=1\nhw.mainKeys=yes\n');
  expect(withMainKeys('hw.mainKeys=no\r\nhw.mainKeys = no\r\n')).toBe('hw.mainKeys=yes\r\nhw.mainKeys=yes\r\n');
  expect(withMainKeys('hw.mainKeys=yes\nhw.mainKeys=yes\n')).toBeNull();
});

test('writeAtomic replaces the file through a temp file and leaves no temp behind', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mock-avd-'));
  try {
    const path = join(dir, 'config.ini');
    writeFileSync(path, 'hw.mainKeys=no\n');
    writeAtomic(path, 'hw.mainKeys=yes\n');
    expect(readFileSync(path, 'utf8')).toBe('hw.mainKeys=yes\n');
    expect(readdirSync(dir)).toEqual(['config.ini']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeAtomic removes its temp file when the rename fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mock-avd-'));
  try {
    const path = join(dir, 'config.ini');
    mkdirSync(path);
    expect(() => writeAtomic(path, 'hw.mainKeys=yes\n')).toThrow();
    expect(readdirSync(dir)).toEqual(['config.ini']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('up', () => {
  test('boots, waits, makes Bob HOME under the device lock and records its pids', async () => {
    const { io, calls, lines, store } = fake();
    await up(opts(), io);
    expect(calls).toEqual([`READ ${CONFIG}`, `WRITE ${CONFIG}`, START, 'shell getprop sys.boot_completed', 'shell pm path org.openbob.box', RESOLVE_HOME.join(' '), ...HOME_CALLS,
      RESOLVE_HOME.join(' ')]);
    expect(HOME_STEPS[1]).toEqual(['shell', 'cmd', 'package', 'set-home-activity', HOME_ALIAS]);
    expect(store.lock).toMatchObject({ holder: 'me', started: true, pid: 4242, qemuPid: 4343, previousHome: null });
    expect(lines.at(-1)).toBe('portal mock ready serial=emulator-5554 avd=portal_go started=true home=bob');
  });

  test('refuses a running emulator it did not start without --reuse', async () => {
    const { io, calls, store } = fake({ running: true });
    await expect(up(opts(), io)).rejects.toThrow(/did not start it.*--reuse/);
    expect(calls).toEqual([]);
    expect(store.lock).toBeNull();
  });

  test('--reuse records the HOME it replaces, loudly, and starts nothing', async () => {
    const { io, calls, lines, store } = fake({ running: true });
    await up(opts({ reuse: true }), io);
    expect(calls[0]).toBe('emu avd name');
    expect(calls.some((c) => c.startsWith('START'))).toBe(false);
    expect(lines.join('\n')).toMatch(new RegExp(`\\*\\*\\* --reuse: replacing this emulator's HOME ${LAUNCHER.replace(/[.]/g, '\\.')}`));
    expect(store.lock).toMatchObject({ started: false, pid: null, previousHome: LAUNCHER });
    expect(lines.at(-1)).toMatch(/started=false home=bob$/);
  });

  test('--reuse with Bob already HOME switches nothing', async () => {
    const { io, calls, store } = fake({ running: true, home: HOME_ALIAS });
    await up(opts({ reuse: true }), io);
    expect(calls.some((c) => c.includes('set-home-activity') || c.startsWith('LOCK'))).toBe(false);
    expect(store.lock.previousHome).toBeNull();
  });

  test('refuses a running emulator that is another AVD', async () => {
    const { io, store } = fake({ running: true, avd: 'pixel' });
    await expect(up(opts({ reuse: true }), io)).rejects.toThrow(/running "pixel", not portal_go/);
    expect(store.lock).toBeNull();
  });

  test('without Bob it says install first and changes no HOME', async () => {
    const { io, calls, lines } = fake({ installed: false });
    await up(opts(), io);
    expect(calls.some((c) => c.includes('set-home-activity'))).toBe(false);
    expect(lines.join('\n')).toMatch(/install first/);
    expect(lines.at(-1)).toMatch(/home=stock$/);
  });

  test.each([
    ['another holder', { holder: 'other', at: 'x', started: true, pid: 1 }, /held by "other"/],
    ['the same holder name', { holder: 'me', at: 'x', started: false, pid: null }, /held by "me"/],
    ['an unreadable lock', { unreadable: true }, /held by "unknown"/],
  ])("refuses %s with exit 3 and touches nothing", async (_, lock, message) => {
    const { io, calls, store } = fake({ lock, live: [1], images: { 1: 'emulator.exe' } });
    await expect(up(opts(), io)).rejects.toMatchObject({ exitCode: HELD, message: expect.stringMatching(message) });
    expect(calls).toEqual([]);
    expect(store.lock).toBe(lock);
  });

  test('takes over a stale lock (started, pid gone) with a fresh record', async () => {
    const stale = { holder: 'old', at: 'x', started: true, pid: 999, qemuPid: 998, serial: 'emulator-5554' };
    const { io, lines, store } = fake({ lock: stale, running: true, home: HOME_ALIAS });
    await up(opts({ reuse: true }), io);
    expect(lines[0]).toMatch(/stale emulator lock.*pid 999/);
    expect(store.lock).toMatchObject({ holder: 'me', started: false, pid: null, qemuPid: null });
  });

  test('a lock whose recorded pids live on as other programs (reused pids) is stale', async () => {
    const stale = { holder: 'old', at: 'x', started: true, pid: 999, qemuPid: 998, serial: 'emulator-5554' };
    const { io, lines, store } = fake({ lock: stale, running: true, home: HOME_ALIAS, live: [999, 998],
      images: { 999: 'notepad.exe', 998: 'chrome.exe' } });
    await up(opts({ reuse: true }), io);
    expect(lines[0]).toMatch(/stale emulator lock.*pid 999/);
    expect(store.lock).toMatchObject({ holder: 'me' });
  });

  test('a lock whose live pid has an unknown image (tasklist failed) is held, not stale', async () => {
    const lock = { holder: 'old', at: 'x', started: true, pid: 999, qemuPid: 998, serial: 'emulator-5554' };
    const { io, calls, store } = fake({ lock, live: [999] });
    await expect(up(opts(), io)).rejects.toMatchObject({ exitCode: HELD, message: expect.stringMatching(/held by "old"/) });
    expect(calls).toEqual([]);
    expect(store.lock).toBe(lock);
  });

  test('stops with "AVD portal_go not found" when its config.ini is missing', async () => {
    const { io, calls, store } = fake({ config: null });
    await expect(up(opts(), io)).rejects.toThrow(/AVD portal_go not found/);
    expect(calls.filter((c) => c.startsWith('START'))).toEqual([]);
    expect(store.lock).toBeNull();
  });

  test('a lock whose emulator pid is gone but whose qemu pid lives is not stale', async () => {
    const lock = { holder: 'old', at: 'x', started: true, pid: 999, qemuPid: 998, serial: 'emulator-5554' };
    const { io, calls, store } = fake({ lock, live: [998], images: { 998: 'qemu-system-x86_64-headless.exe' } });
    await expect(up(opts(), io)).rejects.toMatchObject({ exitCode: HELD, message: expect.stringMatching(/held by "old"/) });
    expect(calls).toEqual([]);
    expect(store.lock).toBe(lock);
  });

  test('a lock path that is a directory is "held by unknown" (exit 3), never a throw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mock-lock-'));
    try {
      const path = join(dir, 'emulator.lock');
      mkdirSync(path);
      expect(fileLock(path).read()).toEqual({ unreadable: true });
      expect(fileLock(join(dir, 'none.lock')).read()).toBeNull();
      const { io, calls } = fake();
      io.lock = fileLock(path);
      await expect(up(opts({ lock: path }), io)).rejects.toMatchObject({ exitCode: HELD, message: expect.stringMatching(/held by "unknown"/) });
      expect(calls).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('stops waiting when the emulator dies during boot and gives the lock back', async () => {
    const { io, store } = fake({ dies: true });
    await expect(up(opts(), io)).rejects.toThrow(/emulator \(pid 4242\) exited while waiting/);
    expect(store.lock).toBeNull();
  });

  test('dry run prints the plan (no nav bar, then the boot) and writes no lock or config', async () => {
    const { io, calls, lines, store } = fake();
    await up(opts({ dryRun: true }), io);
    expect(store.lock).toBeNull();
    expect(store.writes).toEqual([]);
    expect(calls.some((c) => c.startsWith('START') || c.startsWith('LOCK') || c.startsWith('WRITE'))).toBe(false);
    expect(lines[0]).toBe(`$ set ${MAIN_KEYS} in ${CONFIG} (persistent: the AVD keeps it after down)`);
    expect(lines[1]).toMatch(/emulator.* -avd portal_go -port 5554 -no-window/);
  });

  test('sets hw.mainKeys=yes once: a second up leaves the config alone', async () => {
    const { io, store } = fake();
    await up(opts(), io);
    expect(store.config).toBe('hw.lcd.width=1280\nhw.mainKeys=yes\nhw.ramSize=3072\n');
    await down(downOpts(), io);
    await up(opts(), io);
    expect(store.writes).toEqual([CONFIG]);
    expect(CONFIG).toMatch(/portal_go\.avd[/\\]config\.ini$/);
  });

  test("never edits another AVD's config or a reused emulator's", async () => {
    const other = fake();
    await up(opts({ avd: 'pixel' }), other.io);
    expect(other.calls.some((c) => c.startsWith('READ') || c.startsWith('WRITE'))).toBe(false);
    expect(other.lines[0]).toMatch(/not touching pixel's config\.ini/);
    const reused = fake({ running: true });
    await up(opts({ reuse: true }), reused.io);
    expect(reused.calls.some((c) => c.startsWith('READ') || c.startsWith('WRITE'))).toBe(false);
  });
});

describe('down', () => {
  test('kills only the emulator up started and releases the lock', async () => {
    const { io, calls, store } = fake();
    await up(opts(), io);
    calls.length = 0;
    await down(downOpts(), io);
    expect(calls).toEqual(['emu kill']);
    expect(store.lock).toBeNull();
  });

  test('stops its own qemu and emulator pids when emu kill leaves them, only while they are still emulator images', async () => {
    let t = 0;
    const lock = { holder: 'me', started: true, pid: 4242, qemuPid: 4343, serial: 'emulator-5554', avd: AVD };
    const { io, calls, lines } = fake({ lock, live: [4242, 4343], killWorks: false,
      images: { 4343: 'qemu-system-x86_64-headless.exe', 4242: 'notepad.exe' } });
    io.now = () => (t += 30_000);
    await down(downOpts(), io);
    expect(calls).toEqual(['emu kill', 'KILL 4343']);
    expect(lines.join('\n')).toMatch(/not stopping pid 4242: it is now "notepad.exe"/);
  });

  test('a reused emulator stays running with its previous HOME back, under the device lock', async () => {
    const { io, calls, lines, store } = fake({ running: true });
    await up(opts({ reuse: true }), io);
    calls.length = 0;
    await down(downOpts(), io);
    expect(calls).toEqual(locked('portal-mock down', [['shell', 'cmd', 'package', 'set-home-activity', LAUNCHER], setAlias(false)]));
    expect(lines.join('\n')).toMatch(/left running/);
    expect(store.lock).toBeNull();
  });

  test("a reused emulator whose HOME was the chooser gets only Bob's alias off, so Android asks again", async () => {
    const { io, calls, store } = fake({ running: true, home: 'android/com.android.internal.app.ResolverActivity' });
    await up(opts({ reuse: true }), io);
    expect(store.lock.previousHome).toBe(CHOOSER);
    calls.length = 0;
    await down(downOpts(), io);
    expect(calls).toEqual(locked('portal-mock down', [setAlias(false)]));
    expect(restoreHomeSteps(CHOOSER)).toEqual([setAlias(false)]);
    expect(restoreHomeSteps('; reboot')).toEqual([setAlias(false)]);
    expect(restoreHomeSteps('a.b/.Home$Inner')[0].at(-1)).toBe("'a.b/.Home$Inner'");
  });

  test("refuses another holder's lock and an unreadable one", async () => {
    for (const lock of [{ holder: 'other', at: 'x', started: true, pid: 1 }, { unreadable: true }]) {
      const { io, calls, store } = fake({ lock });
      await expect(down(downOpts(), io)).rejects.toMatchObject({ exitCode: HELD });
      expect(calls).toEqual([]);
      expect(store.lock).toBe(lock);
    }
  });
});

describe('install and shots', () => {
  const held = { holder: 'me', serial: 'emulator-5554', started: true };
  const tail = (a) => a.replace(/\\/g, '/').split('/').pop();
  const withRun = (f, status = 0) => { f.io.run = (exe, args) => { f.calls.push(`RUN ${args.map(tail).join(' ')}`); return status; }; return f; };

  test('parseArgs takes a scenario for shots and --apk for install only', () => {
    expect(parseArgs(['shots', 'os-home', '--holder', 'me'], {})).toMatchObject({ command: 'shots', scenario: 'os-home', holder: 'me' });
    expect(parseArgs(['install', '--apk', 'x.apk'], {})).toMatchObject({ command: 'install', apk: 'x.apk' });
    expect(() => parseArgs(['shots'], {})).toThrow(/scenario name or all/);
    expect(() => parseArgs(['shots', '--dry-run'], {})).toThrow(/scenario name or all/);
    expect(() => parseArgs(['up', '--apk', 'x.apk'], {})).toThrow(/unknown argument --apk/);
  });

  test('installCommands builds then installs on the emulator only; --apk skips the build', () => {
    const o = parseArgs(['install', '--holder', 'me'], {});
    const [build, inst] = installCommands(o);
    expect(build.args[0]).toMatch(/gradlew\.mjs$/);
    expect(build.args.slice(1)).toEqual(['assembleDebug']);
    expect(inst.args[0]).toMatch(/portal\.mjs$/);
    expect(inst.args.slice(1)).toEqual(['install', '--serial', 'emulator-5554', '--holder', 'me']);
    const only = installCommands({ ...o, apk: 'a.apk' });
    expect(only).toHaveLength(1);
    expect(only[0].args.slice(1, 6)).toEqual(['install', '--serial', 'emulator-5554', '--holder', 'me']);
    expect(only[0].args.at(-2)).toBe('--apk');
  });

  test('shotsCommands writes each scenario under mock-shots/<date>, never data/portal/qa', () => {
    const o = parseArgs(['shots', 'all', '--holder', 'me'], {});
    const names = scenarioNames('all', () => ['os-home.json', 'README.md', 'ready.json']);
    expect(names).toEqual(['os-home', 'ready']);
    expect(scenarioNames('os-home')).toEqual(['os-home']);
    const steps = shotsCommands(o, names, shotsStamp(new Date(2026, 11, 2, 9, 5, 7)));
    expect(steps).toHaveLength(2);
    expect(steps[0].args[0]).toMatch(/os-shots\.mjs$/);
    expect(steps[0].args.slice(1, 8)).toEqual(['run', 'os-home', '--serial', 'emulator-5554', '--holder', 'me', '--mock']);
    expect(steps.map((step) => step.name)).toEqual(['os-home', 'ready']);
    const out = steps[0].args.at(-1).replace(/\\/g, '/');
    expect(out).toMatch(/data\/portal\/mock-shots\/2026-12-02\/os-home-090507$/);
    expect(out).not.toMatch(/portal\/qa/);
  });

  test('both refuse without the lock or under another holder (exit 3), running nothing', async () => {
    for (const [run, argv] of [[install, ['install', '--holder', 'me']], [shots, ['shots', 'os-home', '--holder', 'me']]]) {
      const o = parseArgs(argv, {});
      const none = withRun(fake());
      await expect(run(o, none.io)).rejects.toMatchObject({ exitCode: HELD, message: expect.stringMatching(/portal:mock:up/) });
      const other = withRun(fake({ lock: { ...held, holder: 'them' } }));
      await expect(run(o, other.io)).rejects.toMatchObject({ exitCode: HELD, message: expect.stringMatching(/held by "them"/) });
      expect([...none.calls, ...other.calls]).toEqual([]);
    }
    expect(() => assertHolder({ lock: 'x', holder: 'me' }, { unreadable: true })).toThrow(/held by "unknown"/);
  });

  test('install builds, installs, then makes Bob HOME under the device lock', async () => {
    const f = withRun(fake({ lock: held, running: true }));
    await install(parseArgs(['install', '--holder', 'me'], {}), f.io);
    expect(f.calls.slice(0, 2)).toEqual(['RUN gradlew.mjs assembleDebug', 'RUN portal.mjs install --serial emulator-5554 --holder me']);
    expect(f.calls.slice(2, 7)).toEqual(locked('portal-mock install', HOME_STEPS));
    expect(f.lines.at(-1)).toBe('portal mock installed serial=emulator-5554 home=bob');
  });

  test('install stops at a failed build', async () => {
    const f = withRun(fake({ lock: held, running: true }), 1);
    await expect(install(parseArgs(['install', '--holder', 'me'], {}), f.io)).rejects.toThrow(/gradlew\.mjs exited 1/);
    expect(f.calls).toEqual(['RUN gradlew.mjs assembleDebug']);
  });

  test('shots runs each scenario with --mock and names the ones that failed', async () => {
    const f = withRun(fake({ lock: held, running: true }), 2);
    await expect(shots(parseArgs(['shots', 'os-home', '--holder', 'me'], {}), f.io)).rejects.toThrow(/scenarios failed: os-home \(exit 2\)$/);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatch(/^RUN os-shots\.mjs run os-home --serial emulator-5554 --holder me --mock --out os-home-\d{6}$/);
    // Several: only the failed ones, by name (not by argument position).
    const some = withRun(fake({ lock: held, running: true }));
    some.io.run = (exe, args) => { some.calls.push(args[2]); return args[2] === 'ready' ? 1 : 0; };
    const many = { ...parseArgs(['shots', 'all', '--holder', 'me'], {}) };
    await expect(shots(many, some.io)).rejects.toThrow(/scenarios failed: ready \(exit 1\)$/);
    expect(some.calls.length).toBeGreaterThan(1);
  });

  test('shots names each failed child with its exit code and logs it into that scenario\'s out dir', async () => {
    const f = withRun(fake({ lock: held, running: true }));
    const logs = [];
    f.io.run = (exe, args, log) => { logs.push([args.at(-1), log]); return 3; };
    await expect(shots(parseArgs(['shots', 'os-home', '--holder', 'me'], {}), f.io)).rejects.toThrow('scenarios failed: os-home (exit 3)');
    expect(logs).toEqual([[logs[0][0], join(logs[0][0], 'os-shots.log')]]);
  });

  describe('runChild with a log', () => {
    const withLog = async (fn) => {
      const dir = mkdtempSync(join(tmpdir(), 'portal-mock-log-'));
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const echoed = () => [...out.mock.calls, ...err.mock.calls].map(([c]) => String(c)).join('');
      try { await fn(join(dir, 'os-home', 'os-shots.log'), echoed); } finally {
        out.mockRestore(); err.mockRestore(); rmSync(dir, { recursive: true, force: true });
      }
    };

    test('tees stdout and stderr to the console and the log, and resolves the exit code', () => withLog(async (log, echoed) => {
      const code = await runChild(process.execPath, ['-e', 'console.log("out-line"); console.error("err-line"); process.exit(3)'], log);
      expect(code).toBe(3);
      for (const text of [readFileSync(log, 'utf8'), echoed()]) {
        expect(text).toContain('out-line');
        expect(text).toContain('err-line');
      }
    }));

    // Windows has no signals between processes: a self-kill there exits with code 1, so this runs on POSIX only.
    test.skipIf(process.platform === 'win32')('a child killed by a signal resolves "signal <name>"', () => withLog(async (log) => {
      const result = await runChild(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM"); setTimeout(() => {}, 5000)'], log);
      expect(result).toMatch(/^signal SIG/);
    }));

    test('a spawn error resolves 1 and prints the message to the console and the log', () => withLog(async (log, echoed) => {
      const code = await runChild(join(tmpdir(), 'no-such-exe-portal-mock'), [], log);
      expect(code).toBe(1);
      expect(readFileSync(log, 'utf8')).toMatch(/ENOENT/);
      expect(echoed()).toMatch(/ENOENT/);
    }));
  });

  test('shots reports a child killed by a signal by its signal name', async () => {
    const f = withRun(fake({ lock: held, running: true }));
    f.io.run = async () => 'signal SIGTERM';
    await expect(shots(parseArgs(['shots', 'os-home', '--holder', 'me'], {}), f.io)).rejects.toThrow('scenarios failed: os-home (signal SIGTERM)');
  });

  test('drift pins each scenario under qa/drift/<date>/<time>/mock and compares only with --ref', () => {
    const o = parseArgs(['drift', '--holder', 'me'], {});
    expect(o.scenario).toBe('all');
    expect(o.pin).toBe(String(DRIFT_PIN));
    const { dir, runs, compare } = driftCommands(o, ['os-home'], ['2026-12-02', '090507']);
    expect(dir.replace(/\\/g, '/')).toMatch(/data\/portal\/qa\/drift\/2026-12-02\/090507$/);
    expect(runs[0].args.slice(1, 10)).toEqual(['run', 'os-home', '--serial', 'emulator-5554', '--holder', 'me', '--mock', '--pin', String(DRIFT_PIN)]);
    expect(runs[0].args.at(-1).replace(/\\/g, '/')).toMatch(/090507\/mock\/os-home$/);
    expect(compare).toEqual([]);
    const r = parseArgs(['drift', 'os-home', '--ref', 'refdir', '--pin', '5', '--holder', 'me'], {});
    expect(r.scenario).toBe('os-home');
    const withRef = driftCommands(r, ['os-home'], ['2026-12-02', '090507']);
    expect(withRef.runs[0].args).toContain('5');
    expect(withRef.compare[0].args.slice(0, 3)).toEqual(['-3.11', '-I', expect.stringMatching(/drift\.py$/)]);
    expect(() => parseArgs(['shots', 'os-home', '--ref', 'x'], {})).toThrow(/unknown argument --ref/);
  });

  const fwd = (p) => p.replace(/\\/g, '/');

  test('one drift call writes every scenario under a single <date>/<time>/mock stamp', () => {
    const o = parseArgs(['drift', 'all', '--holder', 'me'], {});
    const { dir, runs } = driftCommands(o, ['os-home', 'ready', 'sleep'], ['2026-12-02', '090507']);
    const outs = runs.map((step) => fwd(step.args.at(-1)));
    expect(outs.map((out) => out.slice(0, out.lastIndexOf('/')))).toEqual(Array(3).fill(fwd(join(dir, 'mock'))));
    expect(outs.map((out) => out.split('/').at(-1))).toEqual(['os-home', 'ready', 'sleep']);
  });

  test('--ref skips stray files, failed runs and runs missing a scenario this call shoots', () => {
    const dir = mkdtempSync(join(tmpdir(), 'drift-'));
    const mk = (run, names, report) => {
      for (const n of names) mkdirSync(join(dir, run, 'mock', n), { recursive: true });
      if (report) writeFileSync(join(dir, run, 'report.json'), JSON.stringify(report));
    };
    try {
      mk('2026-12-02/070000', ['os-home', 'ready']);
      mk('2026-12-02/080000', ['os-home', 'ready'], { failed: ['os-home/home.png'] });
      mk('2026-12-02/083000', ['os-home']);
      mk('2026-12-02/084000', ['os-home', 'ready'], { failed: [] });
      writeFileSync(join(dir, 'notes.txt'), 'stray');
      writeFileSync(join(dir, '2026-12-02', 'stray.log'), 'stray');
      const stamp = ['2026-12-02', '090000'];
      expect(fwd(previousDrift(dir, stamp, ['os-home', 'ready']))).toBe(fwd(join(dir, '2026-12-02/084000/mock')));
      writeFileSync(join(dir, '2026-12-02/084000/report.json'), JSON.stringify({ failed: ['ready/x.png'] }));
      expect(fwd(previousDrift(dir, stamp, ['os-home', 'ready']))).toBe(fwd(join(dir, '2026-12-02/070000/mock')));
      expect(fwd(previousDrift(dir, stamp, ['os-home']))).toBe(fwd(join(dir, '2026-12-02/083000/mock')));
      expect(previousDrift(dir, stamp, ['sleep'])).toBeNull();
      for (const bad of ['{"failed": [', JSON.stringify({ failed: [], scored: 0 }),
        JSON.stringify({ failed: [], scored: 1, shots: [{ shot: 'ready/x.png', verdict: 'missing' }] })]) {
        writeFileSync(join(dir, '2026-12-02/070000/report.json'), bad);
        expect(previousDrift(dir, stamp, ['os-home', 'ready'])).toBeNull();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('--ref defaults to the newest earlier drift run, and none means no compare', async () => {
    const tree = { r: ['2026-12-01', '2026-12-02'], 'r/2026-12-01': ['235959'], 'r/2026-12-02': ['080000', '090000', '090507', '100000'],
      'r/2026-12-01/235959': ['mock'], 'r/2026-12-02/080000': ['mock'], 'r/2026-12-02/090000': ['report.json'],
      'r/2026-12-02/090507': ['mock'], 'r/2026-12-02/100000': ['mock'] };
    const ls = (d) => tree[fwd(d)] ?? [];
    expect(fwd(previousDrift('r', ['2026-12-02', '090507'], [], { ls, report: () => null }))).toBe('r/2026-12-02/080000/mock');
    expect(previousDrift('r', ['2026-12-01', '235959'], [], { ls, report: () => null })).toBeNull();
    const f = withRun(fake({ lock: held, running: true }));
    const seen = [];
    f.io.previousDrift = (...args) => { seen.push(args); return 'prev/mock'; };
    await drift(parseArgs(['drift', 'os-home', '--holder', 'me'], {}), f.io);
    expect(seen).toHaveLength(1);
    expect(seen[0][2]).toEqual(['os-home']);
    expect(f.lines).toContain('--ref defaults to the previous drift run: prev/mock');
    expect(f.calls.at(-1)).toMatch(/^RUN -3\.11 -I drift\.py --ref mock --cand mock --out \d{6}$/);
    const none = withRun(fake({ lock: held, running: true }));
    none.io.previousDrift = () => null;
    await drift(parseArgs(['drift', 'os-home', '--holder', 'me'], {}), none.io);
    expect(none.lines).toContain('no previous drift run: this run is the reference');
    expect(none.calls.every((c) => !/drift\.py/.test(c))).toBe(true);
    expect(none.lines.at(-1)).toMatch(/^portal mock drift reference dir=/);
  });

  test('drift fails when the compare is over threshold', async () => {
    const f = withRun(fake({ lock: held, running: true }));
    f.io.run = (exe, args) => { f.calls.push(exe); return exe === 'py' ? 1 : 0; };
    await expect(drift(parseArgs(['drift', 'os-home', '--ref', 'r', '--holder', 'me'], {}), f.io)).rejects.toThrow(/drift over threshold/);
    expect(f.calls.at(-1)).toBe('py');
  });

  test('install and shots refuse a lock for another serial or an emulator that is not attached, running nothing', async () => {
    for (const [run, argv] of [[install, ['install', '--holder', 'me']], [shots, ['shots', 'os-home', '--holder', 'me']]]) {
      const o = parseArgs(argv, {});
      const other = withRun(fake({ lock: { ...held, serial: 'emulator-5556' }, running: true }));
      await expect(run(o, other.io)).rejects.toThrow(/lock is for emulator-5556, not emulator-5554/);
      const gone = withRun(fake({ lock: held, running: false }));
      await expect(run(o, gone.io)).rejects.toThrow(/emulator-5554 is not attached \(adb devices\).*portal:mock:up/);
      expect([...other.calls, ...gone.calls]).toEqual([]);
    }
  });

  test('dry runs print the commands and run nothing', async () => {
    const f = withRun(fake());
    await shots(parseArgs(['shots', 'os-home', '--dry-run'], {}), f.io);
    await install(parseArgs(['install', '--dry-run'], {}), f.io);
    expect(f.calls.filter((c) => c.startsWith('RUN') || c.startsWith('LOCK'))).toEqual([]);
    expect(f.lines.filter((l) => l.startsWith('$ node'))).toHaveLength(3);
  });
});
