import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchEach, fetchImage } from '../../src/devices/pictures/fetch.ts';
import { resetThumbWidths, type PictureCandidate } from '../../src/devices/pictures/sources.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const OK = 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Panda.jpg';
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = new TextEncoder().encode('RIFF\x10\x00\x00\x00WEBPVP8 ');
const GIF = new TextEncoder().encode('GIF89a......');
const HTML = new TextEncoder().encode('<!doctype html><p>hi</p>');

type Route = (url: string) => Response;

function fakeFetch(route: Route): ReturnType<typeof vi.fn> & typeof fetch {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return route(String(url));
  }) as unknown as ReturnType<typeof vi.fn> & typeof fetch;
}

const image = (bytes: Uint8Array, headers: Record<string, string> = {}): Response =>
  new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), { status: 200, headers: { 'content-type': 'image/jpeg', ...headers } });
const redirect = (location: string): Response => new Response(null, { status: 302, headers: { location } });

/** A body that streams `chunks` one by one, never announcing its length. */
function streamed(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

let lines: Array<Record<string, unknown>> = [];
beforeEach(() => {
  vi.useFakeTimers();
  lines = [];
  setJournalSink((line) => lines.push(JSON.parse(line)));
});
afterEach(() => {
  setJournalSink(null);
  resetThumbWidths();
  vi.useRealTimers();
});

/** An endless body whose underlying source records a cancel, so a test can prove an early exit releases the connection. */
function cancellable(chunk: Uint8Array): { stream: ReadableStream<Uint8Array>; cancel: ReturnType<typeof vi.fn> } {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk.slice());
    },
    cancel,
  });
  return { stream, cancel };
}

const reasons = (): unknown[] => lines.filter((l) => l.event === 'v2.picture_fetch').map((l) => l.reason);

