// Install Bob on a Meta Portal, make it a Bob box, and undo it (docs/plans/android-bob-box.md phase 3).
//
//   npm run portal:install   --workspace @bob/android -- [--dry-run] [--apk <file> | --release] [--allow-fallback] [--serial <id>]
//   npm run portal:provision --workspace @bob/android -- [--dry-run] [--disable-meta-apps] [--block-ota] [--serial <id>] [--snapshot <file>]
//   npm run portal:restore   --workspace @bob/android -- [--dry-run] [--serial <id>] [--snapshot <file>]
//   node scripts/portal.mjs check-apk [--apk <file>]   (npm run install:device's first step)
//   node scripts/portal.mjs reboot --serial <usb-serial> [--dry-run]   (from apps/android)
//   node scripts/portal.mjs lock status|release|hold [--serial <id>] [--holder <name>] [--minutes <n>]
//
// One driver at a time: a real install, provision, restore or reboot (and os-shots run|frames|walk|install|link,
// portal-local up|down, converse) takes the Portal's lock, data/portal/locks/<hardware serial>.json in the main checkout
// (shared by every worktree), and gives it back on exit, an error or Ctrl+C. Another driver's lock refuses the command
// with exit 3; one whose pid is gone or older than 2 hours is stale and taken over with a note. --holder <name> names
// the holder (default this checkout's folder), --force-lock takes a held Portal with a warning. `lock status` shows the
// locks, `lock release` clears one (with --holder only that holder's; a `lock hold` sees its lock gone and exits). `lock
// hold --holder <name> [--minutes N]` holds it across many raw adb steps: it prints its pid and holds for N minutes (15, at
// most 120) or until its lock is released.
//
// check-apk exits 1 for an APK without the Hey Bob model (one listing of the APK itself), which would wake on "Alexa".
// install refuses an APK without the Hey Bob model or the Vosk verifier (both git-ignored, so a fresh worktree's build
// silently lacks them) unless --allow-fallback, then `adb install -r`. Only when Bob there was signed by another
// machine's debug key does it back up his settings (pairing and device token, never printed) to
// data/portal/backup/<serial>-bob-box.xml, uninstall, install and put them back. Then the overlay grant crash relaunch
// needs, a link-off switch portal:shots left cleared, and Bob restarted: through HOME when provisioned.
// install --release is the release-like install frame measurements need: the release variant (assembleRelease through
// gradlew.mjs, built unsigned: BOB_ANDROID_KEYSTORE is dropped for it) signed with this machine's debug key
// (~/.android/debug.keystore, the SDK's apksigner) into app/build/outputs/apk/release/app-release-debugkey.apk, then the
// install above, then profileinstaller's receiver writes the APK's Baseline Profile (INSTALL_PROFILE; a warning when it
// does not answer result 1 or 2) and `cmd package compile -m speed-profile -f` compiles it, so it applies before Bob
// restarts. A release build is not debuggable, so a Bob signed by another machine's key is refused, never uninstalled.
//
// reboot reboots the Portal over USB adb (a Wi-Fi serial is refused: a reboot turns Wi-Fi adb off) and records what shows
// until Bob is in front: before (focus, HOME, Bob's version, music volume, brightness, the Wi-Fi IP), `adb reboot`, then
// about once a second for up to 4 minutes the adb state, sys.boot_completed, the focused window and a screenshot, until
// the focus is Bob's (HomeAlias); 3 more shots 3 s apart; after (focus, volume, brightness, Bob's autostart, state, night
// and paired lines, waiting up to 60 s for `autostart why=android.intent.action.BOOT_COMPLETED home=true` and his Ready).
// Then Wi-Fi adb back on (`tcpip 5555`, `connect <ip>:5555`). Out: data/portal/qa/reboot-<yyyymmdd-hhmmss>/ with
// before.md, timeline.md (ending "Bob in front at N s; Ready at M s"), after.md and the shots. Exit 1 when Bob is not in
// front within the 4 minutes. --dry-run reads the before values and prints the plan; nothing reboots.
//
// provision snapshots the Portal's stock state (HOME activity, disabled packages, the settings it reads or changes) to
// data/portal/<serial>-provision.json (git-ignored, in this checkout), grants Bob GRANTS first (an older Bob that does
// not ask for them stops it there, before anything changes), asks Bob to turn on his HOME alias, checks it, makes it the
// home activity, turns Meta's screensaver off and keeps the PC's adb authorisation from expiring. It also gives Bob what
// his own updates need (row 27.1): the "install unknown apps" app-op and a DeviceIdle whitelist entry, so an overnight
// install is neither refused nor deferred. Only with --disable-meta-apps does it also `pm disable-user` the few Meta
// consumer apps in META_APPS, and only with --block-ota (never by default: no Meta security patches) the OTA_APPS and
// automatic OS updates. Last it force-stops Bob and starts HOME, so only the HOME Bob runs. restore is the exact
// inverse: the snapshot's HOME back, the alias off, the grants revoked (already so when Bob is uninstalled or never
// asked for them), the install app-op back to default and the whitelist entry removed, each changed setting back, and
// `pm default-state` for exactly the packages provision disabled. Nothing is ever uninstalled. --dry-run prints the adb
// commands and runs only read-only queries, as a real run does: `adb get-serialno` for the attached Portal and
// `getprop ro.serialno` to find its files (nothing when none answers). --snapshot names the stock snapshot to
// use when this checkout has none (a Portal provisioned from another checkout); provision writes back to it. Relative
// --apk and --snapshot paths are taken from where npm was run. <serial> in file names is the hardware serial
// (ro.serialno), the same over USB and Wi-Fi; a Wi-Fi adb serial (host:port) prints as <wifi-adb> in adb commands.
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradlew, java } from './gradlew.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const SNAPSHOTS = resolve(ROOT, 'data/portal');
const BACKUPS = resolve(SNAPSHOTS, 'backup');
const DEBUG_APK = resolve(HERE, '../app/build/outputs/apk/debug/app-debug.apk');

/** The household's Bob. The local test build (-PbobLocal=true, npm run portal:local) is fun.openbob.box.local. */
export const BOX = 'fun.openbob.box';
/** A class of Bob's in package `pkg`: the classes keep their fun.openbob.box names in every build. */
export const component = (pkg, cls) => (pkg === BOX ? `${BOX}/.${cls}` : `${pkg}/${BOX}.${cls}`);
export const HOME_ALIAS = `${BOX}/.HomeAlias`;
export const META_HOME = 'com.facebook.alohaapps.launcher/com.facebook.aloha.app.home.touch.HomeActivity';
/** Bob's own accessibility service (D24), as Android flattens it in secure enabled_accessibility_services. */
export const ACCESSIBILITY_COMPONENT = `${BOX}/fun.openbob.box.access.BobAccessibilityService`;

/** The opt-in list: Meta consumer apps that only compete with Bob for the screen. Each is restored by restore. */
export const META_APPS = [
  { pkg: 'com.facebook.alohaapps.superframe', why: 'Superframe photo slideshow, whose idle screensaver covers Bob' },
];

/**
 * Opt-in only (--block-ota): Meta OS updates, so an update cannot undo Bob's setup. It gives up Meta's security patches
 * until restore. The Immortal kit's OTA_PACKAGES; the guard allows exactly these two by name.
 */
export const OTA_APPS = [
  { pkg: 'com.facebook.aloha.alohaotasetup', why: 'one of the two packages that run Meta OS updates' },
  { pkg: 'com.facebook.aloha.otaui', why: 'the other package that runs Meta OS updates' },
];

/**
 * Bob's own grant: WRITE_SECURE_SETTINGS to turn Meta's screensaver back off. A development permission: only `pm grant`
 * gives it, and only to an app whose manifest asks for it. restore revokes exactly the ones recorded.
 */
export const GRANTS = ['android.permission.WRITE_SECURE_SETTINGS'];
/** What restore may revoke: GRANTS, and READ_LOGS that an older provision also gave and recorded. */
const REVOCABLE = [...GRANTS, 'android.permission.READ_LOGS'];

/** Never disabled (nor re-enabled) by these scripts, whatever a list or snapshot says. */
const NEVER = new Map([
  [BOX, 'Bob himself'],
  ['xyz.heybob.android', 'the Bob phone app'],
  ['com.facebook.alohaapps.launcher', "Meta's home screen, which restore hands HOME back to"],
  ['com.facebook.alohaapps.settings', 'Portal settings: Debug > ADB, the way back'],
  ['com.facebook.alohaapps.devicesetup', 'already disabled on a stock Portal and must stay exactly as it is'],
  ['com.facebook.appverifier', "Meta's package verifier"],
  ['com.facebook.portal.webview', 'the system WebView'],
  ['com.facebook.alohaservices.presence', "Meta's presence sensing, which Immortal disabled and then had to turn back on"],
]);
/** Only Meta's consumer app namespaces; services, overlays, OTA, the verifier and device admin never qualify. */
const CONSUMER = /^com\.facebook\.(alohaapps|aloha\.app)\.[a-z0-9_.]+$/;
const SYSTEM_WORDS = /verifier|deviceadmin|setup|settings|launcher|webview|ota|service/;
/** The OTA packages, allowed by exact name only: any other OTA or service package is still refused. */
const BY_NAME = new Set(OTA_APPS.map((app) => app.pkg));

export function assertDisableable(pkg) {
  if (NEVER.has(pkg)) throw new Error(`${pkg} is never disabled: ${NEVER.get(pkg)}`);
  if (BY_NAME.has(pkg)) return pkg;
  if (!CONSUMER.test(pkg) || SYSTEM_WORDS.test(pkg)) throw new Error(`${pkg} is not a Meta consumer app; refusing to disable it`);
  return pkg;
}

function assertGrant(perm) {
  if (!REVOCABLE.includes(perm)) throw new Error(`${perm} is not a grant provision gives or gave; not revoking it`);
  return perm;
}

/** An activity component as `pkg/.Activity` or `pkg/full.Class` (inner classes use `$`). */
const COMPONENT = /^[\w.]+\/[\w.$]+$/;
export const isComponent = (value) => typeof value === 'string' && COMPONENT.test(value);

