import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { apkBadging, apkObjectPath, assertAssetDigest, assertGithubNewer, assertNewer, BUCKET, channelObjectPath, channelRecord,
  copyRollForwardModels, DEFAULT_GITHUB_REPO, digestSha256, ensureBucket, GITHUB_API, githubAssetName, githubTag, githubTarget,
  githubToken, gitHeadSha, gitVersionCode, gradleArgs, localTarget, missingSigningEnv, MODEL_PATHS, modelSourceRoot, parseArgs,
  prodTarget, publish, publishGithub, readChannel, refWorktreePath, signerDigests } from './release.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'release.mjs');
const outputs = resolve(here, '../app/build/outputs/apk');

const BASE = { channel: 'dev', versionName: '0.2.0-dev', versionCode: null, abi: null, debugKey: false, notes: '', target: 'local',
  yesProd: false, dryRun: false, tag: null, repo: null, proof: false, ref: null };
const MIN = ['--channel', 'dev', '--version-name', '0.2.0-dev'];
const SHA = 'a'.repeat(64);
const COMMIT = 'c'.repeat(40);
const GITHUB_TOKEN = 'ghp_a_test_token_that_must_never_be_printed';

describe('parseArgs', () => {
  test('reads the required options, with every default', () => {
    expect(parseArgs(MIN)).toEqual(BASE);
  });

  test('reads every option', () => {
    expect(parseArgs(['--channel', 'stable', '--version-name', '1.2.3', '--version-code', '1500', '--abi', 'armeabi-v7a', '--debug-key',
      '--notes', 'Bob smiles more', '--target', 'local', '--yes-prod', '--dry-run', '--tag', 'bob-android', '--repo', 'acme/fork',
      '--proof'])).toEqual({ channel: 'stable', versionName: '1.2.3', versionCode: 1500, abi: 'armeabi-v7a', debugKey: true,
      notes: 'Bob smiles more', target: 'local', yesProd: true, dryRun: true, tag: 'bob-android', repo: 'acme/fork', proof: true, ref: null });
  });

  test('refuses a missing or bad channel, version, ABI, target or notes, and unknown flags', () => {
    const bad = [
      [],
      ['--version-name', '0.2.0'],
      ['--channel', 'dev'],
      ['--channel', 'nightly', '--version-name', '0.2.0'],
      ['--channel', 'dev', '--version-name', '0.2'],
      ['--channel', 'dev', '--version-name', '0.2.0/../x'],
      ['--channel', 'dev', '--version-name', `0.2.0-${'a'.repeat(30)}`],
      [...MIN, '--version-code', '0'],
      [...MIN, '--version-code', '1.5'],
      [...MIN, '--version-code', '2100000001'],
      [...MIN, '--abi', 'mips'],
      [...MIN, '--target', 'staging'],
      [...MIN, '--notes', 'n'.repeat(501)],
      [...MIN, '--notes'],
      [...MIN, '--force'],
    ];
    for (const argv of bad) expect(() => parseArgs(argv), argv.join(' ')).toThrow();
  });

  test('production needs --yes-prod, even for a dry run', () => {
    expect(() => parseArgs([...MIN, '--target', 'prod'])).toThrow(/--yes-prod/);
    expect(() => parseArgs([...MIN, '--target', 'prod', '--dry-run'])).toThrow(/--yes-prod/);
    expect(parseArgs([...MIN, '--target', 'prod', '--yes-prod']).target).toBe('prod');
  });

  test('production is never signed with the debug key: a box installs only an update signed like itself', () => {
    for (const argv of [[...MIN, '--debug-key', '--target', 'prod', '--yes-prod'], [...MIN, '--target', 'prod', '--yes-prod', '--debug-key', '--dry-run']]) {
      expect(() => parseArgs(argv), argv.join(' ')).toThrow(/--debug-key .*--target prod.*BOB_ANDROID_KEY/);
    }
    expect(parseArgs([...MIN, '--debug-key']).debugKey).toBe(true);
  });
});

