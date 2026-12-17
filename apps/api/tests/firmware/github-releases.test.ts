/** The GitHub Releases source (firmware/github-releases.ts) against a fake GitHub API at the fetch seam. No live
 *  GitHub call: the redirect, the stream fallback, the release parse, the link token and every failure are local. */
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLinkToken, githubReleasesFromEnv, isAllowedAssetLocation, LINK_TTL_MS, linkKey, recordForRelease, tagForChannel, verifyLinkToken,
} from '../../src/firmware/github-releases.ts';
import { AndroidReleaseError, type AndroidRelease } from '../../src/firmware/android-releases.ts';

const REPO = 'suzworx/Bob';
const TAG = 'android-4';
const TOKEN = `github_pat_${'t'.repeat(24)}`;
const API = 'https://api.github.test';
const SIGNED = 'https://release-assets.githubusercontent.com/github-production-release-asset/1/bob-box.apk?token=signed';
const SHA = 'a'.repeat(64);
const APK = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x00]);
const NOW = 1_700_000_000_000;

const releaseJson = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  tag_name: TAG,
  body: 'Bob got faster.',
  assets: [{ id: 11, name: 'bob-box-4-0.2.0.apk', size: APK.length, digest: `sha256:${SHA}`, content_type: 'application/vnd.android.package-archive' }],
  ...overrides,
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call { url: string; method: string; headers: Record<string, string>; redirect: RequestInit['redirect'] }
let calls: Call[] = [];
let reply: (call: Call) => Response | Promise<Response> = () => json(releaseJson());
let now = NOW;

const fakeFetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
  const call: Call = {
    url: String(input), method: init.method ?? 'GET', redirect: init.redirect,
    headers: Object.fromEntries(new Headers(init.headers).entries()),
  };
  calls.push(call);
  return reply(call);
};

const source = (env: Record<string, string> = {}, options: { now?: () => number } = {}): NonNullable<ReturnType<typeof githubReleasesFromEnv>> => {
  const releases = githubReleasesFromEnv(
    { BOB_OTA_GITHUB_REPO: REPO, BOB_OTA_GITHUB_TAG: TAG, GITHUB_RELEASES_TOKEN: TOKEN, ...env },
    { apiBase: API, fetch: fakeFetch, now: options.now ?? (() => now) },
  );
  if (releases === null) throw new Error('expected a configured GitHub source');
  return releases;
};

const latest = async (options: { now?: () => number } = {}): Promise<AndroidRelease> => {
  const release = await source({}, options).latest('stable');
  if (release === null) throw new Error('expected a release');
  return release;
};

const failure = async (promise: Promise<unknown>): Promise<{ reason: string; status: number }> => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(AndroidReleaseError);
  const { reason, status } = error as AndroidReleaseError;
  return { reason, status };
};

/** The minimum Express response the streaming method uses; a PassThrough collects the bytes. */
const sink = (): { response: import('express').Response; bytes: () => Buffer } => {
  const stream = new PassThrough() as PassThrough & { status: () => unknown; set: () => unknown };
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.status = () => stream;
  stream.set = () => stream;
  return { response: stream as unknown as import('express').Response, bytes: () => Buffer.concat(chunks) };
};

const download = async (token: string, response: import('express').Response, signal: AbortSignal): Promise<void> => {
  const releases = source();
  if (releases.download === undefined) throw new Error('expected a GitHub download method');
  await releases.download(token, response, signal);
};

