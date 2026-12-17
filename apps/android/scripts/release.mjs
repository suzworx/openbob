// Release Bob's Android app over the air to a channel (apps/android/README.md, "Releases").
//
//   npm run release:android --workspace @bob/android -- --channel <dev|beta|stable> --version-name <x.y.z>
//     [--version-code <n>] [--abi <abi>] [--debug-key] [--notes <text>] [--target local|prod|github] [--yes-prod]
//     [--tag <tag>] [--repo <owner/repo>] [--proof] [--dry-run]
//     [--ref <last-good-sha> | --roll-forward <last-good-sha>]
//
// Builds the APK (assembleRelease, signed with the keystore the BOB_ANDROID_KEY* variables name; or with --debug-key
// assembleDebug, signed with this machine's debug key), refuses one without the Hey Bob and Vosk assets or not at the
// version asked for, verifies it with the SDK's apksigner and prints the signer certificate's SHA-256 (a box installs only
// an update signed like itself). Then it publishes it:
//
// - --ref / --roll-forward build the last good commit instead of the working tree (D18 roll-forward: a bad build is
//   replaced by the last good code re-released with a higher version code, because Android 10 refuses a downgrade).
//   The build runs in a temporary git worktree of that ref; the git-ignored wake models are copied into it from this
//   checkout (or the main worktree, which has data/), so a ref from before the build's -PbobRepo property builds the
//   same way. --version-code is required and must be greater than the channel's current (bad) code: the same
//   no-downgrade rules. A roll-forward is an operator/CI action with the write token; the server only marks the build
//   bad.
//
// - --target local (the default) / --target prod: the private Supabase Storage bucket android-releases, at
//   <version_code>/bob-box-<version_name>.apk, never overwritten, then channels/<channel>.json last, which is what the
//   server offers. version_code (default `git rev-list --count HEAD`) must be greater than the channel's current one.
//   local is the stack from `npm run dev:offline`, loopback only, its bucket created when missing; prod reads
//   SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) from the environment (run it under doppler) and
//   needs --yes-prod.
// - --target github: a GitHub Release on --repo (default BOB_OTA_GITHUB_REPO or suzworx/openbob) at --tag, which may
//   carry {channel}. The one APK asset is bob-box-<version_code>-<version_name>.apk; GitHub's own sha256 digest is read
//   back after the upload (up to three reads over about a second, while GitHub hashes it) and must match the APK, or
//   nothing is reported published. A release is created when the tag has none, pinned to the built commit
//   (`target_commitish`; the ref with --ref); an existing one gets the asset (never overwritten, never deleted).
//   version_code must be greater than the APK already on that tag. The token is GITHUB_TOKEN or GH_TOKEN with
//   Contents: write (CI's automatic token or a local fine-grained token), never printed; a release build needs the
//   BOB_ANDROID_KEY* keystore, while --debug-key is allowed only for a proof tag starting android-proof or with
//   --proof.
//
// --dry-run prints the plan and builds, reads and uploads nothing. Keys are held in memory only, never printed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopbackUrl, parseSupabaseEnv } from '../../../scripts/dev-offline.mjs';
import { gradlew, java } from './gradlew.mjs';
import { badging, findBuildTool, missingWakeAssets, zipEntries } from './portal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ANDROID = resolve(HERE, '..');
const ROOT = resolve(HERE, '../../..');

export const BUCKET = 'android-releases';
export const CHANNELS = ['dev', 'beta', 'stable'];
/** The ABIs a default build carries (app/build.gradle.kts); --abi keeps one, for a smaller APK. */
export const ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64'];
const TARGETS = ['local', 'prod', 'github'];
const SIGNING_ENV = ['BOB_ANDROID_KEYSTORE', 'BOB_ANDROID_KEYSTORE_PASSWORD', 'BOB_ANDROID_KEY_ALIAS', 'BOB_ANDROID_KEY_PASSWORD'];
const BOX = 'fun.openbob.box';
const APK_TYPE = 'application/vnd.android.package-archive';
/** x.y.z with an optional -suffix: safe in an object path and within the control status's 32 characters. */
const VERSION_NAME = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
const MAX_VERSION_CODE = 2_100_000_000; // Android's largest versionCode
const MAX_NOTES = 500; // the update offer's notes
export const DEFAULT_GITHUB_REPO = 'suzworx/openbob';
export const GITHUB_API = 'https://api.github.com';
const GITHUB_UPLOAD = 'https://uploads.github.com';
/** A proof tag: the only one a --debug-key build may publish to without --proof. */
export const PROOF_TAG = 'android-proof';
/** owner/repository, as the server's BOB_OTA_GITHUB_REPO. */
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A tag, as the server's BOB_OTA_GITHUB_TAG (which may carry {channel}). */
const TAG = /^[A-Za-z0-9._/{}-]{1,100}$/;
/** bob-box-<version_code>-<version_name>.apk, or bob-box-<version_name>.apk when the tag ends in the code. */
const APK_ASSET = /^bob-box-(?:(\d{1,10})-)?(.+)\.apk$/i;
const TAG_VERSION_CODE = /^(?:v|android-|bob-)?(\d{1,10})$/;
const DIGEST = /^sha256:([0-9a-f]{64})$/i;
const COMMIT = /^[0-9a-f]{40}$/i;
/** Upload, GitHub hashes asynchronously: read the digest back up to this many times, about half a second apart. */
const DIGEST_READS = 3;
const DIGEST_RETRY_MS = 500;
const USAGE = 'usage: release.mjs --channel <dev|beta|stable> --version-name <x.y.z> [--version-code <n>] [--abi <abi>] ' +
  '[--debug-key] [--notes <text>] [--target local|prod|github] [--yes-prod] [--tag <tag>] [--repo <owner/repo>] ' +
  '[--proof] [--dry-run] [--ref <sha> | --roll-forward <sha>]';

