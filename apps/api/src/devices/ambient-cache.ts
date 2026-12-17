/**
 * Each Bob box's built ambient feed, kept so a warm read or a 304 reads only the bearer (devices/ambient-http.ts).
 * Trigger: a feed read (freshFeed, keepFeed); a box's settings change (forgetAmbientFeed, devices/http.ts); any task
 *   write (forgetAmbientFeedsOf, tasks/store.ts).
 * Steps: a built feed answers its box for FEED_TTL_MS; a forget drops it before that, so the next read builds afresh.
 * Outcome: a task change shows on the owner's boxes on their next read; the calendar and Google are asked at most
 *   once every FEED_TTL_MS. Holds no journal.
 */
/** How long a built feed answers its box's reads: a change in the account shows on the box within this. */
const FEED_TTL_MS = 5 * 60 * 1000;
/** The most boxes whose built feed is kept; the oldest goes first. */
const FEED_CACHE_MAX = 1000;

/** What the cache needs of a built feed: when it was built and whose box it is (the feed itself is ambient-http's). */
type Built = { at: number; userId: string };

/** Each box's built feed, by device id, in the order they were built. */
const built = new Map<string, Built>();

/** Drops the box's built feed, so its next read builds afresh (its settings changed). */
export function forgetAmbientFeed(deviceId: string): void {
  built.delete(deviceId);
}

/** Drops the built feed of every box the account owns, so their next read builds afresh (a task changed). */
export function forgetAmbientFeedsOf(userId: string): void {
  for (const [deviceId, feed] of built) if (feed.userId === userId) built.delete(deviceId);
}

export function freshFeed<Feed extends Built>(deviceId: string, now: number): Feed | undefined {
  const feed = built.get(deviceId);
  // Safe: ambient-http is the only writer (keepFeed) and the only reader, and always keeps and reads its own Feed.
  if (feed !== undefined && now - feed.at < FEED_TTL_MS) return feed as Feed;
  built.delete(deviceId);
  return undefined;
}

export function keepFeed(deviceId: string, feed: Built): void {
  built.delete(deviceId);
  const oldest = built.size >= FEED_CACHE_MAX ? built.keys().next().value : undefined;
  if (oldest !== undefined) built.delete(oldest);
  built.set(deviceId, feed);
}
