/**
 * A8 vetting guards (plan 42.1): a 429 candidate is skipped before any show, only vetted bytes enter the in-process
 * LRU, a cache hit carries the vet verdict it was written with, a clue is never cached, and the 429 path ends in the
 * pre-vetted saved fallback rather than an unchecked image. Unlike pictures-service.test.ts, the real fetch layer runs
 * here (only the search, the store and the vet are faked), so the 429 -> null -> no vet path is the production one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PictureCandidate } from '../../src/devices/pictures/sources.ts';
import { pictureCache, resetPictureCache } from '../../src/devices/pictures/cache.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const fakes = vi.hoisted(() => ({
  findCandidates: vi.fn(),
  insertPicture: vi.fn(),
  findCleared: vi.fn(),
  vetPicture: vi.fn(),
}));
vi.mock('../../src/devices/pictures/sources.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/devices/pictures/sources.ts')>()),
  findCandidates: fakes.findCandidates,
}));
vi.mock('../../src/devices/pictures/store.ts', () => ({ insertPicture: fakes.insertPicture, findCleared: fakes.findCleared }));
vi.mock('@bob/ai', async (orig) => ({ ...(await orig<typeof import('@bob/ai')>()), vetPicture: fakes.vetPicture }));

const { showPicture } = await import('../../src/devices/pictures/service.ts');

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const db = {} as never;
const USER = '00000000-0000-4000-8000-000000000001';

const candidate = (n: number): PictureCandidate => ({
  fetchUrl: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Panda_${n}.jpg`,
  creator: 'Jane Doe',
  license: 'cc0',
  licenseVersion: '1.0',
  sourceName: 'wikimedia',
  title: `File:Panda_${n}.jpg`,
});

/** A fake image host: candidate 1 and 2 answer 429, candidate 3 serves a JPEG. */
function rateLimitedThenReady(): typeof fetch {
  return vi.fn(async (url: string | URL | Request) => {
    const n = new URL(String(url)).pathname.split('_').at(-1)?.replace('.jpg', '');
    return n === '3' ? new Response(new Blob([JPEG as Uint8Array<ArrayBuffer>]), { status: 200 }) : new Response('slow down', { status: 429 });
  }) as unknown as typeof fetch;
}

let lines: Array<Record<string, unknown>> = [];
beforeEach(() => {
  vi.resetAllMocks();
  lines = [];
  resetPictureCache();
  setJournalSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
  fakes.insertPicture.mockResolvedValue('pic-1');
  fakes.findCleared.mockResolvedValue(null);
});
afterEach(() => setJournalSink(null));

describe('A8 vetting guards', () => {
  it('skips 429 candidates before the vet and caches only the vetted winner, whose hit keeps the verdict', async () => {
    const cands = [candidate(1), candidate(2), candidate(3)];
    fakes.findCandidates.mockResolvedValue(cands);
    fakes.vetPicture.mockResolvedValue({ verdict: 'show', reason: 'pass' });
    const fetchImpl = rateLimitedThenReady();

    expect(await showPicture(db, USER, { query: 'red panda', purpose: 'answer' }, { fetchImpl }))
      .toMatchObject({ shown: 'picture', pictureId: 'pic-1' });

    // The two 429 answers never reached the vet; only the downloaded third candidate did, byte for byte.
    expect(fakes.vetPicture).toHaveBeenCalledTimes(1);
    expect(fakes.vetPicture.mock.calls[0]?.[0]).toMatchObject({ bytes: JPEG });
    expect(fakes.insertPicture).toHaveBeenCalledTimes(1);
    const key = String(fakes.findCleared.mock.calls[0]?.[2]);
    expect(fakes.insertPicture.mock.calls[0]?.[2]).toMatchObject({ vetKey: key });
    // The one cache entry is the vetted winner: no entry exists for a skipped 429 candidate.
    expect(pictureCache.size()).toBe(1);
    expect(pictureCache.get(key)?.winner).toMatchObject({ vet: 'show', candidate: cands[2], image: JPEG });

    // A warm ask is served from that verdict without another search, download or vet.
    expect(await showPicture(db, USER, { query: 'Red  Panda ', purpose: 'answer' }, { fetchImpl }))
      .toMatchObject({ shown: 'picture' });
    expect(fakes.findCandidates).toHaveBeenCalledTimes(1);
    expect(fakes.vetPicture).toHaveBeenCalledTimes(1);
  });

  it('never caches a clue, even when its search and vet succeed', async () => {
    fakes.findCandidates.mockResolvedValue([candidate(3)]);
    fakes.vetPicture.mockResolvedValue({ verdict: 'show', reason: 'pass' });
    const fetchImpl = rateLimitedThenReady();

    expect(await showPicture(db, USER, { query: 'a tall animal', purpose: 'clue' }, { fetchImpl }))
      .toMatchObject({ shown: 'picture', caption: 'Clue' });
    expect(pictureCache.size()).toBe(0);
    expect(fakes.insertPicture.mock.calls.at(-1)?.[2]).not.toHaveProperty('vetKey');
  });

  it('every 429 candidate falls back only to the pre-vetted saved set, never to an unchecked image', async () => {
    fakes.findCandidates.mockResolvedValue([candidate(1), candidate(2)]);
    const fetchImpl = (async () => new Response('slow down', { status: 429 })) as unknown as typeof fetch;

    const got = await showPicture(db, USER, { query: 'moon', purpose: 'answer' }, { fetchImpl });

    // The saved stand-in comes from the build-vetted manifest (saved.ts requires `vetted: true`), and no search image
    // reached the vet, the store or the cache. The LRU may hold the search's candidate list, never a winner here.
    expect(got).toMatchObject({ shown: 'saved' });
    expect(fakes.vetPicture).not.toHaveBeenCalled();
    expect(fakes.insertPicture).toHaveBeenCalledTimes(1);
    expect(fakes.insertPicture.mock.calls[0]?.[2]).toMatchObject({ contentType: 'image/jpeg' });
    expect(fakes.insertPicture.mock.calls[0]?.[2]).not.toHaveProperty('vetKey');
    const key = String(fakes.findCleared.mock.calls[0]?.[2]);
    expect(pictureCache.get(key)?.winner).toBeNull();
    expect(lines.filter((line) => line.event === 'v2.picture').map((line) => line.outcome)).toEqual(['saved']);
  });
});