const checked = (ok, message) => (value) => {
  if (!ok(value)) throw new Error(message);
  return value;
};
const oneOf = (name, list) => checked((value) => list.includes(value), `${name} must be one of ${list.join(', ')}`);
const OPTIONS = new Map([
  ['--channel', { field: 'channel', value: oneOf('--channel', CHANNELS) }],
  ['--version-name', { field: 'versionName', value: checked((v) => VERSION_NAME.test(v) && v.length <= 32,
    '--version-name must be x.y.z or x.y.z-suffix, at most 32 characters') }],
  ['--version-code', { field: 'versionCode', value: (v) => Number(checked((s) => /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= MAX_VERSION_CODE,
    `--version-code must be a whole number from 1 to ${MAX_VERSION_CODE}`)(v)) }],
  ['--abi', { field: 'abi', value: oneOf('--abi', ABIS) }],
  ['--notes', { field: 'notes', value: checked((v) => v.length <= MAX_NOTES, `--notes is at most ${MAX_NOTES} characters`) }],
  ['--target', { field: 'target', value: oneOf('--target', TARGETS) }],
  // A roll-forward builds the last good commit, not the working tree (D18): the bad build is replaced by a higher code.
  ['--ref', { field: 'ref', value: checked((v) => COMMIT.test(v), '--ref must be the 40-character sha of the last good commit') }],
  ['--roll-forward', { field: 'ref', value: checked((v) => COMMIT.test(v),
    '--roll-forward must name the 40-character sha of the last good commit') }],
  ['--tag', { field: 'tag', value: checked((v) => TAG.test(v), '--tag is 1 to 100 characters of letters, digits, ".", "_", "/", ' +
    '"-" or "{channel}"') }],
  ['--repo', { field: 'repo', value: checked((v) => REPO.test(v), '--repo must look like owner/repository') }],
  ['--proof', { field: 'proof' }],
  ['--debug-key', { field: 'debugKey' }],
  ['--yes-prod', { field: 'yesProd' }],
  ['--dry-run', { field: 'dryRun' }],
]);

function prodOptions(opts) {
  if (opts.debugKey) {
    throw new Error("--debug-key cannot release to --target prod: a box installs only an update signed like itself, so production " +
      'is signed with the release keystore (the BOB_ANDROID_KEY* variables), never this machine\'s debug key');
  }
  if (!opts.yesProd) throw new Error('--target prod offers this APK to every box on the channel: pass --yes-prod too');
}

function githubOptions(opts, env) {
  if (!opts.tag) {
    throw new Error('--target github needs --tag <tag>: the release tag the server reads (BOB_OTA_GITHUB_TAG), which may carry ' +
      '{channel}, or a proof tag such as android-proof');
  }
  opts.repo ??= (env.BOB_OTA_GITHUB_REPO ?? '').trim() || DEFAULT_GITHUB_REPO;
  if (opts.debugKey && !opts.proof && !opts.tag.startsWith(PROOF_TAG)) {
    throw new Error(`--debug-key publishes a debug-signed APK to GitHub release ${opts.tag}: a box installs only an update ` +
      `signed like itself, so a debug build belongs on a proof tag starting ${PROOF_TAG}, or pass --proof`);
  }
}

export function parseArgs(argv, env = {}) {
  const opts = { channel: null, versionName: null, versionCode: null, abi: null, debugKey: false, notes: '', target: 'local',
    yesProd: false, dryRun: false, tag: null, repo: null, proof: false, ref: null };
  for (let i = 0; i < argv.length; i++) {
    const option = OPTIONS.get(argv[i]);
    if (!option || (option.value && argv[i + 1] === undefined)) throw new Error(`unknown option ${argv[i]}\n${USAGE}`);
    opts[option.field] = option.value ? option.value(argv[++i]) : true;
  }
  if (!opts.channel || !opts.versionName) throw new Error(USAGE);
  // A roll-forward replaces a bad build, so its code must be stated and higher (checked against the channel before
  // publishing): the default commit count would be a guess about the ref, not the bad code + 1.
  if (opts.ref && opts.versionCode === null) {
    throw new Error('--ref/--roll-forward needs --version-code <n>: the roll-forward\'s own code, above the bad build\'s');
  }
  if (opts.target === 'prod') prodOptions(opts);
  if (opts.target === 'github') githubOptions(opts, env);
  return opts;
}