describe('fetchImage', () => {
  it.each([
    ['image/jpeg', JPEG],
    ['image/png', PNG],
    ['image/webp', WEBP],
  ])('accepts %s by its magic bytes', async (type, bytes) => {
    const got = await fetchImage(OK, { fetchImpl: fakeFetch(() => image(bytes, { 'content-type': 'text/plain' })) });
    expect(got?.contentType).toBe(type);
    expect(Array.from(got?.bytes ?? [])).toEqual(Array.from(bytes));
  });

  it.each([['GIF', GIF], ['HTML', HTML]])('refuses a %s body served as image/jpeg', async (_name, bytes) => {
    expect(await fetchImage(OK, { fetchImpl: fakeFetch(() => image(bytes)) })).toBeNull();
    expect(reasons()).toEqual(['type']);
  });

  it('refuses a Content-Length over maxBytes without reading the body', async () => {
    const res = image(JPEG, { 'content-length': '2000000' });
    expect(await fetchImage(OK, { fetchImpl: fakeFetch(() => res) })).toBeNull();
    expect(reasons()).toEqual(['oversize']);
  });

  it('stops a streamed body once it passes maxBytes', async () => {
    const chunk = new Uint8Array(400).fill(0xff);
    const fetchImpl = fakeFetch(() => streamed([chunk, chunk, chunk]));
    expect(await fetchImage(OK, { fetchImpl, maxBytes: 1000 })).toBeNull();
    expect(reasons()).toEqual(['oversize']);
  });

  it('follows a redirect to an allowlisted host', async () => {
    const thumb = 'https://live.staticflickr.com/1/2_b.jpg';
    const fetchImpl = fakeFetch((url) => (url === OK ? redirect(thumb) : image(JPEG)));
    expect((await fetchImage(OK, { fetchImpl }))?.contentType).toBe('image/jpeg');
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toEqual([OK, thumb]);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it.each([
    ['an off-list host', 'https://evil.example.com/x.jpg'],
    ['http', 'http://upload.wikimedia.org/x.jpg'],
    ['a port', 'https://upload.wikimedia.org:8443/x.jpg'],
    ['userinfo', 'https://a:b@upload.wikimedia.org/x.jpg'],
    ['a protocol-relative off-list host', '//evil.example.com/x.jpg'],
    ['a data: URL', 'data:image/jpeg;base64,/9j/4A=='],
    ['a trailing-dot host', 'https://upload.wikimedia.org./x.jpg'],
    ['a malformed Location', 'https://[::1'],
  ])('refuses a redirect to %s without fetching it', async (_name, target) => {
    const fetchImpl = fakeFetch((url) => (url === OK ? redirect(target) : image(JPEG)));
    expect(await fetchImage(OK, { fetchImpl })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual(['redirect']);
  });

  it('follows a relative Location on the same host', async () => {
    const next = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Panda.jpg';
    const fetchImpl = fakeFetch((url) => (url === OK ? redirect('/wikipedia/commons/thumb/a/ab/Panda.jpg') : image(JPEG)));
    expect((await fetchImage(OK, { fetchImpl }))?.contentType).toBe('image/jpeg');
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toEqual([OK, next]);
  });

  it.each([
    ['a redirect', (s: ReadableStream<Uint8Array>) => new Response(s, { status: 302, headers: { location: 'https://evil.example.com/x' } }), 'redirect', {}],
    ['a non-2xx status', (s: ReadableStream<Uint8Array>) => new Response(s, { status: 500 }), 'http', {}],
    ['a Content-Length over maxBytes', (s: ReadableStream<Uint8Array>) => new Response(s, { status: 200, headers: { 'content-length': '2000' } }), 'oversize', { maxBytes: 1000 }],
    ['a stream over maxBytes', (s: ReadableStream<Uint8Array>) => new Response(s, { status: 200 }), 'oversize', { maxBytes: 1000 }],
  ] as const)('cancels the body on %s', async (_name, respond, reason, opts) => {
    const chunk = new Uint8Array(400).fill(0xff);
    const { stream, cancel } = cancellable(chunk);
    expect(await fetchImage(OK, { fetchImpl: fakeFetch(() => respond(stream)), ...opts })).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual([reason]);
  });

  it('follows 3 hops but refuses a 4th', async () => {
    const hop = (n: number): string => `${OK}?hop=${n}`;
    const chain = (last: number): Route => (url) => {
      const n = Number(new URL(url).searchParams.get('hop') ?? 0);
      return n < last ? redirect(hop(n + 1)) : image(JPEG);
    };
    expect(await fetchImage(OK, { fetchImpl: fakeFetch(chain(3)) })).not.toBeNull();
    const tooMany = fakeFetch(chain(4));
    expect(await fetchImage(OK, { fetchImpl: tooMany })).toBeNull();
    expect(tooMany).toHaveBeenCalledTimes(4);
    expect(reasons()).toEqual(['redirect']);
  });

  it('returns null on an http error', async () => {
    expect(await fetchImage(OK, { fetchImpl: fakeFetch(() => new Response('no', { status: 404 })) })).toBeNull();
    expect(reasons()).toEqual(['http']);
  });

  it('respects the abort signal', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fetchImpl = fakeFetch(() => image(JPEG));
    expect(await fetchImage(OK, { fetchImpl, signal: ctrl.signal })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(reasons()).toEqual(['abort']);
  });

  it('respects an abort in the middle of the body', async () => {
    const ctrl = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(JPEG);
        ctrl.signal.addEventListener('abort', () => controller.error(ctrl.signal.reason));
      },
    });
    const pending = fetchImage(OK, { fetchImpl: fakeFetch(() => new Response(stream)), signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 5);
    await vi.advanceTimersByTimeAsync(5);
    expect(await pending).toBeNull();
    expect(reasons()).toEqual(['abort']);
  });

  it('sends only the generic User-Agent and never journals the URL', async () => {
    const fetchImpl = fakeFetch(() => image(GIF));
    await fetchImage(OK, { fetchImpl });
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({ 'User-Agent': 'PictureFetch/1.0' });
    expect(JSON.stringify(lines)).not.toMatch(/wikimedia|Panda/);
  });

  it('falls back from a 640 source to its 960 URL when Commons has no 640, and journals the hop', async () => {
    const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Panda.jpg';
    const primary = `${thumb}/640px-Panda.jpg`;
    const fallback = `${thumb}/960px-Panda.jpg`;
    const fetchImpl = fakeFetch((url) => (url === primary ? new Response('no', { status: 400, headers: { 'retry-after': '' } }) : image(JPEG)));
    const got = await fetchImage(primary, {
      fetchImpl, fallbackUrl: fallback, turnId: 'turn_pic_1', candidate: 1, pictureSource: 'wikimedia',
    });
    expect(got?.contentType).toBe('image/jpeg');
    expect(fetchImpl.mock.calls.map((c) => String(c[0]))).toEqual([primary, fallback]);
    expect(lines.filter((l) => l.event === 'v2.picture_stage')).toEqual([
      expect.objectContaining({
        turn_id: 'turn_pic_1', stage: 'candidate_start', candidate: 1, picture_source: 'wikimedia', reason: 'fallback',
      }),
    ]);
    expect(reasons()).toEqual([]);
  });

  it('never falls back on a 429: the candidate is skipped rather than widened', async () => {
    const primary = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Panda.jpg/640px-Panda.jpg';
    const fetchImpl = fakeFetch(() => new Response('slow down', { status: 429 }));
    expect(await fetchImage(primary, {
      fetchImpl, retryOn429: false,
      fallbackUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Panda.jpg/960px-Panda.jpg',
    })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual(['rate_limited']);
  });
});

describe('fetchEach', () => {
  /** The candidates that downloaded, in candidate order. */
  const downloaded = async (attempts: ReturnType<typeof fetchEach>): Promise<string[]> => {
    const images = await Promise.all(attempts.map((a) => a.image));
    return attempts.filter((_, i) => images[i] !== null).map((a) => a.candidate.title);
  };
  const cand = (n: number): PictureCandidate => ({
    fetchUrl: `${OK}?n=${n}`, creator: '', license: 'cc0', licenseVersion: '', sourceName: 'wikimedia', title: `p${n}`,
  });

  const FLICKR = 'https://live.staticflickr.com/1/2_b.jpg';
  const at = (url: string, n: number): PictureCandidate => ({ ...cand(n), fetchUrl: `${url}?n=${n}` });

  /** A fetch that answers each URL after 30 - n*10 ms and records the peak in flight per host. */
  function timed(): { fetchImpl: typeof fetch; peak: Map<string, number> } {
    const inFlight = new Map<string, number>();
    const peak = new Map<string, number>();
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = new URL(String(url));
      const n = Number(u.searchParams.get('n'));
      inFlight.set(u.hostname, (inFlight.get(u.hostname) ?? 0) + 1);
      peak.set(u.hostname, Math.max(peak.get(u.hostname) ?? 0, inFlight.get(u.hostname) ?? 0));
      await new Promise((r) => setTimeout(r, 30 - n * 10)); // the last candidate answers first
      inFlight.set(u.hostname, (inFlight.get(u.hostname) ?? 0) - 1);
      return image(n === 1 ? GIF : PNG);
    }) as unknown as typeof fetch;
    return { fetchImpl, peak };
  }

  it('fetches up to 3, at most 2 per host, and keeps candidate order, skipping failures', async () => {
    const { fetchImpl, peak } = timed();
    const pending = downloaded(fetchEach([cand(0), cand(1), cand(2), cand(3)], { fetchImpl }));
    await vi.advanceTimersByTimeAsync(19);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // the third waits for a slot
    await vi.advanceTimersByTimeAsync(41);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(await pending).toEqual(['p0', 'p2']);
    expect(peak.get('upload.wikimedia.org')).toBe(2);
  });

  it('does not hold back a different host', async () => {
    const { fetchImpl, peak } = timed();
    const pending = downloaded(fetchEach([cand(0), cand(1), at(FLICKR, 2)], { fetchImpl }));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30);
    expect(await pending).toEqual(['p0', 'p2']);
    expect(peak.get('upload.wikimedia.org')).toBe(2);
    expect(peak.get('live.staticflickr.com')).toBe(1);
  });

  it('skips a 429 candidate at once and downloads the next, with no Retry-After wait (A5)', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const n = Number(new URL(String(url)).searchParams.get('n'));
      return n === 0 ? new Response('slow down', { status: 429 }) : image(JPEG);
    }) as unknown as typeof fetch;
    const started = Date.now();
    const attempts = fetchEach([cand(0), cand(1)], { fetchImpl });
    const images = await Promise.all(attempts.map((a) => a.image));
    expect(images[0]).toBeNull();
    expect(images[1]?.contentType).toBe('image/jpeg');
    expect(fetchImpl).toHaveBeenCalledTimes(2); // the 429 candidate was not retried
    expect(Date.now() - started).toBe(0); // no 300 ms Retry-After wait
    expect(reasons()).toEqual(['rate_limited']);
  });

  it('does not wait out a Retry-After of a candidate that has an alternative (A5)', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const n = Number(new URL(String(url)).searchParams.get('n'));
      return n === 0 ? new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }) : image(JPEG);
    }) as unknown as typeof fetch;
    const pending = Promise.all(fetchEach([cand(0), cand(1)], { fetchImpl }).map((a) => a.image));
    expect(await pending).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves each image as its own download lands, not when the slowest one does', async () => {
    // A JS stream body (a Blob body reads on real I/O ticks, which fake timers do not advance).
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      await new Promise((r) => setTimeout(r, String(url).startsWith(FLICKR) ? 10 : 30));
      return streamed([PNG.slice()]);
    }) as unknown as typeof fetch;
    const attempts = fetchEach([cand(0), at(FLICKR, 2)], { fetchImpl });
    const landed: number[] = [];
    attempts.forEach((a, i) => void a.image.then(() => landed.push(i)));
    await vi.advanceTimersByTimeAsync(20); // FLICKR answers at 10 ms, candidate 0 at 30 ms
    expect(landed).toEqual([1]);
    await vi.advanceTimersByTimeAsync(20);
    expect(landed).toEqual([1, 0]);
  });
});

