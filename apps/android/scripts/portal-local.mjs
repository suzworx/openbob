// A second, separate Bob on a Portal Go (or the emulator) against this checkout's server on the PC, to prove server work
// on the real device without touching the household's Bob (decision D35, docs/plans/decisions.md).
//
//   npm run portal:local --workspace @bob/android -- up   [--no-build] [--serial <id>] [--any]
//   npm run portal:local --workspace @bob/android -- pair [--serial <id>] [--any]
//   npm run portal:local --workspace @bob/android -- down [--serial <id>] [--any]
//   up and down also: [--holder <name>] [--force-lock] (they take the Portal's lock: portal.mjs)
//   any of them: [--server-port <n>] (default 7444): the PC's server is on :<n>, and the reverse is tcp:7444 -> tcp:<n>, so
//   Bob (local) keeps ws://127.0.0.1:7444 while another session holds the PC's :7444 (up never starts dev:offline then).
//
// up: the local API on :7444 (npm run dev:offline started in the background when nothing answers, its output in
// data/portal/local-api.log), `adb reverse tcp:7444 tcp:<n>` (pair sets it too), the local build (`assembleDebug -PbobLocal=true` into
// app/build-local, unless --no-build) checked to be fun.openbob.box.local and installed, his mic granted, and Bob (local)
// started in front. pair: reads the code Bob (local) shows through his debug driver (never printed or written), signs
// the dev account (dev@bob.local) in on the LOCAL Supabase only, and approves the code through the local server's own
// pairing API (POST /api/pair/lookup, /api/pair/approve), then waits for his welcome: a device_state with Bob OS's keys
// in his log says the server took os_settings. down: Bob (local) stopped (still installed), HOME (the household's Bob
// when provisioned) in front, and the adb reverse removed.
// The music stream's volume: Bob (local) moves it and the household Bob copies it when he is back in front (C-19-f2),
// so up saves it ({ volume, savedAt } in data/portal/<serial>-local-volume.json beside the shared locks in the main
// checkout, kept by a second up) and down sets it back before HOME. A record over 2 h old (LOCK_STALE_MS) or without
// savedAt counts as absent: up replaces it, down ignores it.
//
// It never touches fun.openbob.box: not his data, pairing, settings, HOME alias or grants. The local build has none of his
// device roles (no HOME, boot or crash relaunch, control service or screensaver guard: app/build.gradle.kts). Drive it
// with npm run portal:shots --workspace @bob/android -- run <scenario> --package fun.openbob.box.local [--live].
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findAdb } from './converse.mjs';
import { gradlew } from './gradlew.mjs';
import { broadcastResult, bobLog, deviceOf, parseProps } from './os-shots.mjs';
import { adbRunner, badging, component, debugDrive, firstLine, holdPortalLock, LOCK_STALE_MS, lockKey, locksDir, streamVolume } from './portal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
export const LOCAL = 'fun.openbob.box.local';
export const LOCAL_APK = resolve(HERE, '../app/build-local/outputs/apk/debug/app-debug.apk');
export const PORT = 7444;
export const apiOf = (port = PORT) => `http://127.0.0.1:${port}`;
export const API = apiOf();
const API_LOG = resolve(ROOT, 'data/portal/local-api.log');
const DEV_EMAIL = 'dev@bob.local';
const DEVICE_NAME = 'Bob (local)';
const NPM_CLI = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
/** dev:offline's first start (Docker checks, migrations, the dev servers) takes this long at most. */
const API_WAIT_MS = 180_000;
/** A fresh Bob asks the server for a code, and a paired one for its welcome, within this. */
const BOB_WAIT_MS = 30_000;
const POLL_MS = 1000;
/** What his code looks like (XXXX-XXXX): anything else is never sent anywhere. */
const CODE = /^[A-Z0-9]{2,8}(?:-[A-Z0-9]{2,8})?$/;
/** His device_state once the server took os_settings: Bob OS's keys are in it (BoxController.report). */
export const OS_ACK = /device_state .*\bguest=(?:true|false)\b.*$/m;