/** The default version_code: the commit count, which rises with every commit on a branch. `spawn` is for tests. */
export function gitVersionCode(spawn = spawnSync) {
  const run = spawn('git', ['rev-list', '--count', 'HEAD'], { cwd: HERE, encoding: 'utf8' });
  const count = run.status === 0 ? Number((run.stdout ?? '').trim()) : Number.NaN;
  if (Number.isInteger(count) && count > 0) return count;
  throw new Error('git rev-list --count HEAD failed: pass --version-code <n>');
}

/** The local HEAD commit: a new release tag is pinned to it, not to GitHub's default branch. `spawn` is for tests. */
export function gitHeadSha(spawn = spawnSync) {
  const run = spawn('git', ['rev-parse', 'HEAD'], { cwd: HERE, encoding: 'utf8' });
  const sha = run.status === 0 ? (run.stdout ?? '').trim() : '';
  if (COMMIT.test(sha)) return sha.toLowerCase();
  throw new Error('git rev-parse HEAD failed: a new GitHub release is created at the local HEAD commit');
}

export const apkObjectPath = (versionCode, versionName) => `${versionCode}/bob-box-${versionName}.apk`;
export const channelObjectPath = (channel) => `channels/${channel}.json`;

/** The channel file, exactly the fields the server reads. */
export const channelRecord = ({ versionCode, versionName, size, sha256, path, notes }) =>
  ({ version_code: versionCode, version_name: versionName, size, sha256, path, notes });

/** A box only moves up: refuses a version_code not greater than the channel's (`current` is its file, or null). */
export function assertNewer(current, versionCode, channel) {
  if (current === null) return;
  if (!Number.isInteger(current?.version_code)) throw new Error(`${BUCKET}/${channelObjectPath(channel)} is malformed (no whole version_code)`);
  if (versionCode <= current.version_code) {
    throw new Error(`version_code ${versionCode} is not greater than ${channel}'s current ${current.version_code} ` +
      `(${current.version_name}): pass a higher --version-code`);
  }
}

/** `BOB_OTA_GITHUB_TAG` may carry `{channel}`; otherwise every channel reads the same release. */
export const githubTag = (tag, channel) => tag.replaceAll('{channel}', channel);

/** The one APK asset the server reads: bob-box-<version_code>-<version_name>.apk. */
export const githubAssetName = (versionCode, versionName) => `bob-box-${versionCode}-${versionName}.apk`;

/** A token with Contents: write (CI's automatic GITHUB_TOKEN or a local fine-grained one); names only, never a value. */
export function githubToken(env) {
  const token = (env.GITHUB_TOKEN ?? '').trim() || (env.GH_TOKEN ?? '').trim();
  if (!token) {
    throw new Error('--target github needs GITHUB_TOKEN or GH_TOKEN with Contents: write on the repository (CI provides ' +
      'GITHUB_TOKEN through `permissions: contents: write`); the token is never printed');
  }
  return token;
}

/** The GitHub target: repo, tag template, token and the two API origins (`apiBase`/`uploadBase` are for tests). */
export function githubTarget(opts, env = {}, options = {}) {
  const repo = (opts.repo ?? ((env.BOB_OTA_GITHUB_REPO ?? '').trim() || DEFAULT_GITHUB_REPO)).trim();
  if (!REPO.test(repo)) throw new Error('BOB_OTA_GITHUB_REPO must look like owner/repository');
  const tag = (opts.tag ?? '').trim();
  if (!tag) throw new Error('--target github needs --tag <tag>');
  if (!TAG.test(tag)) throw new Error('--tag is 1 to 100 characters of letters, digits, ".", "_", "/", "-" or "{channel}"');
  const token = options.requireToken === false
    ? ((env.GITHUB_TOKEN ?? '').trim() || (env.GH_TOKEN ?? '').trim())
    : githubToken(env);
  return {
    repo,
    tag,
    token,
    channel: opts.channel,
    apiBase: (options.apiBase ?? GITHUB_API).replace(/\/+$/, ''),
    uploadBase: (options.uploadBase ?? GITHUB_UPLOAD).replace(/\/+$/, ''),
    fetch: options.fetch ?? fetch,
  };
}

const isApkAsset = (asset) => typeof asset?.name === 'string' && asset.name.toLowerCase().endsWith('.apk');

/** The version_code an existing release APK names, directly or by a tag that ends in it (as the server reads it). */
function assetVersionCode(asset, tag) {
  const match = APK_ASSET.exec(asset.name);
  if (!match) return null;
  if (match[1] !== undefined) return Number(match[1]);
  const fromTag = TAG_VERSION_CODE.exec(tag);
  return fromTag?.[1] === undefined ? null : Number(fromTag[1]);
}

