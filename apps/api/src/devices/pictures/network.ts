/**
 * The picture HTTP pool (plan 42.1, A2): one keep-alive dispatcher for the Openverse search and the Wikimedia/Flickr
 * downloads, so a later search or download reuses the DNS/TLS/HTTP connection instead of paying it again.
 * Trigger: sources.ts and fetch.ts use pictureFetch by default; prewarm.ts warms the same pool.
 * Steps: npm undici's own fetch with an Agent capped at 8 connections, no pipelining, 55 s idle. The idle window is
 *   below Wikimedia's and Openverse's server idle timeouts, so a pooled socket is not reused after the far side closed
 *   it; the cap keeps a burst of candidate downloads from opening an unbounded number of sockets.
 * Outcome: a fetch-compatible function; never a URL or a response body kept.
 * Journal: none.
 */
import { Agent, fetch as undiciFetch } from 'undici';

/** How long an idle picture socket is kept: below the image hosts' own idle timeouts (a 60 s+ server timeout). */
const KEEP_ALIVE_MS = 55_000;
/** At most this many picture sockets in flight: three candidates plus the search, with room for a retry. */
const CONNECTIONS = 8;

const dispatcher = new Agent({
  keepAliveTimeout: KEEP_ALIVE_MS,
  keepAliveMaxTimeout: KEEP_ALIVE_MS,
  keepAliveTimeoutThreshold: 1_000,
  connections: CONNECTIONS,
  pipelining: 0,
});

/** The picture path's fetch: undici's fetch on the shared keep-alive agent (never the global dispatcher). */
export const pictureFetch: typeof globalThis.fetch = ((input: Parameters<typeof undiciFetch>[0], init?: Parameters<typeof undiciFetch>[1]) =>
  undiciFetch(input, { ...init, dispatcher })) as unknown as typeof globalThis.fetch;