/** A flattened component `pkg/pkg.Cls` or `pkg/.Cls` as `pkg/pkg.Cls`, or null. The same rule as AccessibilitySettings.kt. */
function canonicalComponent(value) {
  const at = value.indexOf('/');
  if (at <= 0 || at === value.length - 1) return null;
  const pkg = value.slice(0, at).trim();
  let cls = value.slice(at + 1).trim();
  if (!pkg || !cls) return null;
  if (cls.startsWith('.')) cls = `${pkg}${cls}`;
  return `${pkg}/${cls}`;
}

/**
 * Secure `enabled_accessibility_services` without [component]: every other entry stays in order, Meta's
 * TouchEventAccessibilityService among them. Bob appends himself on every start (D24); portal:restore removes only his.
 */
export function withoutAccessibilityService(value, component = ACCESSIBILITY_COMPONENT) {
  const mine = canonicalComponent(component);
  return (value ?? '').split(':').map((entry) => entry.trim()).filter((entry) => entry && canonicalComponent(entry) !== mine).join(':');
}

/** The last component in `cmd package resolve-activity --brief` output, or null. */
export function parseHome(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(isComponent).at(-1) ?? null;
}

export function parsePackages(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('package:')).map((l) => l.slice('package:'.length));
}

const isBob = (component) => typeof component === 'string' && component.startsWith(`${BOX}/`);

/** The HOME restore hands back: the snapshot's, unless it is missing, not a component, or Bob's own. */
export const stockHome = (snapshot) => (isComponent(snapshot?.home) && !isBob(snapshot.home) ? snapshot.home : META_HOME);

/**
 * Meta's screensaver (the launcher's HomeDreamService) takes over Bob, who is the always-on screen (MainActivity keeps
 * it on). provision records all five for reference and changes only screensaver_enabled.
 */
export const SCREEN_SETTINGS = [
  ['secure', 'screensaver_enabled'],
  ['secure', 'screensaver_components'],
  ['secure', 'screensaver_activate_on_sleep'],
  ['secure', 'screensaver_activate_on_dock'],
  ['system', 'screen_off_timeout'],
];
/**
 * Every setting provision changes, as [namespace, key, value]; each is recorded first and restore puts back exactly the
 * ones the snapshot holds. Meta's screensaver off; the PC's adb authorisation kept (where Android expires adb keys, it
 * drops one unused for adb_allowed_connection_time ms, 7 days when unset; 0 never does: OpenPortal's preset); only with
 * --block-ota, no automatic OS update.
 */
const SCREENSAVER_OFF = ['secure', 'screensaver_enabled', '0'];
const ADB_KEY_KEPT = ['global', 'adb_allowed_connection_time', '0'];
const OTA_OFF = ['global', 'ota_disable_automatic_update', '1'];
const CHANGES = [SCREENSAVER_OFF, ADB_KEY_KEPT, OTA_OFF];
const changes = (blockOta) => CHANGES.filter((change) => blockOta || change !== OTA_OFF);
/** What provision records: the five screen settings, then each other setting this run changes. */
const recorded = (blockOta) => [...SCREEN_SETTINGS, ...changes(blockOta).filter((change) => change !== SCREENSAVER_OFF)];