/** A box only moves up: refuses a version_code not greater than the APK already on this GitHub release (or null). */
export function assertGithubNewer(release, versionCode, tag) {
  if (!release) return;
  const assets = (Array.isArray(release.assets) ? release.assets : []).filter(isApkAsset);
  if (assets.length === 0) return;
  const codes = assets.map((asset) => ({ asset, code: assetVersionCode(asset, tag) }));
  const malformed = codes.find(({ code }) => !Number.isInteger(code) || code <= 0);
  if (malformed) {
    throw new Error(`GitHub release ${tag} carries ${malformed.asset.name}, which names no version_code: refusing to compare releases`);
  }
  const current = codes.reduce((highest, { code }) => Math.max(highest, code), 0);
  if (versionCode <= current) {
    const name = codes.find(({ code }) => code === current)?.asset.name ?? tag;
    throw new Error(`version_code ${versionCode} is not greater than the GitHub release ${tag}'s current ${current} (${name}): ` +
      'pass a higher --version-code');
  }
}

/** The 64 hex of GitHub's `sha256:<hex>` asset digest, or null when it has none. */
export function digestSha256(digest) {
  const match = DIGEST.exec((digest ?? '').trim());
  return match?.[1]?.toLowerCase() ?? null;
}

/** The box verifies GitHub's digest: an asset without it, or with another one, is never reported published. */
export function assertAssetDigest(asset, sha256, assetName = asset?.name ?? 'the APK asset') {
  const found = digestSha256(asset?.digest);
  if (found === null) {
    throw new Error(`GitHub reported no sha256 digest for ${assetName}: the box verifies the digest, so this asset is not ` +
      'publishable (read the asset again once GitHub has hashed it)');
  }
  if (found !== sha256.toLowerCase()) {
    throw new Error(`GitHub's digest for ${assetName} is sha256:${found}, not the APK's sha256:${sha256}: refusing to report it published`);
  }
}

async function jsonBody(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** A body nobody reads must be released, or a keep-alive connection keeps the process alive. */
const discard = (response) => {
  void response.body?.cancel().catch(() => undefined);
};

async function githubFailure(what, response) {
  const body = await jsonBody(response);
  const message = typeof body?.message === 'string' ? `: ${body.message.slice(0, 200)}` : '';
  return new Error(`${what} failed: HTTP ${response.status}${message}`);
}

async function githubFetch(github, url, init = {}) {
  const headers = {
    Authorization: `Bearer ${github.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'bob-release',
    ...(init.headers ?? {}),
  };
  try {
    return await github.fetch(url, { ...init, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`GitHub request failed: ${message}`);
  }
}

function releaseBody(release, tag) {
  if (!release || !Number.isInteger(release.id)) throw new Error(`GitHub answered for release ${tag} without a release id`);
  return release;
}

/** The release with this tag, or null when it has none. Errors other than 404 are refused. */
export async function readGithubRelease(github, tag = githubTag(github.tag, github.channel)) {
  const url = `${github.apiBase}/repos/${github.repo}/releases/tags/${encodeURIComponent(tag)}`;
  const response = await githubFetch(github, url);
  if (response.status === 404) {
    discard(response);
    return null;
  }
  if (!response.ok) throw await githubFailure(`reading the GitHub release ${tag}`, response);
  return releaseBody(await jsonBody(response), tag);
}

async function createGithubRelease(github, tag, notes, commit) {
  const response = await githubFetch(github, `${github.apiBase}/repos/${github.repo}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag_name: tag, target_commitish: commit, name: tag, body: notes, draft: false,
      prerelease: tag.startsWith(PROOF_TAG) }),
  });
  if (response.ok) return releaseBody(await jsonBody(response), tag);
  if (response.status === 422) {
    // Another run may have created the tag between our read and this create.
    const raced = await readGithubRelease(github, tag);
    if (raced !== null) {
      discard(response);
      return raced;
    }
  }
  if (response.status === 401 || response.status === 403) {
    discard(response);
    throw new Error(`GitHub refused to create the release ${tag} (HTTP ${response.status}): GITHUB_TOKEN/GH_TOKEN needs ` +
      `Contents: write on ${github.repo}`);
  }
  throw await githubFailure(`creating the GitHub release ${tag}`, response);
}

async function assetBody(response, name) {
  const asset = await jsonBody(response);
  if (!asset || !Number.isInteger(asset.id)) throw new Error(`GitHub stored no asset ${name} (no asset id in its answer)`);
  return asset;
}

