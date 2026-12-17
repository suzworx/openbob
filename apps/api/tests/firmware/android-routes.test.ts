/** GET /v2/app/android on the real local Postgres (device bearer, firmware channel) over a real HTTP socket, with
 *  Supabase Storage mocked at the fetch seam. */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAndroidReleaseRouter, releaseSourceFromEnv } from '../../src/firmware/android-http.ts';
import { clearAndroidHalt, setAndroidHalt } from '../../src/firmware/android-health.ts';
import { androidReleasesFromEnv } from '../../src/firmware/android-releases.ts';
import { githubReleasesFromEnv } from '../../src/firmware/github-releases.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const SUPABASE = 'http://supabase.test';
const token = `bobd_${randomBytes(32).toString('base64url')}`;
const STABLE = { version_code: 4, version_name: '0.2.0', size: 1234, sha256: 'b'.repeat(64), path: '4/bob-box-0.2.0.apk', notes: 'Bob got faster.' };
const BETA = { ...STABLE, version_code: 5, version_name: '0.3.0-beta', path: '5/bob-box-0.3.0-beta.apk' };

const GITHUB_TOKEN = 'test-github-token';
const GITHUB_REPO = 'suzworx/Bob';
const GITHUB_TAG = 'android-4';
const GITHUB_APK = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x00]);
const GITHUB_SHA = createHash('sha256').update(GITHUB_APK).digest('hex');
const GITHUB_SIGNED = 'https://release-assets.githubusercontent.com/github-production-release-asset/bob-box.apk?token=signed';
const GITHUB_RELEASE = {
  tag_name: GITHUB_TAG, body: 'Bob got faster from GitHub.',
  assets: [{ id: 77, name: 'bob-box-4-0.2.0.apk', size: GITHUB_APK.length, digest: `sha256:${GITHUB_SHA}` }],
};
type GitHubMode = 'redirect' | 'stream' | 'missing' | 'bad-json' | 'error';
interface GitHubCall { url: string; authorization: string; accept: string }
let githubMode: GitHubMode = 'redirect';
let githubCalls: GitHubCall[] = [];
let githubServer: Server | undefined;
let githubBase = '';

const realFetch = globalThis.fetch;
type Files = Record<string, () => Response>;
let files: Files = {};
let storageCalls: string[] = [];

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const notFound = (): Response => json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400);

/** Storage: a channel file GET answers from `files`; a sign POST answers a signed path for the APK. */
function storage(url: string, init: RequestInit): Response {
  const path = url.slice(`${SUPABASE}/storage/v1/`.length);
  storageCalls.push(`${init.method ?? 'GET'} ${path}`);
  const sign = /^object\/sign\/android-releases\/(.+)$/.exec(path);
  if (sign !== null && init.method === 'POST') return json({ signedURL: `/object/sign/android-releases/${sign[1]}?token=t` });
  return (files[path] ?? notFound)();
}

const journaled = (log: { mock: { calls: unknown[][] } }, event: string): Array<Record<string, unknown>> =>
  log.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.includes(`"${event}"`))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** A fake GitHub API: the release by tag, the asset endpoint (a redirect or the bytes), and the signed URL. */