/** A value as one word for the Portal's shell, which re-splits what adb sends (a `$` in a class name would expand). */
export const shellWord = (value) => (/^[\w./,:-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`);

/**
 * Android 10's shell may enable or disable only whole packages (`pm enable fun.openbob.box/.HomeAlias` is a
 * SecurityException), so Bob switches his own alias when asked: HomeAliasReceiver, guarded by the shell's DUMP permission.
 * `am broadcast` succeeds even when nothing received it, so each switch is followed by a check of the HOME list.
 */
export const setAlias = (enabled) => ['shell', 'am', 'broadcast', '--include-stopped-packages', '-n', `${BOX}/.HomeAliasReceiver`,
  '-a', `${BOX}.action.SET_HOME`, '--ez', 'enabled', String(enabled)];
const HOME_ACTIVITIES = ['shell', 'cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'];
// Bob's own grant (not Meta stock state, so restore leaves it): Android 10 lets Autostart and RelaunchReceiver reopen
// him after a crash only with "display over other apps", which a reinstall loses. Idempotent.
const GRANT_OVERLAY = ['shell', 'appops', 'set', BOX, 'SYSTEM_ALERT_WINDOW', 'allow'];
/**
 * Row 27.1: Bob installs his own signed update overnight. "Allow this app to install unknown apps" is an app-op, not a
 * runtime permission, so only `appops` (or the person, on the Portal) can give it; Doze would otherwise defer his work
 * until morning. Both are Bob's own, and restore takes them back to the stock state: the app-op's default, and no
 * DeviceIdle whitelist entry.
 */
const GRANT_INSTALL = ['shell', 'appops', 'set', BOX, 'REQUEST_INSTALL_PACKAGES', 'allow'];
const WHITELIST_IDLE = ['shell', 'dumpsys', 'deviceidle', 'whitelist', `+${BOX}`];
const REVOKE_INSTALL = ['shell', 'appops', 'set', BOX, 'REQUEST_INSTALL_PACKAGES', 'default'];
const UNWHITELIST_IDLE = ['shell', 'dumpsys', 'deviceidle', 'whitelist', `-${BOX}`];
/**
 * portal:shots' driver, a debug build's DebugDriver that only adb's shell may call: one `am broadcast`, its extras
 * appended. Stopped packages included: the link-off switch is set while Bob may be stopped, and a probe may land before
 * am start's launch has cleared the stopped state (it then hears "Bob is not started" and asks again).
 */
export const debugDrive = (pkg = BOX) => ['am', 'broadcast', '--include-stopped-packages', '--receiver-foreground', '-a',
  `${BOX}.DEBUG_DRIVE`, '-n', component(pkg, 'DebugDriver')];
export const DEBUG_DRIVE = debugDrive();
// A link-off switch an interrupted portal:shots run left, cleared before Bob starts so he connects; npm run install:device
// sends the same (portal.test.mjs keeps them equal). A release build has no driver: the broadcast reaches nobody, exit 0.
const CLEAR_LINK_OFF = ['shell', ...DEBUG_DRIVE, '--ez', 'link_off', 'false'];
// Bob through HOME, the only way in once he is home: a Bob started earlier in an ordinary task would otherwise live on
// beside the HOME one (two controllers, mics and sockets).
const RESTART_VIA_HOME = [['shell', 'am', 'force-stop', BOX],
  ['shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME']];

/** Whether `query-activities --brief` output lists Bob's alias (short or full class form). */
export const listsAlias = (text) => /fun\.openbob\.box\/(fun\.openbob\.box)?\.HomeAlias\b/.test(text);

/**
 * A step is one adb command; `alias` (true or false) makes its output prove the alias is in that state, and `failed`
 * turns its adb error into the one reported, or into null when the failure leaves the state the step wants. A step with
 * `error` is a snapshot entry that failed validation: it runs nothing and is reported, and the other steps still run.
 */
const step = (args, alias) => ({ args, alias });
/** `pm grant` refuses a permission the manifest does not ask for, which an older Bob build does not. */
const grant = (perm) => ({ ...step(['shell', 'pm', 'grant', BOX, perm]),
  failed: (adbError) => new Error(`Bob could not be granted ${perm}: is this an older Bob build that does not ask for it? ` +
    `Install a current build first (npm run portal:install), then provision again (${adbError.message})`) });
/** Revoking from a Bob that is not installed, or from a build that never asked for the grant, finds it already revoked. */
const ALREADY_REVOKED = /Unknown package|has not requested permission/;
const revoke = (perm) => ({ ...step(['shell', 'pm', 'revoke', BOX, assertGrant(perm)]),
  failed: (adbError) => {
    if (!ALREADY_REVOKED.test(adbError.message)) return adbError;
    console.log(`${perm} is already revoked: Bob is not installed, or does not ask for it`);
    return null;
  } });
const guarded = (build) => {
  try {
    return build();
  } catch (error) {
    return { error: error.message };
  }
};

/** `disable` is every package to disable (META_APPS, OTA_APPS); `blockOta` also turns automatic OS updates off. */
export function provisionSteps(disable, blockOta = false) {
  return [
    // First: an older Bob that does not ask for them stops provision here, before anything changes.
    ...GRANTS.map(grant),
    step(setAlias(true)),
    step(HOME_ACTIVITIES, true),
    step(['shell', 'cmd', 'package', 'set-home-activity', HOME_ALIAS]),
    ...changes(blockOta).map(([ns, key, value]) => step(['shell', 'settings', 'put', ns, key, value])),
    ...disable.map((pkg) => step(['shell', 'pm', 'disable-user', '--user', '0', assertDisableable(pkg)])),
    step(GRANT_OVERLAY),
    step(GRANT_INSTALL),
    step(WHITELIST_IDLE),
    ...RESTART_VIA_HOME.map((args) => step(args)),
  ];
}

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSetting = (entry) => isObject(entry) && typeof entry.ns === 'string' && typeof entry.key === 'string';
const malformed = (what) => ({ error: `snapshot ${what} is malformed; skipped` });

/**
 * `settings get` prints `null` for a key that was never set: restore deletes it again rather than store "null". Only the
 * settings provision changes are restored, each the snapshot recorded; every entry is still checked, and a malformed one
 * is reported, never thrown.
 */
function restoreSettings(settings) {
  if (settings == null) return [];
  if (!Array.isArray(settings)) return [malformed('settings (not a list)')];
  const bad = settings.filter((entry) => !isSetting(entry)).length;
  const errors = bad > 0 ? [malformed(`settings: ${bad} entry(ies)`)] : [];
  const changed = CHANGES.map(([ns, key]) => settings.filter(isSetting).find((s) => s.ns === ns && s.key === key)).filter(Boolean);
  return [...errors, ...changed.map(({ ns, key, value }) => (typeof value !== 'string'
    ? { error: `snapshot ${ns} ${key} is not a string` }
    : step(value === 'null' ? ['shell', 'settings', 'delete', ns, key] : ['shell', 'settings', 'put', ns, key, shellWord(value)])))];
}

/** One undo step per entry of a recorded list; `undo` validates the entry (and throws for a bad one, reported instead). */
function restoreEach(list, name, undo) {
  if (list == null) return [];
  if (!Array.isArray(list)) return [malformed(`${name} (not a list)`)];
  return list.map((entry) => (typeof entry === 'string' ? guarded(() => undo(entry)) : malformed(`${name} entry`)));
}

/**
 * The exact inverse of provision. Every snapshot entry is validated here and a bad one becomes an error step, so this
 * never throws: HOME always goes back first, whatever the snapshot holds. Bob's grants are revoked before the settings
 * go back, so he cannot turn the screensaver off again (a revoke also stops him); one he no longer has (uninstalled,
 * or a build that never asked for it) counts as revoked. [enabledAccessibility] is the device's current secure
 * enabled_accessibility_services: only Bob's D24 component is removed, every other service stays (Meta's always does).
 */
export function restoreSteps(snapshot, enabledAccessibility) {
  const snap = isObject(snapshot) ? snapshot : null;
  const badHome = snap?.home != null && !isComponent(snap.home);
  // D24: Bob's own component only, and only when the device's current list names it. A read-only dry run has no value,
  // so it prints its note instead of guessing at a command.
  const remaining = typeof enabledAccessibility === 'string' ? withoutAccessibilityService(enabledAccessibility) : null;
  const accessibility = remaining === null || remaining === enabledAccessibility ? [] : [step(remaining === ''
    ? ['shell', 'settings', 'delete', 'secure', 'enabled_accessibility_services']
    : ['shell', 'settings', 'put', 'secure', 'enabled_accessibility_services', shellWord(remaining)])];
  return [
    step(['shell', 'cmd', 'package', 'set-home-activity', shellWord(stockHome(snap))]),
    ...(snapshot != null && !snap ? [malformed('(not an object)')] : []),
    ...(badHome ? [{ error: `snapshot home is not a component; handed HOME back to ${META_HOME} instead` }] : []),
    step(setAlias(false)),
    step(HOME_ACTIVITIES, false),
    ...restoreEach(snap?.grantedByProvision, 'grantedByProvision', revoke),
    step(REVOKE_INSTALL),
    step(UNWHITELIST_IDLE),
    ...accessibility,
    ...restoreSettings(snap?.settings),
    ...restoreEach(snap?.disabledByProvision, 'disabledByProvision',
      (pkg) => step(['shell', 'pm', 'default-state', '--user', '0', assertDisableable(pkg)])),
    step(['shell', 'input', 'keyevent', 'KEYCODE_HOME']),
  ];
}

const ACTIONS = ['install', 'provision', 'restore', 'check-apk', 'reboot', 'lock'];
/** The actions that change the Portal, so take its lock ("one driver at a time"). */
const LOCKED = ['install', 'provision', 'restore', 'reboot'];
const LOCK_USAGE = 'usage: portal.mjs lock status|release|hold [--serial <id>] [--holder <name>] [--minutes <n>]';
/** The command a `lock hold` lock names. */
const HOLD_COMMAND = 'portal.mjs lock hold';
/** How often a `lock hold` checks its lock is still there and still its own. */
const HOLD_POLL_MS = 2000;
/**
 * A path the user typed, relative to where they ran npm: `npm run --workspace` runs this script in apps/android, so the
 * working directory is not it; npm passes the invocation directory as INIT_CWD.
 */
const typedPath = (path) => resolve(process.env.INIT_CWD || process.cwd(), path);
/** Each option: the opts field it sets, the subcommands that take it, and (`value`) how it reads the next argument. */
const OPTIONS = new Map([
  ['--dry-run', { field: 'dryRun', actions: ACTIONS }],
  ['--serial', { field: 'serial', actions: ACTIONS, value: String }],
  ['--snapshot', { field: 'snapshot', actions: ['provision', 'restore'], value: typedPath }],
  ['--disable-meta-apps', { field: 'disableMetaApps', actions: ['provision'] }],
  ['--block-ota', { field: 'blockOta', actions: ['provision'] }],
  ['--apk', { field: 'apk', actions: ['install', 'check-apk'], value: typedPath }],
  ['--allow-fallback', { field: 'allowFallback', actions: ['install'] }],
  ['--release', { field: 'release', actions: ['install'] }],
  ['--holder', { field: 'holder', actions: [...LOCKED, 'lock'], value: String }],
  ['--force-lock', { field: 'forceLock', actions: [...LOCKED, 'lock'] }],
  ['--minutes', { field: 'minutes', actions: ['lock'], value: Number }],
]);

export function parseArgs(argv, env = process.env) {
  const [action, ...rest] = argv;
  if (!ACTIONS.includes(action)) {
    throw new Error('usage: portal.mjs install|provision|restore|check-apk|reboot [--dry-run] [--serial <id>] [--apk <file> | --release] ' +
      '[--allow-fallback] [--snapshot <file>] [--disable-meta-apps] [--block-ota] [--holder <name>] [--force-lock] | ' +
      'lock status|release|hold [--serial <id>] [--holder <name>] [--minutes <n>]');
  }
  const opts = { action, dryRun: false, disableMetaApps: false, blockOta: false, serial: env.ANDROID_SERIAL, snapshot: null,
    apk: DEBUG_APK, allowFallback: false, release: false, holder: undefined, forceLock: false, minutes: undefined };
  let i = 0;
  if (action === 'lock') {
    if (!['status', 'release', 'hold'].includes(rest[0])) throw new Error(LOCK_USAGE);
    opts.lock = rest[i++];
  }
  for (; i < rest.length; i++) {
    const option = OPTIONS.get(rest[i]);
    if (!option?.actions.includes(action) || (option.value && !rest[i + 1])) throw new Error(`unknown option ${rest[i]}`);
    opts[option.field] = option.value ? option.value(rest[++i]) : true;
  }
  checkLockOptions(opts);
  if (opts.release && rest.includes('--apk')) throw new Error('--release builds and signs its own APK: drop --apk');
  if (opts.release) opts.apk = RELEASE_APK;
  return opts;
}

/** The lock subcommand's option rules; fills hold's default minutes. */
function checkLockOptions(opts) {
  if (opts.lock === 'status' && opts.holder !== undefined) throw new Error('--holder belongs to lock release|hold');
  if (opts.lock && opts.lock !== 'hold' && opts.forceLock) throw new Error('--force-lock belongs to lock hold');
  if (opts.lock === 'hold') {
    if (!opts.holder) throw new Error('lock hold needs --holder <name>');
    opts.minutes ??= 15;
    if (!(opts.minutes > 0)) throw new Error('--minutes takes a positive number');
    if (opts.minutes > LOCK_STALE_MS / 60000) throw new Error(`--minutes takes at most ${LOCK_STALE_MS / 60000}`);
  } else if (opts.minutes !== undefined) throw new Error('--minutes belongs to lock hold');
}

/** A real run of an action that changes the Portal takes its lock; a dry run, check-apk and lock itself never do. */
export const takesLock = (opts) => LOCKED.includes(opts.action) && !opts.dryRun;

export const firstLine = (text) => (text ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
/**
 * Why adb failed: the exception a device shell command threw (Android's shell first prints only "Exception occurred
 * while executing"), else the first line.
 */
const EXCEPTION = /^[\w.$]+Exception: /;
const reason = (text) => (text ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => EXCEPTION.test(l)) ?? firstLine(text);
// How a command reads in the log: an argument with spaces is one argument, so it is shown quoted.
const shown = (args) => args.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ');
/** A serial as printed: a Wi-Fi one (`host:port`) is a network address and is masked; adb still gets the real one. */
const shownSerial = (serial) => (String(serial).includes(':') ? '<wifi-adb>' : serial);

/** adb's output can be a screenshot or a long log, well past spawnSync's 1 MB default. */
const ADB_OUTPUT_MAX = 256 * 1024 * 1024;
const asText = (out) => (Buffer.isBuffer(out) ? out.toString('utf8') : out);
/** `-s <serial>` (as `show` prints it), or nothing: adb then picks the device itself. */
const serialArgs = (serial, show = String) => (serial ? ['-s', show(serial)] : []);

/** Why an adb call failed: adb's first line of output, never stdout when `secret` (it holds Bob's settings). */
function adbFailure(args, run, secret) {
  const why = reason(asText(run.stderr)) || (secret ? '' : reason(asText(run.stdout)));
  return new Error(`adb ${shown(args)} failed (exit ${run.status ?? run.error?.code})${why ? `: ${why}` : ''}`);
}

/**
 * One adb call; prints it, and in a dry run only prints it, except a `probe` (a read-only query a dry run needs, such as
 * the hardware serial). A failure carries adb's first line of output, never stdout when `secret` (it holds Bob's
 * settings). `input` goes to adb's stdin and is never printed. `binary` reads bytes (a screenshot); `timeoutMs` stops a
 * call that hangs. `opts.adb` is the adb to run (else PATH's), `opts.quiet` prints nothing, and with no `opts.serial`
 * adb picks the device itself (or ANDROID_SERIAL's). `spawn` is for tests.
 */
export function adbRunner(opts, spawn = spawnSync) {
  return (args, { read = false, secret = false, input, probe = false, binary = false, timeoutMs } = {}) => {
    if (!opts.quiet) console.log(`$ adb ${shown([...serialArgs(opts.serial, shownSerial), ...args])}`);
    if (opts.dryRun && !probe) return '';
    const run = spawn(opts.adb ?? 'adb', [...serialArgs(opts.serial), ...args],
      { encoding: binary ? 'buffer' : 'utf8', input, maxBuffer: ADB_OUTPUT_MAX, timeout: timeoutMs });
    if (run.status !== 0) throw adbFailure(args, run, secret);
    return read ? run.stdout : '';
  };
}

/** Runs one step; a step with `alias` fails loudly unless the HOME list shows the alias in that state. */
function runStep(opts, adb, { args, alias, error, failed = (adbError) => adbError }) {
  if (error) throw new Error(error);
  let out;
  try {
    out = adb(args, { read: alias !== undefined });
  } catch (adbError) {
    const reported = failed(adbError);
    if (reported) throw reported;
    return;
  }
  if (opts.dryRun || alias === undefined || listsAlias(out) === alias) return;
  throw new Error(alias
    ? "Bob's HOME alias did not turn on: is this an older Bob build without HomeAliasReceiver? Reinstall it (npm run portal:install)"
    : "Bob's HOME alias is still on");
}

/**
 * The Portal to talk to: --serial, else the one attached device `adb get-serialno` names. A dry run asks too (it is
 * read-only), so it previews the same device a real run would use; only without exactly one Portal does it fall back to
 * a placeholder, where a real run stops. `spawn` is for tests.
 */
export function findSerial(opts, spawn = spawnSync) {
  if (opts.serial) return opts.serial;
  const run = spawn('adb', ['get-serialno'], { encoding: 'utf8' });
  const serial = run.status === 0 ? (run.stdout ?? '').trim() : '';
  if (serial && serial !== 'unknown') return serial;
  if (opts.dryRun) return '<serial>';
  if (run.error) throw new Error('adb is not on PATH: install Android platform-tools');
  const why = firstLine(run.stderr);
  if (/more than one/i.test(why)) throw new Error(`${why}: pass --serial <id> (adb devices lists them)`);
  throw new Error('No Portal found: turn on Settings > Debug > ADB, plug in USB-C and allow debugging');
}

// A name safe in a file name on every OS, and one that cannot leave data/portal.
const fileSafe = (name) => name.replace(/[^\w.-]/g, '_');

/** `getprop ro.serialno`, read even in a dry run (it changes nothing); '' when a dry run cannot reach the Portal. */
function readHardwareSerial(opts, adb) {
  try {
    return adb(['shell', 'getprop', 'ro.serialno'], { read: true, probe: true }).trim();
  } catch (error) {
    if (!opts.dryRun) throw error;
    return '';
  }
}

/**
 * The one name this Portal's files go under: its hardware serial (ro.serialno), the same over USB and Wi-Fi and never
 * a network address. Only a dry run that cannot read it falls back: to the adb serial, and for a Wi-Fi one not even that.
 */
export function deviceKey(opts, adb) {
  const hardware = fileSafe(readHardwareSerial(opts, adb));
  if (hardware) return hardware;
  if (opts.dryRun) {
    console.log("dry run: could not read this Portal's hardware serial, so the preview may omit steps (it cannot find his " +
      'snapshot); pass --snapshot <file> to preview with it');
  }
  return lockKey('', opts.serial);
}

/** A Portal's name for its files: the hardware serial, else the adb serial, and for a Wi-Fi one (host:port) never that. */
export function lockKey(hardware, serial) {
  if (hardware) return fileSafe(hardware);
  if (!serial) return 'device';
  return serial.includes(':') ? 'wifi-adb' : fileSafe(serial);
}

// --- one driver at a time ------------------------------------------------------------------------------------------
// Every device-changing command (os-shots run|frames|walk|install|link, portal install|provision|restore|reboot,
// portal-local up|down, converse) takes data/portal/locks/<hardware serial>.json in the MAIN checkout, shared by all
// worktrees, and gives it back when it exits (also on an error or Ctrl+C). A second driver is refused with exit 3.

/** No command drives the Portal for two hours: a lock that old is stale whoever holds it. */
export const LOCK_STALE_MS = 2 * 60 * 60 * 1000;
/** The exit code of a command that found the Portal held by another driver. */
export const LOCK_HELD = 3;

/** data/portal/locks in the main checkout (the folder above git's common dir); this checkout's when git cannot say. */
export function locksDir({ spawn = spawnSync, cwd = ROOT } = {}) {
  const run = spawn('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' });
  const common = run.status === 0 ? firstLine(run.stdout) : '';
  return resolve(common ? dirname(common) : ROOT, 'data/portal/locks');
}

/** The real lock folder: files, the clock, this pid and whether another one still runs. */
export function lockIo(dir = locksDir()) {
  return {
    dir, pid: process.pid, now: () => Date.now(), log: (line) => console.log(line),
    alive: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error.code === 'EPERM';
      }
    },
    read: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null),
    create: (file, text) => {
      mkdirSync(dirname(file), { recursive: true });
      try {
        writeFileSync(file, text, { flag: 'wx' });
        return true;
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
      }
    },
    remove: (file) => rmSync(file, { force: true }),
    list: () => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')).sort() : []),
  };
}

function parseLock(text) {
  try {
    const lock = JSON.parse(text);
    return isObject(lock) && Number.isInteger(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

const lockFile = (io, key) => join(io.dir, `${key}.json`);
const heldBy = (lock) => `${lock.holder} since ${lock.started_at} (${lock.command})`;

/** Why `lock` no longer holds the Portal, or null while it does. */
function staleWhy(lock, io) {
  if (!lock) return 'unreadable';
  if (!io.alive(lock.pid)) return `pid ${lock.pid} is gone`;
  if (lock.expires_at && !(io.now() <= Date.parse(lock.expires_at))) return `past its expires_at ${lock.expires_at}`;
  const age = io.now() - Date.parse(lock.started_at);
  return Number.isNaN(age) || age > LOCK_STALE_MS ? 'older than 2 hours' : null;
}

function heldError(lock) {
  const error = new Error(`Portal held by ${heldBy(lock)}; wait, or --force-lock to take it`);
  error.exitCode = LOCK_HELD;
  return error;
}

/**
 * Takes the Portal `key` for `holder` running `command`: a stale lock is taken over with a note, another driver's is
 * refused (exit code LOCK_HELD) unless `force`; under a live `lock hold` of the same `holder` the command runs without
 * a lock of its own. Returns the release, which removes the lock only while it is still this
 * process's. `expiresAt` (ms) bounds a `lock hold`'s lock. `io` is lockIo()'s shape (tests pass their own).
 */
export function takeLock({ key, holder, command, force = false, expiresAt }, io) {
  const file = lockFile(io, key);
  const lock = { holder, pid: io.pid, started_at: new Date(io.now()).toISOString(), command };
  if (expiresAt !== undefined) lock.expires_at = new Date(expiresAt).toISOString();
  const text = `${JSON.stringify(lock, null, 2)}
`;
  if (!io.create(file, text)) {
    const lock = parseLock(io.read(file));
    const stale = staleWhy(lock, io);
    // The live hold's own holder runs under it: no lock of its own, and nothing to give back when it ends.
    if (!stale && lock.command === HOLD_COMMAND && lock.holder === holder && command !== HOLD_COMMAND) return () => {};
    if (stale) io.log(`taking over a stale Portal lock (${stale})${lock ? `: ${heldBy(lock)}` : ''}`);
    else if (force) io.log(`warning: --force-lock takes the Portal from ${heldBy(lock)}; their run may now fail`);
    else throw heldError(lock);
    io.remove(file);
    if (!io.create(file, text)) throw heldError(parseLock(io.read(file)) ?? lock);
  }
  return () => {
    if (parseLock(io.read(file))?.pid === io.pid) io.remove(file);
  };
}

/** takeLock on the real folder, given back when this process exits: normally, on an error or on Ctrl+C. */
export function holdPortalLock({ key, holder, command, force }, io = lockIo()) {
  return releaseOnExit(takeLock({ key, holder: holder ?? basename(ROOT), command, force }, io));
}

function releaseOnExit(release) {
  process.on('exit', release);
  // A script's own Ctrl+C handler (os-shots gives the household's values back) runs first; then out, which releases.
  process.on('SIGINT', () => setImmediate(() => process.exit(130)));
  return release;
}

/**
 * `lock hold`: takes the Portal `key` for `holder` (a prover's many raw adb steps), its lock expiring after `minutes`.
 * `onExit(release)` gives it back on exit, `wait(done, ms)` lets go and `end()`s then; `every(check, ms)` polls the lock and `end()`s once it is gone or another's
 * (`lock release --holder` only deletes the file: nothing ever kills a pid that may since be reused). Returns the line to
 * print; a held Portal throws LOCK_HELD as takeLock does.
 */
export function lockHold({ key, holder, minutes, force }, io, { onExit = () => {}, wait, every, end }) {
  const ms = minutes * 60 * 1000;
  const release = takeLock({ key, holder, command: HOLD_COMMAND, force, expiresAt: io.now() + ms }, io);
  onExit(release);
  wait(() => {
    release();
    end();
  }, ms);
  every(() => {
    const lock = parseLock(io.read(lockFile(io, key)));
    if (lock?.pid !== io.pid || lock.holder !== holder) end();
  }, HOLD_POLL_MS);
  return `holding ${key} for ${holder}, pid ${io.pid}, until ${minutes} minutes pass or ` +
    `\`portal.mjs lock release --holder ${holder}\` clears it`;
}

const lockKeys = (io) => io.list().map((name) => name.replace(/\.json$/, ''));

/** `lock status`: one line per locked Portal (only `key`'s when given). */
export function lockStatus(io, key) {
  const keys = key ? [key] : lockKeys(io);
  if (keys.length === 0) return ['no Portal is locked'];
  return keys.map((k) => {
    const text = io.read(lockFile(io, k));
    if (text === null) return `${k}: not locked`;
    const lock = parseLock(text);
    if (!lock) return `${k}: unreadable lock (stale)`;
    return `${k}: held by ${heldBy(lock)}, pid ${lock.pid} ${io.alive(lock.pid) ? 'running' : 'gone'}${staleWhy(lock, io) ? ' (stale)' : ''}`;
  });
}

/**
 * `lock release`: clears `key`'s lock, else the one lock there is; with `holder` only that holder's. Each file is read
 * once and judged on that one read. It only deletes: a `lock hold` sees its lock gone and exits by itself.
 */
export function lockRelease(io, key, holder) {
  const by = holder ? ` by ${holder}` : '';
  const found = (key ? [key] : lockKeys(io))
    .map((k) => {
      const text = io.read(lockFile(io, k));
      return { k, text, lock: text === null ? null : parseLock(text) };
    })
    .filter(({ text, lock }) => text !== null && (!holder || lock?.holder === holder));
  if (!key && found.length > 1) throw new Error(`more than one Portal is locked${by} (${found.map((f) => f.k).join(', ')}): pass --serial <id>`);
  const [hit] = found;
  if (!hit) return key ? `${key}: not locked${by}` : `no Portal is locked${by}`;
  io.remove(lockFile(io, hit.k));
  return `released ${hit.k}: ${hit.lock ? `was held by ${heldBy(hit.lock)}` : 'an unreadable lock'}`;
}

const snapshotPath = (opts, suffix = 'provision') => resolve(SNAPSHOTS, `${opts.device}-${suffix}.json`);
const backupPath = (opts) => resolve(BACKUPS, `${opts.device}-bob-box.xml`);

/** The stock snapshot in `file` (--snapshot, else this Portal's one); null when there is none. */
function readSnapshot(opts, file) {
  if (!existsSync(file)) {
    if (opts.snapshot) throw new Error(`--snapshot ${file} does not exist`);
    return null;
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

/**
 * A snapshot that already exists for this serial holds the stock state and is kept as it is, so restore always returns
 * to stock: a re-run only fills in fields it lacks, and adds the apps this run disables to the ones to restore.
 */
export function mergeSnapshot(prior, fresh) {
  if (!prior) return fresh;
  const kept = Object.fromEntries(Object.entries(prior).filter(([, value]) => value !== undefined && value !== null));
  // A stock snapshot without a HOME stays without one (restore then hands back Meta's launcher): never Bob's alias.
  const home = kept.home ?? (isBob(fresh.home) ? null : fresh.home);
  const union = (key) => [...new Set([...(prior[key] ?? []), ...(fresh[key] ?? [])])];
  // A setting the stock snapshot lacks was never changed by an earlier provision, so this run's value of it is stock.
  const settings = Array.isArray(kept.settings)
    ? [...kept.settings, ...missingSettings(kept.settings, fresh.settings)]
    : kept.settings ?? fresh.settings;
  return { ...fresh, ...kept, home, settings,
    disabledByProvision: union('disabledByProvision'), grantedByProvision: union('grantedByProvision') };
}

const settingName = (entry) => (isSetting(entry) ? `${entry.ns} ${entry.key}` : '');
/** The settings in `fresh` that `stock` lacks. */
function missingSettings(stock, fresh = []) {
  const names = new Set(stock.map(settingName));
  return fresh.filter((entry) => !names.has(settingName(entry)));
}

/** What a re-run filled in: fields missing from the stock snapshot, and settings it never recorded. */
const filledFields = (prior, merged) => [...Object.keys(merged).filter((key) => prior[key] == null && merged[key] != null),
  ...(Array.isArray(prior.settings) ? missingSettings(prior.settings, merged.settings).map(settingName) : [])];

/** The Portal as it is now, and the listed apps to disable: a dry run cannot see the device, so it shows them all. */
function readPortal(opts, adb) {
  const read = (args) => adb(['shell', ...args], { read: true });
  const home = parseHome(read(['cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME']));
  const disabledBefore = parsePackages(read(['pm', 'list', 'packages', '-d']));
  const settings = recorded(opts.blockOta).map(([ns, key]) => ({ ns, key, value: read(['settings', 'get', ns, key]).trim() }));
  const listed = [...(opts.disableMetaApps ? META_APPS : []), ...(opts.blockOta ? OTA_APPS : [])].map((a) => a.pkg);
  if (listed.length === 0) return { home, disabledBefore, settings, disable: [] };
  // Only the ones installed and enabled: one already disabled stays exactly as it is, and restore leaves it.
  const enabled = parsePackages(read(['pm', 'list', 'packages', '-e']));
  return { home, disabledBefore, settings, disable: listed.filter((pkg) => opts.dryRun || enabled.includes(pkg)) };
}

/** The snapshot provision records: the kept stock one, or a fresh one only while the Portal is still stock. */
export function keepStock(prior, fresh) {
  if (prior && isBob(prior.home)) throw new Error('that snapshot is not stock: its HOME is Bob');
  if (!prior && isBob(fresh.home)) {
    throw new Error(`this Portal is already provisioned (HOME is ${fresh.home}) and has no stock snapshot here, so one taken ` +
      "now would not be stock. Pass the first provision's snapshot with --snapshot <file>, or run portal:restore first");
  }
  return mergeSnapshot(prior, fresh);
}

function stockSnapshot(opts, fresh) {
  const where = opts.snapshot ?? snapshotPath(opts);
  const prior = readSnapshot(opts, where);
  let snapshot = null;
  try {
    // The serial names the device (its hardware serial), not stock state: always this run's.
    snapshot = { ...keepStock(prior, fresh), serial: fresh.serial };
  } catch (error) {
    throw new Error(`${where}: ${error.message}`);
  }
  if (prior) {
    const filled = filledFields(prior, snapshot);
    console.log(`keeping the stock snapshot from ${prior.takenAt ?? 'an earlier run'} (${where})` +
      `${filled.length > 0 ? `; filling in ${filled.join(', ')}` : ''}`);
  }
  return snapshot;
}

export function provision(opts, adb) {
  if (!opts.dryRun && !adb(['shell', 'pm', 'path', BOX], { read: true }).includes('package:')) {
    throw new Error('Bob is not installed on this Portal: run npm run portal:install first');
  }
  const { home, disabledBefore, settings, disable } = readPortal(opts, adb);
  const fresh = { serial: opts.device, takenAt: new Date().toISOString(), home, disabledBefore, settings, disabledByProvision: disable,
    grantedByProvision: GRANTS };
  const snapshot = stockSnapshot(opts, fresh);
  // Back where it came from: a restore with the same --snapshot then sees the apps this run disabled.
  const file = opts.snapshot ?? snapshotPath(opts);
  // Written before any change, so restore can undo a provision that stopped half way.
  if (opts.dryRun) console.log(`would write ${file}: ${JSON.stringify(snapshot)}`);
  else writeSnapshot(file, snapshot);
  for (const s of provisionSteps(disable, opts.blockOta)) runStep(opts, adb, s);
  if (opts.dryRun) return;
  const also = disable.length > 0 ? `; disabled ${disable.join(', ')}` : '';
  console.log(`Bob is the home screen, restarted through HOME, Meta's screensaver is off and this PC's adb key does not expire${also}.`);
  if (opts.blockOta) console.log('Meta OS updates are blocked, and with them Meta security patches, until portal:restore.');
  console.log('Undo with: npm run portal:restore --workspace @bob/android');
}

function writeSnapshot(file, snapshot) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`snapshot: HOME ${snapshot.home}, ${snapshot.disabledBefore.length} package(s) already disabled -> ${file}`);
}

/** The snapshot for restore; one that cannot be read is a failure, but HOME is still handed back. */
function restoreSnapshot(opts, file, failed) {
  try {
    const snapshot = readSnapshot(opts, file);
    if (!snapshot) console.log(`No ${file}: restoring HOME and the alias only; nothing else to put back.`);
    return snapshot;
  } catch (error) {
    failed.push(`snapshot unreadable (${error.message}); restoring HOME and the alias only`);
    return null;
  }
}

export function restore(opts, adb) {
  const failed = [];
  const file = opts.snapshot ?? snapshotPath(opts);
  const snapshot = restoreSnapshot(opts, file, failed);
  // D24: Bob's accessibility component is removed from the device's current list, never from a guess. A dry run cannot
  // read it, so it says what a real run would do instead of printing a step it cannot know.
  let enabledAccessibility;
  if (opts.dryRun) console.log("dry run: would also remove Bob's accessibility service from secure enabled_accessibility_services, if listed");
  else {
    try {
      enabledAccessibility = adb(['shell', 'settings', 'get', 'secure', 'enabled_accessibility_services'], { read: true }).trim();
    } catch (error) {
      failed.push(`accessibility list unreadable (${error.message}); Bob's service may stay enabled`);
    }
  }
  // Every step is tried even if one fails (a bad snapshot entry, say): HOME still goes back. Bob already uninstalled
  // fails none: his alias went with him, and his grants count as revoked.
  for (const s of restoreSteps(snapshot, enabledAccessibility)) {
    try {
      runStep(opts, adb, s);
    } catch (error) {
      failed.push(error.message);
    }
  }
  if (failed.length > 0) throw new Error(`${failed.length} restore step(s) failed, snapshot kept: ${failed.join('; ')}`);
  if (opts.dryRun) return;
  // Kept as a record, out of the way of the next provision's fresh snapshot (a --snapshot file is left alone).
  if (snapshot && !opts.snapshot) renameSync(file, snapshotPath(opts, 'provision.restored'));
  const restored = snapshot?.disabledByProvision ?? [];
  const also = restored.length > 0 ? `; back to their default state: ${restored.join(', ')}` : '';
  console.log(`${stockHome(snapshot)} is the home screen again${also}.`);
}

/** The file names in a zip's (an APK's) central directory: read from the end of the file, never the whole APK. */
export function zipEntries(file) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, 0xffff + 22));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0) throw new Error(`${file} is not a zip (an APK is one)`);
    const count = tail.readUInt16LE(end + 10);
    const directory = Buffer.alloc(tail.readUInt32LE(end + 12));
    readSync(fd, directory, 0, directory.length, tail.readUInt32LE(end + 16));
    const names = [];
    for (let at = 0; names.length < count; at += 46 + directory.readUInt16LE(at + 28) + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32)) {
      if (directory.readUInt32LE(at) !== 0x02014b50) throw new Error(`${file}: unreadable zip central directory`);
      names.push(directory.toString('utf8', at + 46, at + 46 + directory.readUInt16LE(at + 28)));
    }
    return names;
  } finally {
    closeSync(fd);
  }
}