beforeEach(() => {
  calls = [];
  reply = () => json(releaseJson());
  now = NOW;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GitHub release record', () => {
  it('reads one APK named bob-box-<version_code>-<version_name>.apk', () => {
    expect(recordForRelease(releaseJson() as never)).toEqual({
      version_code: 4, version_name: '0.2.0', size: APK.length, sha256: SHA, path: 'bob-box-4-0.2.0.apk',
      notes: 'Bob got faster.', asset_id: 11,
    });
  });

  it('takes the version code from the tag when the asset name carries only the version name', () => {
    const release = releaseJson({
      tag_name: 'android-1462',
      assets: [{ id: 12, name: 'bob-box-0.2.0.apk', size: 10, digest: `sha256:${SHA}` }],
    });
    expect(recordForRelease(release as never)).toMatchObject({ version_code: 1462, version_name: '0.2.0', asset_id: 12 });
  });

  it('offers nothing for a release with no APK, and refuses an unverifiable or ambiguous one', () => {
    expect(recordForRelease({ tag_name: TAG, assets: [] } as never)).toBeNull();
    expect(recordForRelease({ tag_name: TAG, assets: [{ id: 1, name: 'notes.txt', size: 1 }] } as never)).toBeNull();
    expect(() => recordForRelease({ tag_name: TAG, assets: [{ id: 1, name: 'bob-box-4-0.2.0.apk', size: 1 }] } as never))
      .toThrow(AndroidReleaseError);
    expect(() => recordForRelease({ tag_name: TAG, assets: [
      { id: 1, name: 'bob-box-4-0.2.0.apk', size: 1, digest: `sha256:${SHA}` },
      { id: 2, name: 'bob-box-5-0.3.0.apk', size: 1, digest: `sha256:${SHA}` },
    ] } as never)).toThrow(AndroidReleaseError);
    expect(() => recordForRelease({ tag_name: 'v0.2.0', assets: [{ id: 1, name: 'bob-box-0.2.0.apk', size: 1, digest: `sha256:${SHA}` }] } as never))
      .toThrow(AndroidReleaseError);
  });

  it('maps {channel} in the tag and leaves a fixed tag alone', () => {
    expect(tagForChannel('android-{channel}', 'beta')).toBe('android-beta');
    expect(tagForChannel('android-4', 'beta')).toBe('android-4');
  });
});

describe('GitHub link and redirect safety', () => {
  it('mints a five-minute link bound to the asset and rejects expiry, tampering and another key', () => {
    const key = linkKey(TOKEN);
    const token = createLinkToken(11, key, NOW);
    expect(verifyLinkToken(token, key, NOW)).toEqual({ assetId: 11, expires: NOW + LINK_TTL_MS });
    expect(verifyLinkToken(token, key, NOW + LINK_TTL_MS)).toBeNull();
    expect(verifyLinkToken(`${token}x`, key, NOW)).toBeNull();
    expect(verifyLinkToken(token, linkKey('another-token'), NOW)).toBeNull();
    expect(verifyLinkToken('11.0.nope', key, NOW)).toBeNull();
  });

  it('hands out only an HTTPS GitHub asset redirect, never an arbitrary Location', () => {
    expect(isAllowedAssetLocation(SIGNED)).toBe(true);
    expect(isAllowedAssetLocation('https://objects.githubusercontent.com/a')).toBe(true);
    expect(isAllowedAssetLocation('https://github.com/a')).toBe(true);
    expect(isAllowedAssetLocation('http://release-assets.githubusercontent.com/a')).toBe(false);
    expect(isAllowedAssetLocation('https://evil.test/a')).toBe(false);
    expect(isAllowedAssetLocation('not a url')).toBe(false);
  });
});

