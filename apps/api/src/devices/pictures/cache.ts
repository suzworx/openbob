/**
 * In-process picture cache (plan 42.1, A4): the source search and the first vetted image for a normalized query, so a
 * repeated or common ask skips the Openverse search, the download and the vision vet instead of re-paying them.
 * Trigger: service.ts's showPicture, after the per-owner vet cache missed.
 * Steps: keyed by sha256 of purpose + normalized query (the same opaque key the vet cache uses; never the text); a
 *   search hit reuses the candidate list without searching, a winner hit also reuses the vetted bytes and only stores.
 *   A winner may only be cached after the kid-safe vet said 'show' (A8): `winner()` drops any other verdict, so no read
 *   can return bytes the vet did not clear. At most 64 entries and 32 MB of image bytes, 15 minutes each, oldest
 *   written out first (a read does not refresh recency); under heap pressure the whole cache is dropped rather than
 *   growing. A clue is never stored (its answer is
 *   never cached, not even hashed).
 * Outcome: the cached candidates and/or winner, or null; a hit is journaled by the caller.
 * Journal: none; the caller writes v2.picture_stage with cache hit/miss. Never the query, a caption, a URL or a source.
 */
import { getHeapStatistics } from 'node:v8';
import type { PictureCandidate } from './sources.ts';

type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';
/** What the kid-safe vet decided. Only 'show' may be cached or reused (A8). */
type PictureVerdict = 'show' | 'unsure';

export interface CachedWinner {
  image: Uint8Array;
  contentType: ImageType;
  candidate: PictureCandidate;
  /** The vet verdict that cleared these exact bytes; a cache hit carries it so the reuse never skips the gate. */
  vet: PictureVerdict;
}

export interface CachedSource {
  candidates: readonly PictureCandidate[];
  /** The first image the vet approved, or null while only the search is cached. */
  winner: CachedWinner | null;
}

interface Entry extends CachedSource {
  at: number;
  bytes: number;
}

interface CacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxBytes?: number;
  now?: () => number;
  /** True when memory is scarce: the cache empties itself instead of holding another image. */
  pressure?: () => boolean;
}

const TTL_MS = 15 * 60_000;
const MAX_ENTRIES = 64;
const MAX_BYTES = 32 * 1024 * 1024;
/** Above this share of the V8 heap the picture cache is dropped rather than contributing to a GC death spiral. */
const HEAP_PRESSURE_RATIO = 0.8;

/** The default pressure check: the V8 heap's used share over its limit. Never throws. */
function heapPressure(): boolean {
  try {
    const { used_heap_size: used, heap_size_limit: limit } = getHeapStatistics();
    return limit > 0 && used / limit >= HEAP_PRESSURE_RATIO;
  } catch {
    return false;
  }
}

export class PictureCache {
  private readonly entries = new Map<string, Entry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly pressure: () => boolean;

  constructor(options: CacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? TTL_MS;
    this.maxEntries = options.maxEntries ?? MAX_ENTRIES;
    this.maxBytes = options.maxBytes ?? MAX_BYTES;
    this.now = options.now ?? Date.now;
    this.pressure = options.pressure ?? heapPressure;
  }

  /** The live entry for `key`, or null; an expired one is dropped here. */
  get(key: string): CachedSource | null {
    if (this.pressure()) {
      this.entries.clear();
      return null;
    }
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    if (this.now() - entry.at > this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return { candidates: entry.candidates, winner: entry.winner };
  }

  /** Caches a search's candidates, keeping an already-vetted winner for the same key. */
  search(key: string, candidates: readonly PictureCandidate[]): void {
    const existing = this.entries.get(key);
    this.put(key, { candidates, winner: existing?.winner ?? null, bytes: existing?.bytes ?? 0 });
  }

  /** Caches the first vetted image; the candidate list is kept for a later query that searches again. Only a 'show'
   *  verdict is stored (A8): an unvetted or unsure image is dropped here, never returned by a later read. */
  winner(key: string, winner: CachedWinner): void {
    if (winner.vet !== 'show') return;
    const existing = this.entries.get(key);
    this.put(key, { candidates: existing?.candidates ?? [winner.candidate], winner, bytes: winner.image.byteLength });
  }

  /** Drops every entry. */
  clear(): void {
    this.entries.clear();
  }

  /** The live entry count, for tests. */
  size(): number {
    return this.entries.size;
  }

  /** The cached image bytes, for tests. */
  bytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.bytes;
    return total;
  }

  private put(key: string, value: CachedSource & { bytes: number }): void {
    if (this.pressure()) {
      this.entries.clear();
      return;
    }
    // Re-insert so Map order is least-recently-written first: eviction drops the oldest entry.
    this.entries.delete(key);
    this.entries.set(key, { ...value, at: this.now() });
    while (this.entries.size > this.maxEntries || this.bytes() > this.maxBytes) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

/** The process-wide cache: one per server, shared by every account's flow (the key is an opaque hash and the images
 *  are the same public, licensed pictures the vet already approved). */
export const pictureCache = new PictureCache();

/** Test seam: empty the process-wide cache. */
export function resetPictureCache(): void {
  pictureCache.clear();
}