const HEY_BOB = 'assets/wake/hey_bob.tflite';
const VOSK = 'assets/vosk/';
/** What the Vosk model cannot load without: its acoustic model, its config and a graph file (a folder ends in `/`). */
const VOSK_NEEDS = ['assets/vosk/am/final.mdl', 'assets/vosk/conf/model.conf', 'assets/vosk/graph/'];

/**
 * What an APK's entries `names` lack of the wake word ([] when it has Hey Bob and a whole Vosk model); also logs what it
 * carries. Shared with release.mjs, which never ships without them.
 */
export function missingWakeAssets(apk, names) {
  const wake = names.filter((n) => n.startsWith('assets/wake/')).map((n) => n.slice('assets/wake/'.length)).sort();
  const vosk = names.filter((n) => n.startsWith(VOSK) && !n.endsWith('/')).length;
  console.log(`${apk} carries: wake ${wake.join(', ') || 'none'}; Vosk verifier ${vosk > 0 ? `${vosk} file(s)` : 'none'}`);
  const voskMissing = VOSK_NEEDS.filter((need) => (need.endsWith('/')
    ? !names.some((n) => n.startsWith(need) && !n.endsWith('/'))
    : !names.includes(need)));
  return [!names.includes(HEY_BOB) && `${HEY_BOB} (Bob would wake on "Alexa")`,
    voskMissing.length > 0 && `${voskMissing.join(', ')} (no second-stage wake check)`].filter(Boolean);
}

