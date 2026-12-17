/**
 * The Bob box (apps/android) releases in the PRIVATE Supabase Storage bucket `android-releases`: the APK at
 * `<version_code>/bob-box-<version_name>.apk` (immutable) and `channels/<dev|beta|stable>.json` describing it,
 * written last. Read with the server's secret (service role) key; the APK is reached only through a signed URL that
 * lives about 15 minutes, never publicly. Raw Storage REST, as apps/api/scripts/upload-speech-pack.ts writes it.
 */
import type { Response as ExpressResponse } from 'express';
import { z } from 'zod';
import type { FirmwareChannelName } from './offer-policy.ts';

const BUCKET = 'android-releases';
const CACHE_MS = 60_000;
const SIGNED_URL_SECONDS = 15 * 60;
const STORAGE_TIMEOUT_MS = 5_000;

/** The channel file `apps/android/scripts/release.mjs` writes last. */
const ChannelFileSchema = z.object({
  version_code: z.number().int().min(0),
  version_name: z.string().regex(/^[0-9A-Za-z._-]{1,32}$/),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  path: z.string(),
  notes: z.string().max(500),
}).strict().refine((file) => file.path === `${file.version_code}/bob-box-${file.version_name}.apk`);

const SignedSchema = z.object({ signedURL: z.string().startsWith('/') });

/** One channel's current Bob box release. `asset_id` is set by the GitHub source and absent from Storage. */
export interface AndroidRelease {
  version_code: number;
  version_name: string;
  size: number;
  sha256: string;
  /** The Storage object path, or the GitHub asset name. Never logged. */
  path: string;
  notes: string;
  /** The GitHub release asset the signed link downloads. */
  asset_id?: number;
}

/** Why a release source gave no answer: `status` is its HTTP status, 0 when it was not reached. */
export class AndroidReleaseError extends Error {
  constructor(
    readonly reason:
      | 'storage_failed'
      | 'invalid_channel_file'
      | 'github_failed'
      | 'invalid_release'
      | 'asset_failed'
      | 'too_large'
      | 'link_invalid',
    readonly status: number,
  ) {
    super(reason);
    this.name = 'AndroidReleaseError';
  }
}

export interface AndroidReleases {
  readonly source: 'storage' | 'github';
  /** The channel's current release, null when the channel has no release; cached 60 s per channel. */
  latest(channel: FirmwareChannelName): Promise<AndroidRelease | null>;
  /** A short-lived download URL for `release` (GitHub's signed asset link, or the server's own link). */
  signedUrl(release: AndroidRelease, origin?: string): Promise<string>;
  /** GitHub only: verifies a server-signed link and streams the asset to [response]. */
  download?(token: string, response: ExpressResponse, signal: AbortSignal): Promise<void>;
}

async function storage(url: string, key: string, post?: { body: string }): Promise<Response> {
  try {
    return await fetch(url, {
      method: post === undefined ? 'GET' : 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, ...(post === undefined ? {} : { 'content-type': 'application/json' }) },
      body: post?.body,
      signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
    });
  } catch {
    throw new AndroidReleaseError('storage_failed', 0);
  }
}

const json = (response: Response): Promise<unknown> => response.json().catch(() => null);

/** Storage answers a missing object (400 or 404) with `error: "not_found"`; a missing bucket says "Bucket not found". */
async function isMissing(response: Response): Promise<boolean> {
  const body = response.status === 400 || response.status === 404 ? await json(response) : null;
  return (body as { error?: unknown } | null)?.error === 'not_found';
}

/** From SUPABASE_URL and SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY; null when either is missing. Download URLs
 *  use BOB_PUBLIC_SUPABASE_URL when set (the address a LAN client reaches the local stack at). */
export function androidReleasesFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): AndroidReleases | null {
  const base = (env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (base === '' || key === '') return null;
  const publicBase = (env.BOB_PUBLIC_SUPABASE_URL || base).replace(/\/+$/, '');
  const cache = new Map<FirmwareChannelName, { at: number; release: AndroidRelease | null }>();

  const read = async (channel: FirmwareChannelName): Promise<AndroidRelease | null> => {
    const response = await storage(`${base}/storage/v1/object/${BUCKET}/channels/${channel}.json`, key);
    if (await isMissing(response)) return null;
    if (!response.ok) throw new AndroidReleaseError('storage_failed', response.status);
    const file = ChannelFileSchema.safeParse(await json(response));
    if (!file.success) throw new AndroidReleaseError('invalid_channel_file', response.status);
    return file.data;
  };

  return {
    source: 'storage',
    async latest(channel) {
      const cached = cache.get(channel);
      if (cached !== undefined && Date.now() - cached.at < CACHE_MS) return cached.release;
      const release = await read(channel);
      cache.set(channel, { at: Date.now(), release });
      return release;
    },
    async signedUrl(release) {
      const object = release.path.split('/').map(encodeURIComponent).join('/');
      const response = await storage(`${base}/storage/v1/object/sign/${BUCKET}/${object}`, key, {
        body: JSON.stringify({ expiresIn: SIGNED_URL_SECONDS }),
      });
      const signed = response.ok ? SignedSchema.safeParse(await json(response)) : null;
      if (signed?.success !== true) throw new AndroidReleaseError('storage_failed', response.status);
      return `${publicBase}/storage/v1${signed.data.signedURL}`;
    },
  };
}
