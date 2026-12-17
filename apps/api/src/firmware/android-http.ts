/**
 * GET /v2/app/android?version_code=<installed>: the Bob box (apps/android) asks whether its firmware channel has a
 * newer app.
 * Trigger: the box's update check (every 6 hours, or the control channel's check_update), authenticated by its olxd_
 *   bearer (the token its device socket uses).
 * Steps: 1. the bearer names an active paired device (401). 2. version_code is a plain integer >= 0 (400). 3. the
 *   release source is configured (503). 4. the channel is the device's firmware channel (default stable), its release
 *   read from GitHub Releases or the private `android-releases` bucket (cached 60 s; a source failure or a bad
 *   release is 503). 5. a release at or below the channel's halted/bad code is not offered (204, row 27.1); a newer
 *   release supersedes the marker. 6. a release newer than the installed one gets a short-lived signed APK URL:
 *   GitHub's asset redirect, or the server's five-minute `GET /download` link when that redirect cannot be read.
 * Outcome: 204 when nothing is newer (or the release is halted), else 200 {version_code, version_name, size, sha256,
 *   url, notes}. Every answer names the control caps it accepts (`X-Bob-Control-Caps:
 *   update_unavailable,update_health`), the 503 included, so the box knows whether its control channel takes the
 *   `unavailable` phase and the post-install `health`. The journal carries ids, channel names, numbers and statuses
 *   only: never the URL, hash, notes or token.
 */
import { Router, type Request, type Response as ExpressResponse } from 'express';
import { z } from 'zod';
import type { Db } from '../platform/db/db.ts';
import { clientIp, createTokenBucket, hashIp } from '../platform/http/rate-limit.ts';
import { moduleJournal } from '../platform/logger.ts';
import { AndroidReleaseError, androidReleasesFromEnv, type AndroidRelease, type AndroidReleases } from './android-releases.ts';
import { getAndroidHalt, type AndroidHalt } from './android-health.ts';
import { CONTROL_CAPS, CONTROL_CAPS_HEADER } from '../devices/control/protocol.ts';
import { githubReleasesFromEnv } from './github-releases.ts';
import { deviceIdFor } from './http.ts';
import { channelFor } from './store.ts';
import type { FirmwareChannelName } from './offer-policy.ts';

const journal = moduleJournal('firmware');

/** Android's largest versionCode is 2100000000; a leading zero, sign or fraction is refused. */
const VersionCodeQuery = z.object({
  version_code: z.string().regex(/^(0|[1-9]\d{0,9})$/).transform(Number).pipe(z.number().max(2_100_000_000)),
});

/** A leaked five-minute link must not stream 250 MB per request for its whole life. */
const DOWNLOAD_RPM = 60;

/**
 * GitHub Releases when any GitHub OTA variable is set (a partial set is 503, never a silent fallback to Storage),
 * otherwise the Supabase Storage source.
 */
export function releaseSourceFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AndroidReleases | null {
  const github = env.BOB_OTA_GITHUB_REPO || env.BOB_OTA_GITHUB_TAG || env.GITHUB_RELEASES_TOKEN;
  return github ? githubReleasesFromEnv(env) : androidReleasesFromEnv(env);
}

const firstHeader = (value: string | undefined): string | undefined => value?.split(',')[0]?.trim() || undefined;
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** An absolute http(s) origin with no path, query or fragment; anything else is a misconfiguration and fails closed. */
function configuredOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    const bare = url.pathname === '/' && url.search === '' && url.hash === '';
    return bare && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The address the box reaches this API at. `BOB_PUBLIC_API_URL` wins and must be a bare origin; otherwise the
 * request Host is used only after validation. `X-Forwarded-Host` is never trusted: a proxy that rewrites the origin
 * must configure `BOB_PUBLIC_API_URL`.
 */
function publicOrigin(request: Request): string | undefined {
  const configured = (process.env.BOB_PUBLIC_API_URL ?? '').trim();
  if (configured !== '') return configuredOrigin(configured);
  const host = firstHeader(request.get('host'));
  if (host === undefined || !HOST_RE.test(host)) return undefined;
  const proto = firstHeader(request.get('x-forwarded-proto')) === 'https' || request.protocol === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

type DownloadFn = NonNullable<AndroidReleases['download']>;

/** The Android halt store the check reads: the release at or below its code is not offered (row 27.1). */
export interface AndroidHalts {
  get(channel: FirmwareChannelName): Promise<AndroidHalt | null>;
}

/**
 * The channel's marker, or null when the store cannot be read (journaled): a build whose health state is unknown is
 * never offered.
 */
async function readHalt(
  halts: AndroidHalts, channel: FirmwareChannelName, source: AndroidReleases['source'],
): Promise<{ halt: AndroidHalt | null } | null> {
  try {
    return { halt: await halts.get(channel) };
  } catch {
    journal('v2.app_release_unavailable', { reason: 'halt_unavailable', channel, release_source: source });
    return null;
  }
}

/** The 200 answer: a short-lived signed URL, journaling ids, the channel and numbers only. */
async function offerRelease(
  releases: AndroidReleases, release: AndroidRelease, installed: number, channel: FirmwareChannelName,
  deviceId: string, request: Request, response: ExpressResponse,
): Promise<void> {
  const url = await releases.signedUrl(release, publicOrigin(request));
  response.set('Cache-Control', 'no-store');
  journal('v2.app_release_offered', {
    device_id: deviceId, channel, release_source: releases.source, version_code: release.version_code, from_version_code: installed,
  });
  const { version_code, version_name, size, sha256, notes } = release;
  response.status(200).json({ version_code, version_name, size, sha256, url, notes });
}

/** True for GitHub (or any source that can stream); Storage has no `/download` route. */
const hasDownload = (source: AndroidReleases | null): source is AndroidReleases & { download: DownloadFn } =>
  source?.download !== undefined;

function journalDownload(
  source: AndroidReleases['source'], status: 'completed' | 'aborted' | 'failed', response: ExpressResponse, reason?: string,
): void {
  journal('v2.app_release_download', {
    release_source: source, status, bytes: Number(response.getHeader('content-length') ?? 0),
    ...(reason === undefined ? {} : { reason }),
  });
}

function downloadRefusal(reason: string): { status: 403 | 502; code: 'invalid_link' | 'download_failed' } {
  return reason === 'link_invalid' ? { status: 403, code: 'invalid_link' } : { status: 502, code: 'download_failed' };
}

const isAborted = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ERR_STREAM_PREMATURE_CLOSE');

/** Streams a verified link and journals ids, a status and a size only; never the token, URL or bytes. */
async function streamDownload(
  source: AndroidReleases & { download: DownloadFn }, token: string, response: ExpressResponse,
): Promise<void> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  response.once('close', abort);
  response.set('Cache-Control', 'no-store');
  try {
    await source.download(token, response, controller.signal);
    journalDownload(source.source, response.writableFinished ? 'completed' : 'aborted', response);
  } catch (error) {
    const aborted = isAborted(error, controller.signal);
    const reason = error instanceof AndroidReleaseError ? error.reason : 'asset_failed';
    journalDownload(source.source, aborted ? 'aborted' : 'failed', response, aborted ? undefined : reason);
    if (aborted || response.headersSent) return void response.destroy();
    const { status, code } = downloadRefusal(reason);
    response.status(status).json({ error: { code } });
  } finally {
    response.off('close', abort);
  }
}