function assertApk(apk) {
  if (!existsSync(apk)) throw new Error(`no APK at ${apk}: build one with npm run build --workspace @bob/android`);
}

/** check-apk (install:device's first step): a build without the Hey Bob model would wake on "Alexa". */
function checkHeyBob(opts) {
  assertApk(opts.apk);
  if (!zipEntries(opts.apk).includes(HEY_BOB)) throw new Error('This build has no Hey Bob model: rebuild with -PbobWakeModel=<path>');
}

/** Says what the APK carries of the wake word, and refuses one without Hey Bob or a whole Vosk model unless --allow-fallback. */
function checkApk(opts) {
  if (opts.dryRun && opts.release) {
    console.log(`would check that ${opts.apk} carries Hey Bob and the Vosk model, once built`);
    return;
  }
  assertApk(opts.apk);
  const missing = missingWakeAssets(opts.apk, zipEntries(opts.apk));
  if (missing.length === 0) return;
  if (!opts.allowFallback) {
    throw new Error(`refusing an APK without ${missing.join(' or ')}: build it with the models (apps/android/README.md, ` +
      '"Build with the wake models"), or pass --allow-fallback');
  }
  console.log(`--allow-fallback: installing without ${missing.join(' or ')}`);
}

const PREFS = 'shared_prefs/bob-box.xml';
const START_MAIN = ['shell', 'am', 'start', '-n', `${BOX}/.MainActivity`];
/** portal:shots' link-off switch (DebugBus.KEY_LINK_OFF_UNTIL): never backed up or put back, so it cannot outlive its run. */
const withoutLinkOff = (prefs) => prefs.replace(/^[ \t]*<long name="debug_link_off_until" value="-?\d+" \/>\r?\n/gm, '');