const USAGE = 'usage: portal-local.mjs up [--no-build] | pair | down; any of them: [--serial <id>] [--any] [--server-port <n>]; up and down also [--holder <name>] [--force-lock]';
/** A TCP port, from --server-port. */
function portOf(text) {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--server-port must be a port from 1 to 65535: ${USAGE}`);
  return port;
}
/** up and down change the Portal, so take its lock (portal.mjs, "one driver at a time"). */
const LOCKED = ['up', 'down'];

/** Applies the flag at rest[i] to opts; returns the index of the last argument it used, or -1 when it is not a flag of this command. */
function takeFlag(opts, rest, i) {
  const { command } = opts;
  const hasValue = rest[i + 1] !== undefined;
  if (rest[i] === '--any') opts.any = true;
  else if (rest[i] === '--no-build' && command === 'up') opts.build = false;
  else if (rest[i] === '--serial' && hasValue) opts.serial = rest[++i];
  else if (rest[i] === '--server-port' && hasValue) opts.serverPort = portOf(rest[++i]);
  else if (rest[i] === '--holder' && hasValue && LOCKED.includes(command)) opts.holder = rest[++i];
  else if (rest[i] === '--force-lock' && LOCKED.includes(command)) opts.forceLock = true;
  else return -1;
  return i;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!['up', 'pair', 'down'].includes(command)) throw new Error(USAGE);
  const opts = { command, build: true, serial: undefined, any: false, holder: undefined, forceLock: false, serverPort: PORT };
  for (let i = 0; i < rest.length; i++) {
    const last = takeFlag(opts, rest, i);
    if (last < 0) throw new Error(`unknown argument ${rest[i]} for ${command}: ${USAGE}`);
    i = last;
  }
  return opts;
}

/** The package `aapt2 dump badging` names, or null. */
export const packageOf = (badgingText) => /^package: name='([^']+)'/m.exec(badgingText ?? '')?.[1] ?? null;

const startLocal = [['shell', 'am', 'force-stop', LOCAL], ['shell', 'am', 'start', '-n', component(LOCAL, 'MainActivity')]];
/** Bob (local) always dials the Portal's :7444; adb carries it to the PC's server on `port`. */
export const reverseArgs = (port = PORT) => ['reverse', `tcp:${PORT}`, `tcp:${port}`];
const REVERSE_REMOVE = ['reverse', '--remove', `tcp:${PORT}`];
const MUSIC_VOLUME = ['shell', 'media', 'volume', '--stream', '3'];

/** The saved volume when it is fresh; null (with one line when it is stale) otherwise. */
function savedVolume(ctx) {
  const record = ctx.savedVolume.read();
  if (!record) return null;
  const age = ctx.now() - record.savedAt;
  if (Number.isInteger(record.volume) && age >= 0 && age <= LOCK_STALE_MS) return record.volume;
  ctx.log(`music volume: ignoring a stale saved volume (older than ${LOCK_STALE_MS / 3_600_000} h, or undated)`);
  return null;
}

/** Saves the music stream's volume for down, unless an earlier up already did (Bob (local) may have moved it since). */
function saveVolume(ctx) {
  const saved = savedVolume(ctx);
  if (saved !== null) {
    ctx.log(`music volume: keeping the saved ${saved} for down`);
    return;
  }
  const volume = streamVolume(ctx.adb([...MUSIC_VOLUME, '--get']));
  if (volume === null) {
    ctx.log(`music volume: unreadable (adb ${MUSIC_VOLUME.join(' ')} --get), so down will leave it alone`);
    return;
  }
  ctx.savedVolume.write({ volume, savedAt: ctx.now() });
  ctx.log(`music volume: saved ${volume} (adb ${MUSIC_VOLUME.join(' ')} --get); down sets it back`);
}

/** Gives the household the music volume up saved, before he is back in front; leaves it alone when none was saved. */
function restoreVolume(ctx) {
  const saved = savedVolume(ctx);
  if (saved === null) {
    ctx.log('music volume: no saved music volume from up, so it is left alone');
    return;
  }
  try {
    ctx.adb([...MUSIC_VOLUME, '--set', String(saved)]);
  } catch (error) {
    ctx.log(`music volume: could not set the music volume back to ${saved}: ${error.message}`);
    return;
  }
  ctx.savedVolume.clear();
  ctx.log(`music volume: set back to ${saved} (adb ${MUSIC_VOLUME.join(' ')} --set ${saved})`);
}

/** Until `check()` is truthy, every POLL_MS for at most `ms`; its last answer. */
async function waitFor(ctx, ms, check) {
  for (let waited = 0; ; waited += POLL_MS) {
    const answer = await check();
    if (answer || waited >= ms) return answer;
    await ctx.sleep(POLL_MS);
  }
}

export async function up(opts, ctx) {
  const port = opts.serverPort ?? PORT;
  const api = apiOf(port);
  if (!(await ctx.apiUp(api))) {
    if (port !== PORT) throw new Error(`no local API on ${api}: start your server on :${port} first (up only starts dev:offline on :${PORT})`);
    ctx.log(`no local API on ${api}: starting npm run dev:offline in the background (its output: data/portal/local-api.log)`);
    ctx.startApi();
    if (!(await waitFor(ctx, API_WAIT_MS, () => ctx.apiUp(api)))) {
      throw new Error(`the local API did not answer within ${API_WAIT_MS / 1000} s: see data/portal/local-api.log, or run npm run dev:offline yourself`);
    }
  }
  ctx.log(`local API: ${api} answers`);
  saveVolume(ctx);
  ctx.adb(reverseArgs(port));
  if (opts.build && ctx.build() !== 0) throw new Error('the local build failed (assembleDebug -PbobLocal=true): see its output above');
  if (!ctx.exists(LOCAL_APK)) throw new Error(`no local build at ${LOCAL_APK}: run up without --no-build`);
  const pkg = packageOf(ctx.badging(LOCAL_APK));
  if (pkg !== LOCAL) throw new Error(`refusing ${LOCAL_APK}: it is ${pkg ?? 'an APK aapt2 cannot read'}, not ${LOCAL}`);
  ctx.adb(['install', '-r', LOCAL_APK]);
  ctx.adb(['shell', 'pm', 'grant', LOCAL, 'android.permission.RECORD_AUDIO']);
  // A link-off switch a portal:shots run left, cleared, so his next start connects.
  ctx.adb(['shell', ...debugDrive(LOCAL), '--ez', 'link_off', 'false']);
  for (const args of startLocal) ctx.adb(args);
  ctx.log(`${DEVICE_NAME} is installed and in front, on the PC's server through adb reverse (the household's Bob is untouched).`);
  ctx.log('Next: npm run portal:local --workspace @bob/android -- pair   (pairs him with dev@bob.local; once is enough)');
  ctx.log('Done: npm run portal:local --workspace @bob/android -- down');
}

/** The code Bob (local) shows, from his debug driver; null when he shows none. */
function readCode(ctx) {
  const result = broadcastResult(ctx.adb(['shell', ...debugDrive(LOCAL), '--ez', 'pair_code', 'true']));
  if (!result || result.code === 0) throw new Error(`${DEVICE_NAME} did not answer: is he installed (npm run portal:local -- up)?`);
  return result.code === 1 && CODE.test(result.data ?? '') ? result.data : null;
}

async function postJson(ctx, api, path, token, body) {
  const response = await ctx.fetch(`${api}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`POST ${path} answered ${response.status}`);
  return response.json();
}

