/** The in-process source/vet LRU (A4): 15 minutes, 64 entries, 32 MB, memory-pressure eviction. */
import { describe, expect, it } from 'vitest';
import { PictureCache, type CachedWinner } from '../../src/devices/pictures/cache.ts';
import type { PictureCandidate } from '../../src/devices/pictures/sources.ts';

const candidate = (n: number): PictureCandidate => ({
  fetchUrl: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Panda_${n}.jpg`,
  creator: 'Jane Doe',
  license: 'cc0',
  licenseVersion: '1.0',
  sourceName: 'wikimedia',
  title: `Panda ${n}`,
});
const winner = (n: number, size = 3): CachedWinner => ({
  image: new Uint8Array(size).fill(0xff),
  contentType: 'image/jpeg',
  candidate: candidate(n),
  vet: 'show',
});

describe('PictureCache', () => {
  it('holds a search and a winner, and a winner keeps the candidate list', () => {
    const cache = new PictureCache({ now: () => 0 });
    cache.search('k1', [candidate(1)]);
    expect(cache.get('k1')).toMatchObject({ candidates: [candidate(1)], winner: null });
    cache.winner('k1', winner(2));
    expect(cache.get('k1')?.winner?.candidate).toEqual(candidate(2));
    expect(cache.get('k1')?.candidates).toEqual([candidate(1)]);
    expect(cache.get('missing')).toBeNull();
  });

  it('expires an entry after 15 minutes', () => {
    let now = 1_000;
    const cache = new PictureCache({ now: () => now });
    cache.search('k1', [candidate(1)]);
    now += 15 * 60_000;
    expect(cache.get('k1')).not.toBeNull();
    now += 1;
    expect(cache.get('k1')).toBeNull();
    expect(cache.size()).toBe(0);
  });

  it('caps the entry count and drops the oldest', () => {
    const cache = new PictureCache({ now: () => 0, maxEntries: 2 });
    cache.search('a', [candidate(1)]);
    cache.search('b', [candidate(2)]);
    cache.search('c', [candidate(3)]);
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).not.toBeNull();
    expect(cache.get('c')).not.toBeNull();
    expect(cache.size()).toBe(2);
  });

  it('caps the image bytes and drops the oldest winner', () => {
    let now = 0;
    const cache = new PictureCache({ now: () => now, maxBytes: 10 });
    cache.winner('a', winner(1, 6));
    now += 1;
    cache.winner('b', winner(2, 6));
    expect(cache.bytes()).toBe(6);
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')?.winner?.image.byteLength).toBe(6);
  });

  it('evicts everything under memory pressure and stores nothing while it lasts', () => {
    let pressure = false;
    const cache = new PictureCache({ now: () => 0, pressure: () => pressure });
    cache.search('a', [candidate(1)]);
    expect(cache.get('a')).not.toBeNull();
    pressure = true;
    expect(cache.get('a')).toBeNull();
    expect(cache.size()).toBe(0);
    cache.search('b', [candidate(2)]);
    cache.winner('b', winner(2));
    expect(cache.size()).toBe(0);
    pressure = false;
    cache.search('b', [candidate(2)]);
    expect(cache.get('b')).not.toBeNull();
  });

  it('is cleared by clear()', () => {
    const cache = new PictureCache({ now: () => 0 });
    cache.search('a', [candidate(1)]);
    cache.clear();
    expect(cache.get('a')).toBeNull();
  });

  it('carries the vet verdict on a winner and never stores an unvetted one (A8)', () => {
    const cache = new PictureCache({ now: () => 0 });
    cache.winner('k1', winner(1));
    expect(cache.get('k1')?.winner?.vet).toBe('show');
    // An unsure result can be passed by a future caller; the cache drops it rather than making it readable.
    cache.winner('k2', { ...winner(2), vet: 'unsure', image: new Uint8Array(3).fill(0xee) });
    expect(cache.get('k2')).toBeNull();
    expect(cache.bytes()).toBe(3);
  });
});