/** Bob's settings as `run-as cat` returned them, checked with fixed messages only: they hold his device token. */
function checkBackup(prefs) {
  if (/^\s*<\?xml[\s\S]*<map[\s/>]/.test(prefs)) return;
  if (/not debuggable/i.test(prefs)) {
    throw new Error('Bob on this Portal is not debuggable, so his settings cannot be backed up: not uninstalling him. ' +
      'Install a build signed with the same key, or uninstall him by hand and pair him again');
  }
  throw new Error("Bob's settings came back empty or unreadable (never paired?): not uninstalling him. To reinstall anyway, " +
    `losing any pairing: adb uninstall ${BOX}, then portal:install again`);
}

const LOCAL_PROPERTIES = resolve(HERE, '../local.properties');

/** A Java properties value unescaped: `\uXXXX` (how Gradle writes a non-ASCII path) and `\x` for any other x. */
const unescapeProperty = (value) => value.replace(/\\u([0-9a-fA-F]{4})|\\(.)/g,
  (_, hex, char) => (hex ? String.fromCharCode(Number.parseInt(hex, 16)) : char));

/** `sdk.dir` from a Gradle local.properties, unescaped as Gradle writes it (`C\:\\Users\\Jörg\\...`), or null. */
export function sdkDirFrom(text) {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^sdk\.dir\s*[=:]/.test(l));
  return line ? unescapeProperty(line.replace(/^sdk\.dir\s*[=:]\s*/, '')) || null : null;
}

/**
 * Where the Android SDK may be, in order: ANDROID_HOME, ANDROID_SDK_ROOT, `sdk.dir` from apps/android/local.properties
 * (how the README's macOS setup points Gradle at it, exporting neither), then the platform's default location.
 */
export function sdkCandidates({ env = process.env, localProperties = existsSync(LOCAL_PROPERTIES) ? readFileSync(LOCAL_PROPERTIES, 'utf8') : null,
  platform = process.platform, home = homedir() } = {}) {
  const defaults = { win32: env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : null,
    darwin: join(home, 'Library', 'Android', 'sdk'), linux: join(home, 'Android', 'Sdk') };
  const fallback = platform in defaults ? defaults[platform] : defaults.linux;
  return [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, localProperties ? sdkDirFrom(localProperties) : null, fallback].filter(Boolean);
}

/** One of `files` (paths inside a build-tools version) from the newest build-tools of the first SDK that has it, or null. */
export function findBuildTool(files, candidates = sdkCandidates()) {
  for (const sdk of candidates) {
    const tools = resolve(sdk, 'build-tools');
    if (!existsSync(tools)) continue;
    const versions = readdirSync(tools).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const found = versions.flatMap((v) => files.map((file) => resolve(tools, v, file))).find((f) => existsSync(f));
    if (found) return found;
  }
  return null;
}

/** aapt2 from the newest build-tools of the first SDK in `candidates` that has one, or null (install then stops safely). */
export const findAapt2 = (candidates = sdkCandidates()) => findBuildTool(['aapt2.exe', 'aapt2'], candidates);

/** `aapt2 dump badging` of `apk`, or null when aapt2 is missing or fails. */
export function badging(apk, aapt2 = findAapt2(), spawn = spawnSync) {
  if (!aapt2) return null;
  const run = spawn(aapt2, ['dump', 'badging', apk], { encoding: 'utf8' });
  return run.status === 0 ? run.stdout : null;
}

/** Whether `apk` is debuggable (`aapt2 dump badging` prints application-debuggable); null when aapt2 cannot tell. */
export function apkDebuggable(apk, aapt2 = findAapt2(), spawn = spawnSync) {
  const text = badging(apk, aapt2, spawn);
  return text === null ? null : /^application-debuggable\s*$/m.test(text);
}

/** Bob's settings go back with run-as, which only a debuggable APK allows: checked before anything is uninstalled. */
function assertDebuggable(opts, debuggable) {
  if (opts.dryRun) {
    console.log(`would check that ${opts.apk} is debuggable (aapt2 dump badging) before uninstalling`);
    return;
  }
  const answer = debuggable(opts.apk);
  if (answer === true) return;
  if (answer === null) {
    throw new Error(`cannot tell whether ${opts.apk} is debuggable (no build-tools aapt2 in ANDROID_HOME, ANDROID_SDK_ROOT, ` +
      'sdk.dir in apps/android/local.properties or the default SDK location, or it failed): not uninstalling Bob, whose ' +
      'pairing would be lost. Set ANDROID_HOME to the Android SDK and run again');
  }
  throw new Error(`${opts.apk} is not debuggable, so Bob's settings could not be put back after a reinstall: not uninstalling him. ` +
    'Install a debug build (npm run build --workspace @bob/android)');
}

/**
 * Bob there was signed by another machine's debug key, which only an uninstall gets past, and an uninstall erases his
 * settings. They are backed up first and put back after the install (so the new APK must be debuggable); the uninstall
 * also drops the mic grant (given back) and the HOME alias (provision again). Returns whether Bob was HOME before.
 */
function reinstall(opts, adb, debuggable) {
  assertDebuggable(opts, debuggable);
  const wasHome = listsAlias(adb(HOME_ACTIVITIES, { read: true }));
  const file = backupPath(opts);
  const prefs = withoutLinkOff(adb(['exec-out', 'run-as', BOX, 'cat', PREFS], { read: true, secret: true }));
  if (!opts.dryRun) {
    checkBackup(prefs);
    mkdirSync(BACKUPS, { recursive: true });
    writeFileSync(file, prefs, { mode: 0o600 });
  }
  console.log(`${opts.dryRun ? 'would back up' : 'backed up'} Bob's settings (his pairing) to ${file}`);
  adb(['uninstall', BOX]);
  try {
    adb(['install', opts.apk]);
    adb(['exec-in', 'run-as', BOX, 'sh', '-c', `mkdir -p shared_prefs && cat > ${PREFS}`], { input: prefs });
    adb(['shell', 'run-as', BOX, 'chmod', '660', PREFS]);
  } catch (error) {
    throw new Error(`${error.message}. Bob's settings are kept in ${file}; once he installs, put them back with ` +
      `adb exec-in run-as ${BOX} sh -c 'mkdir -p shared_prefs && cat > ${PREFS}' < ${file}`);
  }
  adb(['shell', 'pm', 'grant', BOX, 'android.permission.RECORD_AUDIO']);
  return wasHome;
}

/** Bob restarted: through HOME when provisioned, so only the HOME Bob runs; a dry run cannot see which, so shows both. */
function launch(opts, adb) {
  const home = listsAlias(adb(HOME_ACTIVITIES, { read: true }));
  if (opts.dryRun) {
    console.log("if that lists Bob's HOME alias (provisioned):");
    for (const args of RESTART_VIA_HOME) adb(args);
    console.log('otherwise:');
    adb(START_MAIN);
    return;
  }
  for (const args of home ? RESTART_VIA_HOME : [START_MAIN]) adb(args);
  console.log(home ? 'Bob is installed and back as the home screen.' : 'Bob is installed and open.');
}

const MISMATCH = /INSTALL_FAILED_UPDATE_INCOMPATIBLE/;

/** `debuggable(apk)` is for tests: true, false, or null when it cannot tell. */
export function install(opts, adb, debuggable = apkDebuggable) {
  checkApk(opts);
  let mismatch = false;
  try {
    adb(['install', '-r', opts.apk]);
  } catch (error) {
    if (!MISMATCH.test(error.message)) throw error;
    console.log("Bob here was signed by another machine's key: reinstalling him and keeping his settings");
    mismatch = true;
  }
  if (opts.dryRun) console.log("if that fails with INSTALL_FAILED_UPDATE_INCOMPATIBLE (signed by another machine's key):");
  const wasHome = mismatch || opts.dryRun ? reinstall(opts, adb, debuggable) : false;
  // A release build's Baseline Profile applies only once compiled (frame measurements need it), before Bob restarts. ART
  // compiles from the profile on the box, which profileinstaller writes from the APK only when asked (or later, once Bob has
  // run): compiled straight after the install, the odex held no method of Bob's or Compose's (2026-12-01).
  if (opts.release) {
    const wrote = adb(INSTALL_PROFILE, { read: true });
    if (!opts.dryRun && !PROFILE_WRITTEN.test(wrote)) console.log(`warning: profileinstaller did not write the Baseline Profile (${firstLine(wrote)}); frames will read as an uncompiled build`);
    adb(COMPILE_PROFILE);
  }
  adb(GRANT_OVERLAY);
  adb(CLEAR_LINK_OFF);
  launch(opts, adb);
  if (wasHome) console.log('The reinstall switched off his HOME alias: run npm run portal:provision --workspace @bob/android again.');
}

