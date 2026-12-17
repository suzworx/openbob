import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { ACCESSIBILITY_COMPONENT, adbRunner, apkDebuggable, assertDisableable, AUTOSTART_BOOT, bobInFront, buildRelease, COMPILE_PROFILE, deviceKey, epochLines,
  findAapt2, findSerial, focusOf, GRANTS, HOME_ALIAS, install, INSTALL_PROFILE, keepStock, listsAlias, META_APPS, META_HOME, mergeSnapshot, OTA_APPS, parseArgs,
  parseHome, parsePackages, provision, provisionSteps, reboot, rebootDir, rebootVerdict, RELEASE_APK, restore, restoreSteps, SCREEN_SETTINGS,
  sdkCandidates, sdkDirFrom, signArgs, stockHome, streamVolume, timelineMd, wifiIp, withoutAccessibilityService, zipEntries } from './portal.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'portal.mjs');
const snapshots = resolve(here, '../../../data/portal');
const backups = resolve(snapshots, 'backup');

const GETPROP = 'shell getprop ro.serialno';

/**
 * Runs the CLI as a dry run with an empty PATH, so a dry run that tried to reach adb would fail instead of touching a
 * device. `commands` are the printed adb commands without their `adb -s <serial> ` prefix (a Wi-Fi serial prints as
 * `<wifi-adb>`), minus the leading `getprop ro.serialno` every run starts with (`getprop` says whether it did).
 * `cwd` is where node runs (npm --workspace runs scripts in apps/android) and `initCwd` where npm was invoked (INIT_CWD).
 */
function dryRun(args, serial = 'TESTSERIAL', { cwd, initCwd } = {}) {
  const env = { PATH: '', ...(initCwd ? { INIT_CWD: initCwd } : {}) };
  const run = spawnSync(process.execPath, [script, ...args, '--dry-run', '--serial', serial], { encoding: 'utf8', env, cwd });
  const prefix = `$ adb -s ${serial.includes(':') ? '<wifi-adb>' : serial} `;
  const printed = run.stdout.split('\n').filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length));
  const getprop = printed[0] === GETPROP;
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, getprop, commands: getprop ? printed.slice(1) : printed };
}

/**
 * Runs provision or restore in process against a scripted Portal whose hardware serial (ro.serialno) is `hw`, as a dry
 * run (nothing is checked or renamed). Returns the adb commands it ran (getprop aside) and everything it printed.
 */
function onPortal(action, { serial, hw }) {
  const calls = [];
  const adb = (args) => {
    const cmd = args.join(' ');
    if (cmd === GETPROP) return `${hw}\r\n`;
    calls.push(cmd);
    return '';
  };
  const printed = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...parts) => printed.push(parts.join(' ')));
  const opts = { action, serial, dryRun: true, disableMetaApps: false, snapshot: null };
  let error = null;
  try {
    opts.device = deviceKey(opts, adb);
    ({ provision, restore })[action](opts, adb);
  } catch (caught) {
    error = caught;
  } finally {
    log.mockRestore();
  }
  return { calls, printed: printed.join('\n'), error, device: opts.device };
}