/** His welcome with os_settings, from his log: the device_state line (it holds no code, token or text), or null. */
const acknowledged = (ctx) => OS_ACK.exec(bobLog({ ...ctx, box: LOCAL }))?.[0] ?? null;

export async function pair(opts, ctx) {
  const port = opts.serverPort ?? PORT;
  const api = apiOf(port);
  if (!(await ctx.apiUp(api))) throw new Error(`no local API on ${api}: npm run portal:local -- up first`);
  ctx.adb(reverseArgs(port));
  const code = await waitFor(ctx, BOB_WAIT_MS, () => readCode(ctx));
  if (!code) {
    const line = acknowledged(ctx);
    if (line) {
      ctx.log(`${DEVICE_NAME} shows no code: he is paired already. os_settings acknowledged: ${line}`);
      return;
    }
    throw new Error(`${DEVICE_NAME} shows no pairing code (is he in front, and reaching the PC's server?)`);
  }
  const token = await ctx.signIn();
  const { pairing_id: pairingId } = await postJson(ctx, api, '/api/pair/lookup', token, { user_code: code });
  const { name } = await postJson(ctx, api, '/api/pair/approve', token, { pairing_id: pairingId, name: DEVICE_NAME });
  ctx.log(`paired with ${DEV_EMAIL} as "${name}" through the local server`);
  const line = await waitFor(ctx, BOB_WAIT_MS, () => acknowledged(ctx));
  if (!line) throw new Error(`no device_state with Bob OS's keys in ${DEVICE_NAME}'s log within ${BOB_WAIT_MS / 1000} s: did the server take os_settings?`);
  ctx.log(`os_settings acknowledged: ${line}`);
}

