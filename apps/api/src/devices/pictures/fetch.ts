/**
 * Picture download (plan 42.3, I-42.3-b): fetch a candidate's bytes safely before vetting.
 * Trigger: the picture flow calls fetchEach(candidates, { signal }) with the candidates findCandidates returned.
 * Steps: GET with redirect 'manual' and the generic User-Agent; follow at most MAX_HOPS redirects itself, checking the
 *   first URL and every Location with isAllowedUrl; refuse a Content-Length over maxBytes unread, else stream the body
 *   and stop past maxBytes; take the type from the magic bytes (JPEG, PNG, WebP), never the header.
 *   A 429 with another candidate to try is skipped at once (A5); a sole candidate is retried once after RETRY_DELAY_MS
 *   (or a Retry-After of at most 1 s), only while the deadline leaves time; a valid Retry-After over 1 s skips the retry
 *   (the server asked for longer than the budget allows).
 *   fetchEach runs at most MAX_PER_HOST fetches to one host at a time (Wikimedia answers 429 to 3 parallel GETs);
 *   different hosts run in parallel.
 * Outcome: { bytes, contentType } or null; fetchEach gives each candidate, in order, its own download promise, so the
 *   caller can vet an image the moment it lands. Never throws (a failed download resolves null).
 * Journal: v2.picture_fetch { outcome: 'failed', reason } per failed fetch (rate_limited for a 429 that is not retried
 *   or is answered 429 again), and one v2.picture_stage candidate_start { reason: 'retry', ms } per 429 retry hop;
 *   never the URL, host or bytes.
 * Note: there is no default timeout; callers must pass an AbortSignal (the picture flow's budget) or a stalled
 *   server holds the fetch open.
 */
import { moduleJournal } from '../../platform/logger.ts';
import { pictureFetch } from './network.ts';
import { isAllowedUrl, noteThumbWidth, USER_AGENT, type PictureCandidate } from './sources.ts';
import { candidateSource, pictureStage, type PictureSource } from './stage.ts';

const journal = moduleJournal('devices');

const MAX_HOPS = 3;
const DEFAULT_MAX_BYTES = 1_048_576;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_PER_HOST = 2;
const RETRY_DELAY_MS = 300;
const MAX_RETRY_AFTER_MS = 1000;
/** Time the retried GET itself needs; a retry is skipped unless the deadline leaves the wait plus this. */
const RETRY_HEADROOM_MS = 300;

type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';
type FailReason = 'oversize' | 'type' | 'redirect' | 'http' | 'abort' | 'rate_limited';

export interface FetchedImage {
  bytes: Uint8Array;
  contentType: ImageType;
}

interface FetchOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Epoch ms when the caller's budget (the one behind `signal`) runs out; gates the 429 retry. */
  deadline?: number;
  maxBytes?: number;
  /** The turn this download belongs to, for v2.picture_stage (never a query or a URL). */
  turnId?: string;
  /** The candidate's 0-based index in the flow, for v2.picture_stage. */
  candidate?: number;
  /** The candidate's Openverse source, for v2.picture_stage. */
  pictureSource?: PictureSource;
  /** The 960 (or original) URL tried when the 640 source answers 400/404; never on a 429 (that skips to the next
   *  candidate instead of waiting). */
  fallbackUrl?: string;
  /** Whether a 429 waits out Retry-After for the same URL. Off whenever another candidate is an alternative (A5);
   *  defaults to on for a direct fetchImage call with a single URL. */
  retryOn429?: boolean;
}

class FetchFailure extends Error {
  constructor(readonly reason: FailReason) {
    super(reason);
  }
}

