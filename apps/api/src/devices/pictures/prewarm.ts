/**
 * Picture-path warm-up (plan 42.1, A2): at server start and at most every 5 minutes, warm the DNS/TLS/HTTP path of the
 * three cold hosts a picture ask needs, so the first ask after a deploy or an idle hour does not pay the handshake.
 * Trigger: the picture-prewarm module starts it with the listener (api-modules.ts).
 * Steps: one tiny request each to Openverse's search, Wikimedia's 640 thumb (HEAD; its status also teaches whether
 *   Commons serves 640 at all) and the AI Gateway's /config through the gateway's own keep-alive pool (warmGateway).
 *   The images are never read or kept; the openverse JSON body is cancelled unread. One cycle at a time, at most every
 *   5 minutes; the timer is unref'd, so it never holds the process open. Off under vitest and with
 *   BOB_PICTURE_PREWARM=0.
 * Outcome: the stop function; a warm-up failure never affects a turn.
 * Journal: v2.picture_prewarm { targets, ok, failed, ms }; counts and ms only, never a host, URL or body.
 */
import { warmGateway } from '@bob/ai';
import { moduleJournal } from '../../platform/logger.ts';
import { pictureFetch } from './network.ts';
import { noteThumbWidth, USER_AGENT } from './sources.ts';

const journal = moduleJournal('devices');

const INTERVAL_MS = 5 * 60_000;

/** A one-result search: the smallest request that exercises Openverse's DNS, TLS, HTTP and search handler. */
const OPENVERSE_WARM = 'https://api.openverse.org/v1/images/?mature=false&page_size=1&q=cat';
/** A long-standing Commons file at 640 px: HEAD proves the host and teaches noteThumbWidth whether 640 exists. */
const WIKIMEDIA_WARM = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/640px-Example.jpg';

export interface PicturePrewarmDeps {
  fetchImpl?: typeof fetch;
  gatewayWarm?: () => Promise<number | null>;
  now?: () => number;
  signal?: AbortSignal;
  /** Test seam: run the interval under vitest (default off there, and with BOB_PICTURE_PREWARM=0). */
  enabled?: boolean;
}

/** One tiny request; true when an answer came (any status), false on a network failure. Never keeps the body. */
async function warmUrl(fetchImpl: typeof fetch, url: string, method: 'GET' | 'HEAD', signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetchImpl(url, {
      method, headers: { 'User-Agent': USER_AGENT }, ...(signal === undefined ? {} : { signal }),
    });
    if (url === WIKIMEDIA_WARM) noteThumbWidth(url, response.status);
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** Runs one warm-up cycle over the three hosts and journals counts and ms only. Never throws. */
export async function warmPictures(deps: PicturePrewarmDeps = {}): Promise<void> {
  const fetchImpl = deps.fetchImpl ?? pictureFetch;
  const now = deps.now ?? Date.now;
  const started = now();
  let results: boolean[];
  try {
    results = await Promise.all([
      warmUrl(fetchImpl, OPENVERSE_WARM, 'GET', deps.signal),
      warmUrl(fetchImpl, WIKIMEDIA_WARM, 'HEAD', deps.signal),
      (deps.gatewayWarm ?? warmGateway)().then((ms) => ms !== null, () => false),
    ]);
  } catch {
    results = [];
  }
  const ok = results.filter(Boolean).length;
  journal('v2.picture_prewarm', {
    targets: results.length, ok, failed: results.length - ok, ms: Math.max(0, Math.round(now() - started)),
  });
}

/** Starts the cycle and its 5-minute timer; returns the stop function. */
export function startPicturePrewarm(deps: PicturePrewarmDeps = {}): () => void {
  const enabled = deps.enabled ?? (process.env.VITEST === undefined && process.env.BOB_PICTURE_PREWARM !== '0');
  if (!enabled) return () => undefined;
  let stopped = false;
  let running = false;
  const run = (): void => {
    if (stopped || running) return;
    running = true;
    // A throwing journal sink must not become an unhandled rejection on a timer.
    void warmPictures(deps).catch(() => undefined).finally(() => { running = false; });
  };
  run();
  const timer = setInterval(run, INTERVAL_MS);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