describe('roll-forward', () => {
  const REF = 'd'.repeat(40);

  test('--ref and --roll-forward name the last good build, and both need the roll-forward code', () => {
    expect(parseArgs([...MIN, '--ref', REF, '--version-code', '1501'])).toMatchObject({ ref: REF, versionCode: 1501 });
    expect(parseArgs([...MIN, '--roll-forward', REF, '--version-code', '1501']).ref).toBe(REF);
    // A bad build is replaced by the last good code at a higher code: the code is stated, never guessed.
    expect(() => parseArgs([...MIN, '--ref', REF])).toThrow(/--version-code/);
    expect(() => parseArgs([...MIN, '--roll-forward', REF])).toThrow(/--version-code/);
    for (const bad of ['HEAD', 'd'.repeat(39), 'd'.repeat(41), '']) {
      expect(() => parseArgs([...MIN, '--ref', bad, '--version-code', '1501']), bad).toThrow(/40-character sha/);
    }
  });

  test('the build reads the git-ignored wake models from this checkout through -PbobRepo', () => {
    const args = gradleArgs({ ...BASE, versionCode: 1501, ref: REF }, '/repo root');
    expect(args).toEqual([
      'assembleRelease', '-PbobVersionCode=1501', '-PbobVersionName=0.2.0-dev', '-PbobRepo=/repo root',
    ]);
    // A normal build carries no repo property: the checkout is the repo.
    expect(gradleArgs({ ...BASE, versionCode: 1501 })).not.toContain('-PbobRepo=/repo root');
  });

  test('the temporary worktree is per ref and process, never in the checkout', () => {
    const path = refWorktreePath(REF, '/tmp');
    expect(path).toContain('bob-roll-forward-dddddddddd');
    expect(path).not.toContain('/tmp/../');
  });

  test('an old ref without the bobRepo property gets the git-ignored wake models copied into its worktree', () => {
    const base = mkdtempSync(join(tmpdir(), 'bob-release-models-'));
    try {
      const root = join(base, 'models');
      const worktree = join(base, 'worktree');
      mkdirSync(join(root, 'data/vosk/vosk-model-small-en-us-0.15'), { recursive: true });
      writeFileSync(join(root, 'data/vosk/vosk-model-small-en-us-0.15', 'am'), 'vosk');
      mkdirSync(join(root, 'data/wake-test'), { recursive: true });
      writeFileSync(join(root, 'data/wake-test/hey_bob.tflite'), 'model');
      mkdirSync(worktree);
      expect(copyRollForwardModels(worktree, root)).toEqual(MODEL_PATHS);
      expect(readFileSync(join(worktree, 'data/wake-test/hey_bob.tflite'), 'utf8')).toBe('model');
      expect(readFileSync(join(worktree, 'data/vosk/vosk-model-small-en-us-0.15/am'), 'utf8')).toBe('vosk');
      // A source with neither model copies nothing: the APK check then refuses the build, as for any release.
      expect(copyRollForwardModels(worktree, base)).toEqual([]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('the models come from this checkout, else from the main worktree git names for it', () => {
    const base = mkdtempSync(join(tmpdir(), 'bob-release-source-'));
    try {
      const worktree = join(base, 'worktree');
      const main = join(base, 'main');
      mkdirSync(join(main, 'data/vosk/vosk-model-small-en-us-0.15'), { recursive: true });
      mkdirSync(worktree);
      const spawn = () => ({ status: 0, stdout: `${join(main, '.git')}\n` });
      expect(modelSourceRoot(spawn, worktree)).toBe(main);
      // A checkout that has its own data/ needs no git lookup.
      mkdirSync(join(worktree, 'data/wake-test'), { recursive: true });
      expect(modelSourceRoot(() => ({ status: 128, stdout: '' }), worktree)).toBe(worktree);
      // And when git names no usable checkout, the build still runs from this one (the APK check reports the models).
      const bare = join(base, 'bare');
      mkdirSync(bare);
      expect(modelSourceRoot(() => ({ status: 128, stdout: '' }), bare)).toBe(bare);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('a roll-forward never republishes at or below the bad code', () => {
    expect(() => assertNewer({ version_code: 12, version_name: '0.2.0' }, 12, 'stable')).toThrow(/not greater than/);
    expect(() => assertGithubNewer({ assets: [{ name: 'bob-box-12-0.2.0.apk' }] }, 12, 'android-stable')).toThrow(/not greater than/);
  });
});

describe('github options', () => {
  const GITHUB = [...MIN, '--target', 'github', '--tag', 'android-{channel}'];

  test('needs a tag; the repo defaults to BOB_OTA_GITHUB_REPO or suzworx/openbob', () => {
    expect(parseArgs(GITHUB)).toMatchObject({ target: 'github', tag: 'android-{channel}', repo: DEFAULT_GITHUB_REPO, proof: false });
    expect(parseArgs(GITHUB, { BOB_OTA_GITHUB_REPO: 'acme/fork' }).repo).toBe('acme/fork');
    expect(parseArgs([...GITHUB, '--repo', 'acme/other']).repo).toBe('acme/other');
    expect(() => parseArgs([...MIN, '--target', 'github'])).toThrow(/--tag/);
    expect(() => parseArgs([...MIN, '--target', 'github', '--tag'])).toThrow(/unknown option/);
  });

  test('refuses a tag or repo the server could not read', () => {
    for (const tag of ['', 'has space', 'a'.repeat(101), 'emoji-😀']) {
      expect(() => parseArgs([...MIN, '--target', 'github', '--tag', tag]), tag).toThrow();
    }
    for (const repo of ['', 'acme', 'acme/fork/extra', 'not a repo']) {
      expect(() => parseArgs([...MIN, '--target', 'github', '--tag', 'bob-android', '--repo', repo]), repo).toThrow(/--repo/);
    }
  });

  test('a debug-key build is allowed only on a proof tag or with --proof', () => {
    const debug = [...MIN, '--target', 'github', '--tag', 'bob-android', '--debug-key'];
    expect(() => parseArgs(debug)).toThrow(/android-proof/);
    expect(parseArgs([...MIN, '--target', 'github', '--tag', 'android-proof-{channel}', '--debug-key']).debugKey).toBe(true);
    expect(parseArgs([...debug, '--proof'])).toMatchObject({ debugKey: true, proof: true });
    expect(parseArgs([...GITHUB, '--dry-run']).debugKey).toBe(false);
  });
});

describe('github target', () => {
  const OPTS = { tag: 'android-{channel}', repo: 'suzworx/openbob', channel: 'dev' };

  test('reads GITHUB_TOKEN or GH_TOKEN, and names both when neither is set', () => {
    expect(githubTarget(OPTS, { GITHUB_TOKEN: 'ghp_one' }).token).toBe('ghp_one');
    expect(githubTarget(OPTS, { GH_TOKEN: 'ghp_two' }).token).toBe('ghp_two');
    expect(githubTarget(OPTS, { GITHUB_TOKEN: 'ghp_one', GH_TOKEN: 'ghp_two' }).token).toBe('ghp_one');
    let message = '';
    try {
      githubTarget(OPTS, {});
    } catch (error) {
      message = error.message;
    }
    expect(message).toMatch(/GITHUB_TOKEN or GH_TOKEN/);
    expect(message).toMatch(/Contents: write/);
    expect(message).not.toContain(GITHUB_TOKEN);
    expect(() => githubToken({})).toThrow(/GITHUB_TOKEN or GH_TOKEN/);
    expect(githubToken({ GH_TOKEN: 'ghp_two' })).toBe('ghp_two');
  });

  test('the repo comes from the option, then BOB_OTA_GITHUB_REPO, then suzworx/openbob', () => {
    const env = { GITHUB_TOKEN: 't', BOB_OTA_GITHUB_REPO: 'acme/fork' };
    expect(githubTarget({ tag: 'bob-android' }, env).repo).toBe('acme/fork');
    expect(githubTarget({ tag: 'bob-android', repo: 'acme/other' }, env).repo).toBe('acme/other');
    expect(githubTarget({ tag: 'bob-android' }, { GITHUB_TOKEN: 't' }).repo).toBe(DEFAULT_GITHUB_REPO);
    expect(() => githubTarget({ tag: 'bob-android' }, { GITHUB_TOKEN: 't', BOB_OTA_GITHUB_REPO: 'bad' })).toThrow(/owner\/repository/);
    expect(() => githubTarget({}, { GITHUB_TOKEN: 't' })).toThrow(/--tag/);
  });

  test('is the GitHub API and uploads host, with test seams, and needs no token for a dry run', () => {
    const fetch = async () => new Response('{}');
    expect(githubTarget(OPTS, { GITHUB_TOKEN: 't' }, { fetch })).toMatchObject({
      repo: 'suzworx/openbob', tag: 'android-{channel}', channel: 'dev', apiBase: GITHUB_API,
      uploadBase: 'https://uploads.github.com', fetch,
    });
    expect(githubTarget(OPTS, {}, { requireToken: false }).token).toBe('');
    expect(githubTarget(OPTS, { GITHUB_TOKEN: 't' }, { apiBase: 'http://127.0.0.1:9/', uploadBase: 'http://127.0.0.1:9/' }))
      .toMatchObject({ apiBase: 'http://127.0.0.1:9', uploadBase: 'http://127.0.0.1:9' });
  });
});

describe('version_code', () => {
  test('must rise above the channel\'s current one', () => {
    expect(() => assertNewer(null, 5, 'dev')).not.toThrow();
    expect(() => assertNewer({ version_code: 4, version_name: '0.1.0' }, 5, 'dev')).not.toThrow();
    expect(() => assertNewer({ version_code: 5, version_name: '0.1.0' }, 5, 'dev')).toThrow(/not greater than dev's current 5/);
    expect(() => assertNewer({ version_code: 9, version_name: '0.3.0' }, 5, 'dev')).toThrow(/--version-code/);
    expect(() => assertNewer({ version_name: '0.1.0' }, 5, 'dev')).toThrow(/malformed/);
  });

  test('defaults to the commit count, and says how to pass one when git cannot tell', () => {
    const seen = [];
    const spawn = (cmd, args) => { seen.push([cmd, ...args].join(' ')); return { status: 0, stdout: '1462\n' }; };
    expect(gitVersionCode(spawn)).toBe(1462);
    expect(seen).toEqual(['git rev-list --count HEAD']);
    expect(() => gitVersionCode(() => ({ status: 128, stdout: '' }))).toThrow(/--version-code/);
    expect(() => gitVersionCode(() => ({ status: null, error: new Error('ENOENT') }))).toThrow(/--version-code/);
  });

  test('a new GitHub release names the local HEAD commit, never a branch or a guess', () => {
    const seen = [];
    const spawn = (cmd, args) => { seen.push([cmd, ...args].join(' ')); return { status: 0, stdout: `${COMMIT.toUpperCase()}\n` }; };
    expect(gitHeadSha(spawn)).toBe(COMMIT);
    expect(seen).toEqual(['git rev-parse HEAD']);
    expect(() => gitHeadSha(() => ({ status: 128, stdout: '' }))).toThrow(/HEAD/);
    expect(() => gitHeadSha(() => ({ status: 0, stdout: 'main\n' }))).toThrow(/HEAD/);
    expect(() => gitHeadSha(() => ({ status: null, error: new Error('ENOENT') }))).toThrow(/HEAD/);
  });
});

describe('github release shape', () => {
  const release = (assets) => ({ id: 42, tag_name: 'android-dev', assets });

  test('the tag takes {channel}; the asset names the version code and name', () => {
    expect(githubTag('android-{channel}', 'beta')).toBe('android-beta');
    expect(githubTag('bob-android', 'dev')).toBe('bob-android');
    expect(githubAssetName(1462, '0.2.0')).toBe('bob-box-1462-0.2.0.apk');
    expect(githubAssetName(7, '0.2.0-dev')).toBe('bob-box-7-0.2.0-dev.apk');
  });

  test('a version code must rise above the APK already on the tag, read from its name or the tag', () => {
    expect(() => assertGithubNewer(null, 7, 'android-dev')).not.toThrow();
    expect(() => assertGithubNewer(release([]), 7, 'android-dev')).not.toThrow();
    expect(() => assertGithubNewer(release([{ name: 'notes.txt' }]), 7, 'android-dev')).not.toThrow();
    expect(() => assertGithubNewer(release([{ name: 'bob-box-6-0.1.0.apk' }]), 7, 'android-dev')).not.toThrow();
    for (const code of [5, 6]) {
      expect(() => assertGithubNewer(release([{ name: 'bob-box-6-0.1.0.apk' }]), code, 'android-dev')).toThrow(/not greater .*current 6/);
    }
    expect(() => assertGithubNewer(release([{ name: 'bob-box-0.1.0.apk' }]), 1463, 'android-1462')).not.toThrow();
    expect(() => assertGithubNewer(release([{ name: 'bob-box-0.1.0.apk' }]), 1462, 'android-1462')).toThrow(/current 1462/);
  });

  test('an APK whose code cannot be read is refused, not guessed', () => {
    for (const [name, tag] of [['bob-box-0.2.0.apk', 'bob-android'], ['bob-box-0.2.0.apk', 'vue-1462'], ['other.apk', 'android-dev']]) {
      expect(() => assertGithubNewer(release([{ name }]), 7, tag), `${name} on ${tag}`).toThrow(/version_code/);
    }
  });

  test('the digest is GitHub\'s sha256:<hex>, and a missing or different one is never published', () => {
    expect(digestSha256(`sha256:${SHA}`)).toBe(SHA);
    expect(digestSha256(`SHA256:${SHA.toUpperCase()}`)).toBe(SHA);
    expect(digestSha256(null)).toBeNull();
    expect(digestSha256('sha256:abc')).toBeNull();
    expect(() => assertAssetDigest({ name: 'bob-box-7-0.2.0.apk', digest: `sha256:${SHA}` }, SHA)).not.toThrow();
    expect(() => assertAssetDigest({ name: 'bob-box-7-0.2.0.apk' }, SHA)).toThrow(/no sha256 digest/);
    expect(() => assertAssetDigest({ name: 'bob-box-7-0.2.0.apk', digest: `sha256:${'b'.repeat(64)}` }, SHA)).toThrow(/not the APK's/);
  });
});

test('object paths: an immutable APK per version, one file per channel', () => {
  expect(BUCKET).toBe('android-releases');
  expect(apkObjectPath(1462, '0.2.0-dev')).toBe('1462/bob-box-0.2.0-dev.apk');
  expect(channelObjectPath('beta')).toBe('channels/beta.json');
});

test('the channel file has exactly the contract\'s fields, in order', () => {
  const record = channelRecord({ versionCode: 7, versionName: '0.2.0', size: 1234, sha256: SHA, path: '7/bob-box-0.2.0.apk', notes: '' });
  expect(Object.keys(record)).toEqual(['version_code', 'version_name', 'size', 'sha256', 'path', 'notes']);
  expect(record).toEqual({ version_code: 7, version_name: '0.2.0', size: 1234, sha256: SHA, path: '7/bob-box-0.2.0.apk', notes: '' });
});

test('gradle: a debug-key build is assembleDebug, a release build assembleRelease; --abi narrows the APK', () => {
  expect(gradleArgs({ ...BASE, versionCode: 7, debugKey: true, abi: 'arm64-v8a' }))
    .toEqual(['assembleDebug', '-PbobVersionCode=7', '-PbobVersionName=0.2.0-dev', '-PbobAbi=arm64-v8a']);
  expect(gradleArgs({ ...BASE, versionCode: 8 })).toEqual(['assembleRelease', '-PbobVersionCode=8', '-PbobVersionName=0.2.0-dev']);
});

test('a release build names the missing keystore variables, never their values', () => {
  const all = { BOB_ANDROID_KEYSTORE: '/k.jks', BOB_ANDROID_KEYSTORE_PASSWORD: 'p', BOB_ANDROID_KEY_ALIAS: 'bob', BOB_ANDROID_KEY_PASSWORD: 'q' };
  expect(missingSigningEnv(all)).toEqual([]);
  expect(missingSigningEnv({ ...all, BOB_ANDROID_KEY_ALIAS: '' })).toEqual(['BOB_ANDROID_KEY_ALIAS']);
  expect(missingSigningEnv({})).toEqual(['BOB_ANDROID_KEYSTORE', 'BOB_ANDROID_KEYSTORE_PASSWORD', 'BOB_ANDROID_KEY_ALIAS',
    'BOB_ANDROID_KEY_PASSWORD']);
});

test('apksigner: the signer certificate digests', () => {
  const out = `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\n` +
    `Signer #1 certificate DN: C=US, O=Android, CN=Android Debug\nSigner #1 certificate SHA-256 digest: ${SHA}\r\n` +
    'Signer #1 certificate SHA-1 digest: 0123456789012345678901234567890123456789\n';
  expect(signerDigests(out)).toEqual([SHA]);
  expect(signerDigests('Verifies\n')).toEqual([]);
});

test('aapt2: the package, version code and version name the APK really carries', () => {
  const out = "package: name='org.openbob.box' versionCode='7' versionName='0.2.0-dev' platformBuildVersionName='16'\nsdkVersion:'28'\n";
  expect(apkBadging(out)).toEqual({ name: 'org.openbob.box', versionCode: 7, versionName: '0.2.0-dev' });
  expect(apkBadging('')).toBeNull();
});

describe('targets', () => {
  test('local is the loopback stack only, with its service key', () => {
    expect(localTarget({ API_URL: 'http://127.0.0.1:54321', SERVICE_ROLE_KEY: 'svc' })).toEqual({ url: 'http://127.0.0.1:54321', key: 'svc' });
    expect(localTarget({ API_URL: 'http://localhost:54321/', SECRET_KEY: 'sec' })).toEqual({ url: 'http://localhost:54321', key: 'sec' });
    for (const API_URL of ['https://abc.supabase.co', 'http://192.0.2.4:54321', '', undefined]) {
      expect(() => localTarget({ API_URL, SERVICE_ROLE_KEY: 'svc' })).toThrow(/REFUSING/);
    }
    expect(() => localTarget({ API_URL: 'http://127.0.0.1:54321' })).toThrow(/service key/);
  });

  test('prod reads SUPABASE_URL and the secret or service role key from the environment, and names what is missing', () => {
    expect(prodTarget({ SUPABASE_URL: 'https://abc.supabase.co/', SUPABASE_SECRET_KEY: 'sb_secret' }))
      .toEqual({ url: 'https://abc.supabase.co', key: 'sb_secret' });
    expect(prodTarget({ SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' }).key).toBe('svc');
    expect(() => prodTarget({ SUPABASE_SECRET_KEY: 'sb_secret' })).toThrow(/SUPABASE_URL/);
    const noKey = () => prodTarget({ SUPABASE_URL: 'https://abc.supabase.co' });
    expect(noKey).toThrow(/SUPABASE_SECRET_KEY/);
    expect(noKey).toThrow(/doppler/);
  });
});

/** A storage fake: `answer(method, path)` returns [status, body]; every request is recorded. */
function fakeStore(answer) {
  const calls = [];
  const store = { url: 'http://127.0.0.1:54321', key: 'svc', fetch: async (url, init = {}) => {
    const path = url.replace('http://127.0.0.1:54321/storage/v1/', '');
    calls.push({ method: init.method ?? 'GET', path, headers: init.headers ?? {}, body: init.body });
    const [status, body] = answer(init.method ?? 'GET', path);
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  } };
  return { store, calls };
}
const MISSING = [400, { statusCode: '404', error: 'not_found', message: 'Object not found' }];
const RECORD = { version_code: 7, version_name: '0.2.0', size: 3, sha256: SHA, path: '7/bob-box-0.2.0.apk', notes: '' };
const RELEASE = { channel: 'dev', apkPath: '7/bob-box-0.2.0.apk', bytes: Buffer.from('apk'), record: RECORD };

describe('storage', () => {
  test('readChannel: none yet is null; a file is its JSON; any other failure throws', async () => {
    expect(await readChannel(fakeStore(() => MISSING).store, 'dev')).toBeNull();
    expect(await readChannel(fakeStore(() => [404, {}]).store, 'dev')).toBeNull();
    const { store, calls } = fakeStore(() => [200, RECORD]);
    expect(await readChannel(store, 'dev')).toEqual(RECORD);
    expect(calls[0]).toMatchObject({ method: 'GET', path: 'object/android-releases/channels/dev.json' });
    expect(calls[0].headers.Authorization).toBe('Bearer svc');
    await expect(readChannel(fakeStore(() => [500, {}]).store, 'dev')).rejects.toThrow(/HTTP 500/);
  });

  test('ensureBucket: keeps a private bucket, refuses a public one, creates a private one locally only', async () => {
    const exists = fakeStore(() => [200, { id: BUCKET, public: false }]);
    await ensureBucket(exists.store, 'local');
    expect(exists.calls.map((c) => c.method)).toEqual(['GET']);
    await expect(ensureBucket(fakeStore(() => [200, { id: BUCKET, public: true }]).store, 'local')).rejects.toThrow(/public/);
    const local = fakeStore((method) => (method === 'GET' ? [400, { statusCode: '404', error: 'Bucket not found' }] : [200, { name: BUCKET }]));
    await ensureBucket(local.store, 'local');
    expect(local.calls[1]).toMatchObject({ method: 'POST', path: 'bucket' });
    expect(JSON.parse(local.calls[1].body)).toEqual({ id: BUCKET, name: BUCKET, public: false });
    const prod = fakeStore(() => [400, { statusCode: '404', error: 'Bucket not found' }]);
    await expect(ensureBucket(prod.store, 'prod')).rejects.toThrow(/insert into storage\.buckets .*'android-releases'.*false/);
    expect(prod.calls.map((c) => c.method)).toEqual(['GET']);
  });

  test('publish: re-checks the channel, uploads the APK without overwrite, then writes the channel file last', async () => {
    const { store, calls } = fakeStore((method) => (method === 'GET' ? MISSING : [200, { Key: 'x' }]));
    await publish(store, RELEASE);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET object/android-releases/channels/dev.json',
      'POST object/android-releases/7/bob-box-0.2.0.apk', 'POST object/android-releases/channels/dev.json']);
    expect(calls[1].headers).toMatchObject({ 'x-upsert': 'false', 'content-type': 'application/vnd.android.package-archive' });
    expect(calls[2].headers).toMatchObject({ 'x-upsert': 'true', 'content-type': 'application/json' });
    expect(JSON.parse(Buffer.from(calls[2].body).toString('utf8'))).toEqual(RECORD);
  });

  test('publish: an APK already there is refused (releases are immutable) and the channel is left alone', async () => {
    const { store, calls } = fakeStore((method) => (method === 'GET' ? MISSING : [400, { statusCode: '409', error: 'Duplicate' }]));
    await expect(publish(store, RELEASE)).rejects.toThrow(/immutable/);
    expect(calls).toHaveLength(2);
  });

  test('publish: a channel that moved past this version meanwhile uploads nothing', async () => {
    const { store, calls } = fakeStore(() => [200, { ...RECORD, version_code: 9 }]);
    await expect(publish(store, RELEASE)).rejects.toThrow(/not greater/);
    expect(calls).toHaveLength(1);
  });

  test('publish: an APK over the upload limit says how to make it smaller', async () => {
    const { store } = fakeStore((method) => (method === 'GET' ? MISSING : [413, { statusCode: '413', error: 'Payload too large' }]));
    await expect(publish(store, RELEASE)).rejects.toThrow(/--abi/);
  });
});

const GH_REPO = 'suzworx/openbob';
const GH_TAG = 'android-dev';
const GH_ASSET = 'bob-box-7-0.2.0-dev.apk';
const LANDING = { versionCode: 7, versionName: '0.2.0-dev', notes: 'Bob smiles more', bytes: Buffer.from('apk-bytes'), sha256: SHA,
  commit: COMMIT };
const NO_WAIT = { sleep: async () => {} };

/** A GitHub fake: `answer(method, url, init)` returns [status, body]; every request is recorded. */
function fakeGithub(answer) {
  const calls = [];
  const github = {
    repo: GH_REPO, tag: 'android-{channel}', channel: 'dev', token: GITHUB_TOKEN, apiBase: 'https://api.test',
    uploadBase: 'https://uploads.test',
    fetch: async (url, init = {}) => {
      const parsed = new URL(url);
      const method = init.method ?? 'GET';
      calls.push({ method, path: parsed.pathname, search: parsed.search, headers: init.headers ?? {}, body: init.body });
      const [status, body] = answer(method, parsed, init);
      return new Response(body === undefined ? null : JSON.stringify(body), { status });
    },
  };
  return { github, calls };
}

const GH_TAG_PATH = `/repos/${GH_REPO}/releases/tags/${GH_TAG}`;
const GH_RELEASES_PATH = `/repos/${GH_REPO}/releases`;
const GH_UPLOAD_PATH = `${GH_RELEASES_PATH}/42/assets`;
const GH_ASSET_PATH = `/repos/${GH_REPO}/releases/assets/9`;
const isRoute = (method, path, wantedMethod, wantedPath) => method === wantedMethod && path === wantedPath;

function tagAnswer(state, release, create) {
  state.reads += 1;
  if (release !== null) return [200, release];
  if (create === 'race' && state.reads > 1) return [200, { id: 42, tag_name: GH_TAG, assets: [] }];
  return [404, { message: 'Not Found' }];
}

const createAnswer = (create) =>
  (create === 'race' ? [422, { message: 'already_exists' }] : [201, { id: 42, tag_name: GH_TAG, assets: [] }]);
const uploadAnswer = (status, asset) => [status, status === 201 ? asset : { message: 'refused' }];
const readBackAnswer = (status, asset) => [status, status === 200 ? asset : { message: 'boom' }];

/** The routes publishGithub uses for release 42, with one knob per failure the tests cover. */
function githubRoutes(options = {}) {
  const state = { reads: 0, readBacks: 0 };
  const { release = null, create = null, uploadStatus = 201, readBackStatus = 200,
    uploadAsset = { id: 9, name: GH_ASSET }, readBack = { id: 9, name: GH_ASSET, digest: `sha256:${SHA}` },
    readBackSequence = null } = options;
  return (method, url) => {
    const path = url.pathname;
    if (isRoute(method, path, 'GET', GH_TAG_PATH)) return tagAnswer(state, release, create);
    if (isRoute(method, path, 'POST', GH_RELEASES_PATH)) return createAnswer(create);
    if (isRoute(method, path, 'POST', GH_UPLOAD_PATH)) return uploadAnswer(uploadStatus, uploadAsset);
    if (isRoute(method, path, 'GET', GH_ASSET_PATH)) {
      if (readBackSequence !== null) return readBackSequence[Math.min(state.readBacks++, readBackSequence.length - 1)];
      return readBackAnswer(readBackStatus, readBack);
    }
    return [500, { message: 'unexpected' }];
  };
}

const callNames = (calls) => calls.map((call) => `${call.method} ${call.path}`);

describe('github publish', () => {
  test('creates a release with no tag, uploads the one APK, then reads its digest back', async () => {
    const { github, calls } = fakeGithub(githubRoutes());
    const result = await publishGithub(github, LANDING);
    expect(result).toMatchObject({ tag: GH_TAG, assetName: GH_ASSET });
    expect(result.asset.digest).toBe(`sha256:${SHA}`);
    expect(callNames(calls)).toEqual([
      `GET /repos/${GH_REPO}/releases/tags/${GH_TAG}`,
      `POST /repos/${GH_REPO}/releases`,
      `POST /repos/${GH_REPO}/releases/42/assets`,
      `GET /repos/${GH_REPO}/releases/assets/9`,
    ]);
    expect(calls[0].headers.Authorization).toBe(`Bearer ${GITHUB_TOKEN}`);
    expect(calls[0].headers.Accept).toBe('application/vnd.github+json');
    expect(JSON.parse(calls[1].body)).toMatchObject({ tag_name: GH_TAG, target_commitish: COMMIT, draft: false, prerelease: false });
    expect(calls[2].search).toBe(`?name=${GH_ASSET}`);
    expect(calls[2].headers['Content-Type']).toBe('application/vnd.android.package-archive');
    expect(Buffer.from(calls[2].body).toString('utf8')).toBe('apk-bytes');
  });

  test('uploads to the release the tag already has, when its APK is older', async () => {
    const { github, calls } = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [{ name: 'bob-box-6-0.1.0.apk' }] } }));
    await publishGithub(github, LANDING);
    expect(callNames(calls)).toEqual([
      `GET /repos/${GH_REPO}/releases/tags/${GH_TAG}`,
      `POST /repos/${GH_REPO}/releases/42/assets`,
      `GET /repos/${GH_REPO}/releases/assets/9`,
    ]);
  });

  test('refuses a version_code at or below the APK already on the tag, uploading nothing', async () => {
    const { github, calls } = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [{ name: GH_ASSET }] } }));
    await expect(publishGithub(github, LANDING)).rejects.toThrow(/not greater .*current 7/);
    expect(calls).toHaveLength(1);
  });

  test('handles a release created meanwhile (422) by reading it back, then uploading', async () => {
    const { github, calls } = fakeGithub(githubRoutes({ create: 'race' }));
    await publishGithub(github, LANDING);
    expect(callNames(calls)).toEqual([
      `GET /repos/${GH_REPO}/releases/tags/${GH_TAG}`,
      `POST /repos/${GH_REPO}/releases`,
      `GET /repos/${GH_REPO}/releases/tags/${GH_TAG}`,
      `POST /repos/${GH_REPO}/releases/42/assets`,
      `GET /repos/${GH_REPO}/releases/assets/9`,
    ]);
  });

  test('an existing asset (422), a locked release (409) or a GitHub failure (5xx) is a clear error', async () => {
    const cases = [
      [422, /HTTP 422.*already exists/],
      [409, /HTTP 409.*locked/],
      [500, /HTTP 500.*try again/],
    ];
    for (const [status, message] of cases) {
      const { github, calls } = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [] }, uploadStatus: status }));
      const error = await publishGithub(github, LANDING).catch((thrown) => thrown);
      expect(error.message, String(status)).toMatch(message);
      expect(error.message).not.toContain(GITHUB_TOKEN);
      expect(calls).toHaveLength(2);
    }
  });

  test('an unauthorized upload says the token needs Contents: write', async () => {
    const { github } = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [] }, uploadStatus: 403 }));
    await expect(publishGithub(github, LANDING)).rejects.toThrow(/HTTP 403.*Contents: write/);
  });

  test('a release that cannot be read, or an asset that cannot be read back, stops with the status', async () => {
    const unreadable = fakeGithub(() => [500, { message: 'boom' }]);
    await expect(publishGithub(unreadable.github, LANDING)).rejects.toThrow(/reading the GitHub release android-dev failed: HTTP 500: boom/);
    const unreadBack = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [] }, readBackStatus: 500 }));
    await expect(publishGithub(unreadBack.github, LANDING)).rejects.toThrow(/reading GitHub asset 9 back failed: HTTP 500/);
  });

  test('waits for GitHub to hash the asset: a missing digest is read again, then published', async () => {
    const readBackSequence = [[200, { id: 9, name: GH_ASSET }], [200, { id: 9, name: GH_ASSET, digest: `sha256:${SHA}` }]];
    const { github, calls } = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [] }, readBackSequence }));
    const waits = [];
    const result = await publishGithub(github, LANDING, { sleep: async (ms) => { waits.push(ms); } });
    expect(result.asset.digest).toBe(`sha256:${SHA}`);
    expect(waits).toEqual([500]);
    expect(calls.filter((call) => call.method === 'GET' && call.path === GH_ASSET_PATH)).toHaveLength(2);
  });

  test('the asset read back must carry the APK\'s digest; after three reads without one it refuses', async () => {
    const missing = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [] }, readBack: { id: 9, name: GH_ASSET } }));
    const waits = [];
    await expect(publishGithub(missing.github, LANDING, { sleep: async (ms) => { waits.push(ms); } }))
      .rejects.toThrow(/no sha256 digest/);
    expect(waits).toEqual([500, 500]);
    expect(missing.calls.filter((call) => call.method === 'GET' && call.path === GH_ASSET_PATH)).toHaveLength(3);
    const different = fakeGithub(githubRoutes({ release: { id: 42, tag_name: GH_TAG, assets: [] },
      readBack: { id: 9, name: GH_ASSET, digest: `sha256:${'b'.repeat(64)}` } }));
    await expect(publishGithub(different.github, LANDING, NO_WAIT)).rejects.toThrow(/not the APK's/);
  });

  test('refuses to publish without the local HEAD commit, uploading nothing', async () => {
    const { github, calls } = fakeGithub(githubRoutes());
    await expect(publishGithub(github, { ...LANDING, commit: undefined })).rejects.toThrow(/target_commitish/);
    expect(calls).toHaveLength(0);
  });

  test('a create refused with 422 for another reason names the status, and does not upload', async () => {
    const calls = [];
    const github = { repo: GH_REPO, tag: 'android-{channel}', channel: 'dev', token: GITHUB_TOKEN, apiBase: 'https://api.test',
      uploadBase: 'https://uploads.test', fetch: async (url, init = {}) => {
        const path = new URL(url).pathname;
        const method = init.method ?? 'GET';
        calls.push(`${method} ${path}`);
        if (method === 'GET') return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(JSON.stringify({ message: 'already_exists' }), { status: 422 });
      } };
    await expect(publishGithub(github, LANDING)).rejects.toThrow(/creating the GitHub release android-dev failed: HTTP 422/);
    expect(calls).toEqual([`GET /repos/${GH_REPO}/releases/tags/${GH_TAG}`, `POST /repos/${GH_REPO}/releases`,
      `GET /repos/${GH_REPO}/releases/tags/${GH_TAG}`]);
  });
});