/** Runs `fn(serial, file)` with a throwaway snapshot for a fresh serial under data/portal, removed afterwards. */
function withSnapshot(name, content, fn) {
  const serial = `VITEST-${name}-${process.pid}`;
  const file = resolve(snapshots, `${serial}-provision.json`);
  mkdirSync(snapshots, { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  try {
    return fn(serial, file);
  } finally {
    rmSync(file, { force: true });
  }
}

const SET_HOME = 'shell am broadcast --include-stopped-packages -n fun.openbob.box/.HomeAliasReceiver -a fun.openbob.box.action.SET_HOME --ez enabled';
const QUERY_HOME = 'shell cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.HOME';
const PM_PACKAGE_STATE = /^shell pm (enable|disable|disable-user|default-state)\b/;

// The values measured on a stock Portal Go (2026-11-26).
const STOCK_SETTINGS = [
  { ns: 'secure', key: 'screensaver_enabled', value: '1' },
  { ns: 'secure', key: 'screensaver_components', value: 'com.facebook.alohaapps.launcher/com.facebook.aloha.app.home.touch.HomeDreamService' },
  { ns: 'secure', key: 'screensaver_activate_on_sleep', value: '1' },
  { ns: 'secure', key: 'screensaver_activate_on_dock', value: '1' },
  { ns: 'system', key: 'screen_off_timeout', value: '300000' },
];
// Not read on the Portal yet: Android keeps no adb_allowed_connection_time until something sets it.
const ADB_UNSET = { ns: 'global', key: 'adb_allowed_connection_time', value: 'null' };
const STOCK = { serial: 'S', takenAt: 't-stock', home: META_HOME, disabledBefore: ['com.facebook.alohaapps.devicesetup'],
  settings: [...STOCK_SETTINGS, ADB_UNSET], disabledByProvision: ['com.facebook.alohaapps.superframe'], grantedByProvision: GRANTS };
const revokes = (perms) => perms.map((perm) => `shell pm revoke fun.openbob.box ${perm}`);
const REVOKES = revokes(GRANTS);
const GRANT_CMDS = GRANTS.map((perm) => `shell pm grant fun.openbob.box ${perm}`);
// What an older provision granted and recorded: READ_LOGS too, for a presence greeting since removed.
const OLDER = { ...STOCK, grantedByProvision: ['android.permission.READ_LOGS', 'android.permission.WRITE_SECURE_SETTINGS'] };
const OLDER_REVOKES = revokes(OLDER.grantedByProvision);

const NEVER = ['fun.openbob.box', 'xyz.heybob.android', 'com.facebook.alohaapps.devicesetup', 'com.facebook.appverifier',
  'com.facebook.alohaapps.launcher', 'com.facebook.alohaapps.settings', 'com.facebook.alohaservices.presence',
  'com.facebook.alohaservices.deviceadmin', 'com.facebook.portal.webview', 'com.android.settings', 'com.android.systemui', 'android'];
// Disabled only behind --block-ota, and allowed by the guard by name.
const OTA = ['com.facebook.aloha.alohaotasetup', 'com.facebook.aloha.otaui'];
const OTA_TOUCH = /ota_disable_automatic_update|alohaotasetup|otaui/;

const cmdsOf = (steps) => steps.map((s) => s.args.join(' '));
const checksOf = (steps) => steps.filter((s) => s.alias !== undefined).map((s) => [s.args.join(' '), s.alias]);

describe('portal:provision --dry-run', () => {
  test('Bob switches his alias on, the HOME list proves it, then he becomes home; nothing is disabled unless asked', () => {
    const { status, commands } = dryRun(['provision']);
    expect(status).toBe(0);
    const at = (cmd) => commands.indexOf(cmd);
    expect(at(`${SET_HOME} true`)).toBeGreaterThan(-1);
    expect(at(QUERY_HOME)).toBeGreaterThan(at(`${SET_HOME} true`));
    expect(at(`shell cmd package set-home-activity ${HOME_ALIAS}`)).toBeGreaterThan(at(QUERY_HOME));
    expect(commands.filter((c) => PM_PACKAGE_STATE.test(c))).toEqual([]);
  });

  test('HIL: a stale standard Bob task never survives provisioning; Bob comes back through HOME', () => {
    const { commands } = dryRun(['provision', '--disable-meta-apps']);
    const at = (cmd) => commands.indexOf(cmd);
    expect(at('shell am force-stop fun.openbob.box')).toBeGreaterThan(at(`shell cmd package set-home-activity ${HOME_ALIAS}`));
    expect(commands.slice(-2)).toEqual(['shell am force-stop fun.openbob.box',
      'shell am start -a android.intent.action.MAIN -c android.intent.category.HOME']);
  });

  test('HIL: makes sure Bob may reopen himself after a crash, before the restart; restore leaves that grant', () => {
    // Row 27.1 adds two more Bob's-own grants before the restart: the install app-op and the DeviceIdle whitelist.
    const grant = 'shell appops set fun.openbob.box SYSTEM_ALERT_WINDOW allow';
    const { commands } = dryRun(['provision']);
    expect(commands.at(-5)).toBe(grant);
    expect(commands.at(-4)).toBe('shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES allow');
    expect(commands.at(-3)).toBe('shell dumpsys deviceidle whitelist +fun.openbob.box');
    // The overlay grant is Bob's own and restore leaves it; the overnight install's two are taken back.
    expect(dryRun(['restore']).commands.filter((c) => c.includes('appops')))
      .toEqual(['shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES default']);
    expect(dryRun(['restore']).commands).toContain('shell dumpsys deviceidle whitelist -fun.openbob.box');
  });

  test('disables only the listed Meta consumer apps behind --disable-meta-apps', () => {
    const { status, commands } = dryRun(['provision', '--disable-meta-apps']);
    expect(status).toBe(0);
    const disabled = commands.filter((c) => PM_PACKAGE_STATE.test(c));
    expect(disabled).toEqual(META_APPS.map((app) => `shell pm disable-user --user 0 ${app.pkg}`));
  });

  test('never uninstalls, never names Bob\'s phone app and never touches a protected package', () => {
    const plain = dryRun(['provision', '--disable-meta-apps']).commands;
    const blocking = dryRun(['provision', '--disable-meta-apps', '--block-ota']).commands;
    for (const [commands, untouched] of [[plain, [...NEVER, ...OTA]], [blocking, NEVER]]) {
      expect(commands.length).toBeGreaterThan(5);
      for (const c of commands) {
        expect(c).not.toMatch(/uninstall|pm clear/);
        expect(c).not.toContain('xyz.heybob.android');
        for (const pkg of untouched.filter((p) => p !== 'fun.openbob.box')) expect(c.split(' ')).not.toContain(pkg);
      }
    }
  });

  test('review 1: grants Bob only WRITE_SECURE_SETTINGS, first, before anything else changes, and records it for restore', () => {
    const { status, stdout, commands } = dryRun(['provision', '--disable-meta-apps']);
    expect(status).toBe(0);
    expect(commands.filter((c) => c.includes(' pm grant '))).toEqual(['shell pm grant fun.openbob.box android.permission.WRITE_SECURE_SETTINGS']);
    expect(commands.join('\n')).not.toContain('READ_LOGS');
    const first = commands.indexOf(GRANT_CMDS[0]);
    expect(first).toBe(commands.findLastIndex((c) => / (settings get|pm list packages) /.test(c)) + 1);
    expect(commands.slice(first, first + GRANT_CMDS.length)).toEqual(GRANT_CMDS);
    expect(commands.indexOf(`${SET_HOME} true`)).toBe(first + GRANT_CMDS.length);
    const line = stdout.split('\n').find((l) => l.startsWith('would write ')) ?? '';
    expect(JSON.parse(line.slice(line.indexOf(': ') + 2) || 'null')?.grantedByProvision).toEqual(GRANTS);
  });

  test('hardening: --block-ota is opt-in; without it nothing about Meta OS updates is read, changed or recorded', () => {
    for (const args of [['provision'], ['provision', '--disable-meta-apps']]) {
      const { status, stdout, commands } = dryRun(args);
      expect(status).toBe(0);
      expect(commands.filter((c) => OTA_TOUCH.test(c))).toEqual([]);
      expect(stdout).not.toMatch(OTA_TOUCH);
    }
  });

  test('hardening: --block-ota records the update setting, then turns automatic updates off and disables the two OTA packages', () => {
    const { status, commands } = dryRun(['provision', '--block-ota']);
    expect(status).toBe(0);
    const get = commands.indexOf('shell settings get global ota_disable_automatic_update');
    const put = commands.indexOf('shell settings put global ota_disable_automatic_update 1');
    expect(get).toBeGreaterThan(-1);
    expect(put).toBeGreaterThan(get);
    expect(commands).toContain('shell pm list packages -e');
    expect(commands.filter((c) => PM_PACKAGE_STATE.test(c))).toEqual(OTA.map((pkg) => `shell pm disable-user --user 0 ${pkg}`));
    expect(OTA_APPS.map((app) => app.pkg)).toEqual(OTA);
  });

  test('hardening: --block-ota belongs to provision only', () => {
    expect(dryRun(['restore', '--block-ota']).status).not.toBe(0);
    expect(dryRun(['install', '--apk', FULL_APK, '--block-ota']).status).not.toBe(0);
  });

  test('refuses an unknown flag instead of guessing', () => {
    const { status, stderr } = dryRun(['provision', '--disable-meta-app']);
    expect(status).not.toBe(0);
    expect(stderr).toContain('--disable-meta-app');
  });

  test('records the five screen settings and the adb key timeout, then turns Meta\'s screensaver off and keeps the PC\'s adb key', () => {
    const { commands } = dryRun(['provision']);
    const gets = commands.filter((c) => c.startsWith('shell settings get ')).map((c) => c.split(' ').slice(-2).join(' '));
    expect(gets).toEqual([...SCREEN_SETTINGS.map(([ns, key]) => `${ns} ${key}`), 'global adb_allowed_connection_time']);
    const puts = commands.filter((c) => c.startsWith('shell settings put '));
    expect(puts).toEqual(['shell settings put secure screensaver_enabled 0', 'shell settings put global adb_allowed_connection_time 0']);
    expect(commands.indexOf(puts[0])).toBeGreaterThan(commands.findLastIndex((c) => c.startsWith('shell settings get ')));
  });

  test('hardening: a stock snapshot from before the adb timeout and the grants keeps its values and gains only those', () => {
    const before = { ...STOCK, settings: STOCK_SETTINGS, grantedByProvision: undefined };
    withSnapshot('OLDSTOCK', before, (serial, file) => {
      const run = dryRun(['provision'], serial);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('filling in grantedByProvision, global adb_allowed_connection_time');
      const line = run.stdout.split('\n').find((l) => l.startsWith(`would write ${file}: `)) ?? '';
      const written = JSON.parse(line.slice(`would write ${file}: `.length) || 'null');
      expect(written.settings.slice(0, STOCK_SETTINGS.length)).toEqual(STOCK_SETTINGS);
      expect(written.settings.slice(STOCK_SETTINGS.length).map((s) => `${s.ns} ${s.key}`)).toEqual(['global adb_allowed_connection_time']);
      expect(written.grantedByProvision).toEqual(GRANTS);
    });
  });

  test('keeps an existing stock snapshot, says so, and shows the snapshot it would write', () => {
    const old = { serial: 'S', takenAt: 't-stock', home: META_HOME, disabledBefore: ['com.facebook.alohaapps.devicesetup'],
      disabledByProvision: [] };
    withSnapshot('KEEP', old, (serial, file) => {
      const run = dryRun(['provision'], serial);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('keeping the stock snapshot from t-stock');
      expect(run.stdout).toContain('filling in settings');
      const line = run.stdout.split('\n').find((l) => l.startsWith(`would write ${file}: `)) ?? '';
      const written = JSON.parse(line.slice(`would write ${file}: `.length) || 'null');
      // The stock fields stay exactly as recorded; only the missing settings are filled in.
      expect(written).toMatchObject({ takenAt: 't-stock', home: META_HOME, disabledBefore: old.disabledBefore });
      expect(written.settings.map((s) => `${s.ns} ${s.key}`))
        .toEqual([...SCREEN_SETTINGS.map(([ns, key]) => `${ns} ${key}`), 'global adb_allowed_connection_time']);
      // A dry run writes nothing.
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(old);
    });
  });

  test('refuses a snapshot whose HOME is Bob: it is not stock', () => {
    withSnapshot('BOBHOME', { ...STOCK, home: HOME_ALIAS }, (serial) => {
      const run = dryRun(['provision'], serial);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain('is not stock');
      expect(run.commands.filter((c) => c.includes('broadcast'))).toEqual([]);
    });
  });

  test('takes the stock snapshot from --snapshot, and refuses one that does not exist', () => {
    withSnapshot('ELSEWHERE', STOCK, (_, file) => {
      const run = dryRun(['provision', '--snapshot', file], 'OTHER-CHECKOUT');
      expect(run.status).toBe(0);
      expect(run.stdout).toContain(`keeping the stock snapshot from t-stock (${file})`);
    });
    const missing = dryRun(['provision', '--snapshot', resolve(snapshots, 'no-such-snapshot.json')]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('does not exist');
  });

  test('Devin3 A: every run first reads the hardware serial its files are named by', () => {
    for (const args of [['provision'], ['restore'], ['install', '--apk', FULL_APK]]) expect(dryRun(args).getprop).toBe(true);
  });

  test('Devin4 2: a dry run that cannot read the hardware serial (no adb) falls back, says the preview may omit steps, and names no address', () => {
    const run = dryRun(['provision'], '../192.0.2.9:5555');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/data[\\/]portal[\\/]wifi-adb-provision\.json/);
    expect(run.stdout).toContain('"serial":"wifi-adb"');
    expect(run.stdout).toContain('may omit steps');
    expect(run.stdout).toContain('--snapshot');
    expect(`${run.stdout}${run.stderr}`).not.toContain('192.0.2.9');
    expect(run.commands.length).toBeGreaterThan(5);
  });

  test('Devin4 2: a dry run reads the hardware serial from a reachable Portal (read-only), and runs nothing else', () => {
    const hw = `VITESTDRY${process.pid}`;
    const file = resolve(snapshots, `${hw}-provision.json`);
    mkdirSync(snapshots, { recursive: true });
    writeFileSync(file, JSON.stringify(STOCK));
    const spawned = [];
    const printed = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...parts) => printed.push(parts.join(' ')));
    try {
      const opts = { action: 'restore', serial: '192.0.2.5:5555', dryRun: true, snapshot: null };
      const adb = adbRunner(opts, (_cmd, args) => {
        spawned.push(args.slice(2).join(' '));
        return { status: 0, stdout: args.slice(2).join(' ') === GETPROP ? `${hw}\r\n` : '', stderr: '' };
      });
      opts.device = deviceKey(opts, adb);
      restore(opts, adb);
      expect(opts.device).toBe(hw);
      // Only getprop reached the Portal; everything restore would do was printed, the Wi-Fi snapshot's steps included.
      expect(spawned).toEqual([GETPROP]);
      expect(printed.join('\n')).toContain('shell pm default-state --user 0 com.facebook.alohaapps.superframe');
      expect(printed.join('\n')).not.toContain('may omit steps');
      expect(printed.join('\n')).not.toContain('192.0.2.5');
    } finally {
      log.mockRestore();
      rmSync(file, { force: true });
    }
  });

  test('HIL round 4: a dry run picks the attached Portal as a real run does, then reads its hardware serial', () => {
    const hw = `VITESTATTACHED${process.pid}`;
    const file = resolve(snapshots, `${hw}-provision.json`);
    mkdirSync(snapshots, { recursive: true });
    writeFileSync(file, JSON.stringify(STOCK));
    // A scripted adb with one Portal attached over USB (its adb serial is its hardware serial).
    const spawned = [];
    const oneDevice = (_cmd, args) => {
      spawned.push(args.join(' '));
      if (args.join(' ') === 'get-serialno') return { status: 0, stdout: `${hw}\n`, stderr: '' };
      if (args.join(' ') === `-s ${hw} ${GETPROP}`) return { status: 0, stdout: `${hw}\r\n`, stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    const printed = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...parts) => printed.push(parts.join(' ')));
    try {
      const opts = { action: 'restore', serial: undefined, dryRun: true, snapshot: null };
      opts.serial = findSerial(opts, oneDevice);
      const adb = adbRunner(opts, oneDevice);
      opts.device = deviceKey(opts, adb);
      restore(opts, adb);
      expect(opts.serial).toBe(hw);
      expect(opts.device).toBe(hw);
      // Read-only queries only: which device, then its hardware serial. Every restore step was printed, the snapshot's included.
      expect(spawned).toEqual(['get-serialno', `-s ${hw} ${GETPROP}`]);
      expect(printed.join('\n')).toContain(`$ adb -s ${hw} shell settings put secure screensaver_enabled 1`);
      expect(printed.join('\n')).not.toContain('may omit steps');
    } finally {
      log.mockRestore();
      rmSync(file, { force: true });
    }
  });

  test('HIL round 4: --serial is honoured without asking adb; no single Portal means the placeholder in a dry run only', () => {
    let asked = 0;
    const counting = () => { asked++; return { status: 0, stdout: 'OTHER\n', stderr: '' }; };
    expect(findSerial({ serial: 'GIVEN', dryRun: true }, counting)).toBe('GIVEN');
    expect(asked).toBe(0);
    const none = () => ({ status: 1, stdout: '', stderr: 'error: no devices/emulators found\n' });
    const two = () => ({ status: 1, stdout: '', stderr: 'error: more than one device/emulator\n' });
    const noAdb = () => ({ status: null, error: Object.assign(new Error('spawn adb ENOENT'), { code: 'ENOENT' }), stdout: '', stderr: '' });
    for (const answer of [none, two, noAdb]) expect(findSerial({ dryRun: true }, answer)).toBe('<serial>');
    expect(() => findSerial({ dryRun: false }, none)).toThrow(/No Portal found/);
    expect(() => findSerial({ dryRun: false }, two)).toThrow(/more than one/);
    expect(() => findSerial({ dryRun: false }, noAdb)).toThrow(/not on PATH/);
  });

  test('Devin4 2: a real run still fails loudly when it cannot read the hardware serial', () => {
    const opts = { serial: 'USB1', dryRun: false };
    const adb = adbRunner(opts, () => ({ status: 1, stdout: '', stderr: 'error: device offline\n' }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(() => deviceKey(opts, adb)).toThrow(/device offline/);
    } finally {
      log.mockRestore();
    }
  });

  test('Devin3 A: files are named by the hardware serial, so a Wi-Fi run finds the snapshot a USB run made', () => {
    const hw = `VITESTHW${process.pid}`;
    const file = resolve(snapshots, `${hw}-provision.json`);
    mkdirSync(snapshots, { recursive: true });
    writeFileSync(file, JSON.stringify(STOCK));
    try {
      const usb = onPortal('restore', { serial: hw, hw });
      const wifi = onPortal('restore', { serial: '192.0.2.4:5555', hw });
      expect(usb.device).toBe(hw);
      expect(wifi.device).toBe(hw);
      for (const run of [usb, wifi]) {
        expect(run.error).toBeNull();
        expect(run.calls).toContain('shell pm default-state --user 0 com.facebook.alohaapps.superframe');
      }
      expect(wifi.printed).not.toContain('192.0.2.4');
    } finally {
      rmSync(file, { force: true });
    }
  });

  test('Devin4 1+3: one name per device: a file under the adb serial is never read, and provision writes only the hardware name', () => {
    const serial = `VITEST-ADBNAME-${process.pid}`;
    const hw = `VITESTHWNAME${process.pid}`;
    const other = resolve(snapshots, `${serial}-provision.json`);
    mkdirSync(snapshots, { recursive: true });
    writeFileSync(other, JSON.stringify(STOCK));
    try {
      const restored = onPortal('restore', { serial, hw });
      expect(restored.error).toBeNull();
      expect(restored.calls).not.toContain('shell pm default-state --user 0 com.facebook.alohaapps.superframe');
      expect(restored.printed).toContain(`${hw}-provision.json`);
      expect(restored.printed).not.toContain('old name');
      const provisioned = onPortal('provision', { serial, hw });
      expect(provisioned.error).toBeNull();
      expect(provisioned.printed).not.toContain('keeping the stock snapshot');
      expect(provisioned.printed).toContain(`would write ${resolve(snapshots, `${hw}-provision.json`)}`);
    } finally {
      rmSync(other, { force: true });
    }
  });

  test('Devin3 A: deviceKey is the sanitised hardware serial, else the adb serial, never a Wi-Fi address', () => {
    const answering = (out) => (args) => (args.join(' ') === GETPROP ? out : '');
    expect(deviceKey({ serial: '192.0.2.3:5555' }, answering('PORTALSERIAL01\r\n'))).toBe('PORTALSERIAL01');
    expect(deviceKey({ serial: 'X' }, answering('a/b c\n'))).toBe('a_b_c');
    expect(deviceKey({ serial: 'USB123' }, answering(''))).toBe('USB123');
    expect(deviceKey({ serial: '192.0.2.3:5555' }, answering(''))).toBe('wifi-adb');
  });

  test('Devin 5: provision --snapshot writes the merged snapshot back to that file, so restore --snapshot sees it', () => {
    withSnapshot('WRITEBACK', STOCK, (_, file) => {
      const run = dryRun(['provision', '--snapshot', file, '--disable-meta-apps'], 'OTHER-CHECKOUT');
      expect(run.status).toBe(0);
      const line = run.stdout.split('\n').find((l) => l.startsWith('would write ')) ?? '';
      expect(line.startsWith(`would write ${file}: `)).toBe(true);
    });
  });

  test('Devin 3: a relative --snapshot is found from where npm was run (INIT_CWD), else from the working directory', () => {
    withSnapshot('RELATIVE', STOCK, (serial, file) => {
      const name = file.slice(snapshots.length + 1);
      // npm --workspace runs the script in apps/android; the path was typed relative to the invocation directory.
      const viaInit = dryRun(['restore', '--snapshot', name], serial, { cwd: here, initCwd: snapshots });
      expect(viaInit.status).toBe(0);
      expect(viaInit.commands).toContain('shell pm default-state --user 0 com.facebook.alohaapps.superframe');
      const viaCwd = dryRun(['restore', '--snapshot', name], serial, { cwd: snapshots });
      expect(viaCwd.status).toBe(0);
      expect(viaCwd.commands).toContain('shell settings put secure screensaver_enabled 1');
    });
  });
});

describe('portal:restore --dry-run', () => {
  test('without a snapshot: Meta\'s launcher back, the alias off and checked, Bob\'s own update grants back, then HOME', () => {
    const { status, commands } = dryRun(['restore']);
    expect(status).toBe(0);
    expect(commands).toEqual([`shell cmd package set-home-activity ${META_HOME}`, `${SET_HOME} false`, QUERY_HOME,
      'shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES default',
      'shell dumpsys deviceidle whitelist -fun.openbob.box',
      'shell input keyevent KEYCODE_HOME']);
  });

  test('is the exact inverse of what provision recorded and changed', () => {
    withSnapshot('INVERSE', { ...STOCK, home: 'com.example.launcher/.Home' }, (serial, file) => {
      const { status, commands } = dryRun(['restore'], serial);
      expect(status).toBe(0);
      expect(commands).toEqual([
        'shell cmd package set-home-activity com.example.launcher/.Home',
        `${SET_HOME} false`,
        QUERY_HOME,
        // Revoked before the settings go back, so Bob can no longer turn the screensaver off again.
        ...REVOKES,
        'shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES default',
        'shell dumpsys deviceidle whitelist -fun.openbob.box',
        'shell settings put secure screensaver_enabled 1',
        'shell settings delete global adb_allowed_connection_time',
        'shell pm default-state --user 0 com.facebook.alohaapps.superframe',
        'shell input keyevent KEYCODE_HOME',
      ]);
      expect(existsSync(file)).toBe(true);
    });
  });

  test('a bad snapshot entry fails loudly but never stops HOME going back', () => {
    const bad = { ...STOCK, settings: [{ ns: 'secure', key: 'screensaver_enabled', value: 1 }],
      disabledByProvision: ['com.facebook.alohaapps.devicesetup', 'com.facebook.alohaapps.superframe'] };
    withSnapshot('BAD', bad, (serial) => {
      const { status, stderr, commands } = dryRun(['restore'], serial);
      expect(status).not.toBe(0);
      expect(stderr).toContain('devicesetup');
      expect(stderr).toContain('not a string');
      expect(commands[0]).toBe(`shell cmd package set-home-activity ${META_HOME}`);
      expect(commands).toContain('shell pm default-state --user 0 com.facebook.alohaapps.superframe');
      expect(commands.at(-1)).toBe('shell input keyevent KEYCODE_HOME');
    });
  });

  test('Devin 7: malformed settings or package entries are reported, and HOME still goes back first', () => {
    const bad = { ...STOCK, settings: [null, 7, { ns: 'secure' }, STOCK_SETTINGS[0]], disabledByProvision: [null, 'com.facebook.alohaapps.superframe'] };
    withSnapshot('MALFORMED', bad, (serial) => {
      const { status, stderr, commands } = dryRun(['restore'], serial);
      expect(status).not.toBe(0);
      expect(stderr).toContain('malformed');
      expect(commands[0]).toBe(`shell cmd package set-home-activity ${META_HOME}`);
      expect(commands).toContain('shell settings put secure screensaver_enabled 1');
      expect(commands).toContain('shell pm default-state --user 0 com.facebook.alohaapps.superframe');
      expect(commands.at(-1)).toBe('shell input keyevent KEYCODE_HOME');
    });
    withSnapshot('NOTLISTS', { ...STOCK, settings: 'oops', disabledByProvision: { a: 1 } }, (serial) => {
      const { status, stderr, commands } = dryRun(['restore'], serial);
      expect(status).not.toBe(0);
      expect(stderr).toContain('malformed');
      expect(commands[0]).toBe(`shell cmd package set-home-activity ${META_HOME}`);
    });
  });

  test('an unreadable snapshot still hands HOME back, then fails', () => {
    withSnapshot('UNREADABLE', '{ not json', (serial) => {
      const { status, stderr, commands } = dryRun(['restore'], serial);
      expect(status).not.toBe(0);
      expect(stderr).toContain('snapshot unreadable');
      expect(commands[0]).toBe(`shell cmd package set-home-activity ${META_HOME}`);
    });
  });
});

describe('provisionSteps and restoreSteps', () => {
  test('regression (HIL 2026-11-26): no step hands a pkg/Class component to pm; the shell may toggle only packages', () => {
    const steps = [...provisionSteps(META_APPS.map((a) => a.pkg)), ...restoreSteps(STOCK)];
    const pmSteps = cmdsOf(steps).filter((c) => PM_PACKAGE_STATE.test(c));
    expect(pmSteps.length).toBeGreaterThan(0);
    for (const c of pmSteps) expect(c.split(' ').filter((arg) => arg.includes('/'))).toEqual([]);
  });

  test('Devin 7: restoreSteps never throws, whatever the snapshot holds, and always starts by handing HOME back', () => {
    const odd = [5, 'x', [], { settings: {} }, { settings: [null] }, { settings: [[1]] }, { disabledByProvision: [null, 3] },
      { home: {} }, { settings: [{ ns: 'secure', key: 'screensaver_enabled', value: null }] }, { grantedByProvision: 'x' },
      { grantedByProvision: [null, 'android.permission.CAMERA'] }];
    for (const snapshot of odd) {
      const steps = restoreSteps(snapshot);
      expect(steps[0].args.join(' ')).toBe(`shell cmd package set-home-activity ${META_HOME}`);
    }
  });

  test('each alias switch is checked against the HOME list: on after provision, off after restore', () => {
    expect(checksOf(provisionSteps([]))).toEqual([[QUERY_HOME, true]]);
    expect(checksOf(restoreSteps(null))).toEqual([[QUERY_HOME, false]]);
  });

  test('D24: restore removes only Bob\'s accessibility component, keeping Meta\'s TouchEventAccessibilityService', () => {
    const meta = 'com.facebook.alohaservices.presence/com.facebook.alohaservices.presence.TouchEventAccessibilityService';
    const other = 'com.example.other/com.example.other.Service';
    expect(ACCESSIBILITY_COMPONENT).toBe('fun.openbob.box/fun.openbob.box.access.BobAccessibilityService');
    expect(withoutAccessibilityService(`${meta}:${ACCESSIBILITY_COMPONENT}:${other}`)).toBe(`${meta}:${other}`);
    expect(withoutAccessibilityService(`${meta}:fun.openbob.box/.access.BobAccessibilityService`)).toBe(meta);
    expect(withoutAccessibilityService(meta)).toBe(meta);
    expect(withoutAccessibilityService(`${ACCESSIBILITY_COMPONENT}`)).toBe('');
    // Only when the device's list names Bob: a list without him adds no command.
    expect(cmdsOf(restoreSteps(STOCK, `${meta}:${ACCESSIBILITY_COMPONENT}`)))
      .toContain(`shell settings put secure enabled_accessibility_services ${meta}`);
    expect(cmdsOf(restoreSteps(STOCK, meta)).filter((c) => c.includes('enabled_accessibility_services'))).toEqual([]);
    expect(cmdsOf(restoreSteps(STOCK, `${ACCESSIBILITY_COMPONENT}`)))
      .toContain('shell settings delete secure enabled_accessibility_services');
    expect(cmdsOf(restoreSteps(STOCK))).toEqual(cmdsOf(restoreSteps(STOCK, undefined)));
  });

  test('row 27.1: provision allows Bob his own update installs and whitelists him from Doze; restore takes both back', () => {
    const provision = cmdsOf(provisionSteps([]));
    expect(provision).toContain('shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES allow');
    expect(provision).toContain('shell dumpsys deviceidle whitelist +fun.openbob.box');
    // The install app-op is given after the install is proven present, with the other Bob's-own grants, before the restart.
    expect(provision.indexOf('shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES allow'))
      .toBeGreaterThan(provision.indexOf(GRANT_OVERLAY));
    expect(provision.indexOf('shell dumpsys deviceidle whitelist +fun.openbob.box'))
      .toBeLessThan(provision.indexOf('shell am force-stop fun.openbob.box'));
    const restore = cmdsOf(restoreSteps(STOCK));
    expect(restore).toContain('shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES default');
    expect(restore).toContain('shell dumpsys deviceidle whitelist -fun.openbob.box');
    // Restore never touches the overlay grant, and gives HOME back first whatever the snapshot holds.
    expect(restore.filter((c) => c.includes('SYSTEM_ALERT_WINDOW'))).toEqual([]);
    expect(restore[0]).toBe(`shell cmd package set-home-activity ${META_HOME}`);
    // Both are idempotent on a box that never had them: nothing is read from a snapshot to undo them.
    expect(cmdsOf(restoreSteps(null))).toContain('shell dumpsys deviceidle whitelist -fun.openbob.box');
  });

  test('restores only the settings provision changes, each one the snapshot recorded; the other four are for reference', () => {
    const cmds = cmdsOf(restoreSteps({ settings: [...STOCK_SETTINGS, { ns: 'global', key: 'adb_enabled', value: '0' }] }));
    expect(cmds.filter((c) => c.startsWith('shell settings '))).toEqual(['shell settings put secure screensaver_enabled 1']);
    const all = [{ ns: 'global', key: 'ota_disable_automatic_update', value: '0' }, ADB_UNSET, ...STOCK_SETTINGS];
    expect(cmdsOf(restoreSteps({ settings: all })).filter((c) => c.startsWith('shell settings '))).toEqual([
      'shell settings put secure screensaver_enabled 1',
      'shell settings delete global adb_allowed_connection_time',
      'shell settings put global ota_disable_automatic_update 0',
    ]);
  });

  test('hardening: restore revokes only the grants provision gives or gave, and reports any other entry instead of running it', () => {
    const steps = restoreSteps({ grantedByProvision: [...OLDER.grantedByProvision, 'android.permission.CAMERA', 5] });
    expect(cmdsOf(steps.filter((s) => !s.error)).filter((c) => c.includes(' pm revoke '))).toEqual(OLDER_REVOKES);
    expect(steps.filter((s) => s.error)).toHaveLength(2);
    expect(cmdsOf(steps.filter((s) => !s.error)).join('\n')).not.toContain('CAMERA');
    expect(cmdsOf(restoreSteps(null)).filter((c) => c.includes(' pm revoke '))).toEqual([]);
  });

  test('deletes a setting that was unset and quotes a value the Portal shell would split', () => {
    expect(cmdsOf(restoreSteps({ settings: [{ ns: 'secure', key: 'screensaver_enabled', value: 'null' }] })))
      .toContain('shell settings delete secure screensaver_enabled');
    expect(cmdsOf(restoreSteps({ settings: [{ ns: 'secure', key: 'screensaver_enabled', value: 'a$b' }] })))
      .toContain("shell settings put secure screensaver_enabled 'a$b'");
  });

  test('a package that must stay as it is becomes an error step, not a command', () => {
    const steps = restoreSteps({ disabledByProvision: ['com.facebook.alohaapps.devicesetup'] });
    expect(steps.filter((s) => s.error).map((s) => s.error)).toEqual([expect.stringContaining('devicesetup')]);
    expect(cmdsOf(steps.filter((s) => !s.error)).join('\n')).not.toContain('devicesetup');
  });

  test('restore hands back the snapshot\'s HOME, falling back to Meta\'s when it is missing or Bob\'s', () => {
    expect(stockHome({ home: 'com.example.launcher/.Home' })).toBe('com.example.launcher/.Home');
    expect(stockHome({ home: HOME_ALIAS })).toBe(META_HOME);
    expect(stockHome({})).toBe(META_HOME);
    expect(stockHome(null)).toBe(META_HOME);
  });

  test('a snapshot HOME is checked before it reaches the Portal shell, and quoted when it needs it', () => {
    // Not a component (shell syntax in it): Meta's launcher goes back instead, and restore fails loudly.
    const steps = restoreSteps({ home: 'com.example/.Home; reboot' });
    expect(steps[0].args.join(' ')).toBe(`shell cmd package set-home-activity ${META_HOME}`);
    expect(steps.filter((s) => s.error).map((s) => s.error)).toEqual([expect.stringContaining('not a component')]);
    expect(stockHome({ home: 'com.example/.Home; reboot' })).toBe(META_HOME);
    expect(stockHome({ home: 42 })).toBe(META_HOME);
    // A real component with an inner class: passed as one quoted word, so the device shell cannot expand `$`.
    expect(cmdsOf(restoreSteps({ home: 'com.example/.Launcher$Home' }))[0])
      .toBe("shell cmd package set-home-activity 'com.example/.Launcher$Home'");
  });
});

describe('the stock snapshot', () => {
  test('a second provision keeps the stock state and adds what it disabled', () => {
    const rerun = { serial: 'S', takenAt: 't2', home: HOME_ALIAS, disabledBefore: ['com.facebook.alohaapps.superframe'],
      settings: [{ ns: 'secure', key: 'screensaver_enabled', value: '0' }], disabledByProvision: ['com.example.extra'] };
    expect(mergeSnapshot(STOCK, rerun)).toEqual({ ...STOCK,
      disabledByProvision: ['com.facebook.alohaapps.superframe', 'com.example.extra'] });
    expect(mergeSnapshot(null, rerun)).toBe(rerun);
  });

  test('a snapshot from before the settings were recorded keeps its values and gains only the missing ones', () => {
    const old = { serial: 'S', takenAt: 't1', home: META_HOME, disabledBefore: [], disabledByProvision: [] };
    const rerun = { serial: 'S', takenAt: 't2', home: META_HOME, disabledBefore: ['x'], settings: STOCK_SETTINGS, disabledByProvision: [],
      grantedByProvision: GRANTS };
    expect(mergeSnapshot(old, rerun)).toEqual({ ...old, settings: STOCK_SETTINGS, grantedByProvision: GRANTS });
  });

  test('hardening: a stock snapshot keeps each setting it recorded, and gains only the settings provision has changed since', () => {
    const old = { ...STOCK, settings: STOCK_SETTINGS, grantedByProvision: undefined };
    // A re-run reads the screensaver as provision left it (off): that value is not stock and never replaces the recorded one.
    const rerun = { serial: 'S', takenAt: 't2', home: HOME_ALIAS, disabledBefore: [], disabledByProvision: [], grantedByProvision: GRANTS,
      settings: [{ ns: 'secure', key: 'screensaver_enabled', value: '0' }, { ns: 'global', key: 'adb_allowed_connection_time', value: '604800000' }] };
    const merged = keepStock(old, rerun);
    expect(merged.settings).toEqual([...STOCK_SETTINGS, { ns: 'global', key: 'adb_allowed_connection_time', value: '604800000' }]);
    expect(merged.grantedByProvision).toEqual(GRANTS);
    expect(merged.home).toBe(META_HOME);
    // A grant an older provision recorded is never lost to a re-run, so restore still revokes it.
    expect(mergeSnapshot({ ...old, grantedByProvision: ['android.permission.READ_LOGS'] }, rerun).grantedByProvision)
      .toEqual(OLDER.grantedByProvision);
  });

  test('a stock snapshot without a HOME never gains Bob\'s alias as its HOME', () => {
    const noHome = { serial: 'S', takenAt: 't1', disabledBefore: [], disabledByProvision: [] };
    const rerun = { serial: 'S', takenAt: 't2', home: HOME_ALIAS, disabledBefore: [], settings: STOCK_SETTINGS, disabledByProvision: [] };
    const merged = keepStock(noHome, rerun);
    expect(merged.home ?? null).toBeNull();
    expect(stockHome(merged)).toBe(META_HOME);
    expect(merged.settings).toEqual(STOCK_SETTINGS);
  });

  test('an already provisioned Portal is never snapshotted as stock', () => {
    const fresh = { serial: 'S', takenAt: 't2', home: HOME_ALIAS, disabledBefore: [], settings: [], disabledByProvision: [] };
    expect(() => keepStock(null, fresh)).toThrow(/already provisioned/);
    expect(keepStock(STOCK, fresh).home).toBe(META_HOME);
    expect(() => keepStock({ ...STOCK, home: HOME_ALIAS }, fresh)).toThrow(/not stock/);
  });
});

describe('the never-disable guard', () => {
  test.each(NEVER)('refuses %s', (pkg) => {
    expect(() => assertDisableable(pkg)).toThrow();
  });

  test('allows every listed Meta consumer app, each with its reason', () => {
    expect(META_APPS.length).toBeGreaterThan(0);
    for (const app of META_APPS) {
      expect(() => assertDisableable(app.pkg)).not.toThrow();
      expect(app.why.length).toBeGreaterThan(10);
    }
  });

  test('hardening: allows the two OTA packages by name only, each with its reason; any other OTA or service package stays refused', () => {
    for (const app of OTA_APPS) {
      expect(() => assertDisableable(app.pkg)).not.toThrow();
      expect(app.why.length).toBeGreaterThan(10);
    }
    for (const pkg of ['com.facebook.aloha.ota', 'com.facebook.aloha.otaservice', 'com.facebook.aloha.otauix', 'com.facebook.alohaapps.otaui']) {
      expect(() => assertDisableable(pkg)).toThrow();
    }
    expect(() => assertDisableable('com.facebook.alohaservices.presence')).toThrow(/Immortal/);
  });
});

describe('device output parsing', () => {
  test('reads the HOME activity from resolve-activity --brief', () => {
    const out = 'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\r\n' +
      'com.facebook.alohaapps.launcher/com.facebook.aloha.app.home.touch.HomeActivity\r\n';
    expect(parseHome(out)).toBe(META_HOME);
  });

  test('finds Bob\'s alias in query-activities --brief, short or full, and nothing else', () => {
    const meta = 'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\r\n' +
      '  com.facebook.alohaapps.launcher/com.facebook.aloha.app.home.touch.HomeActivity\r\n';
    expect(listsAlias(meta)).toBe(false);
    expect(listsAlias(`${meta}priority=0 preferredOrder=0\r\n  fun.openbob.box/.HomeAlias\r\n`)).toBe(true);
    expect(listsAlias('  fun.openbob.box/fun.openbob.box.HomeAlias\n')).toBe(true);
    expect(listsAlias('  fun.openbob.box/.MainActivity\n')).toBe(false);
  });

  test('reads package lists from pm list packages', () => {
    expect(parsePackages('package:com.facebook.alohaapps.devicesetup\r\npackage:com.example.two\n\n'))
      .toEqual(['com.facebook.alohaapps.devicesetup', 'com.example.two']);
  });
});

test('the manifest ships the HOME alias switched off, and only the shell can switch it', () => {
  const manifest = readFileSync(resolve(here, '../app/src/main/AndroidManifest.xml'), 'utf8');
  const alias = manifest.match(/<activity-alias[\s\S]*?<\/activity-alias>/)?.[0] ?? '';
  expect(alias).toContain(`android:name="${HOME_ALIAS.split('/')[1]}"`);
  expect(alias).toContain('android:enabled="false"');
  expect(alias).toContain('android:targetActivity=".MainActivity"');
  expect(alias).toContain('android.intent.category.HOME');
  expect(alias).toContain('android.intent.category.DEFAULT');
  const receiver = manifest.match(/<receiver\s+android:name="\.HomeAliasReceiver"[\s\S]*?<\/receiver>/)?.[0] ?? '';
  expect(receiver).toContain('android:permission="android.permission.DUMP"');
  expect(receiver).toContain('<action android:name="fun.openbob.box.action.SET_HOME" />');
});

test('hardening: the manifest asks for every permission provision grants (pm grant refuses one it does not)', () => {
  const manifest = readFileSync(resolve(here, '../app/src/main/AndroidManifest.xml'), 'utf8');
  for (const perm of GRANTS) expect(manifest).toMatch(new RegExp(`<uses-permission\\s+android:name="${perm.replaceAll('.', '\\.')}"`));
});

/**
 * A real (not dry) provision against a scripted stock Portal: Bob installed, his alias listed once switched on, Meta's
 * launcher HOME, `enabled` the enabled packages and `values` what `settings get <key>` prints (`null` when unset).
 * Returns the adb commands it ran and the snapshot it wrote, which is removed afterwards.
 */
function provisionOn({ name, enabled, values, answers = {}, ...flags }) {
  const device = `VITEST-${name}-${process.pid}`;
  const file = resolve(snapshots, `${device}-provision.json`);
  const cmds = [];
  const answer = (cmd) => {
    if (cmd === 'shell pm path fun.openbob.box') return 'package:/data/app/fun.openbob.box-1/base.apk\n';
    if (cmd === QUERY_HOME) return LISTS_ALIAS;
    if (cmd.startsWith('shell cmd package resolve-activity ')) return `${META_HOME}\n`;
    if (cmd === 'shell pm list packages -e') return enabled.map((pkg) => `package:${pkg}\r\n`).join('');
    if (cmd.startsWith('shell settings get ')) return `${values[cmd.split(' ').at(-1)] ?? 'null'}\r\n`;
    return '';
  };
  const spawn = (_cmd, args) => {
    const cmd = args.slice(2).join(' ');
    cmds.push(cmd);
    return { status: 0, stdout: answer(cmd), stderr: '', ...answers[cmd] };
  };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const opts = { action: 'provision', serial: device, device, dryRun: false, disableMetaApps: false, blockOta: false, snapshot: null, ...flags };
  let error = null;
  try {
    provision(opts, adbRunner(opts, spawn));
  } catch (caught) {
    error = caught;
  } finally {
    log.mockRestore();
  }
  const snapshot = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  rmSync(file, { force: true });
  return { cmds, snapshot, error };
}

/**
 * How Android 10's shell fails a pm command: exit 255, and stderr whose first line is only "Exception occurred while
 * executing:"; the reason is the exception on the next line.
 */
const shellException = (exception) => ({ status: 255, stdout: '',
  stderr: `\nException occurred while executing:\n${exception}\n\tat com.android.server.pm.PackageManagerShellCommand.onCommand(PackageManagerShellCommand.java:1)\n` });
const notRequested = (perm) => shellException(`java.lang.SecurityException: Package fun.openbob.box has not requested permission ${perm}`);
/** `reply` for each `pm grant` / `pm revoke` command, given the permission it names. */
const eachGrant = (cmds, reply) => Object.fromEntries(cmds.map((cmd) => [cmd, reply(cmd.split(' ').at(-1))]));

describe('portal:provision on a scripted Portal', () => {
  test('hardening: --block-ota disables only the OTA packages installed and enabled, records every change, and restore is its exact inverse', () => {
    const { cmds, snapshot } = provisionOn({ name: 'BLOCKOTA', blockOta: true,
      enabled: ['com.facebook.aloha.otaui', 'com.facebook.alohaapps.superframe'],
      values: { screensaver_enabled: '1', adb_allowed_connection_time: '604800000' } });
    expect(cmds.filter((c) => PM_PACKAGE_STATE.test(c))).toEqual(['shell pm disable-user --user 0 com.facebook.aloha.otaui']);
    expect(cmds).toContain('shell settings put global ota_disable_automatic_update 1');
    expect(cmds).toContain('shell settings put global adb_allowed_connection_time 0');
    for (const grant of GRANT_CMDS) expect(cmds).toContain(grant);
    // Row 27.1: overnight updates are neither refused nor deferred.
    expect(cmds).toContain('shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES allow');
    expect(cmds).toContain('shell dumpsys deviceidle whitelist +fun.openbob.box');
    expect(snapshot.disabledByProvision).toEqual(['com.facebook.aloha.otaui']);
    expect(snapshot.grantedByProvision).toEqual(GRANTS);
    expect(snapshot.settings).toEqual(expect.arrayContaining([
      { ns: 'global', key: 'adb_allowed_connection_time', value: '604800000' },
      { ns: 'global', key: 'ota_disable_automatic_update', value: 'null' }]));
    expect(cmdsOf(restoreSteps(snapshot))).toEqual([
      `shell cmd package set-home-activity ${META_HOME}`,
      `${SET_HOME} false`,
      QUERY_HOME,
      ...REVOKES,
      'shell appops set fun.openbob.box REQUEST_INSTALL_PACKAGES default',
      'shell dumpsys deviceidle whitelist -fun.openbob.box',
      'shell settings put secure screensaver_enabled 1',
      'shell settings put global adb_allowed_connection_time 604800000',
      'shell settings delete global ota_disable_automatic_update',
      'shell pm default-state --user 0 com.facebook.aloha.otaui',
      'shell input keyevent KEYCODE_HOME',
    ]);
  });

  test('hardening: without --block-ota a real provision leaves Meta OS updates alone and records nothing about them', () => {
    const { cmds, snapshot } = provisionOn({ name: 'NOOTA', enabled: OTA, values: {} });
    expect(cmds.filter((c) => OTA_TOUCH.test(c))).toEqual([]);
    expect(cmds).not.toContain('shell pm list packages -e');
    expect(snapshot.disabledByProvision).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toMatch(OTA_TOUCH);
  });

  test('review 1: an older Bob that does not ask for the grant stops provision before anything changes, saying to reinstall him', () => {
    const { cmds, error } = provisionOn({ name: 'OLDBOB', disableMetaApps: true, enabled: META_APPS.map((app) => app.pkg), values: {},
      answers: eachGrant(GRANT_CMDS, notRequested) });
    expect(error?.message).toContain('npm run portal:install');
    expect(error?.message).toContain('current build');
    expect(error?.message).toContain('has not requested permission android.permission.WRITE_SECURE_SETTINGS');
    expect(error?.message).not.toContain('\n');
    // Only read-only queries and the refused grant reached the Portal: no alias, HOME, setting or package state changed.
    expect(cmds.filter((c) => !/^shell (pm path|cmd package resolve-activity|pm list packages|settings get) /.test(c))).toEqual([GRANT_CMDS[0]]);
  });
});

/**
 * A real restore of `snapshot` (STOCK's by default) against a scripted Portal; `answers` maps an adb command to its reply.
 * Returns the commands it ran, its error, and whether the snapshot was kept (a restore that succeeds moves it out of the way).
 */
function restoreOn(name, answers, snapshot = STOCK) {
  const device = `VITEST-${name}-${process.pid}`;
  const file = resolve(snapshots, `${device}-provision.json`);
  mkdirSync(snapshots, { recursive: true });
  writeFileSync(file, JSON.stringify(snapshot));
  const cmds = [];
  const spawn = (_cmd, args) => {
    const cmd = args.slice(2).join(' ');
    cmds.push(cmd);
    return { status: 0, stdout: '', stderr: '', ...answers[cmd] };
  };
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const opts = { action: 'restore', serial: device, device, dryRun: false, snapshot: null };
  let error = null;
  try {
    restore(opts, adbRunner(opts, spawn));
  } catch (caught) {
    error = caught;
  } finally {
    log.mockRestore();
  }
  const kept = existsSync(file);
  for (const left of [file, resolve(snapshots, `${device}-provision.restored.json`)]) rmSync(left, { force: true });
  return { cmds, error, kept };
}

describe('portal:restore on a scripted Portal', () => {
  const unknownBob = () => shellException('java.lang.IllegalArgumentException: Unknown package: fun.openbob.box');

  test('review 2: a grant revoked from an uninstalled Bob, or from a build that never asked for it, counts as revoked', () => {
    for (const run of [restoreOn('BOBGONE', eachGrant(OLDER_REVOKES, unknownBob), OLDER),
      restoreOn('NEVERASKED', eachGrant(OLDER_REVOKES, notRequested), OLDER)]) {
      expect(run.error).toBeNull();
      expect(run.kept).toBe(false);
      expect(run.cmds).toEqual(expect.arrayContaining([...OLDER_REVOKES, 'shell settings put secure screensaver_enabled 1',
        'shell pm default-state --user 0 com.facebook.alohaapps.superframe']));
      expect(run.cmds.at(-1)).toBe('shell input keyevent KEYCODE_HOME');
    }
  });

  test('an older snapshot with READ_LOGS: both grants are revoked, and READ_LOGS a current Bob no longer asks for counts as revoked', () => {
    const [readLogs, secure] = OLDER_REVOKES;
    const run = restoreOn('OLDREADLOGS', { [readLogs]: notRequested('android.permission.READ_LOGS') }, OLDER);
    expect(run.error).toBeNull();
    expect(run.kept).toBe(false);
    expect(run.cmds.filter((c) => c.includes(' pm revoke '))).toEqual([readLogs, secure]);
  });

  test('D24: a real restore removes Bob\'s accessibility entry from the device\'s current list, keeping Meta\'s', () => {
    const meta = 'com.facebook.alohaservices.presence/com.facebook.alohaservices.presence.TouchEventAccessibilityService';
    const run = restoreOn('ACCESSIBILITY', {
      'shell settings get secure enabled_accessibility_services': { stdout: `${meta}:${ACCESSIBILITY_COMPONENT}\r\n` },
    });
    expect(run.error).toBeNull();
    expect(run.kept).toBe(false);
    expect(run.cmds).toContain(`shell settings put secure enabled_accessibility_services ${meta}`);
    expect(run.cmds.filter((c) => c.startsWith('shell settings put secure enabled_accessibility_services ')))
      .toEqual([`shell settings put secure enabled_accessibility_services ${meta}`]);
    expect(run.cmds.at(-1)).toBe('shell input keyevent KEYCODE_HOME');
  });

  test('review 2: any other revoke failure still fails restore, says why, and keeps the snapshot after every other step ran', () => {
    const run = restoreOn('REVOKEFAILS',
      { [OLDER_REVOKES[0]]: shellException('java.lang.IllegalArgumentException: Unknown permission: android.permission.READ_LOGS') }, OLDER);
    expect(run.error?.message).toContain('1 restore step(s) failed');
    expect(run.error?.message).toContain('Unknown permission: android.permission.READ_LOGS');
    expect(run.kept).toBe(true);
    expect(run.cmds).toContain(OLDER_REVOKES[1]);
    expect(run.cmds.at(-1)).toBe('shell input keyevent KEYCODE_HOME');
  });
});

// ---- portal:install ----

const apkDir = mkdtempSync(resolve(tmpdir(), 'portal-install-'));
afterAll(() => rmSync(apkDir, { recursive: true, force: true }));

/** A zip whose entries are empty stored files (CRC 0): enough central directory for the reader, and a valid zip. */
function makeApk(name, entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const bytes = Buffer.from(entry);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(bytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(bytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, bytes);
    centrals.push(central, bytes);
    offset += local.length + bytes.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const file = resolve(apkDir, name);
  writeFileSync(file, Buffer.concat([...locals, directory, end]));
  return file;
}

const BASE = ['AndroidManifest.xml', 'classes.dex', 'assets/wake/alexa.tflite'];
const MODELS = ['assets/wake/hey_bob.tflite', 'assets/vosk/am/final.mdl', 'assets/vosk/conf/model.conf', 'assets/vosk/graph/HCLr.fst'];
const FULL_APK = makeApk('full.apk', [...BASE, ...MODELS]);
const ALEXA_APK = makeApk('alexa.apk', BASE);
const NO_VOSK_APK = makeApk('no-vosk.apk', [...BASE, 'assets/wake/hey_bob.tflite']);
const VOSK_CONFIG_ONLY_APK = makeApk('vosk-config-only.apk', [...BASE, 'assets/wake/hey_bob.tflite', 'assets/vosk/conf/model.conf']);
// An argument with spaces (a temp path under a user name with one) prints quoted, as the runner shows it.
const q = (arg) => (/\s/.test(arg) ? `'${arg}'` : arg);
const UPDATE = `install -r ${q(FULL_APK)}`;
const FRESH = `install ${q(FULL_APK)}`;

// A stand-in for Bob's settings: the device token must never reach the console or an error.
const TOKEN = 'dt_VITEST_SECRET_9f8e7d';
const PREFS = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name="device_token">${TOKEN}</string>\n</map>\n`;
const MISMATCH = { status: 1, stdout: 'Performing Streamed Install\n',
  stderr: 'adb: failed to install app-debug.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Package fun.openbob.box signatures do not match previously installed version; ignoring!]\n' };
const BACKUP_CMD = 'exec-out run-as fun.openbob.box cat shared_prefs/bob-box.xml';
const RESTORE_CMD = "exec-in run-as fun.openbob.box sh -c 'mkdir -p shared_prefs && cat > shared_prefs/bob-box.xml'";
const CHMOD_CMD = 'shell run-as fun.openbob.box chmod 660 shared_prefs/bob-box.xml';
const GRANT_MIC = 'shell pm grant fun.openbob.box android.permission.RECORD_AUDIO';
const GRANT_OVERLAY = 'shell appops set fun.openbob.box SYSTEM_ALERT_WINDOW allow';
// portal:shots' link-off switch, cleared before Bob starts (a release build has no receiver: the broadcast reaches nobody).
const CLEAR_LINK_OFF = 'shell am broadcast --include-stopped-packages --receiver-foreground -a fun.openbob.box.DEBUG_DRIVE -n fun.openbob.box/.DebugDriver --ez link_off false';
const START_MAIN = 'shell am start -n fun.openbob.box/.MainActivity';
const VIA_HOME = ['shell am force-stop fun.openbob.box', 'shell am start -a android.intent.action.MAIN -c android.intent.category.HOME'];
const LISTS_ALIAS = 'priority=0 preferredOrder=0\r\n  fun.openbob.box/.HomeAlias\r\n';

/**
 * Runs `install` in process against a scripted Portal: `respond(cmd, calls)` returns what adb would
 * ({ status, stdout, stderr }), and the real adb runner prints each command. `calls` are the commands without
 * `-s <serial>` (an argument with spaces shown quoted, as printed), each with its stdin and the backup file's content
 * when it ran.
 */
function installOn(respond, { apk = FULL_APK, allowFallback = false, name = 'PORTAL', debuggable = () => true, serial: given, device: hw,
  release = false } = {}) {
  const serial = given ?? `VITEST-${name}-${process.pid}`;
  const device = hw ?? serial;
  const backup = resolve(backups, `${device}-bob-box.xml`);
  const calls = [];
  const spawn = (_cmd, args, options) => {
    const shown = args.slice(2).map(q).join(' ');
    calls.push({ cmd: shown, input: options.input, backedUp: existsSync(backup) ? readFileSync(backup, 'utf8') : null });
    return { status: 0, stdout: '', stderr: '', ...respond(shown, calls) };
  };
  const printed = [];
  const capture = (...parts) => printed.push(parts.join(' '));
  const log = vi.spyOn(console, 'log').mockImplementation(capture);
  const err = vi.spyOn(console, 'error').mockImplementation(capture);
  const opts = { serial, device, dryRun: false, apk, allowFallback, release };
  let error = null;
  try {
    install(opts, adbRunner(opts, spawn), debuggable);
  } catch (caught) {
    error = caught;
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
  const kept = existsSync(backup) ? readFileSync(backup, 'utf8') : null;
  rmSync(backup, { force: true });
  const cmds = calls.map((c) => c.cmd);
  return { calls, cmds, at: (prefix) => cmds.findIndex((c) => c.startsWith(prefix)), printed: printed.join('\n'), error, kept };
}

/** A Portal whose Bob was signed by another machine's key; `over` answers a command by prefix instead. */
const signedElsewhere = (over = {}) => (cmd) => {
  for (const [prefix, answer] of Object.entries(over)) if (cmd.startsWith(prefix)) return answer;
  if (cmd.startsWith('install -r ')) return MISMATCH;
  if (cmd === BACKUP_CMD) return { stdout: PREFS };
  if (cmd.startsWith('install ')) return { stdout: 'Performing Streamed Install\nSuccess\n' };
  return {};
};

describe('portal:install --dry-run', () => {
  test('refuses an APK without Hey Bob or Vosk, says what it carries, and runs nothing', () => {
    for (const apk of [ALEXA_APK, NO_VOSK_APK]) {
      const run = dryRun(['install', '--apk', apk]);
      expect(run.status).not.toBe(0);
      expect(run.stdout).toContain('carries: wake alexa.tflite');
      expect(run.commands).toEqual([]);
    }
    const alexa = dryRun(['install', '--apk', ALEXA_APK]);
    expect(alexa.stderr).toContain('assets/wake/hey_bob.tflite');
    expect(alexa.stderr).toContain('assets/vosk/');
    expect(alexa.stderr).toContain('--allow-fallback');
    expect(dryRun(['install', '--apk', NO_VOSK_APK]).stderr).not.toContain('hey_bob.tflite');
  });

  test('--allow-fallback installs the Alexa build anyway, and says so', () => {
    const run = dryRun(['install', '--apk', ALEXA_APK, '--allow-fallback']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('--allow-fallback');
    expect(run.commands[0]).toBe(`install -r ${q(ALEXA_APK)}`);
  });

  test('a full APK: prints every command, the signature fallback and both launches included', () => {
    const run = dryRun(['install', '--apk', FULL_APK]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('carries: wake alexa.tflite, hey_bob.tflite; Vosk verifier 3 file(s)');
    expect(run.commands).toEqual([UPDATE, QUERY_HOME, BACKUP_CMD, 'uninstall fun.openbob.box', FRESH,
      RESTORE_CMD, CHMOD_CMD, GRANT_MIC, GRANT_OVERLAY, CLEAR_LINK_OFF, QUERY_HOME, ...VIA_HOME, START_MAIN]);
    for (const c of run.commands) expect(c).not.toContain('xyz.heybob.android');
  });

  test('Devin 8: a Vosk folder without the model it needs is refused like no Vosk at all', () => {
    const run = dryRun(['install', '--apk', VOSK_CONFIG_ONLY_APK]);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('assets/vosk/am/final.mdl');
    expect(run.stderr).toContain('assets/vosk/graph/');
    expect(run.stderr).not.toContain('model.conf');
    expect(run.commands).toEqual([]);
  });

  test('Devin 3: a relative --apk is found from where npm was run (INIT_CWD)', () => {
    const run = dryRun(['install', '--apk', 'full.apk'], 'TESTSERIAL', { cwd: here, initCwd: apkDir });
    expect(run.status).toBe(0);
    expect(run.commands[0]).toBe(UPDATE);
  });

  test('refuses a missing APK, and flags that belong to another subcommand', () => {
    const missing = dryRun(['install', '--apk', resolve(apkDir, 'none.apk')]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('npm run build');
    expect(dryRun(['install', '--apk', FULL_APK, '--disable-meta-apps']).status).not.toBe(0);
    expect(dryRun(['provision', '--allow-fallback']).status).not.toBe(0);
  });
});

describe('install:device refuses a build without Hey Bob (portal.mjs check-apk)', () => {
  const check = (apk) => spawnSync(process.execPath, [script, 'check-apk', '--apk', apk], { encoding: 'utf8', env: { PATH: '' } });

  test('an APK without the Hey Bob model exits 1 with how to rebuild, and nothing reaches adb', () => {
    const alexa = check(ALEXA_APK);
    expect(alexa.status).toBe(1);
    expect(alexa.stderr).toContain('This build has no Hey Bob model: rebuild with -PbobWakeModel=<path>');
    expect(alexa.stdout).not.toContain('$ adb');
    const none = check(resolve(apkDir, 'none.apk'));
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('npm run build');
  });

  test('one with it passes, Vosk or not: only Hey Bob decides what Bob wakes on', () => {
    expect(check(FULL_APK).status).toBe(0);
    expect(check(NO_VOSK_APK).status).toBe(0);
  });

  test('npm run install:device checks the APK itself before adb installs it, and clears a left link-off switch before Bob starts', () => {
    const cmd = JSON.parse(readFileSync(resolve(here, '../package.json'), 'utf8')).scripts['install:device'];
    expect(cmd).toMatch(/^node scripts\/portal\.mjs check-apk && adb install -r app\/build\/outputs\/apk\/debug\/app-debug\.apk && /);
    const clear = cmd.indexOf(`&& adb ${CLEAR_LINK_OFF} &&`);
    expect(clear).toBeGreaterThan(cmd.indexOf('adb install -r'));
    expect(clear).toBeLessThan(cmd.indexOf('adb shell am start'));
  });
});

describe('portal:install on a Portal', () => {
  test('a same-key update is adb install -r, the overlay grant, a left link-off switch cleared and the launch: no backup, no uninstall', () => {
    const run = installOn(() => ({}));
    expect(run.error).toBeNull();
    expect(run.cmds).toEqual([UPDATE, GRANT_OVERLAY, CLEAR_LINK_OFF, QUERY_HOME, START_MAIN]);
    expect(run.kept).toBeNull();
  });

  test('HIL: a provisioned Bob restarts through HOME after the update', () => {
    const run = installOn((cmd) => (cmd === QUERY_HOME ? { stdout: LISTS_ALIAS } : {}));
    expect(run.error).toBeNull();
    expect(run.cmds.slice(-2)).toEqual(VIA_HOME);
    expect(run.cmds).not.toContain(START_MAIN);
  });

  test('HIL 2026-11-26: signed by another machine, Bob is backed up before the uninstall and keeps his pairing', () => {
    const run = installOn(signedElsewhere(), { name: 'MISMATCH' });
    expect(run.error).toBeNull();
    const order = [UPDATE, BACKUP_CMD, 'uninstall fun.openbob.box', FRESH, RESTORE_CMD, CHMOD_CMD,
      GRANT_MIC, GRANT_OVERLAY, START_MAIN].map((cmd) => run.cmds.indexOf(cmd));
    expect(order).not.toContain(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(run.calls[run.at('uninstall')].backedUp).toBe(PREFS);
    expect(run.calls[run.at('exec-in')].input).toBe(PREFS);
    expect(run.kept).toBe(PREFS);
    expect(run.cmds.join('\n')).not.toContain('xyz.heybob.android');
  });

  test('portal:shots\' link-off switch is never backed up or put back, so it cannot outlive its run: his token is', () => {
    const switched = PREFS.replace('</map>', '    <long name="debug_link_off_until" value="1800000000000" />\n</map>');
    const run = installOn(signedElsewhere({ [BACKUP_CMD]: { stdout: switched } }), { name: 'LINKOFF' });
    expect(run.error).toBeNull();
    expect(run.kept).toBe(PREFS);
    expect(run.calls[run.at('exec-in')].input).toBe(PREFS);
    // The key is DebugBus's.
    const bus = readFileSync(resolve(here, '../app/src/main/java/fun/openbob/box/DebugBus.kt'), 'utf8');
    expect(bus).toContain('const val KEY_LINK_OFF_UNTIL = "debug_link_off_until"');
  });

  test('never prints Bob\'s settings: not the backup, not the restore, not a failed read', () => {
    const ok = installOn(signedElsewhere(), { name: 'QUIET' });
    expect(ok.printed).toContain('bob-box.xml');
    expect(ok.printed).not.toContain(TOKEN);
    const failedRead = installOn(signedElsewhere({ [BACKUP_CMD]: { status: 1, stdout: PREFS, stderr: '' } }), { name: 'QUIET2' });
    expect(failedRead.error).not.toBeNull();
    expect(`${failedRead.printed}\n${failedRead.error.message}`).not.toContain(TOKEN);
    expect(failedRead.at('uninstall')).toBe(-1);
  });

  test('an empty backup, or a Bob that is not debuggable, stops before the uninstall', () => {
    const empty = installOn(signedElsewhere({ [BACKUP_CMD]: { stdout: '' } }), { name: 'EMPTY' });
    expect(empty.error?.message).toContain('not uninstalling');
    expect(empty.at('uninstall')).toBe(-1);
    expect(empty.kept).toBeNull();
    const release = installOn(signedElsewhere({ [BACKUP_CMD]: { stdout: 'run-as: package not debuggable: fun.openbob.box\n' } }),
      { name: 'RELEASE' });
    expect(release.error?.message).toContain('not debuggable');
    expect(release.at('uninstall')).toBe(-1);
  });

  test('Devin 4: the new APK must be debuggable (else his settings cannot go back) before anything is uninstalled', () => {
    const release = installOn(signedElsewhere(), { name: 'NEWRELEASE', debuggable: () => false });
    expect(release.error?.message).toContain('is not debuggable');
    expect(release.error?.message).toContain('not uninstalling');
    expect(release.at('uninstall')).toBe(-1);
    expect(release.kept).toBeNull();
    const noTool = installOn(signedElsewhere(), { name: 'NOAAPT', debuggable: () => null });
    expect(noTool.error?.message).toContain('aapt2');
    expect(noTool.at('uninstall')).toBe(-1);
    // A same-key update never needs the check.
    let asked = 0;
    const update = installOn(() => ({}), { name: 'NOCHECK', debuggable: () => { asked++; return false; } });
    expect(update.error).toBeNull();
    expect(asked).toBe(0);
  });

  test('Devin 4: apkDebuggable reads application-debuggable from aapt2 dump badging', () => {
    const answer = (stdout, status = 0) => () => ({ status, stdout, stderr: '' });
    expect(apkDebuggable('x.apk', 'aapt2', answer("package: name='fun.openbob.box'\napplication-debuggable\n"))).toBe(true);
    expect(apkDebuggable('x.apk', 'aapt2', answer("package: name='fun.openbob.box'\n"))).toBe(false);
    expect(apkDebuggable('x.apk', 'aapt2', answer('', 1))).toBeNull();
    expect(apkDebuggable('x.apk', null)).toBeNull();
  });

  test('Devin3 A: over Wi-Fi the backup is named by the hardware serial, and the printed recovery command names the real file', () => {
    const serial = `192.0.2.7:${process.pid}`;
    const device = `VITESTHWB${process.pid}`;
    const file = resolve(backups, `${device}-bob-box.xml`);
    const ok = installOn(signedElsewhere(), { serial, device });
    expect(ok.error).toBeNull();
    expect(ok.kept).toBe(PREFS);
    expect(ok.printed).toContain(file);
    expect(ok.printed).not.toContain('192.0.2.7');
    const halfway = installOn(signedElsewhere({ [FRESH]: { status: 1, stderr: 'Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n' } }),
      { serial, device });
    expect(halfway.kept).toBe(PREFS);
    // The recovery command redirects from a file that exists: the one the backup was written to.
    expect(halfway.error?.message).toContain(`< ${file}`);
    expect(halfway.error?.message).not.toContain('192.0.2.7');
  });

  test('Devin2 1: the Android SDK is looked for in ANDROID_HOME, ANDROID_SDK_ROOT, Gradle\'s sdk.dir, then the default', () => {
    const props = 'sdk.dir=C\\:\\\\Users\\\\me\\\\AppData\\\\Local\\\\Android\\\\Sdk\n';
    expect(sdkDirFrom(props)).toBe('C:\\Users\\me\\AppData\\Local\\Android\\Sdk');
    expect(sdkDirFrom('# comment\nsdk.dir=/opt/homebrew/share/android-commandlinetools\n')).toBe('/opt/homebrew/share/android-commandlinetools');
    expect(sdkDirFrom('ndk.dir=/x\n')).toBeNull();
    // Devin3 B: Gradle writes non-ASCII as \uXXXX (Java properties).
    expect(sdkDirFrom('sdk.dir=C\\:\\\\Users\\\\J\\u00f6rg\\\\Android\\\\Sdk\n')).toBe('C:\\Users\\Jörg\\Android\\Sdk');
    expect(sdkDirFrom('sdk.dir=/Users/\\u5f20\\u4e09/Library/Android/sdk\n')).toBe('/Users/张三/Library/Android/sdk');
    const env = { ANDROID_HOME: '/a', ANDROID_SDK_ROOT: '/b', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
    expect(sdkCandidates({ env, localProperties: 'sdk.dir=/c\n', platform: 'darwin', home: '/Users/me' }))
      .toEqual(['/a', '/b', '/c', join('/Users/me', 'Library', 'Android', 'sdk')]);
    expect(sdkCandidates({ env: {}, localProperties: null, platform: 'linux', home: '/home/me' }))
      .toEqual([join('/home/me', 'Android', 'Sdk')]);
    expect(sdkCandidates({ env: { LOCALAPPDATA: env.LOCALAPPDATA }, localProperties: null, platform: 'win32', home: 'C:\\Users\\me' }))
      .toEqual([join(env.LOCALAPPDATA, 'Android', 'Sdk')]);
  });

  test('Devin2 1: findAapt2 takes the newest build-tools of the first SDK that has one, and gives up safely', () => {
    const sdks = mkdtempSync(resolve(tmpdir(), 'portal-sdk-'));
    try {
      const empty = resolve(sdks, 'empty');
      const real = resolve(sdks, 'real');
      for (const version of ['9.0.0', '35.0.0', '36.0.0']) {
        mkdirSync(resolve(real, 'build-tools', version), { recursive: true });
        if (version !== '9.0.0') writeFileSync(resolve(real, 'build-tools', version, 'aapt2'), '');
      }
      mkdirSync(empty, { recursive: true });
      expect(findAapt2([resolve(sdks, 'missing'), empty, real])).toBe(resolve(real, 'build-tools', '36.0.0', 'aapt2'));
      expect(findAapt2([empty])).toBeNull();
      expect(findAapt2([])).toBeNull();
    } finally {
      rmSync(sdks, { recursive: true, force: true });
    }
  });

  // Devin3 C: the real SDK and a real debug build, where this machine has them (skipped in CI, which has neither).
  const realAapt2 = findAapt2();
  const realApk = resolve(here, '../app/build/outputs/apk/debug/app-debug.apk');
  test.skipIf(!realAapt2 || !existsSync(realApk))('end to end: the SDK\'s aapt2 calls a real debug build debuggable, and cannot read a fake one', () => {
    expect(apkDebuggable(realApk, realAapt2)).toBe(true);
    // A zip with no compiled manifest: aapt2 cannot tell, so a reinstall would stop rather than guess.
    expect(apkDebuggable(FULL_APK, realAapt2)).toBeNull();
  });

  test('Devin 9: a Wi-Fi serial prints as <wifi-adb> but adb still gets the real one', () => {
    const seen = [];
    const printed = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line) => printed.push(line));
    try {
      adbRunner({ serial: '192.0.2.9:5555', dryRun: false }, (_cmd, args) => { seen.push(args); return { status: 0, stdout: '', stderr: '' }; })(['shell', 'true']);
    } finally {
      log.mockRestore();
    }
    expect(seen[0].slice(0, 2)).toEqual(['-s', '192.0.2.9:5555']);
    expect(printed.join('\n')).toBe('$ adb -s <wifi-adb> shell true');
  });

  test('portal:shots\' way in: quiet, its own adb, no serial (adb picks), bytes when binary, a timeout, room for a screenshot', () => {
    const seen = [];
    const spawn = (cmd, args, options) => {
      seen.push({ cmd, args, options });
      if (args.includes('bad')) return { status: 1, stdout: Buffer.from(''), stderr: Buffer.from('error: device offline\n') };
      return { status: 0, stdout: options.encoding === 'buffer' ? Buffer.from([0x89, 0x50]) : 'ok\n', stderr: '' };
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const adb = adbRunner({ adb: 'D:\\pt\\adb.exe', quiet: true }, spawn);
      expect(adb(['shell', 'echo'], { read: true })).toBe('ok\n');
      expect(adb(['exec-out', 'screencap', '-p'], { read: true, binary: true })).toEqual(Buffer.from([0x89, 0x50]));
      expect(() => adb(['shell', 'bad'], { binary: true })).toThrow('adb shell bad failed (exit 1): error: device offline');
      adb(['shell', 'screenrecord'], { timeoutMs: 35_000 });
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
    expect(seen[0]).toMatchObject({ cmd: 'D:\\pt\\adb.exe', args: ['shell', 'echo'], options: { encoding: 'utf8' } });
    expect(seen[0].options.maxBuffer).toBeGreaterThan(16 * 1024 * 1024);
    expect(seen[1].options.encoding).toBe('buffer');
    expect(seen.at(-1).options.timeout).toBe(35_000);
  });

  test('a failure after the uninstall names the kept backup; any other install failure changes nothing', () => {
    const halfway = installOn(signedElsewhere({ [FRESH]: { status: 1, stderr: 'Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n' } }),
      { name: 'HALFWAY' });
    expect(halfway.error?.message).toContain('-bob-box.xml');
    expect(halfway.error?.message).not.toContain(TOKEN);
    expect(halfway.kept).toBe(PREFS);
    const storage = installOn((cmd) => (cmd.startsWith('install -r ') ? { status: 1, stderr: 'Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]\n' } : {}),
      { name: 'STORAGE' });
    expect(storage.error?.message).toContain('INSTALL_FAILED_INSUFFICIENT_STORAGE');
    expect(storage.cmds).toEqual([UPDATE]);
  });

  test('a provisioned Bob that had to be uninstalled (which resets his HOME alias) is told to provision again', () => {
    // The HOME list shows the alias before the uninstall only: uninstalling drops a package's component states.
    const firstOnly = (cmd, calls) => (cmd === QUERY_HOME && calls.filter((c) => c.cmd === QUERY_HOME).length === 1
      ? { stdout: LISTS_ALIAS } : signedElsewhere()(cmd));
    const run = installOn(firstOnly, { name: 'WASHOME' });
    expect(run.error).toBeNull();
    expect(run.cmds.at(-1)).toBe(START_MAIN);
    expect(run.printed).toContain('portal:provision');
    const plain = installOn(signedElsewhere(), { name: 'WASNOTHOME' });
    expect(plain.printed).not.toContain('portal:provision');
  });
});

test('zipEntries reads an APK\'s central directory, and refuses a file that is not a zip', () => {
  expect(zipEntries(FULL_APK)).toEqual([...BASE, ...MODELS]);
  const notZip = resolve(apkDir, 'not.apk');
  writeFileSync(notZip, 'hello');
  expect(() => zipEntries(notZip)).toThrow(/not a zip/);
});

// ---- install --release ----

const COMPILE = 'shell cmd package compile -m speed-profile -f fun.openbob.box';
const WRITE_PROFILE = 'shell am broadcast -a androidx.profileinstaller.action.INSTALL_PROFILE -n fun.openbob.box/androidx.profileinstaller.ProfileInstallReceiver';
const WROTE = { stdout: 'Broadcasting: Intent { act=androidx.profileinstaller.action.INSTALL_PROFILE }\nBroadcast completed: result=1\n' };

describe('portal:install --release', () => {
  test('--release names the debug-key-signed release APK, belongs to install only, and never comes with --apk', () => {
    const opts = parseArgs(['install', '--release'], {});
    expect([opts.release, opts.apk]).toEqual([true, RELEASE_APK]);
    expect(RELEASE_APK).toMatch(/app[\\/]build[\\/]outputs[\\/]apk[\\/]release[\\/]app-release-debugkey\.apk$/);
    expect(() => parseArgs(['install', '--release', '--apk', 'x.apk'], {})).toThrow(/drop --apk/);
    for (const action of ['provision', 'restore', 'reboot', 'check-apk']) expect(() => parseArgs([action, '--release'], {})).toThrow(/unknown option/);
    expect(COMPILE_PROFILE.join(' ')).toBe(COMPILE);
    expect(INSTALL_PROFILE.join(' ')).toBe(WRITE_PROFILE);
  });

  test('a dry run prints the build, the signing and every adb command, the profile written and compiled before Bob restarts', () => {
    const run = dryRun(['install', '--release']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('$ gradlew assembleRelease');
    expect(run.stdout).toMatch(/\$ java -jar \S+ sign --ks \S*debug\.keystore --ks-pass pass:android --key-pass pass:android --ks-key-alias androiddebugkey --out /);
    expect(run.commands[0]).toBe(`install -r ${q(RELEASE_APK)}`);
    expect(run.commands.indexOf(WRITE_PROFILE)).toBeGreaterThan(0);
    expect(run.commands.indexOf(WRITE_PROFILE)).toBeLessThan(run.commands.indexOf(COMPILE));
    expect(run.commands.indexOf(COMPILE)).toBeLessThan(run.commands.indexOf(GRANT_OVERLAY));
    expect(run.stdout).not.toContain('did not write the Baseline Profile');
  });

  test('on a Portal: adb install -r, the Baseline Profile written by profileinstaller and compiled, then the usual grant, switch and launch', () => {
    const run = installOn((cmd) => (cmd === WRITE_PROFILE ? WROTE : {}), { release: true, name: 'RELEASE' });
    expect(run.error).toBeNull();
    expect(run.cmds).toEqual([UPDATE, WRITE_PROFILE, COMPILE, GRANT_OVERLAY, CLEAR_LINK_OFF, QUERY_HOME, START_MAIN]);
    expect(run.printed).not.toContain('did not write the Baseline Profile');
    // Compiled with no profile written, the odex holds none of Bob's or Compose's methods: the install says so, and goes on.
    const missing = installOn((cmd) => (cmd === WRITE_PROFILE ? { stdout: 'Broadcast completed: result=6\n' } : {}), { release: true, name: 'RELEASE-NOPROF' });
    expect(missing.error).toBeNull();
    expect(missing.printed).toContain('did not write the Baseline Profile (Broadcast completed: result=6)');
    expect(missing.cmds).toEqual([UPDATE, WRITE_PROFILE, COMPILE, GRANT_OVERLAY, CLEAR_LINK_OFF, QUERY_HOME, START_MAIN]);
    // A release build is not debuggable: Bob signed by another machine's key is refused, never uninstalled.
    const other = installOn(signedElsewhere(), { release: true, name: 'RELEASE-OTHER', debuggable: () => false });
    expect(other.error?.message).toMatch(/not debuggable/);
    expect(other.cmds).toEqual([UPDATE]);
  });

  test('buildRelease builds assembleRelease without the release key, then signs it with the debug key', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'portal-release-'));
    try {
      const unsigned = resolve(dir, 'unsigned.apk');
      const signed = resolve(dir, 'signed.apk');
      const keystore = resolve(dir, 'debug.keystore');
      const apksigner = resolve(dir, 'sdk', 'build-tools', '36.0.0', 'lib', 'apksigner.jar');
      writeFileSync(keystore, 'k');
      const builds = [];
      const spawned = [];
      const files = { apksigner, keystore, unsigned, signed };
      const build = (args, { env }) => {
        builds.push({ args, env });
        writeFileSync(unsigned, 'apk');
        return 0;
      };
      const spawn = (cmd, args) => {
        spawned.push([cmd, ...args]);
        return { status: 0, stdout: 'ok', stderr: '' };
      };
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        expect(buildRelease({ dryRun: true }, { ...files, build, spawn })).toBe(signed);
        expect(builds).toEqual([]);
        expect(spawned).toEqual([]);
        const env = { PATH: 'p', BOB_ANDROID_KEYSTORE: 'release.jks', BOB_ANDROID_KEY_ALIAS: 'a' };
        expect(buildRelease({ dryRun: false }, { ...files, env, build, spawn })).toBe(signed);
        expect(builds[0].args).toEqual(['assembleRelease']);
        expect(builds[0].env).toEqual({ PATH: 'p', BOB_ANDROID_KEY_ALIAS: 'a', ANDROID_HOME: resolve(dir, 'sdk') });
        expect(spawned[0].slice(1)).toEqual(signArgs(apksigner, keystore, unsigned, signed));
        expect(signArgs(apksigner, keystore, unsigned, signed).slice(-3)).toEqual(['--out', signed, unsigned]);
        expect(() => buildRelease({}, { ...files, env, build: () => 2, spawn })).toThrow('the release build failed (exit 2)');
        expect(() => buildRelease({}, { ...files, env, build, spawn: () => ({ status: 1, stderr: 'Failed to load signer\n' }) }))
          .toThrow('apksigner sign failed (exit 1): Failed to load signer');
        expect(() => buildRelease({}, { ...files, keystore: resolve(dir, 'none'), build, spawn })).toThrow(/no debug keystore/);
        expect(() => buildRelease({}, { ...files, apksigner: null, build, spawn })).toThrow(/no build-tools apksigner/);
      } finally {
        log.mockRestore();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- reboot ----

const ALIAS_FOCUS = 'Window{9115507 u0 fun.openbob.box/fun.openbob.box.HomeAlias}';
const FALLBACK = 'Window{8253a09 u0 com.android.settings/com.android.settings.FallbackHome}';
const IP = '192.0.2.46';
const FOCUS_CMD = 'shell dumpsys window | grep -m1 mCurrentFocus || true';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const epochLine = (at, text) => `${at.toFixed(3)}  1234  1234 I BobBox  : ${text}\n`;

/**
 * A scripted Portal reboot on a moving clock (only `sleep` moves it). Seconds after `adb reboot`: still up with the old
 * Bob in front before 1, gone until 17, booting (FallbackHome) until 26, booted with nothing in front until `bobAt`,
 * then Bob's HomeAlias (never, when `bobAt` is null). His log has an old Ready from before the reboot, then the boot
 * autostart at 30 s and his Ready at 41.2 s. Wi-Fi adb reconnects on the second try.
 */
function rebootingPortal({ bobAt = 33, ip = IP } = {}) {
  const start = new Date(2026, 10, 30, 14, 0, 0).getTime();
  let clock = start;
  let rebootAt = null;
  const calls = [];
  const hosts = [];
  const printed = [];
  const since = () => (rebootAt === null ? -1 : (clock - rebootAt) / 1000);
  const up = () => since() < 1 || since() >= 17;
  const focus = () => {
    const s = since();
    if (s < 1) return ALIAS_FOCUS;
    if (s < 26) return FALLBACK;
    return bobAt !== null && s >= bobAt ? ALIAS_FOCUS : 'null';
  };
  const log = () => epochLine(start / 1000 - 600, 'state Connecting -> Ready') + (rebootAt === null ? ''
    : epochLine(rebootAt / 1000 + 30, AUTOSTART_BOOT) + epochLine(rebootAt / 1000 + 35, 'ui frame 16 ms') +
      epochLine(rebootAt / 1000 + 41.2, 'state Connecting -> Ready'));
  const reply = (cmd) => {
    if (cmd === 'reboot') {
      rebootAt = clock;
      return '';
    }
    if (!up()) throw new Error(`adb ${cmd} failed (exit 1): adb: device 'USB1' not found`);
    const s = since();
    const answers = {
      'get-state': 'device\n',
      'shell getprop sys.boot_completed': s < 1 || s >= 26 ? '1\n' : '\n',
      [FOCUS_CMD]: `  mCurrentFocus=${focus()}\r\n`,
      'exec-out screencap -p': PNG,
      'shell dumpsys package fun.openbob.box': '    versionName=0.1.0\n    lastUpdateTime=2026-11-30 12:00:01\n',
      'shell media volume --stream 3 --get': '[v] volume is 5 in range [0..15]\n',
      'shell settings get system screen_brightness': '102\n',
      'shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME': 'priority=0\n  fun.openbob.box/.HomeAlias\n',
      'shell ip -f inet addr show wlan0': ip ? `    inet ${ip}/24 brd 192.0.2.255 scope global wlan0\n` : '',
      'shell date +%s.%N': `${(clock / 1000).toFixed(9)}\n`,
      'logcat -d -v epoch -s BobBox:*': log(),
      'tcpip 5555': 'restarting in TCP mode port: 5555\n',
    };
    return answers[cmd] ?? '';
  };
  const ctx = {
    adb: (args, options = {}) => {
      const cmd = args.join(' ');
      calls.push({ cmd, probe: options.probe === true });
      return reply(cmd);
    },
    host: (args) => {
      hosts.push(args.join(' '));
      return hosts.length === 1 ? `failed to connect to '${ip}:5555': Connection refused\n` : `connected to ${ip}:5555\n`;
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => new Date(clock),
    log: (line) => printed.push(line),
  };
  return { ctx, calls, hosts, printed };
}

/** A reboot's out dir under the git-ignored data/, removed after `fn`. */
async function withRebootOut(fn) {
  const out = resolve(snapshots, `qa/.reboot-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
  try {
    return await fn(out);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

describe('portal reboot', () => {
  test('reads what a reboot needs: the focus, the volume, the Wi-Fi IP, Bob in front and his lines on the device clock', () => {
    expect(focusOf(`  mCurrentFocus=${ALIAS_FOCUS}\r\n`)).toBe(ALIAS_FOCUS);
    expect(focusOf('  mCurrentFocus=null\n')).toBe('null');
    expect(focusOf('')).toBeNull();
    expect(streamVolume('[v] volume is 7 in range [0..15]')).toBe(7);
    expect(streamVolume('no')).toBeNull();
    expect(wifiIp(`3: wlan0: <UP>\n    inet ${IP}/24 brd 192.0.2.255 scope global wlan0\n`)).toBe(IP);
    expect(wifiIp('')).toBeNull();
    expect(bobInFront(ALIAS_FOCUS)).toBe(true);
    expect(bobInFront('Window{1 u0 fun.openbob.box/fun.openbob.box.MainActivity}')).toBe(true);
    expect(bobInFront(FALLBACK)).toBe(false);
    expect(bobInFront('Window{1 u0 fun.openbob.box.local/fun.openbob.box.MainActivity}')).toBe(false);
    expect(epochLines(`--------- beginning of main\n${epochLine(1764500030.5, AUTOSTART_BOOT).replace('\n', '\r\n')}`))
      .toEqual([{ at: 1764500030.5, text: AUTOSTART_BOOT }]);
    expect(rebootVerdict(33, { at: 141.25 }, 100)).toBe('Bob in front at 33.0 s; Ready at 41.3 s');
    expect(rebootVerdict(33, null, 100)).toBe('Bob in front at 33.0 s; Ready not seen');
    expect(rebootVerdict(null, null, 100)).toBe('Bob not in front within 240 s');
    expect(rebootDir(new Date(2026, 0, 2, 3, 4, 5))).toBe(resolve(snapshots, 'qa/reboot-20260102-030405'));
    expect(timelineMd([{ s: 17, state: 'device', booted: '', focus: null, shot: 't_017.0.png' }], 'v'))
      .toContain('| 17.0 | device |  |  | [t_017.0.png](t_017.0.png) |');
  });

  test('refuses a Wi-Fi serial (a reboot turns Wi-Fi adb off) and no serial at all, before anything reaches adb', async () => {
    for (const serial of [`${IP}:5555`, undefined]) {
      const portal = rebootingPortal();
      await expect(reboot({ serial }, portal.ctx)).rejects.toThrow(/USB serial/);
      expect(portal.calls).toEqual([]);
    }
    const cli = dryRun(['reboot'], `${IP}:5555`);
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain('USB serial');
    expect(cli.stderr).not.toContain(IP);
    expect(dryRun(['reboot', '--apk', FULL_APK]).status).not.toBe(0);
  });

  test('a dry run reads the before values only (read-only queries), prints the plan, writes nothing and never reboots', async () => {
    const portal = rebootingPortal();
    const never = resolve(snapshots, `qa/.reboot-never-${process.pid}`);
    const result = await reboot({ serial: 'USB1', dryRun: true }, { ...portal.ctx, out: never });
    expect(result.inFront).toBeNull();
    expect(portal.calls.length).toBeGreaterThan(0);
    expect(portal.calls.every((c) => c.probe)).toBe(true);
    expect(portal.calls.map((c) => c.cmd)).not.toContain('reboot');
    expect(portal.calls.map((c) => c.cmd)).not.toContain('tcpip 5555');
    expect(portal.hosts).toEqual([]);
    expect(existsSync(never)).toBe(false);
    const said = portal.printed.join('\n');
    expect(said).toContain('volume 5; brightness 102; Wi-Fi IP found');
    expect(said).toContain('would: adb reboot');
    expect(said).not.toContain(IP);
    const cli = dryRun(['reboot']);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('would: adb reboot');
    expect(cli.stdout).toContain('nothing on the Portal changed');
  });

  test('HIL row 14: reboots, waits past the old Bob, times Bob in front and his Ready, shoots, reads after and turns Wi-Fi adb back on', async () => {
    await withRebootOut(async (out) => {
      const portal = rebootingPortal();
      const result = await reboot({ serial: 'USB1' }, { ...portal.ctx, out });
      // The old Bob at 0 s (before the Portal went down) never counts.
      expect(result).toEqual({ inFront: 33, verdict: 'Bob in front at 33.0 s; Ready at 41.2 s' });
      const cmds = portal.calls.map((c) => c.cmd);
      expect(cmds.filter((c) => c === 'reboot')).toHaveLength(1);
      expect(portal.calls.find((c) => c.cmd === 'reboot').probe).toBe(false);
      expect(cmds.indexOf('tcpip 5555')).toBeGreaterThan(cmds.indexOf('reboot'));
      expect(portal.hosts).toEqual([`connect ${IP}:5555`, `connect ${IP}:5555`]);
      const timeline = readFileSync(join(out, 'timeline.md'), 'utf8');
      expect(timeline).toContain(`| 0.0 | device | 1 | ${ALIAS_FOCUS} | [t_000.0.png](t_000.0.png) |`);
      expect(timeline).toContain('| 5.0 | none |  |  |  |');
      expect(timeline).toContain(`| 20.0 | device |  | ${FALLBACK} | [t_020.0.png](t_020.0.png) |`);
      expect(timeline).toContain(`| 33.0 | device | 1 | ${ALIAS_FOCUS} | [t_033.0.png](t_033.0.png) |`);
      expect(timeline.trim().split('\n').at(-1)).toBe('Bob in front at 33.0 s; Ready at 41.2 s');
      for (const shot of ['t_033.0.png', 'after_1.png', 'after_2.png', 'after_3.png']) expect(existsSync(join(out, shot)), shot).toBe(true);
      expect(existsSync(join(out, 't_005.0.png'))).toBe(false);
      expect(readFileSync(join(out, 'before.md'), 'utf8')).toContain(`- Wi-Fi IP: ${IP}`);
      const after = readFileSync(join(out, 'after.md'), 'utf8');
      expect(after).toContain('): yes');
      expect(after).toContain('- Wi-Fi adb back on (try 2)');
      expect(after).toContain(AUTOSTART_BOOT);
      // Bob's lines since the reboot only, without his frames.
      expect(after.match(/state Connecting -> Ready/g)).toHaveLength(1);
      expect(after).not.toContain('ui frame');
      const said = portal.printed.join('\n');
      expect(said).toContain('Bob in front at 33.0 s; Ready at 41.2 s; boot autostart seen; volume 5 -> 5; brightness 102 -> 102');
      expect(said).not.toContain(IP);
    });
  });

  test('Bob never in front: it stops at 4 minutes, says so, still turns Wi-Fi adb back on; no IP leaves it off', async () => {
    await withRebootOut(async (out) => {
      const portal = rebootingPortal({ bobAt: null });
      const result = await reboot({ serial: 'USB1' }, { ...portal.ctx, out });
      expect(result).toEqual({ inFront: null, verdict: 'Bob not in front within 240 s' });
      expect(readFileSync(join(out, 'timeline.md'), 'utf8')).toContain('Bob not in front within 240 s');
      expect(existsSync(join(out, 'after_1.png'))).toBe(false);
      expect(portal.calls.map((c) => c.cmd)).toContain('tcpip 5555');
      const noWifi = rebootingPortal({ ip: null });
      await reboot({ serial: 'USB1' }, { ...noWifi.ctx, out });
      expect(noWifi.calls.map((c) => c.cmd)).not.toContain('tcpip 5555');
      expect(noWifi.hosts).toEqual([]);
      expect(readFileSync(join(out, 'after.md'), 'utf8')).toContain('no Wi-Fi IP before the reboot: Wi-Fi adb left off');
    });
  });
});