describe('GitHub release source', () => {
  it('reads the release by tag with the read-only token and caches each channel for 60 s', async () => {
    const releases = source();
    await expect(releases.latest('stable')).resolves.toMatchObject({ version_code: 4, version_name: '0.2.0', asset_id: 11 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${API}/repos/${REPO}/releases/tags/android-4`, method: 'GET',
      headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json' },
    });
    await releases.latest('stable');
    expect(calls).toHaveLength(1);
    now += 59_999;
    await releases.latest('stable');
    expect(calls).toHaveLength(1);
    now += 1;
    await releases.latest('stable');
    expect(calls).toHaveLength(2);
  });

  it('answers null for no release (404) and caches that too', async () => {
    reply = () => new Response(null, { status: 404 });
    const releases = source();
    await expect(releases.latest('stable')).resolves.toBeNull();
    await expect(releases.latest('stable')).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('fails as github_failed on a bad status or an unreachable API, and invalid_release on bad JSON', async () => {
    reply = () => json({ message: 'boom' }, 500);
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'github_failed', status: 500 });
    reply = () => new Response('not json', { status: 200 });
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'invalid_release', status: 200 });
    reply = () => { throw new TypeError('fetch failed'); };
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'github_failed', status: 0 });
  });

  it('is configured only by the repo, the tag and the token together', () => {
    expect(githubReleasesFromEnv({})).toBeNull();
    expect(githubReleasesFromEnv({ BOB_OTA_GITHUB_REPO: REPO })).toBeNull();
    expect(githubReleasesFromEnv({ BOB_OTA_GITHUB_REPO: REPO, BOB_OTA_GITHUB_TAG: TAG })).toBeNull();
    expect(githubReleasesFromEnv({ BOB_OTA_GITHUB_REPO: REPO, GITHUB_RELEASES_TOKEN: TOKEN })).toBeNull();
    expect(githubReleasesFromEnv({ BOB_OTA_GITHUB_TAG: TAG, GITHUB_RELEASES_TOKEN: TOKEN })).toBeNull();
    expect(githubReleasesFromEnv({ BOB_OTA_GITHUB_REPO: 'not a repo', BOB_OTA_GITHUB_TAG: TAG, GITHUB_RELEASES_TOKEN: TOKEN })).toBeNull();
    expect(githubReleasesFromEnv({ BOB_OTA_GITHUB_REPO: REPO, BOB_OTA_GITHUB_TAG: TAG, GITHUB_RELEASES_TOKEN: '' })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe('GitHub signed link and stream fallback', () => {
  it('returns GitHub\'s short-lived signed redirect, asking with Accept: application/octet-stream', async () => {
    const release = await latest();
    reply = (call) => call.url.endsWith('/releases/assets/11')
      ? new Response(null, { status: 302, headers: { location: SIGNED } })
      : json(releaseJson());
    await expect(source().signedUrl(release)).resolves.toBe(SIGNED);
    expect(calls.at(-1)).toMatchObject({
      url: `${API}/repos/${REPO}/releases/assets/11`, method: 'GET',
      headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/octet-stream' },
    });
  });

  it('falls back to a server-signed link when GitHub answers without a usable redirect, then streams the APK', async () => {
    const release = await latest();
    reply = (call) => call.url.endsWith('/releases/assets/11')
      ? new Response(APK, { status: 200, headers: { 'content-length': String(APK.length) } })
      : json(releaseJson());
    const url = await source().signedUrl(release, 'http://api.test');
    expect(url.startsWith('http://api.test/v2/app/android/download?token=')).toBe(true);
    const token = decodeURIComponent(new URL(url).searchParams.get('token') ?? '');
    expect(verifyLinkToken(token, linkKey(TOKEN), NOW)).toEqual({ assetId: 11, expires: NOW + LINK_TTL_MS });

    const out = sink();
    await download(token, out.response, new AbortController().signal);
    expect(out.bytes().equals(APK)).toBe(true);
    expect(calls.at(-1)).toMatchObject({ headers: { accept: 'application/octet-stream', authorization: `Bearer ${TOKEN}` } });
  });

  it('refuses an expired or tampered link and reports an asset failure', async () => {
    const key = linkKey(TOKEN);
    expect(await failure(download(createLinkToken(11, key, NOW - LINK_TTL_MS), sink().response, new AbortController().signal)))
      .toEqual({ reason: 'link_invalid', status: 0 });
    expect(await failure(download('bad', sink().response, new AbortController().signal)))
      .toEqual({ reason: 'link_invalid', status: 0 });
    reply = () => json({ message: 'gone' }, 404);
    expect(await failure(download(createLinkToken(11, key, NOW), sink().response, new AbortController().signal)))
      .toEqual({ reason: 'asset_failed', status: 404 });
  });

  it('never logs the token, the asset URL, the signed Location or the APK bytes', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const release = await latest();
    reply = (call) => call.url.endsWith('/releases/assets/11')
      ? new Response(null, { status: 302, headers: { location: SIGNED } })
      : json(releaseJson());
    await source().signedUrl(release);
    const lines = JSON.stringify(log.mock.calls);
    expect(lines).not.toContain(TOKEN);
    expect(lines).not.toContain(API);
    expect(lines).not.toContain(SIGNED);
    expect(lines).not.toContain(SHA);
  });
});