async function uploadGithubAsset(github, releaseId, assetName, bytes) {
  const url = `${github.uploadBase}/repos/${github.repo}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`;
  const response = await githubFetch(github, url, {
    method: 'POST',
    headers: { 'Content-Type': APK_TYPE },
    body: new Uint8Array(bytes),
  });
  if (response.ok) return assetBody(response, assetName);
  if (response.status === 422) {
    discard(response);
    throw new Error(`GitHub refused the asset ${assetName} (HTTP 422): it already exists, and a GitHub asset is never ` +
      'overwritten: release a higher --version-code');
  }
  if (response.status === 409) {
    discard(response);
    throw new Error(`GitHub refused ${assetName} (HTTP 409): the release is locked or its tag is changing, and nothing was uploaded`);
  }
  if (response.status >= 500) {
    discard(response);
    throw new Error(`GitHub could not store ${assetName} (HTTP ${response.status}): try again; nothing was reported published`);
  }
  if (response.status === 401 || response.status === 403) {
    discard(response);
    throw new Error(`GitHub refused the upload of ${assetName} (HTTP ${response.status}): GITHUB_TOKEN/GH_TOKEN needs ` +
      `Contents: write on ${github.repo}`);
  }
  throw await githubFailure(`uploading ${assetName}`, response);
}

/** The asset as GitHub reports it now, which is where its digest comes from. */
export async function readGithubAsset(github, assetId) {
  const response = await githubFetch(github, `${github.apiBase}/repos/${github.repo}/releases/assets/${assetId}`);
  if (!response.ok) throw await githubFailure(`reading GitHub asset ${assetId} back`, response);
  return assetBody(response, `asset ${assetId}`);
}

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** GitHub fills an asset's digest after the upload; read it back until it is there (at most DIGEST_READS times). */
async function readBackDigest(github, assetId, assetName, sha256, sleep) {
  let asset;
  for (let read = 1; read <= DIGEST_READS; read++) {
    asset = await readGithubAsset(github, assetId);
    if (digestSha256(asset.digest) !== null) break;
    if (read < DIGEST_READS) await sleep(DIGEST_RETRY_MS);
  }
  assertAssetDigest(asset, sha256, assetName);
  return asset;
}

/** Create the release if the tag has none (at the local HEAD commit), else use it; upload, then require its digest. */
export async function publishGithub(github, { versionCode, versionName, notes, bytes, sha256, commit }, { sleep = realSleep } = {}) {
  if (!COMMIT.test(commit ?? '')) {
    throw new Error('publishing a GitHub release needs the local HEAD commit (target_commitish), so a new tag names the ' +
      'commit that built the APK');
  }
  const tag = githubTag(github.tag, github.channel);
  const assetName = githubAssetName(versionCode, versionName);
  let release = await readGithubRelease(github, tag);
  assertGithubNewer(release, versionCode, tag);
  release ??= await createGithubRelease(github, tag, notes, commit.toLowerCase());
  assertGithubNewer(release, versionCode, tag);
  const uploaded = await uploadGithubAsset(github, release.id, assetName, bytes);
  const asset = await readBackDigest(github, uploaded.id, assetName, sha256, sleep);
  return { tag, assetName, release, asset };
}

export const gradleArgs = (opts, repo = null) => [opts.debugKey ? 'assembleDebug' : 'assembleRelease', `-PbobVersionCode=${opts.versionCode}`,
  `-PbobVersionName=${opts.versionName}`, ...(opts.abi ? [`-PbobAbi=${opts.abi}`] : []),
  ...(repo === null ? [] : [`-PbobRepo=${repo}`])];

/** The release keystore variables that are unset (names only). */
export const missingSigningEnv = (env) => SIGNING_ENV.filter((name) => !env[name]);

/** Every signer's certificate SHA-256 in `apksigner verify --print-certs` output. */
export const signerDigests = (text) => [...text.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})\s*$/gm)].map((m) => m[1]);

/** The package, versionCode and versionName in `aapt2 dump badging` output, or null. */
export function apkBadging(text) {
  const found = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m.exec(text);
  return found ? { name: found[1], versionCode: Number(found[2]), versionName: found[3] } : null;
}

/** The stack from `npm run dev:offline` (`npx supabase status -o env`), only ever on the loopback interface. */
export function localTarget(status) {
  if (!isLoopbackUrl(status.API_URL)) {
    throw new Error('REFUSING: npx supabase status names no Supabase on 127.0.0.1/localhost; --target local never touches a hosted project');
  }
  const key = status.SERVICE_ROLE_KEY || status.SECRET_KEY;
  if (!key) throw new Error('npx supabase status gave no service key (SERVICE_ROLE_KEY)');
  return { url: status.API_URL.replace(/\/+$/, ''), key };
}

/** Production from the environment (run under doppler); names what is missing, never a value. */
export function prodTarget(env) {
  const url = (env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  const missing = [!url && 'SUPABASE_URL', !key && 'SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)'].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`--target prod needs ${missing.join(' and ')}: run it under doppler run --project bob --config prod -- npm run ...`);
  }
  return { url, key };
}