async function startGithub(): Promise<void> {
  githubCalls = [];
  const server = createServer((request, response) => {
    const url = request.url ?? '';
    githubCalls.push({
      url, authorization: request.headers.authorization ?? '', accept: request.headers.accept ?? '',
    });
    if (url === `/repos/${GITHUB_REPO}/releases/tags/${GITHUB_TAG}`) {
      if (githubMode === 'missing') return void response.writeHead(404).end();
      if (githubMode === 'error') return void response.writeHead(500).end();
      response.setHeader('content-type', 'application/json');
      return void response.end(githubMode === 'bad-json' ? '{' : JSON.stringify(GITHUB_RELEASE));
    }
    if (url === `/repos/${GITHUB_REPO}/releases/assets/77`) {
      if (githubMode === 'redirect') return void response.writeHead(302, { location: GITHUB_SIGNED }).end();
      response.writeHead(200, { 'content-type': 'application/vnd.android.package-archive', 'content-length': String(GITHUB_APK.length) });
      return void response.end(GITHUB_APK);
    }
    response.writeHead(404).end();
  });
  githubServer = server;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  githubBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stopGithub(): Promise<void> {
  const server = githubServer;
  githubServer = undefined;
  if (server === undefined) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('Bob box release route', () => {
  let pg: TestDb;
  let db: Db;
  let close = (): void => undefined;
  let base = '';
  let deviceId = '';
  let log: ReturnType<typeof vi.spyOn>;

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);
  const listen = async (router: express.Router): Promise<{ url: string; close: () => void }> => {
    const app = express();
    app.use('/v2/app/android', router);
    const listening = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => listening.once('listening', resolve));
    return { url: `http://127.0.0.1:${(listening.address() as AddressInfo).port}`, close: () => listening.close() };
  };
  const get = (query: string, bearer: string | null = token, at = base): Promise<Response> =>
    realFetch(`${at}/v2/app/android${query}`, { headers: bearer === null ? {} : { Authorization: `Bearer ${bearer}` } });

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    const { userId } = await addAccount(pg);
    const [row] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'box', 'portal', '0.1.0', $2) returning id`,
      [userId, createHash('sha256').update(token).digest()],
    );
    deviceId = row?.id ?? '';
  }, 120_000);

  afterAll(async () => {
    await closeTestDb(pg);
  });

  beforeEach(async () => {
    vi.stubEnv('BOB_PUBLIC_API_URL', '');
    vi.stubEnv('BOB_OTA_GITHUB_REPO', '');
    vi.stubEnv('BOB_OTA_GITHUB_TAG', '');
    vi.stubEnv('GITHUB_RELEASES_TOKEN', '');
    // A fresh router per test: each starts with an empty 60 s channel cache.
    const releases = androidReleasesFromEnv({ SUPABASE_URL: SUPABASE, SUPABASE_SECRET_KEY: 'test-only-key' });
    ({ url: base, close } = await listen(createAndroidReleaseRouter({ getDb: async () => db, releases })));
    storageCalls = [];
    files = { 'object/android-releases/channels/stable.json': () => json(STABLE), 'object/android-releases/channels/beta.json': () => json(BETA) };
    for (const channel of ['dev', 'beta', 'stable'] as const) await clearAndroidHalt(db, channel);
    vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> =>
      String(input).startsWith(SUPABASE) ? storage(String(input), init) : realFetch(input, init));
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    close();
    await stopGithub();
    githubMode = 'redirect';
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    log.mockRestore();
  });

  it('offers a newer release on the device channel with a signed URL, and journals ids and numbers only', async () => {
    const response = await get('?version_code=3');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version_code: 4, version_name: '0.2.0', size: 1234, sha256: 'b'.repeat(64), notes: 'Bob got faster.',
      url: `${SUPABASE}/storage/v1/object/sign/android-releases/4/bob-box-0.2.0.apk?token=t`,
    });
    expect(storageCalls).toEqual(['GET object/android-releases/channels/stable.json', 'POST object/sign/android-releases/4/bob-box-0.2.0.apk']);
    expect(journaled(log, 'v2.app_release_offered')).toEqual([
      expect.objectContaining({ device_id: deviceId, channel: 'stable', version_code: 4, from_version_code: 3 }),
    ]);
  });

  it('answers 204 when the channel release is not newer, and journals v2.app_release_current', async () => {
    for (const installed of ['4', '9']) {
      const response = await get(`?version_code=${installed}`);
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
    }
    expect(storageCalls.filter((call) => call.startsWith('POST'))).toEqual([]);
    expect(journaled(log, 'v2.app_release_current')).toEqual([
      expect.objectContaining({ device_id: deviceId, channel: 'stable' }),
      expect.objectContaining({ device_id: deviceId, channel: 'stable' }),
    ]);
  });

  // Row 27.1 (D18): a failed post-install health marks the build bad; the box is never offered it again, and the journal
  // says why (ids, code and the bounded reason only). A newer release supersedes the marker; a stale one does not hide it.
  it('answers 204 and journals the reason for a halted release, even when it is newer than the installed build', async () => {
    await setAndroidHalt(db, 'stable', { versionCode: 4, reason: 'health_failed', lastGood: { versionCode: 3, versionName: '0.1.3' } });
    const response = await get('?version_code=1');
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(storageCalls.filter((call) => call.startsWith('POST'))).toEqual([]);
    expect(journaled(log, 'v2.app_release_halted')).toEqual([
      expect.objectContaining({
        device_id: deviceId, channel: 'stable', release_source: 'storage', version_code: 4, halted_version_code: 4, reason: 'health_failed',
      }),
    ]);
    expect(journaled(log, 'v2.app_release_offered')).toEqual([]);
  });

  it('offers a release newer than the halted code, and a stale marker hides nothing', async () => {
    // beta's release is 5; a halt on 4 no longer applies, so beta boxes are offered 5.
    await setAndroidHalt(db, 'beta', { versionCode: 4, reason: 'operator', lastGood: null });
    await admin(`update bob.devices set fw_channel = 'beta' where id = $1::uuid`, [deviceId]);
    const beta = await get('?version_code=4');
    expect(beta.status).toBe(200);
    expect(await beta.json()).toMatchObject({ version_code: 5, version_name: '0.3.0-beta' });
    await admin(`update bob.devices set fw_channel = 'stable' where id = $1::uuid`, [deviceId]);
    // A stale marker below stable's release is no reason to hide the release.
    await setAndroidHalt(db, 'stable', { versionCode: 3, reason: 'operator', lastGood: null });
    expect((await get('?version_code=1')).status).toBe(200);
    expect(journaled(log, 'v2.app_release_halted')).toEqual([]);
  });

  it('fails closed when the halt store cannot be read: 503 releases_unavailable, never an offer', async () => {
    const halts = { get: async (): Promise<never> => Promise.reject(new Error('store down')) };
    const failing = await listen(createAndroidReleaseRouter({
      getDb: async () => db,
      releases: androidReleasesFromEnv({ SUPABASE_URL: SUPABASE, SUPABASE_SECRET_KEY: 'test-only-key' }),
      halts,
    }));
    try {
      const response = await get('?version_code=1', token, failing.url);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: { code: 'releases_unavailable' } });
      expect(journaled(log, 'v2.app_release_unavailable')).toEqual([
        expect.objectContaining({ reason: 'halt_unavailable', channel: 'stable', release_source: 'storage' }),
      ]);
      expect(journaled(log, 'v2.app_release_offered')).toEqual([]);
    } finally {
      failing.close();
    }
  });

  it('reads the device firmware channel, and answers 204 for a channel with no file', async () => {
    await admin(`update bob.devices set fw_channel = 'beta' where id = $1::uuid`, [deviceId]);
    const beta = await get('?version_code=4');
    expect(beta.status).toBe(200);
    expect(await beta.json()).toMatchObject({ version_code: 5, version_name: '0.3.0-beta' });
    await admin(`update bob.devices set fw_channel = 'dev' where id = $1::uuid`, [deviceId]);
    expect((await get('?version_code=0')).status).toBe(204);
    expect(journaled(log, 'v2.app_release_current')).toEqual([expect.objectContaining({ device_id: deviceId, channel: 'dev' })]);
    await admin(`update bob.devices set fw_channel = 'stable' where id = $1::uuid`, [deviceId]);
  });

  it('answers 400 for a missing or malformed version_code', async () => {
    const queries = ['', '?version_code=', '?version_code=abc', '?version_code=-1', '?version_code=1.5', '?version_code=01',
      '?version_code=1&version_code=2', '?version_code=99999999999'];
    for (const query of queries) {
      const response = await get(query);
      expect(response.status, query).toBe(400);
      expect(await response.json()).toEqual({ error: { code: 'invalid_version_code' } });
    }
    expect(storageCalls).toEqual([]);
  });

  it('answers 401 without a valid, active device token', async () => {
    for (const bearer of [null, 'not-a-device-token', `bobd_${randomBytes(32).toString('base64url')}`]) {
      const response = await get('?version_code=1', bearer);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: { code: 'unauthorized' } });
    }
    await admin('update bob.devices set revoked_at = now() where id = $1::uuid', [deviceId]);
    expect((await get('?version_code=1')).status).toBe(401);
    await admin('update bob.devices set revoked_at = null where id = $1::uuid', [deviceId]);
    expect(storageCalls).toEqual([]);
  });

  it('answers 503 releases_unavailable for a bad channel file or a Storage failure, journaling the reason', async () => {
    files['object/android-releases/channels/stable.json'] = () => json({ ...STABLE, sha256: 'not-a-hash' });
    const bad = await get('?version_code=1');
    expect(bad.status).toBe(503);
    expect(await bad.json()).toEqual({ error: { code: 'releases_unavailable' } });
    files['object/android-releases/channels/beta.json'] = () => json({ error: 'boom' }, 500);
    await admin(`update bob.devices set fw_channel = 'beta' where id = $1::uuid`, [deviceId]);
    expect((await get('?version_code=1')).status).toBe(503);
    await admin(`update bob.devices set fw_channel = 'stable' where id = $1::uuid`, [deviceId]);
    expect(journaled(log, 'v2.app_release_unavailable')).toEqual([
      expect.objectContaining({ reason: 'invalid_channel_file', channel: 'stable', status: 200 }),
      expect.objectContaining({ reason: 'storage_failed', channel: 'beta', status: 500 }),
    ]);
  });

  it('answers 503 when no Supabase key is configured, journaling that once without crashing', async () => {
    const unconfigured = await listen(createAndroidReleaseRouter({ getDb: async () => db, releases: null }));
    try {
      for (let i = 0; i < 2; i += 1) {
        const response = await get('?version_code=1', token, unconfigured.url);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: { code: 'releases_unavailable' } });
      }
      expect((await get('?version_code=1', null, unconfigured.url)).status).toBe(401);
      expect(journaled(log, 'v2.app_release_unavailable')).toEqual([expect.objectContaining({ reason: 'not_configured' })]);
      expect(storageCalls).toEqual([]);
    } finally {
      unconfigured.close();
    }
  });

  const github = (env: Record<string, string> = {}) => githubReleasesFromEnv(
    { BOB_OTA_GITHUB_REPO: GITHUB_REPO, BOB_OTA_GITHUB_TAG: GITHUB_TAG, GITHUB_RELEASES_TOKEN: GITHUB_TOKEN, ...env },
    { apiBase: githubBase },
  );
  const useGithub = async (env: Record<string, string> = {}): Promise<void> => {
    close();
    ({ url: base, close } = await listen(createAndroidReleaseRouter({ getDb: async () => db, releases: github(env) })));
  };

  const partialGithub: Array<[string, string[]]> = [
    ['repo only', ['BOB_OTA_GITHUB_REPO']],
    ['tag only', ['BOB_OTA_GITHUB_TAG']],
    ['token only', ['GITHUB_RELEASES_TOKEN']],
    ['repo and tag', ['BOB_OTA_GITHUB_REPO', 'BOB_OTA_GITHUB_TAG']],
  ];
  const GITHUB_ENV: Record<string, string> = {
    BOB_OTA_GITHUB_REPO: GITHUB_REPO, BOB_OTA_GITHUB_TAG: GITHUB_TAG, GITHUB_RELEASES_TOKEN: GITHUB_TOKEN,
  };

  it('selects Storage when no GitHub variable is set, and GitHub only when all three are', () => {
    vi.stubEnv('SUPABASE_URL', SUPABASE);
    vi.stubEnv('SUPABASE_SECRET_KEY', 'test-only-key');
    expect(releaseSourceFromEnv()?.source).toBe('storage');
    for (const [name, value] of Object.entries(GITHUB_ENV)) vi.stubEnv(name, value);
    expect(releaseSourceFromEnv()?.source).toBe('github');
  });

  it.each(partialGithub)('answers 503 not_configured for a partial GitHub config (%s) and never fetches Storage', async (_label, names) => {
    for (const name of names) {
      const value = GITHUB_ENV[name];
      if (value !== undefined) vi.stubEnv(name, value);
    }
    vi.stubEnv('SUPABASE_URL', SUPABASE);
    vi.stubEnv('SUPABASE_SECRET_KEY', 'test-only-key');
    const releases = releaseSourceFromEnv();
    expect(releases).toBeNull();
    close();
    ({ url: base, close } = await listen(createAndroidReleaseRouter({ getDb: async () => db, releases })));
    const response = await get('?version_code=3');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'releases_unavailable' } });
    expect(storageCalls).toEqual([]);
    expect(journaled(log, 'v2.app_release_unavailable')).toEqual([expect.objectContaining({ reason: 'not_configured' })]);
  });

  it('offers a GitHub release with its signed asset link, sending the read-only token only to the API', async () => {
    githubMode = 'redirect';
    await startGithub();
    await useGithub();
    const response = await get('?version_code=3');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version_code: 4, version_name: '0.2.0', size: GITHUB_APK.length, sha256: GITHUB_SHA,
      notes: 'Bob got faster from GitHub.', url: GITHUB_SIGNED,
    });
    expect(githubCalls).toEqual([
      expect.objectContaining({
        url: `/repos/${GITHUB_REPO}/releases/tags/${GITHUB_TAG}`, authorization: `Bearer ${GITHUB_TOKEN}`,
        accept: 'application/vnd.github+json',
      }),
      expect.objectContaining({
        url: `/repos/${GITHUB_REPO}/releases/assets/77`, authorization: `Bearer ${GITHUB_TOKEN}`,
        accept: 'application/octet-stream',
      }),
    ]);
    expect(journaled(log, 'v2.app_release_offered')).toEqual([
      expect.objectContaining({ release_source: 'github', version_code: 4, from_version_code: 3 }),
    ]);
    const lines = JSON.stringify(log.mock.calls);
    expect(lines).not.toContain(GITHUB_TOKEN);
    expect(lines).not.toContain(githubBase);
    expect(lines).not.toContain(GITHUB_SIGNED);
    expect(lines).not.toContain(GITHUB_SHA);
  });

  // Row 27.1: the halt applies whatever the source, so a bad GitHub release is not offered either.
  it('answers 204 for a halted GitHub release, journaling the source and the reason', async () => {
    githubMode = 'redirect';
    await startGithub();
    await useGithub();
    await setAndroidHalt(db, 'stable', { versionCode: 4, reason: 'operator', lastGood: null });
    const response = await get('?version_code=3');
    expect(response.status).toBe(204);
    expect(journaled(log, 'v2.app_release_halted')).toEqual([
      expect.objectContaining({
        channel: 'stable', release_source: 'github', version_code: 4, halted_version_code: 4, reason: 'operator',
      }),
    ]);
    expect(journaled(log, 'v2.app_release_offered')).toEqual([]);
  });

  it('streams the APK when GitHub answers without a redirect, and the box link needs no token', async () => {
    githubMode = 'stream';
    await startGithub();
    await useGithub();
    const offer = await get('?version_code=3');
    expect(offer.status).toBe(200);
    const body = await offer.json() as { url: string };
    expect(body.url.startsWith(`${base}/v2/app/android/download?token=`)).toBe(true);
    const download = await realFetch(body.url);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).equals(GITHUB_APK)).toBe(true);
    expect(githubCalls.at(-1)).toMatchObject({ authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/octet-stream' });
    expect(journaled(log, 'v2.app_release_download')).toEqual([
      expect.objectContaining({ release_source: 'github', status: 'completed', bytes: GITHUB_APK.length }),
    ]);
  });

  it('validates the fallback origin and never trusts X-Forwarded-Host', async () => {
    githubMode = 'stream';
    await startGithub();
    await useGithub();

    const forwarded = await realFetch(`${base}/v2/app/android?version_code=3`, {
      headers: { Authorization: `Bearer ${token}`, 'x-forwarded-host': 'evil.test' },
    });
    expect(forwarded.status).toBe(200);
    const forwardedBody = await forwarded.json() as { url: string };
    expect(forwardedBody.url.startsWith(`${base}/v2/app/android/download?token=`)).toBe(true);

    vi.stubEnv('BOB_PUBLIC_API_URL', 'https://evil.test/path');
    const invalid = await get('?version_code=3');
    expect(invalid.status).toBe(503);
    expect(await invalid.json()).toEqual({ error: { code: 'releases_unavailable' } });
    expect(journaled(log, 'v2.app_release_unavailable').at(-1)).toMatchObject({ reason: 'invalid_release' });

    vi.stubEnv('BOB_PUBLIC_API_URL', 'https://api.example.test');
    const configured = await get('?version_code=3');
    expect(configured.status).toBe(200);
    const configuredBody = await configured.json() as { url: string };
    expect(configuredBody.url.startsWith('https://api.example.test/v2/app/android/download?token=')).toBe(true);
  });

  it('rate-limits the public download link per IP, before it streams anything', async () => {
    await useGithub();
    const download = (): Promise<Response> => realFetch(`${base}/v2/app/android/download?token=not-a-link`);
    for (let i = 0; i < 60; i += 1) expect((await download()).status).toBe(403);
    const limited = await download();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: { code: 'rate_limited' } });
    expect(journaled(log, 'v2.rate_limited')).toEqual([expect.objectContaining({ route: '/v2/app/android/download' })]);
  });

  it('answers 204 when the GitHub release does not exist', async () => {
    githubMode = 'missing';
    await startGithub();
    await useGithub();
    const response = await get('?version_code=3');
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(journaled(log, 'v2.app_release_current')).toEqual([expect.objectContaining({ release_source: 'github' })]);
  });

  it('answers 503 not_configured when the GitHub token is missing', async () => {
    await useGithub({ GITHUB_RELEASES_TOKEN: '' });
    const response = await get('?version_code=3');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'releases_unavailable' } });
    expect(journaled(log, 'v2.app_release_unavailable')).toEqual([expect.objectContaining({ reason: 'not_configured' })]);
  });

  it('answers 503 for bad GitHub JSON or a bad status, journaling the reason', async () => {
    githubMode = 'bad-json';
    await startGithub();
    await useGithub();
    expect((await get('?version_code=3')).status).toBe(503);
    githubMode = 'error';
    expect((await get('?version_code=3')).status).toBe(503);
    expect(journaled(log, 'v2.app_release_unavailable')).toEqual([
      expect.objectContaining({ reason: 'invalid_release', release_source: 'github', status: 200 }),
      expect.objectContaining({ reason: 'github_failed', release_source: 'github', status: 500 }),
    ]);
  });
});