// --- install --release ---------------------------------------------------------------------------------------------

const RELEASE_DIR = resolve(HERE, '../app/build/outputs/apk/release');
/** What assembleRelease builds with no release keystore, and that build signed with this machine's debug key. */
export const RELEASE_UNSIGNED = resolve(RELEASE_DIR, 'app-release-unsigned.apk');
export const RELEASE_APK = resolve(RELEASE_DIR, 'app-release-debugkey.apk');
/** The SDK's debug keystore, whose passwords are the SDK's well-known ones (not a secret). */
export const debugKeystore = (home = homedir()) => join(home, '.android', 'debug.keystore');
export const COMPILE_PROFILE = ['shell', 'cmd', 'package', 'compile', '-m', 'speed-profile', '-f', BOX];
/** profileinstaller's own receiver (what Macrobenchmark asks): writes the APK's Baseline Profile where ART compiles from. */
export const INSTALL_PROFILE = ['shell', 'am', 'broadcast', '-a', 'androidx.profileinstaller.action.INSTALL_PROFILE', '-n',
  `${BOX}/androidx.profileinstaller.ProfileInstallReceiver`];
/** Its answer when the profile is in place: 1 written now, 2 already there. */
const PROFILE_WRITTEN = /Broadcast completed: result=[12]\b/;

/** `java` arguments that sign `unsigned` into `signed` with the debug key through the SDK's apksigner.jar. */
export const signArgs = (apksigner, keystore, unsigned = RELEASE_UNSIGNED, signed = RELEASE_APK) => ['-jar', apksigner, 'sign',
  '--ks', keystore, '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--ks-key-alias', 'androiddebugkey', '--out', signed, unsigned];

/**
 * The release variant built unsigned (BOB_ANDROID_KEYSTORE dropped for the build, so a set release key never signs a
 * Portal build) and signed with this machine's debug key, as RELEASE_APK; ANDROID_HOME from apksigner's SDK when unset,
 * as release.mjs builds. A dry run prints both and runs neither. Everything in the second argument is for tests.
 */
export function buildRelease(opts, { env = process.env, build = gradlew, spawn = spawnSync, apksigner = findBuildTool(['lib/apksigner.jar']),
  keystore = debugKeystore(), unsigned = RELEASE_UNSIGNED, signed = RELEASE_APK } = {}) {
  const args = signArgs(apksigner ?? '<build-tools>/lib/apksigner.jar', keystore, unsigned, signed);
  console.log('$ gradlew assembleRelease   (unsigned: no BOB_ANDROID_KEYSTORE)');
  console.log(`$ java ${shown(args)}`);
  if (opts.dryRun) return signed;
  if (!apksigner) throw new Error('no build-tools apksigner in the Android SDK (ANDROID_HOME, ANDROID_SDK_ROOT, sdk.dir or the default location)');
  if (!existsSync(keystore)) throw new Error(`no debug keystore at ${keystore}: build any debug APK once (npm run build --workspace @bob/android)`);
  const unsignedEnv = { ...env };
  delete unsignedEnv.BOB_ANDROID_KEYSTORE;
  if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) unsignedEnv.ANDROID_HOME = resolve(dirname(apksigner), '../../..');
  const status = build(['assembleRelease'], { env: unsignedEnv });
  if (status !== 0) throw new Error(`the release build failed (exit ${status})`);
  if (!existsSync(unsigned)) throw new Error(`no APK at ${unsigned} after the build`);
  const sign = spawn(java(env), args, { encoding: 'utf8' });
  if (sign.status !== 0) throw new Error(`apksigner sign failed (exit ${sign.status ?? sign.error?.code}): ${firstLine(sign.stderr || sign.stdout)}`);
  console.log(`signed with this machine's debug key: ${signed}`);
  return signed;
}

// --- reboot --------------------------------------------------------------------------------------------------------

/** The focused window in `dumpsys window` output (`Window{... fun.openbob.box/fun.openbob.box.HomeAlias}`, `null`), or null. */
export const focusOf = (text) => /mCurrentFocus=(.*)/.exec(text ?? '')?.[1]?.trim() || null;
/** The music stream's index from `media volume --get` ("volume is 5 in range [0..15]"), or null. */
export function streamVolume(text) {
  const m = /volume is (\d+)/.exec(text ?? '');
  return m ? Number(m[1]) : null;
}
/** wlan0's IPv4 address in `ip -f inet addr show wlan0` output, or null. */
export const wifiIp = (text) => /\binet (\d+\.\d+\.\d+\.\d+)\//.exec(text ?? '')?.[1] ?? null;
/** Bob's window in front: his HOME alias, or any activity of his. */
export const bobInFront = (focus) => /\bfun\.openbob\.box\//.test(focus ?? '');
/** Bob's lines in `logcat -v epoch -s BobBox:*` output: { at (epoch s), text }. */
export const epochLines = (text) => [...(text ?? '').matchAll(/^\s*(\d+\.\d+)\s+\d+\s+\d+\s+\w\s+BobBox\s*:\s?(.*?)\r?$/gm)]
  .map((m) => ({ at: Number(m[1]), text: m[2] }));
export const AUTOSTART_BOOT = 'autostart why=android.intent.action.BOOT_COMPLETED home=true';
const AFTER_LINE = /autostart|state |night|paired/;
const READY_LINE = /\bstate Connecting -> Ready\b/;

const REBOOT_LIMIT_MS = 240_000;
const POLL_MS = 1000;
const AFTER_SHOTS = 3;
const AFTER_GAP_MS = 3000;
const AFTER_WAIT_MS = 60_000;
const LOG_POLL_MS = 2000;
/** An adb call while the Portal boots can hang: each gives up after this. */
const CALL_MS = 15_000;
const WIFI_PORT = 5555;
const CONNECT_TRIES = 5;

export const FOCUS = ['shell', 'dumpsys', 'window', '|', 'grep', '-m1', 'mCurrentFocus', '||', 'true'];
const HOME_RESOLVE = ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'];
const BOB_LOG = ['logcat', '-d', '-v', 'epoch', '-s', 'BobBox:*'];

const two = (n) => String(n).padStart(2, '0');
export const stampOf = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
export const rebootDir = (at) => resolve(ROOT, `data/portal/qa/reboot-${stampOf(at)}`);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/** A read-only query (a dry run runs it too); `fallback` when it fails. */
function query(ctx, args, fallback = '', options = {}) {
  try {
    return ctx.adb(args, { read: true, probe: true, timeoutMs: CALL_MS, ...options });
  } catch {
    return fallback;
  }
}

/** What a reboot may change: the focused window, the music volume and the screen's brightness. */
function boxState(ctx) {
  return { focus: focusOf(query(ctx, FOCUS)), volume: streamVolume(query(ctx, ['shell', 'media', 'volume', '--stream', '3', '--get'])),
    brightness: query(ctx, ['shell', 'settings', 'get', 'system', 'screen_brightness']).trim() || null };
}

/** Before the reboot: boxState, HOME, Bob's version and last update, the Wi-Fi IP and the device's clock (epoch s). */
export function readBefore(ctx) {
  const pkg = query(ctx, ['shell', 'dumpsys', 'package', BOX]);
  return { ...boxState(ctx), home: parseHome(query(ctx, HOME_RESOLVE)), version: /versionName=(\S+)/.exec(pkg)?.[1] ?? null,
    updated: /lastUpdateTime=(.+?)\s*$/m.exec(pkg)?.[1] ?? null, ip: wifiIp(query(ctx, ['shell', 'ip', '-f', 'inet', 'addr', 'show', 'wlan0'])),
    clock: Number.parseFloat(query(ctx, ['shell', 'date', '+%s.%N'])) || null };
}

const beforeMd = (b) => ['# Before the reboot', '', `- Focus: ${b.focus ?? '?'}`, `- HOME: ${b.home ?? '?'}`,
  `- Bob: ${b.version ?? '?'} (last updated ${b.updated ?? '?'})`, `- Music volume: ${b.volume ?? '?'}`, `- Brightness: ${b.brightness ?? '?'}`,
  `- Wi-Fi IP: ${b.ip ?? 'none'}`, ''].join('\n');