/** One check's inputs, after auth and validation: the source, the halt store, the device and its channel. */
interface CheckContext {
  releases: AndroidReleases;
  halts: AndroidHalts;
  deviceId: string;
  installed: number;
  channel: FirmwareChannelName;
  request: Request;
  response: ExpressResponse;
}

/** The check's answer: 204 (nothing newer, or a halted release) or 200 (the offer), journaling ids and numbers only. */
async function answerCheck({ releases, halts, deviceId, installed, channel, request, response }: CheckContext): Promise<void> {
  try {
    const release = await releases.latest(channel);
    const marker = await readHalt(halts, channel, releases.source);
    if (marker === null) return void response.status(503).json({ error: { code: 'releases_unavailable' } });
    const halt = marker.halt;
    if (release !== null && halt !== null && release.version_code <= halt.versionCode) {
      // A bad build is not offered again; a newer release supersedes the marker (its code is above it).
      journal('v2.app_release_halted', {
        device_id: deviceId, channel, release_source: releases.source, version_code: release.version_code,
        halted_version_code: halt.versionCode, reason: halt.reason,
      });
      return void response.status(204).end();
    }
    if (release === null || release.version_code <= installed) {
      journal('v2.app_release_current', { device_id: deviceId, channel, release_source: releases.source });
      return void response.status(204).end();
    }
    await offerRelease(releases, release, installed, channel, deviceId, request, response);
  } catch (error) {
    if (!(error instanceof AndroidReleaseError)) throw error;
    journal('v2.app_release_unavailable', {
      reason: error.reason, channel, release_source: releases.source, status: error.status,
    });
    response.status(503).json({ error: { code: 'releases_unavailable' } });
  }
}

/** `releases` defaults to the source configured from the environment; null answers 503. */
export function createAndroidReleaseRouter(
  {
    getDb,
    releases = releaseSourceFromEnv(),
    halts = { get: async (channel) => getAndroidHalt(await getDb(), channel) },
  }: { getDb: () => Promise<Db>; releases?: AndroidReleases | null; halts?: AndroidHalts },
): Router {
  if (releases === null) journal('v2.app_release_unavailable', { reason: 'not_configured' });
  const router = Router();
  const downloads = createTokenBucket(DOWNLOAD_RPM);

  router.get('/', async (request, response) => {
    // On every answer, auth and validation refusals included: the box's control process reads it before it can report
    // an update state, and an older server sends nothing (the box then uses the phases every server already accepts).
    response.set(CONTROL_CAPS_HEADER, CONTROL_CAPS);
    const db = await getDb();
    const deviceId = await deviceIdFor(db, request);
    if (deviceId === null) return void response.status(401).json({ error: { code: 'unauthorized' } });
    const query = VersionCodeQuery.safeParse(request.query);
    if (!query.success) return void response.status(400).json({ error: { code: 'invalid_version_code' } });
    if (releases === null) return void response.status(503).json({ error: { code: 'releases_unavailable' } });
    const channel = (await channelFor(db, deviceId))?.channel ?? 'stable';
    await answerCheck({ releases, halts, deviceId, installed: query.data.version_code, channel, request, response });
  });

  /**
   * The fallback for a GitHub redirect that could not be read: a five-minute HMAC-signed link streams the asset with
   * no device token (the link is the capability). Storage releases have no such route (404).
   */
  router.get('/download', async function download(request, response) {
    if (!hasDownload(releases)) return void response.status(404).json({ error: { code: 'not_found' } });
    const ip = clientIp(request);
    if (!downloads.take(ip)) {
      journal('v2.rate_limited', { route: '/v2/app/android/download', ip_hash: hashIp(ip) });
      return void response.status(429).json({ error: { code: 'rate_limited' } });
    }
    const token = typeof request.query.token === 'string' ? request.query.token : '';
    if (token === '') return void response.status(403).json({ error: { code: 'invalid_link' } });
    await streamDownload(releases, token, response);
  });

  return router;
}