// Storage REST, as apps/api/scripts/upload-speech-pack.ts. `store.fetch` is for tests.
function call(store, method, path, { body, headers = {} } = {}) {
  return (store.fetch ?? fetch)(`${store.url}/storage/v1/${path}`,
    { method, body, headers: { apikey: store.key, Authorization: `Bearer ${store.key}`, ...headers } });
}
const objectPath = (path) => `object/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`;

/** Storage's own status: some versions answer 400 and put the real one (404, 409, 413) in the body's statusCode. */
async function statusOf(response) {
  try {
    return Number(JSON.parse(await response.text()).statusCode) || response.status;
  } catch {
    return response.status;
  }
}

/** The channel's current file, or null when it has none yet. */
export async function readChannel(store, channel) {
  const response = await call(store, 'GET', objectPath(channelObjectPath(channel)));
  if (response.ok) return response.json().catch(() => ({}));
  const status = await statusOf(response);
  if (status === 404) return null;
  throw new Error(`reading ${BUCKET}/${channelObjectPath(channel)} failed: HTTP ${status}`);
}

const CREATE_BUCKET_SQL = `insert into storage.buckets (id, name, public) values ('${BUCKET}', '${BUCKET}', false);`;

/** The bucket must be private. Locally a missing one is created; production's is made once by hand. */
export async function ensureBucket(store, target) {
  const response = await call(store, 'GET', `bucket/${BUCKET}`);
  if (response.ok) {
    if ((await response.json()).public !== false) throw new Error(`bucket ${BUCKET} is public: releases must stay private`);
    return;
  }
  const status = await statusOf(response);
  if (status !== 404) throw new Error(`reading bucket ${BUCKET} failed: HTTP ${status}`);
  if (target !== 'local') throw new Error(`production has no bucket ${BUCKET} yet: create it once in the Supabase SQL editor: ${CREATE_BUCKET_SQL}`);
  const created = await call(store, 'POST', 'bucket', { body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }),
    headers: { 'content-type': 'application/json' } });
  if (!created.ok) throw new Error(`creating bucket ${BUCKET} failed: HTTP ${await statusOf(created)}`);
  console.log(`created the private bucket ${BUCKET}`);
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

async function put(store, path, bytes, headers) {
  const response = await call(store, 'POST', objectPath(path), { body: new Uint8Array(bytes), headers });
  if (response.ok) return;
  const status = await statusOf(response);
  if (status === 409) throw new Error(`${BUCKET}/${path} already exists: releases are immutable, so release a higher --version-code`);
  if (status === 413) {
    throw new Error(`${BUCKET}/${path} (${mb(bytes.length)}) is over the storage upload limit (50 MB on Supabase's Free plan): ` +
      'build for one ABI with --abi arm64-v8a');
  }
  throw new Error(`uploading ${BUCKET}/${path} failed: HTTP ${status}`);
}

/**
 * The APK first, never overwriting one, then the channel file last, so a box is never offered an APK that is not there.
 * The channel is checked again first: a build takes minutes, and another release may have landed meanwhile.
 */
export async function publish(store, { channel, apkPath, bytes, record }) {
  assertNewer(await readChannel(store, channel), record.version_code, channel);
  await put(store, apkPath, bytes, { 'content-type': APK_TYPE, 'x-upsert': 'false', 'cache-control': 'max-age=31536000' });
  await put(store, channelObjectPath(channel), Buffer.from(`${JSON.stringify(record, null, 2)}\n`),
    { 'content-type': 'application/json', 'x-upsert': 'true', 'cache-control': 'max-age=0' });
}

const firstLine = (text) => (text ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
const builtApk = (debugKey, android = ANDROID) =>
  resolve(android, 'app/build/outputs/apk', debugKey ? 'debug/app-debug.apk' : 'release/app-release.apk');

/** The temporary worktree a roll-forward builds in: per ref and process, beside the OS's other temp files (never in git). */
export function refWorktreePath(ref, base = tmpdir()) {
  return join(base, `bob-roll-forward-${ref.slice(0, 12)}-${process.pid}`);
}

/**
 * The git-ignored models a build carries: Hey Bob and Vosk (apps/android/README.md, "Build with the wake models").
 * Their paths are the ones app/build.gradle.kts reads from a checkout root.
 */
export const MODEL_PATHS = ['data/vosk/vosk-model-small-en-us-0.15', 'data/wake-test/hey_bob.tflite'];

/**
 * The checkout that holds those models: this one when it has them, else the main worktree git names for it (a
 * worktree has no data/ of its own). `spawn` is for tests.
 */
export function modelSourceRoot(spawn = spawnSync, root = ROOT) {
  if (MODEL_PATHS.some((path) => existsSync(join(root, path)))) return root;
  const run = spawn('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' });
  const common = run.status === 0 ? (run.stdout ?? '').trim() : '';
  const main = common === '' ? root : dirname(common);
  return MODEL_PATHS.some((path) => existsSync(join(main, path))) ? main : root;
}