export async function down(opts, ctx) {
  ctx.adb(['shell', 'am', 'force-stop', LOCAL]);
  restoreVolume(ctx);
  ctx.adb(['shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME']);
  try {
    ctx.adb(REVERSE_REMOVE);
  } catch (error) {
    if (!/not found/i.test(error.message)) throw error;
  }
  ctx.log(`${DEVICE_NAME} is stopped (still installed), HOME is in front and the adb reverse is gone.`);
}

// --- the real machine ----------------------------------------------------------------------------------------------

/** The record up saved, one file per Portal beside the shared locks in the main checkout, so every worktree agrees. */
function volumeStore(key) {
  const file = resolve(dirname(locksDir()), `${key}-local-volume.json`);
  return {
    read: () => {
      try {
        return JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    },
    write: (record) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(record)}\n`);
    },
    clear: () => rmSync(file, { force: true }),
  };
}

async function apiUp(api = API) {
  try {
    return (await fetch(`${api}/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/** npm run dev:offline, detached: it outlives this script, as the lead's own terminal would keep it. */
function startApi() {
  mkdirSync(dirname(API_LOG), { recursive: true });
  const out = openSync(API_LOG, 'a');
  spawn(process.execPath, [NPM_CLI, 'run', 'dev:offline'], { cwd: ROOT, detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
}

/**
 * The dev account's access token from the LOCAL Supabase (a fresh admin code, verified), held in memory only: the
 * pattern of scripts/demo-check.mjs. Refuses a Supabase that is not on loopback.
 */
async function signIn() {
  const { parseSupabaseEnv, isLoopbackUrl, readSignInCode } = await import(pathToFileURL(join(ROOT, 'scripts', 'dev-offline.mjs')).href);
  const status = spawnSync('npx supabase status -o env', { cwd: ROOT, encoding: 'utf8', shell: true, timeout: 60_000 });
  if (status.status !== 0) throw new Error(`npx supabase status failed: ${firstLine(status.stderr)}`);
  const env = parseSupabaseEnv(status.stdout);
  if (!isLoopbackUrl(env.API_URL)) throw new Error('refusing: the Supabase API is not on loopback');
  const admin = { Authorization: `Bearer ${env.SERVICE_ROLE_KEY}`, apikey: env.SERVICE_ROLE_KEY, 'Content-Type': 'application/json' };
  const link = await fetch(`${env.API_URL}/auth/v1/admin/generate_link`, { method: 'POST', headers: admin, body: JSON.stringify({ type: 'magiclink', email: DEV_EMAIL }) });
  if (!link.ok) throw new Error(`generate_link answered ${link.status} (is the dev user there? npm run dev:offline creates it)`);
  const code = readSignInCode(await link.json());
  if (!code) throw new Error('generate_link returned no code');
  const verify = await fetch(`${env.API_URL}/auth/v1/verify`, { method: 'POST',
    headers: { apikey: env.PUBLISHABLE_KEY ?? env.ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'email', email: DEV_EMAIL, token: code }) });
  if (!verify.ok) throw new Error(`verify answered ${verify.status}`);
  const body = await verify.json();
  if (typeof body.access_token !== 'string') throw new Error('verify returned no access token');
  return body.access_token;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const runAdb = adbRunner({ adb: findAdb(), serial: opts.serial, quiet: true });
  const adb = (args, options) => runAdb(args, { read: true, ...options });
  const props = parseProps(adb(['shell', 'getprop']));
  const device = deviceOf(props, opts.any);
  if (LOCKED.includes(opts.command)) {
    holdPortalLock({ key: lockKey(props['ro.serialno'], opts.serial), holder: opts.holder, command: `portal-local.mjs ${opts.command}`, force: opts.forceLock });
  }
  const ctx = { adb, device, log: (line) => console.log(line), sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }),
    apiUp, startApi, signIn, fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }), exists: existsSync, badging,
    build: () => gradlew(['assembleDebug', '-PbobLocal=true']), now: Date.now, savedVolume: volumeStore(lockKey(props['ro.serialno'], opts.serial)) };
  ctx.log(`${device.model} (${device.kind}), Android ${device.release}`);
  await { up, pair, down }[opts.command](opts, ctx);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`portal-local: ${error.message}`);
    process.exit(error.exitCode ?? 1);
  });
}