/** A screenshot into ctx.out as `<name>.png`; its file name, or null when the Portal gave none (still booting). */
function shoot(ctx, name) {
  const png = query(ctx, ['exec-out', 'screencap', '-p'], null, { binary: true });
  if (!Buffer.isBuffer(png) || !png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return null;
  writeFileSync(join(ctx.out, `${name}.png`), png);
  return `${name}.png`;
}

/** One look `s` seconds after the reboot: the adb state, then (when the Portal answers) boot_completed, focus and a shot. */
function poll(ctx, s) {
  const state = String(query(ctx, ['get-state'], 'none')).trim() || 'none';
  if (state !== 'device') return { s, state, booted: '', focus: null, shot: null };
  const booted = query(ctx, ['shell', 'getprop', 'sys.boot_completed']).trim();
  const focus = focusOf(query(ctx, FOCUS));
  return { s, state, booted, focus, shot: shoot(ctx, `t_${s.toFixed(1).padStart(5, '0')}`) };
}

/**
 * Polls about once a second until Bob is in front or the limit. Bob's window counts only once the Portal has gone down
 * (adb lost it, or boot_completed is not 1): the first polls can still see the Bob of before the reboot.
 */
async function watchBoot(ctx, t0) {
  const rows = [];
  let wentDown = false;
  for (let elapsed = 0; elapsed < REBOOT_LIMIT_MS; elapsed = ctx.now().getTime() - t0) {
    const row = poll(ctx, Math.round(elapsed / 100) / 10);
    rows.push(row);
    if (row.state !== 'device' || row.booted !== '1') wentDown = true;
    if (wentDown && bobInFront(row.focus)) return { rows, inFront: row.s };
    await ctx.sleep(Math.max(0, POLL_MS - (ctx.now().getTime() - t0 - elapsed)));
  }
  return { rows, inFront: null };
}

/** Bob's lines since the reboot (device clock `since`), waiting up to `waitMs` for his boot autostart and his Ready. */
async function bobAfter(ctx, since, waitMs = AFTER_WAIT_MS) {
  for (let waited = 0; ; waited += LOG_POLL_MS) {
    const lines = epochLines(query(ctx, BOB_LOG)).filter((line) => since === null || line.at >= since);
    const autostart = lines.some((line) => line.text.includes(AUTOSTART_BOOT));
    const ready = lines.find((line) => READY_LINE.test(line.text)) ?? null;
    if ((autostart && ready) || waited >= waitMs) return { lines, autostart, ready };
    await ctx.sleep(LOG_POLL_MS);
  }
}

/** "Bob in front at N s; Ready at M s", Ready from his `state Connecting -> Ready` line against the device's clock. */
export function rebootVerdict(inFront, ready, since) {
  if (inFront === null) return `Bob not in front within ${REBOOT_LIMIT_MS / 1000} s`;
  const readyAt = ready && since !== null ? `Ready at ${(Math.round((ready.at - since) * 10) / 10).toFixed(1)} s` : 'Ready not seen';
  return `Bob in front at ${inFront.toFixed(1)} s; ${readyAt}`;
}

export const timelineMd = (rows, verdict) => ['# Reboot timeline', '', '| s | state | boot_completed | focus | shot |', '| --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.s.toFixed(1)} | ${r.state} | ${r.booted} | ${r.focus ?? ''} | ${r.shot ? `[${r.shot}](${r.shot})` : ''} |`),
  '', verdict, ''].join('\n');

/** Wi-Fi adb back on (`tcpip`, then `connect`, a few tries while adbd restarts): what happened, the address never printed. */
async function wifiBack(ctx, ip) {
  if (!ip) return 'no Wi-Fi IP before the reboot: Wi-Fi adb left off';
  ctx.adb(['tcpip', String(WIFI_PORT)], { timeoutMs: CALL_MS });
  for (let tries = 1; ; tries++) {
    await ctx.sleep(LOG_POLL_MS);
    let said;
    try {
      said = firstLine(ctx.host(['connect', `${ip}:${WIFI_PORT}`], { read: true, timeoutMs: CALL_MS }));
    } catch (error) {
      said = error.message;
    }
    if (/\bconnected to\b/.test(said) && !/fail|unable|cannot/i.test(said)) return `Wi-Fi adb back on (try ${tries})`;
    if (tries >= CONNECT_TRIES) return `Wi-Fi adb did not reconnect: ${said.replaceAll(ip, '<wifi-ip>')}`;
  }
}

/** after.md: what changed, the boot autostart, Wi-Fi adb, the verdict and Bob's autostart, state, night and paired lines. */
const afterMd = ({ before, after, bob, wifi, verdict }) => ['# After the reboot', '', `- Focus: ${after.focus ?? '?'}`,
  `- Music volume: ${after.volume ?? '?'} (before ${before.volume ?? '?'})`, `- Brightness: ${after.brightness ?? '?'} (before ${before.brightness ?? '?'})`,
  `- Boot autostart (\`${AUTOSTART_BOOT}\`): ${bob.autostart ? 'yes' : 'no'}`, `- ${wifi}`, `- ${verdict}`, '', "## Bob's lines", '', '```',
  ...bob.lines.filter((line) => AFTER_LINE.test(line.text)).map((line) => `${line.at.toFixed(3)} ${line.text}`), '```', ''].join('\n');

const REBOOT_PLAN = `would: adb reboot; poll state, sys.boot_completed, focus and a screenshot about once a second for up to ${REBOOT_LIMIT_MS / 1000} s ` +
  `until Bob is in front; ${AFTER_SHOTS} more shots ${AFTER_GAP_MS / 1000} s apart; read focus, volume, brightness and Bob's log (up to ` +
  `${AFTER_WAIT_MS / 1000} s for his boot autostart and Ready); adb tcpip ${WIFI_PORT}, adb connect <wifi-ip>:${WIFI_PORT}; write data/portal/qa/reboot-<stamp>/`;

/**
 * Reboots the Portal on its USB serial and records it (the header says what). `ctx`: `adb` (on the serial), `host` (adb
 * with no serial, for connect), `sleep`, `now`, `log`, `out` (else data/portal/qa/reboot-<stamp>). Returns { inFront, verdict }.
 */
export async function reboot(opts, ctx) {
  if (!opts.serial || opts.serial.includes(':')) {
    throw new Error("reboot needs the Portal's USB serial (--serial <usb-serial>; adb devices lists it): a reboot turns Wi-Fi adb off, " +
      'so a Wi-Fi serial (host:port) would lose the Portal');
  }
  const before = readBefore(ctx);
  ctx.log(beforeLine(before));
  if (opts.dryRun) {
    ctx.log(REBOOT_PLAN);
    return { inFront: null, verdict: null };
  }
  const out = ctx.out ?? rebootDir(ctx.now());
  mkdirSync(out, { recursive: true });
  const at = { ...ctx, out };
  writeFileSync(join(out, 'before.md'), beforeMd(before));
  const t0 = ctx.now().getTime();
  ctx.adb(['reboot'], { timeoutMs: CALL_MS });
  ctx.log('reboot sent; watching until Bob is in front');
  const { rows, inFront } = await watchBoot(at, t0);
  const { after, bob } = await afterBoot(at, inFront, before.clock);
  const verdict = rebootVerdict(inFront, bob.ready, before.clock);
  writeFileSync(join(out, 'timeline.md'), timelineMd(rows, verdict));
  const wifi = await wifiBack(at, before.ip);
  const report = { before, after, bob, wifi, verdict };
  writeFileSync(join(out, 'after.md'), afterMd(report));
  ctx.log(summaryLine(report));
  ctx.log(join(out, 'timeline.md'));
  return { inFront, verdict };
}

const beforeLine = (b) => `before: focus ${b.focus ?? '?'}; HOME ${b.home ?? '?'}; Bob ${b.version ?? '?'} (updated ${b.updated ?? '?'}); ` +
  `volume ${b.volume ?? '?'}; brightness ${b.brightness ?? '?'}; Wi-Fi IP ${b.ip ? 'found' : 'none'}`;
const summaryLine = ({ before, after, bob, wifi, verdict }) => `${verdict}; boot autostart ${bob.autostart ? 'seen' : 'NOT seen'}; ` +
  `volume ${before.volume ?? '?'} -> ${after.volume ?? '?'}; brightness ${before.brightness ?? '?'} -> ${after.brightness ?? '?'}; ${wifi}`;

/** Once Bob is in front: AFTER_SHOTS more shots, the box's state and Bob's lines (without waiting when he never came). */
async function afterBoot(ctx, inFront, since) {
  if (inFront === null) return { after: boxState(ctx), bob: await bobAfter(ctx, since, 0) };
  for (let k = 1; k <= AFTER_SHOTS; k++) {
    await ctx.sleep(AFTER_GAP_MS);
    shoot(ctx, `after_${k}`);
  }
  return { after: boxState(ctx), bob: await bobAfter(ctx, since) };
}

const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/**
 * `lock status|release|hold`: --serial names the lock's file when one is there (a USB serial is the hardware one), else the
 * Portal is asked for its hardware serial (a read-only query).
 */
function lockCommand(opts) {
  const io = lockIo();
  const key = opts.serial && (existsSync(join(io.dir, `${fileSafe(opts.serial)}.json`)) ? fileSafe(opts.serial)
    : deviceKey(opts, adbRunner({ ...opts, quiet: true })));
  if (opts.lock === 'status') for (const line of lockStatus(io, key)) console.log(line);
  else if (opts.lock === 'release') console.log(lockRelease(io, key, opts.holder));
  else {
    // A hold needs this Portal's key even without --serial: the one adb sees, by its hardware serial.
    const serial = findSerial(opts);
    const holdKey = key ?? deviceKey({ ...opts, serial }, adbRunner({ ...opts, serial, quiet: true }));
    console.log(lockHold({ key: holdKey, holder: opts.holder, minutes: opts.minutes, force: opts.forceLock }, io, {
      onExit: (release) => {
        releaseOnExit(release);
        // Only the hold ends on SIGTERM. A hard-killed hold skips this; its expires_at then makes its lock stale.
        process.on('SIGTERM', () => process.exit(143));
      },
      wait: (done, ms) => setTimeout(done, ms),
      every: (check, ms) => setInterval(check, ms),
      end: () => process.exit(0),
    }));
  }
}

/** Takes the Portal for a real run of an action that changes it (`keyOf`: its hardware serial, asked only then). */
const lockFor = (opts, keyOf) => takesLock(opts) && holdPortalLock({ key: keyOf(), holder: opts.holder, command: `portal.mjs ${opts.action}`, force: opts.forceLock });

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.action === 'check-apk') return checkHeyBob(opts);
  if (opts.action === 'lock') return lockCommand(opts);
  opts.serial = findSerial(opts);
  if (opts.dryRun) console.log('dry run: printing the adb commands, running only read-only queries (which Portal, its hardware serial)');
  if (opts.action === 'reboot') {
    const quiet = { ...opts, quiet: true };
    lockFor(opts, () => deviceKey(opts, adbRunner(quiet)));
    const ctx = { adb: adbRunner(quiet), host: adbRunner({ ...quiet, serial: undefined }), sleep, now: () => new Date(), log: (line) => console.log(line) };
    const { inFront } = await reboot(opts, ctx);
    if (opts.dryRun) console.log('dry run done: nothing on the Portal changed');
    else if (inFront === null) process.exitCode = 1;
    return;
  }
  const adb = adbRunner(opts);
  opts.device = deviceKey(opts, adb);
  lockFor(opts, () => opts.device);
  if (opts.action === 'install' && opts.release) opts.apk = buildRelease(opts);
  ({ install, provision, restore })[opts.action](opts, adb);
  if (opts.dryRun) console.log('dry run done: nothing on the Portal changed');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`portal: ${error.message}`);
    process.exitCode = error.exitCode ?? 1;
  });
}