describe('429 retry', () => {
  const tooMany = (headers: Record<string, string> = {}): Response => new Response('slow down', { status: 429, headers });

  it('retries a 429 once after 300 ms and succeeds', async () => {
    const answers = [tooMany(), image(JPEG)];
    const fetchImpl = fakeFetch(() => answers.shift() ?? tooMany());
    const pending = fetchImage(OK, { fetchImpl });
    await vi.advanceTimersByTimeAsync(299);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending)?.contentType).toBe('image/jpeg');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(reasons()).toEqual([]);
  });

  it('waits a Retry-After of at most 1 s instead', async () => {
    const answers = [tooMany({ 'retry-after': '1' }), image(JPEG)];
    const fetchImpl = fakeFetch(() => answers.shift() ?? tooMany());
    const pending = fetchImage(OK, { fetchImpl });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).not.toBeNull();
  });

  it('gives null with reason rate_limited after a second 429', async () => {
    const fetchImpl = fakeFetch(() => tooMany());
    const pending = fetchImage(OK, { fetchImpl });
    await vi.advanceTimersByTimeAsync(300);
    expect(await pending).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(reasons()).toEqual(['rate_limited']);
  });

  it('skips the retry when Retry-After asks for more than 1 s', async () => {
    const answers = [tooMany({ 'retry-after': '30' }), image(JPEG)];
    const fetchImpl = fakeFetch(() => answers.shift() ?? tooMany());
    expect(await fetchImage(OK, { fetchImpl })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual(['rate_limited']);
  });

  it('skips the retry when the deadline is nearly spent', async () => {
    const answers = [tooMany(), image(JPEG)];
    const fetchImpl = fakeFetch(() => answers.shift() ?? tooMany());
    const got = await fetchImage(OK, { fetchImpl, deadline: Date.now() + 400 });
    expect(got).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual(['rate_limited']);
  });

  it('journals a 429 retry hop as a candidate_start stage, with no URL', async () => {
    const answers = [tooMany({ 'retry-after': '1' }), image(JPEG)];
    const fetchImpl = fakeFetch(() => answers.shift() ?? tooMany());
    const pending = fetchImage(OK, { fetchImpl, turnId: 'turn_pic_1', candidate: 2, pictureSource: 'wikimedia' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).not.toBeNull();
    const stages = lines.filter((line) => line.event === 'v2.picture_stage');
    expect(stages).toEqual([expect.objectContaining({
      turn_id: 'turn_pic_1', stage: 'candidate_start', candidate: 2, picture_source: 'wikimedia', ms: 1000, reason: 'retry',
    })]);
    expect(JSON.stringify(stages)).not.toMatch(/wikimedia\.org|Panda/);
  });

  it('does not wait at all when the signal aborted with the 429', async () => {
    const ctrl = new AbortController();
    const fetchImpl = fakeFetch(() => {
      ctrl.abort();
      return tooMany();
    });
    expect(await fetchImage(OK, { fetchImpl, signal: ctrl.signal })).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(reasons()).toEqual(['abort']);
  });

  it('gives up the wait when the signal aborts', async () => {
    const ctrl = new AbortController();
    const fetchImpl = fakeFetch(() => tooMany());
    const pending = fetchImage(OK, { fetchImpl, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(reasons()).toEqual(['abort']);
  });
});
