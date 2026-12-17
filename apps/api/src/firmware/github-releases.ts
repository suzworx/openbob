/**
 * The Bob box (apps/android) releases as a GitHub Release on `BOB_OTA_GITHUB_REPO`, read by the release tag
 * `BOB_OTA_GITHUB_TAG` (a `{channel}` placeholder is replaced with the box's `dev` | `beta` | `stable` channel;
 * without one every channel reads the same release).
 *
 * A release carries one APK asset named `bob-box-<version_code>-<version_name>.apk` (or
 * `bob-box-<version_name>.apk` when the tag itself ends in the version code, such as `android-1462`). GitHub's own
 * asset `digest` (`sha256:<hex>`) is the hash the box verifies; a release without it is refused rather than offered
 * unverifiable. The API never stores the APK: it asks the asset endpoint with `Accept: application/octet-stream` and
 * returns GitHub's short-lived signed redirect. When that redirect cannot be read it returns a five-minute,
 * HMAC-signed link to `GET /v2/app/android/download`, which streams the asset (the fallback). The box downloads with no
 * auth in both cases: the short-lived link is the capability.
 *
 * The token is a fine-grained `GITHUB_RELEASES_TOKEN` with Contents: read on that one repository. Nothing here logs the
 * token, an asset URL, the Location, or bytes; journal fields are ids, numbers and reasons only.
 *
 * The Portal's installed app is debug-signed today, so an on-device proof of this flow must offer a debug-key release
 * asset; the owner's release key is for the production-signed app, checked by the box's same-certificate rule. The
 * server route is identical either way.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { Response as ExpressResponse } from 'express';
import { z } from 'zod';
import { AndroidReleaseError, type AndroidRelease, type AndroidReleases } from './android-releases.ts';
import type { FirmwareChannelName } from './offer-policy.ts';

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

const DEFAULT_API = 'https://api.github.com';
const CACHE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const ASSET_TIMEOUT_MS = 10 * 60_000;
const MAX_JSON_BYTES = 1_000_000;
/** The debug build measured about 121 MB; the release arm64 build about 86 MB. */
const MAX_APK_BYTES = 250 * 1024 * 1024;
export const LINK_TTL_MS = 5 * 60_000;
const VERSION_CODE_MAX = 2_100_000_000;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TAG_RE = /^[A-Za-z0-9._/{}-]{1,100}$/;
const VERSION_NAME_RE = /^[0-9A-Za-z._-]{1,32}$/;
const ASSET_NAME_RE = /^bob-box-(?:(\d{1,10})-)?(.+)\.apk$/i;
const DIGEST_RE = /^sha256:([0-9a-f]{64})$/;
const TAG_VERSION_CODE_RE = /^(?:v|android-|bob-)?(\d{1,10})$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const AssetSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1).max(255),
  size: z.number().int().positive(),
  digest: z.string().nullable().optional(),
  content_type: z.string().nullable().optional(),
}).passthrough();

const ReleaseSchema = z.object({
  tag_name: z.string().min(1).max(255),
  body: z.string().nullable().optional(),
  assets: z.array(AssetSchema).max(200),
}).passthrough();

type GitHubAsset = z.infer<typeof AssetSchema>;
type GitHubRelease = z.infer<typeof ReleaseSchema>;

interface GitHubConfig {
  repo: string;
  tag: string;
  token: string;
  apiBase: string;
  fetch: typeof fetch;
  now: () => number;
}

export interface GitHubOptions {
  /** The API origin; tests point it at a local fake GitHub. */
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** `BOB_OTA_GITHUB_TAG` may carry `{channel}`; otherwise every channel reads the same release. */
export function tagForChannel(tag: string, channel: FirmwareChannelName): string {
  return tag.replaceAll('{channel}', channel);
}

/** GitHub's asset redirect must be an HTTPS asset host, never an arbitrary Location. */
export function isAllowedAssetLocation(location: string): boolean {
  try {
    const url = new URL(location);
    return url.protocol === 'https:' && (url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com'));
  } catch {
    return false;
  }
}

/** A key derived from the token, so a five-minute link needs no fourth secret. */
export function linkKey(token: string): Buffer {
  return createHash('sha256').update(`bob-ota-link:${token}`).digest();
}

/** `<assetId>.<expiresAtMs>.<hmac>`; the server link is the capability and carries no token. */
export function createLinkToken(assetId: number, key: Buffer, now: number): string {
  const expires = now + LINK_TTL_MS;
  const payload = `${assetId}.${expires}`;
  return `${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}`;
}

export function verifyLinkToken(token: string, key: Buffer, now: number): { assetId: number; expires: number } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [asset, expires, signature] = parts;
  if (asset === undefined || expires === undefined || signature === undefined) return null;
  if (!/^\d{1,10}$/.test(asset) || !/^\d{1,16}$/.test(expires)) return null;
  const assetId = Number(asset);
  const expiresAt = Number(expires);
  if (!Number.isInteger(assetId) || assetId <= 0 || !Number.isInteger(expiresAt) || expiresAt <= now) return null;
  const expected = Buffer.from(createHmac('sha256', key).update(`${assetId}.${expiresAt}`).digest('base64url'));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return { assetId, expires: expiresAt };
}

const jsonHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'bob-api',
});

const assetHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/octet-stream',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'bob-api',
});

const discardBody = (response: FetchResponse): void => {
  void response.body?.cancel().catch(() => undefined);
};

const assetUrl = (config: GitHubConfig, id: number): string =>
  `${config.apiBase}/repos/${config.repo}/releases/assets/${id}`;

const releaseUrl = (config: GitHubConfig, tag: string): string =>
  `${config.apiBase}/repos/${config.repo}/releases/tags/${encodeURIComponent(tag)}`;

function sha256FromDigest(digest: string | null | undefined): string | null {
  const match = DIGEST_RE.exec((digest ?? '').toLowerCase());
  return match?.[1] ?? null;
}

function versionCodeFromTag(tag: string): number | null {
  const match = TAG_VERSION_CODE_RE.exec(tag);
  if (match?.[1] === undefined) return null;
  const code = Number(match[1]);
  return Number.isInteger(code) && code > 0 && code <= VERSION_CODE_MAX ? code : null;
}

function versionNameFromTag(tag: string): string | null {
  const name = tag.startsWith('v') ? tag.slice(1) : tag;
  return VERSION_NAME_RE.test(name) ? name : null;
}

function pickApk(apks: GitHubAsset[]): GitHubAsset {
  const [only] = apks;
  if (apks.length === 1 && only !== undefined) return only;
  const bob = apks.filter((asset) => asset.name.toLowerCase().startsWith('bob-box-'));
  const [one] = bob;
  if (bob.length === 1 && one !== undefined) return one;
  throw new AndroidReleaseError('invalid_release', 200);
}

/**
 * The release's one APK as the box's offer record, or null when it has no APK (nothing to offer).
 * A malformed or unverifiable release is `invalid_release`, never a silent no-op.
 */
export function recordForRelease(release: GitHubRelease): AndroidRelease | null {
  const apks = release.assets.filter((asset) => asset.name.toLowerCase().endsWith('.apk'));
  if (apks.length === 0) return null;
  const asset = pickApk(apks);
  const match = ASSET_NAME_RE.exec(asset.name);
  if (match === null) throw new AndroidReleaseError('invalid_release', 200);
  const versionName = match[2] ?? versionNameFromTag(release.tag_name);
  const versionCode = match[1] === undefined ? versionCodeFromTag(release.tag_name) : Number(match[1]);
  if (versionName === null || !VERSION_NAME_RE.test(versionName) || versionCode === null
    || !Number.isInteger(versionCode) || versionCode <= 0 || versionCode > VERSION_CODE_MAX) {
    throw new AndroidReleaseError('invalid_release', 200);
  }
  const sha256 = sha256FromDigest(asset.digest);
  if (sha256 === null) throw new AndroidReleaseError('invalid_release', 200);
  return {
    version_code: versionCode,
    version_name: versionName,
    size: asset.size,
    sha256,
    path: asset.name,
    notes: (release.body ?? '').slice(0, 500),
    asset_id: asset.id,
  };
}

async function readJson(response: FetchResponse): Promise<unknown> {
  const declaredHeader = response.headers.get('content-length');
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  if (declared !== null && Number.isFinite(declared) && declared > MAX_JSON_BYTES) {
    throw new AndroidReleaseError('too_large', response.status);
  }
  if (response.body === null) throw new AndroidReleaseError('invalid_release', response.status);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      total += value.byteLength;
      if (total > MAX_JSON_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new AndroidReleaseError('too_large', response.status);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof AndroidReleaseError) throw error;
    throw new AndroidReleaseError('github_failed', response.status);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AndroidReleaseError('invalid_release', response.status);
  }
}