/**
 * Copies the models into a roll-forward worktree, which has none: a ref from before this build's `-PbobRepo`
 * property reads them from its own root, so the copy is what makes an older ref build with both. Returns what it
 * copied; a missing model is left for checkBuilt to refuse, as for any other release.
 */
export function copyRollForwardModels(worktree, root = modelSourceRoot()) {
  const copied = MODEL_PATHS.filter((path) => existsSync(join(root, path)));
  for (const path of copied) {
    mkdirSync(dirname(join(worktree, path)), { recursive: true });
    cpSync(join(root, path), join(worktree, path), { recursive: true });
  }
  return copied;
}

/** `git worktree add --detach <dir> <ref>` in this checkout; `spawn` is for tests. */
function addRefWorktree(ref, dir, spawn = spawnSync) {
  const run = spawn('git', ['worktree', 'add', '--detach', dir, ref], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) {
    throw new Error(`git worktree add ${ref} failed: ${firstLine(run.stderr || run.stdout) || `exit ${run.status}`}`);
  }
  return dir;
}

/** Removes a roll-forward worktree, best effort: a build may hold a file on Windows, and a prune cleans the metadata. */
function removeRefWorktree(dir, spawn = spawnSync) {
  spawn('git', ['worktree', 'remove', '--force', dir], { cwd: ROOT, encoding: 'utf8' });
  spawn('git', ['worktree', 'prune'], { cwd: ROOT, encoding: 'utf8' });
}

function localStatus() {
  // One fixed command line through the shell: npx is a .cmd on Windows, which only a shell runs.
  const run = spawnSync('npx supabase status -o env', { cwd: ROOT, encoding: 'utf8', shell: true });
  if (run.status !== 0) throw new Error('npx supabase status failed: start the local stack with npm run dev:offline');
  return parseSupabaseEnv(run.stdout);
}

/** The build through the Gradle wrapper ([gradlew], the same on Windows); the SDK found for it if unset. */
function build(opts, sdk, android = ANDROID, repo = null) {
  const env = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ? process.env : { ...process.env, ANDROID_HOME: sdk };
  const status = gradlew(gradleArgs(opts, repo), { env, cwd: android });
  if (status !== 0) throw new Error(`the build failed (exit ${status})`);
}

/** The built APK, checked: the wake assets, the version it really carries, exactly one signer. */
function checkBuilt(opts, apksigner, android = ANDROID) {
  const file = builtApk(opts.debugKey, android);
  if (!existsSync(file)) throw new Error(`no APK at ${file} after the build`);
  const missing = missingWakeAssets(file, zipEntries(file));
  if (missing.length > 0) {
    throw new Error(`refusing to release an APK without ${missing.join(' or ')}: build it with the models (apps/android/README.md, ` +
      '"Build with the wake models")');
  }
  const found = apkBadging(badging(file) ?? '');
  if (found?.name !== BOX || found.versionCode !== opts.versionCode || found.versionName !== opts.versionName) {
    throw new Error(`${file} is not ${BOX} ${opts.versionName} (${opts.versionCode}): aapt2 dump badging read ` +
      `${found ? `${found.name} ${found.versionName} (${found.versionCode})` : 'nothing'}`);
  }
  const verify = spawnSync(java(), ['-jar', apksigner, 'verify', '--print-certs', file], { encoding: 'utf8' });
  const signers = verify.status === 0 ? signerDigests(verify.stdout) : [];
  if (signers.length !== 1) {
    throw new Error(`apksigner verify ${verify.status === 0 ? `found ${signers.length} signers, not one` : `failed: ${firstLine(verify.stderr || verify.stdout)}`}`);
  }
  const bytes = readFileSync(file);
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), signer: signers[0] };
}

function printPlan(opts, github, tag) {
  const destination = github
    ? `GitHub release ${tag} on ${github.repo}`
    : `channel ${opts.channel} on ${opts.target === 'prod' ? 'production' : 'the local Supabase'}`;
  console.log(`release: Bob box ${opts.versionName} (version_code ${opts.versionCode}) to ${destination}`);
  if (opts.ref) {
    console.log(`from ref ${opts.ref} in a temporary worktree: a roll-forward of the last good build, re-released with a higher ` +
      'version_code (Android 10 refuses a downgrade); the git-ignored wake models are copied into it first');
  }
  console.log(`$ gradlew ${gradleArgs(opts, opts.ref ? ROOT : null).join(' ')}   (${opts.debugKey ? "this machine's debug key" : 'the BOB_ANDROID_KEYSTORE key'})`);
  console.log('then: refuse an APK without Hey Bob and the Vosk model or not at that version; apksigner verify; size and SHA-256');
  if (github) {
    console.log(`then: refuse unless ${opts.versionCode} > the version_code of the APK on GitHub release ${tag} when it has one; ` +
      `create the release if the tag has none (pinned to ${opts.ref ?? 'the local HEAD commit'}); upload ` +
      `${githubAssetName(opts.versionCode, opts.versionName)} (never overwritten); read it back and require GitHub's sha256 digest ` +
      'to match');
    return;
  }
  const apkPath = apkObjectPath(opts.versionCode, opts.versionName);
  const channelFile = `${BUCKET}/${channelObjectPath(opts.channel)}`;
  console.log(`then: refuse unless ${opts.versionCode} > the version_code in ${channelFile}; upload ${BUCKET}/${apkPath} ` +
    `(never overwritten), then ${channelFile} last`);
}