/** The image type from the leading bytes, or null for anything that is not JPEG, PNG or WebP. */
function sniff(b: Uint8Array): ImageType | null {
  const ascii = (from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** GETs `url`, following up to MAX_HOPS redirects, each one re-checked against the allowlist. */
async function getFollowing(url: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<Response> {
  let current = url;
  for (let hop = 0; ; hop += 1) {
    if (!isAllowedUrl(current)) throw new FetchFailure('redirect');
    const res = await fetchImpl(current, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT }, signal });
    if (!REDIRECTS.has(res.status)) return res;
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (!location || hop >= MAX_HOPS || !URL.canParse(location, current)) throw new FetchFailure('redirect');
    current = new URL(location, current).toString();
  }
}

/** The whole body, or an oversize failure as soon as it passes maxBytes. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body?.cancel();
    throw new FetchFailure('oversize');
  }
  const out = new Uint8Array(maxBytes);
  let total = 0;
  const reader = res.body?.getReader();
  for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader?.read()) {
    if (total + chunk.value.byteLength > maxBytes) {
      await reader?.cancel();
      throw new FetchFailure('oversize');
    }
    out.set(chunk.value, total);
    total += chunk.value.byteLength;
  }
  return out.slice(0, total);
}

/** The wait before retrying a 429: Retry-After seconds when it is at most 1 s, null (no retry) when it is a valid
 *  number over 1 s, else RETRY_DELAY_MS. */
function retryDelay(res: Response): number | null {
  const header = res.headers.get('retry-after');
  const ms = header === null || header.trim() === '' ? Number.NaN : Number(header) * 1000;
  if (ms > MAX_RETRY_AFTER_MS) return null;
  return ms >= 0 ? ms : RETRY_DELAY_MS;
}

/** Resolves after `ms`, or rejects as soon as `signal` aborts (at once when it already has). */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** GETs `url` with getFollowing; a 429 is retried once when the deadline leaves room for the wait and the GET.
 *  A 429 that is not retried (Retry-After too long, no room left) or is answered 429 again is a `rate_limited`
 *  failure, not a generic HTTP one: the stage table separates the rate-limit tail from a real 404. */
async function getWithRetry(
  url: string, fetchImpl: typeof fetch, signal?: AbortSignal, deadline?: number,
  stage: { turnId?: string; candidate?: number; pictureSource?: PictureSource } = {},
  retryOn429 = true,
): Promise<Response> {
  const res = await getFollowing(url, fetchImpl, signal);
  if (res.status !== 429) return res;
  await res.body?.cancel();
  // A 429 with another candidate to try is skipped at once (A5): waiting Retry-After would hold the next candidate's
  // ready image behind it. Only a sole candidate honours Retry-After; the deadline still bounds the wait.
  if (!retryOn429) throw new FetchFailure('rate_limited');
  const delay = retryDelay(res);
  if (delay === null || (deadline !== undefined && Date.now() + delay + RETRY_HEADROOM_MS > deadline)) {
    throw new FetchFailure('rate_limited');
  }
  // The retry is the same candidate downloading again: a stage of its own, so the 429 hop is visible without a URL.
  pictureStage('candidate_start', { ...stage, ms: delay, reason: 'retry' });
  await wait(delay, signal);
  const retried = await getFollowing(url, fetchImpl, signal);
  if (retried.status === 429) {
    await retried.body?.cancel();
    throw new FetchFailure('rate_limited');
  }
  return retried;
}

function reasonOf(err: unknown, signal?: AbortSignal): FailReason {
  if (signal?.aborted) return 'abort';
  return err instanceof FetchFailure ? err.reason : 'http';
}

/** One allowlisted JPEG, PNG or WebP of at most maxBytes, or null (journaled with a reason, never the URL). A primary
 *  answer of 400/404 is the 640 source not existing (A1): the candidate's fallback is tried once, never on a 429. */
export async function fetchImage(url: string, options: FetchOptions = {}): Promise<FetchedImage | null> {
  const {
    fetchImpl = pictureFetch, signal, deadline, maxBytes = DEFAULT_MAX_BYTES, turnId, candidate, pictureSource, fallbackUrl,
    retryOn429 = true,
  } = options;
  const stage = {
    ...(turnId === undefined ? {} : { turnId }),
    ...(candidate === undefined ? {} : { candidate }),
    ...(pictureSource === undefined ? {} : { pictureSource }),
  };
  try {
    signal?.throwIfAborted();
    let res = await getWithRetry(url, fetchImpl, signal, deadline, stage, retryOn429);
    noteThumbWidth(url, res.status);
    if (!res.ok) {
      await res.body?.cancel();
      if (fallbackUrl === undefined || (res.status !== 400 && res.status !== 404)) throw new FetchFailure('http');
      pictureStage('candidate_start', { ...stage, reason: 'fallback' });
      res = await getWithRetry(fallbackUrl, fetchImpl, signal, deadline, stage, retryOn429);
      noteThumbWidth(fallbackUrl, res.status);
      if (!res.ok) {
        await res.body?.cancel();
        throw new FetchFailure('http');
      }
    }
    const bytes = await readCapped(res, maxBytes);
    signal?.throwIfAborted();
    const contentType = sniff(bytes);
    if (!contentType) throw new FetchFailure('type');
    return { bytes, contentType };
  } catch (err) {
    journal('v2.picture_fetch', { outcome: 'failed', reason: reasonOf(err, signal) });
    return null;
  }
}

/** Runs tasks with at most MAX_PER_HOST in flight per host; a finished task hands its slot to the next waiter. */
function perHostLimiter(): <T>(host: string, task: () => Promise<T>) => Promise<T> {
  const active = new Map<string, number>();
  const waiting = new Map<string, Array<() => void>>();
  return async (host, task) => {
    const queue = waiting.get(host) ?? [];
    waiting.set(host, queue);
    const n = active.get(host) ?? 0;
    if (n >= MAX_PER_HOST) await new Promise<void>((resolve) => queue.push(resolve));
    else active.set(host, n + 1);
    try {
      return await task();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active.set(host, (active.get(host) ?? 1) - 1);
    }
  };
}

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).hostname : '');

/** Starts up to `limit` fetches, at most MAX_PER_HOST per host at once, and hands back each candidate with its own
 *  download promise (null on failure, never rejects), so a caller can act on each image the moment it lands. */
export function fetchEach(
  candidates: readonly PictureCandidate[],
  options: FetchOptions & { limit?: number } = {},
): Array<{ candidate: PictureCandidate; image: Promise<FetchedImage | null> }> {
  const { limit = 3, ...fetchOptions } = options;
  const limited = perHostLimiter();
  const slice = candidates.slice(0, limit);
  return slice.map((candidate, index) => ({
    candidate,
    image: limited(hostOf(candidate.fetchUrl), () => fetchImage(candidate.fetchUrl, {
      ...fetchOptions, candidate: index, pictureSource: candidateSource(candidate.sourceName),
      ...(candidate.fallbackUrl === undefined ? {} : { fallbackUrl: candidate.fallbackUrl }),
      // A 429 is skipped to the next candidate; only a flow with no alternative waits out Retry-After (A5).
      retryOn429: fetchOptions.retryOn429 ?? slice.length === 1,
    })),
  }));
}