async function readRelease(config: GitHubConfig, channel: FirmwareChannelName): Promise<AndroidRelease | null> {
  let response: FetchResponse;
  try {
    response = await config.fetch(releaseUrl(config, tagForChannel(config.tag, channel)), {
      headers: jsonHeaders(config.token),
      redirect: 'follow',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new AndroidReleaseError('github_failed', 0);
  }
  if (response.status === 404) {
    discardBody(response);
    return null;
  }
  if (!response.ok) {
    discardBody(response);
    throw new AndroidReleaseError('github_failed', response.status);
  }
  const parsed = ReleaseSchema.safeParse(await readJson(response));
  if (!parsed.success) throw new AndroidReleaseError('invalid_release', response.status);
  return recordForRelease(parsed.data);
}

/** GitHub's signed asset redirect, or null when it did not answer with one we may hand to the box. */
async function redirectLocation(config: GitHubConfig, assetId: number): Promise<string | null> {
  let response: FetchResponse;
  try {
    response = await config.fetch(assetUrl(config, assetId), {
      headers: assetHeaders(config.token),
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!REDIRECT_STATUSES.has(response.status)) {
    discardBody(response);
    return null;
  }
  const location = response.headers.get('location');
  discardBody(response);
  return location !== null && isAllowedAssetLocation(location) ? location : null;
}

async function openAsset(config: GitHubConfig, assetId: number, signal: AbortSignal): Promise<FetchResponse> {
  let upstream: FetchResponse;
  try {
    upstream = await config.fetch(assetUrl(config, assetId), {
      headers: assetHeaders(config.token),
      redirect: 'follow',
      signal: AbortSignal.any([signal, AbortSignal.timeout(ASSET_TIMEOUT_MS)]),
    });
  } catch {
    throw new AndroidReleaseError('asset_failed', 0);
  }
  if (!upstream.ok) throw new AndroidReleaseError('asset_failed', upstream.status);
  return upstream;
}

async function streamAsset(upstream: FetchResponse, response: ExpressResponse): Promise<void> {
  if (upstream.body === null) throw new AndroidReleaseError('asset_failed', upstream.status);
  const declaredHeader = upstream.headers.get('content-length');
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  if (declared !== null && Number.isFinite(declared) && declared > MAX_APK_BYTES) {
    void upstream.body.cancel().catch(() => undefined);
    throw new AndroidReleaseError('too_large', upstream.status);
  }
  response.status(200);
  response.set({ 'Content-Type': 'application/vnd.android.package-archive', 'Cache-Control': 'no-store' });
  if (declared !== null && Number.isFinite(declared)) response.set('Content-Length', String(declared));
  let sent = 0;
  const bounded = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sent += chunk.length;
      callback(sent > MAX_APK_BYTES ? new AndroidReleaseError('too_large', 0) : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(upstream.body as unknown as NodeReadableStream), bounded, response);
}

export function githubReleasesFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: GitHubOptions = {},
): AndroidReleases | null {
  const repo = (env.BOB_OTA_GITHUB_REPO ?? '').trim();
  const tag = (env.BOB_OTA_GITHUB_TAG ?? '').trim();
  const token = (env.GITHUB_RELEASES_TOKEN ?? '').trim();
  if (repo === '' || tag === '' || token === '' || !REPO_RE.test(repo) || !TAG_RE.test(tag)) return null;
  const config: GitHubConfig = {
    repo,
    tag,
    token,
    apiBase: (options.apiBase ?? DEFAULT_API).replace(/\/+$/, ''),
    fetch: options.fetch ?? fetch,
    now: options.now ?? Date.now,
  };
  const key = linkKey(token);
  const cache = new Map<FirmwareChannelName, { at: number; release: AndroidRelease | null }>();

  return {
    source: 'github',
    async latest(channel) {
      const cached = cache.get(channel);
      if (cached !== undefined && config.now() - cached.at < CACHE_MS) return cached.release;
      const release = await readRelease(config, channel);
      cache.set(channel, { at: config.now(), release });
      return release;
    },
    async signedUrl(release, origin = '') {
      if (release.asset_id === undefined) throw new AndroidReleaseError('invalid_release', 0);
      const location = await redirectLocation(config, release.asset_id);
      if (location !== null) return location;
      const base = origin.replace(/\/+$/, '');
      if (base === '') throw new AndroidReleaseError('invalid_release', 0);
      return `${base}/v2/app/android/download?token=${encodeURIComponent(createLinkToken(release.asset_id, key, config.now()))}`;
    },
    async download(token, response, signal) {
      const link = verifyLinkToken(token, key, config.now());
      if (link === null) throw new AndroidReleaseError('link_invalid', 0);
      await streamAsset(await openAsset(config, link.assetId, signal), response);
    },
  };
}