/** The storage target and its pre-build checks, or null for GitHub (whose release is checked instead). */
async function checkTarget(opts, github, tag) {
  if (github) {
    assertGithubNewer(await readGithubRelease(github, tag), opts.versionCode, tag);
    return null;
  }
  const store = opts.target === 'prod' ? prodTarget(process.env) : localTarget(localStatus());
  await ensureBucket(store, opts.target);
  assertNewer(await readChannel(store, opts.channel), opts.versionCode, opts.channel);
  return store;
}

async function deliver(opts, apk, { github, store, tag, apkPath, channelFile, commit }) {
  if (github) {
    const result = await publishGithub(github, { versionCode: opts.versionCode, versionName: opts.versionName, notes: opts.notes,
      bytes: apk.bytes, sha256: apk.sha256, commit });
    console.log(`published ${result.assetName} (${mb(apk.bytes.length)}) to GitHub release ${result.tag} on ${github.repo}; ` +
      `GitHub reports digest ${result.asset.digest}`);
    return;
  }
  const record = channelRecord({ versionCode: opts.versionCode, versionName: opts.versionName, size: apk.bytes.length, sha256: apk.sha256,
    path: apkPath, notes: opts.notes });
  await publish(store, { channel: opts.channel, apkPath, bytes: apk.bytes, record });
  console.log(`uploaded ${BUCKET}/${apkPath} (${mb(record.size)}), then ${channelFile}: ${JSON.stringify(record)}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2), process.env);
  opts.versionCode ??= gitVersionCode();
  const github = opts.target === 'github'
    ? githubTarget(opts, process.env, { requireToken: !opts.dryRun })
    : null;
  const tag = github ? githubTag(github.tag, opts.channel) : null;
  const unset = opts.debugKey ? [] : missingSigningEnv(process.env);
  if (unset.length > 0) {
    throw new Error(`a release build is signed with the keystore that ${unset.join(', ')} name(s), unset here: set them, or pass ` +
      "--debug-key to sign with this machine's debug key");
  }
  if (!opts.debugKey && !existsSync(process.env.BOB_ANDROID_KEYSTORE)) throw new Error('BOB_ANDROID_KEYSTORE names no file');
  const apkPath = apkObjectPath(opts.versionCode, opts.versionName);
  const channelFile = `${BUCKET}/${channelObjectPath(opts.channel)}`;
  printPlan(opts, github, tag);
  if (opts.dryRun) {
    console.log('dry run done: nothing was built, read or uploaded');
    return;
  }
  // Resolved before the build: a new release tag is pinned to the commit that is being built (the ref for a roll-forward).
  const commit = github ? (opts.ref ?? gitHeadSha()) : null;
  const apksigner = findBuildTool(['lib/apksigner.jar']);
  if (!apksigner) throw new Error('no build-tools apksigner in the Android SDK (ANDROID_HOME, ANDROID_SDK_ROOT, sdk.dir or the default location)');
  const store = await checkTarget(opts, github, tag);
  // A roll-forward builds the last good commit, not this working tree: a detached worktree, its git-ignored wake models
  // read from this checkout through -PbobRepo. Its code is checked against the channel again before publishing, above.
  let source = { android: ANDROID, repo: null, remove: () => {} };
  if (opts.ref) {
    const worktree = refWorktreePath(opts.ref);
    addRefWorktree(opts.ref, worktree);
    const copied = copyRollForwardModels(worktree, modelSourceRoot());
    const missing = MODEL_PATHS.filter((path) => !copied.includes(path));
    if (missing.length > 0) {
      console.log(`WARNING: no ${missing.join(' or ')} in the models checkout; the APK check will refuse this build`);
    } else {
      console.log('copied the wake models from this checkout into the temporary worktree');
    }
    source = { android: resolve(worktree, 'apps/android'), repo: worktree, remove: () => removeRefWorktree(worktree) };
    console.log(`built from the last good build ${opts.ref}`);
  }
  try {
    build(opts, resolve(dirname(apksigner), '../../..'), source.android, source.repo);
    const apk = checkBuilt(opts, apksigner, source.android);
    console.log(`signer certificate SHA-256: ${apk.signer} (a box updates only to an APK signed like the Bob it runs)`);
    await deliver(opts, apk, { github, store, tag, apkPath, channelFile, commit });
  } finally {
    source.remove();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // exitCode, not exit(): on Windows, exit() with fetch's keep-alive sockets open trips a libuv assertion (exit 127).
  main().catch((error) => {
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
  });
}