/** The CLI with an empty PATH and no Supabase or keystore variables, so anything it tried to run or reach would fail. */
function cli(args, extra = {}) {
  const env = { PATH: '', SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SECRET_KEY: 'unused', ...extra };
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
}
/** Placeholder keystore variables: a dry run checks only that they are set and that the keystore names a file. */
const KEYSTORE = { BOB_ANDROID_KEYSTORE: script, BOB_ANDROID_KEYSTORE_PASSWORD: 'x', BOB_ANDROID_KEY_ALIAS: 'x',
  BOB_ANDROID_KEY_PASSWORD: 'x' };
const stamp = (file) => (existsSync(file) ? statSync(file).mtimeMs : null);

describe('release.mjs --dry-run', () => {
  test('prints the plan and touches nothing', () => {
    const before = [stamp(resolve(outputs, 'debug/app-debug.apk')), stamp(resolve(outputs, 'release/app-release.apk'))];
    const run = cli([...MIN, '--version-code', '7', '--abi', 'arm64-v8a', '--debug-key', '--dry-run']);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('$ gradlew assembleDebug -PbobVersionCode=7 -PbobVersionName=0.2.0-dev -PbobAbi=arm64-v8a');
    expect(run.stdout).toContain('android-releases/7/bob-box-0.2.0-dev.apk');
    expect(run.stdout).toContain('android-releases/channels/dev.json');
    expect(run.stdout).toContain('dry run done');
    expect([stamp(resolve(outputs, 'debug/app-debug.apk')), stamp(resolve(outputs, 'release/app-release.apk'))]).toEqual(before);
  });

  test('a production dry run prints the plan without reaching Supabase', () => {
    const run = cli([...MIN, '--version-code', '7', '--target', 'prod', '--yes-prod', '--dry-run'], KEYSTORE);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('production');
    expect(run.stdout).toContain('$ gradlew assembleRelease');
    expect(run.stdout).not.toContain('127.0.0.1');
  });

  test('--debug-key --target prod stops before anything, saying production takes the release keystore', () => {
    const run = cli([...MIN, '--version-code', '7', '--debug-key', '--target', 'prod', '--yes-prod', '--dry-run'], KEYSTORE);
    expect(run.status).not.toBe(0);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/^release: --debug-key .*--target prod/);
  });

  test('a release build without the keystore variables stops before anything, naming them', () => {
    const run = cli([...MIN, '--version-code', '7', '--dry-run']);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/^release: .*BOB_ANDROID_KEYSTORE/);
  });

  test('a GitHub proof dry run prints the tag and asset, and never the token', () => {
    const run = cli([...MIN, '--version-code', '7', '--debug-key', '--proof', '--target', 'github', '--tag', 'bob-android', '--dry-run'],
      { GITHUB_TOKEN });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`GitHub release bob-android on ${DEFAULT_GITHUB_REPO}`);
    expect(run.stdout).toContain(`bob-box-7-0.2.0-dev.apk`);
    expect(run.stdout).toContain('dry run done');
    expect(run.stdout).not.toContain(GITHUB_TOKEN);
  });

  test('a proof tag allows a debug-key GitHub dry run without --proof; the tag resolves {channel}', () => {
    const run = cli([...MIN, '--version-code', '7', '--debug-key', '--target', 'github', '--tag', 'android-proof-{channel}', '--dry-run']);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('GitHub release android-proof-dev');
    expect(run.stdout).toContain('$ gradlew assembleDebug');
  });

  test('a release-key GitHub dry run needs no token and never reaches the local Supabase', () => {
    const run = cli([...MIN, '--version-code', '7', '--target', 'github', '--tag', 'android-{channel}', '--dry-run'], KEYSTORE);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('GitHub release android-dev');
    expect(run.stdout).toContain('$ gradlew assembleRelease');
    expect(run.stdout).not.toContain('127.0.0.1');
  });

  test('a GitHub debug build on a non-proof tag stops before anything', () => {
    const run = cli([...MIN, '--version-code', '7', '--debug-key', '--target', 'github', '--tag', 'bob-android', '--dry-run']);
    expect(run.status).not.toBe(0);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/^release: --debug-key .*android-proof/);
  });

  // Row 27.1 (D18): a roll-forward re-releases the last good build with a higher version code. The dry run shows the
  // ref and the model source and touches nothing: no worktree, no build, no GitHub call.
  test('a roll-forward dry run prints the ref and the model source, and creates no worktree', () => {
    const ref = 'd'.repeat(40);
    const run = cli([...MIN, '--version-code', '1501', '--roll-forward', ref, '--debug-key', '--proof',
      '--target', 'github', '--tag', 'bob-android', '--dry-run']);
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`from ref ${ref}`);
    expect(run.stdout).toContain('a roll-forward of the last good build');
    expect(run.stdout).toContain(`pinned to ${ref}`);
    expect(run.stdout).toContain('-PbobRepo=');
    expect(run.stdout).toContain('$ gradlew assembleDebug');
    expect(run.stdout).toContain('dry run done');
    expect(run.stdout).not.toContain('bob-roll-forward-');
  });

  test('a GitHub publish without GITHUB_TOKEN or GH_TOKEN stops before the build, naming both', () => {
    const run = cli([...MIN, '--version-code', '7', '--debug-key', '--proof', '--target', 'github', '--tag', 'bob-android']);
    expect(run.status).not.toBe(0);
    expect(run.stdout).toBe('');
    expect(run.stderr).toMatch(/^release: --target github needs GITHUB_TOKEN or GH_TOKEN/);
  });

  test('bad options stop with the usage line', () => {
    const run = cli(['--channel', 'dev']);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('usage: release.mjs');
  });
});
