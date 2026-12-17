import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWLIST_HOSTS, findCandidates, isAllowedUrl, noteThumbWidth, resetThumbWidths,
} from '../../src/devices/pictures/sources.ts';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/openverse-pictures.json', import.meta.url), 'utf8')) as {
  results: Array<Record<string, unknown>>;
};

function fakeFetch(body: unknown = fixture): ReturnType<typeof vi.fn> & typeof fetch {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as ReturnType<typeof vi.fn> & typeof fetch;
}

const requested = (f: ReturnType<typeof vi.fn>): URL => new URL(String(f.mock.calls[0]?.[0]));

afterEach(() => resetThumbWidths());

describe('findCandidates', () => {
  it('keeps only usable pictures and drops every bad kind', async () => {
    const got = await findCandidates('red panda', { limit: 20, fetchImpl: fakeFetch() });
    expect(got.map((c) => c.title)).toEqual([
      'Red panda in a tree', 'Small owl', 'Panda in snow', 'Harbor seal on a rock', 'Mountain range at sunset', 'Flag iris flower',
    ]);
  });

  it('drops BY and BY-SA items with no creator to credit', async () => {
    const got = await findCandidates('panda', { limit: 20, fetchImpl: fakeFetch() });
    expect(got.map((c) => c.title)).not.toContain('Uncredited panda');
  });

  it('asks for the 640 px source first and keeps the 960 px Wikimedia thumbnail as the fallback (A1)', async () => {
    const [panda, owl] = await findCandidates('red panda', { fetchImpl: fakeFetch() });
    expect(panda).toEqual({
      fetchUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Red_panda.jpg/640px-Red_panda.jpg',
      fallbackUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Red_panda.jpg/960px-Red_panda.jpg',
      creator: 'Jane Doe',
      license: 'cc0',
      licenseVersion: '1.0',
      sourceName: 'wikimedia',
      title: 'Red panda in a tree',
    });
    expect(owl?.fetchUrl).toBe('https://upload.wikimedia.org/wikipedia/commons/c/cd/Small_owl.jpg');
  });

  it('gives a 641-960 px original the 640 thumb and the original as its fallback, and a 640 px or narrower one itself', async () => {
    const item = (url: string, width: number): Record<string, unknown> =>
      ({ url, width, license: 'cc0', license_version: '1.0', title: 'Fox', creator: 'A', source: 'wikimedia' });
    const body = { results: [
      item('https://upload.wikimedia.org/wikipedia/commons/1/1a/Fox_a.jpg', 600),
      item('https://upload.wikimedia.org/wikipedia/commons/1/1b/Fox_b.png', 600),
      item('https://upload.wikimedia.org/wikipedia/commons/1/1c/Fox_c.jpg', 960),
      item('https://upload.wikimedia.org/wikipedia/commons/1/1d/Fox_d.jpg', 961),
      item('https://upload.wikimedia.org/wikipedia/commons/1/1e/Fox_e.jpg', 500),
    ] };
    const got = await findCandidates('fox', { fetchImpl: fakeFetch(body) });
    expect(got).toEqual([
      expect.objectContaining({ fetchUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1a/Fox_a.jpg' }),
      expect.objectContaining({ fetchUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1b/Fox_b.png' }),
      expect.objectContaining({
        fetchUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1c/Fox_c.jpg/640px-Fox_c.jpg',
        fallbackUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1c/Fox_c.jpg',
      }),
      expect.objectContaining({
        fetchUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1d/Fox_d.jpg/640px-Fox_d.jpg',
        fallbackUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1d/Fox_d.jpg/960px-Fox_d.jpg',
      }),
      expect.objectContaining({ fetchUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/1e/Fox_e.jpg' }),
    ]);
    expect(got[0]).not.toHaveProperty('fallbackUrl');
    expect(got[1]).not.toHaveProperty('fallbackUrl');
    expect(got[4]).not.toHaveProperty('fallbackUrl');
  });

  it('learns once that Commons serves no 640 and asks for the 960 thumb directly afterwards (A1)', async () => {
    noteThumbWidth('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Red_panda.jpg/640px-Red_panda.jpg', 400);
    const [panda] = await findCandidates('red panda', { fetchImpl: fakeFetch() });
    expect(panda?.fetchUrl).toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Red_panda.jpg/960px-Red_panda.jpg');
    expect(panda?.fallbackUrl).toBeUndefined();
  });

  it('uses Flickr\'s 640 `_z` size for a NASA photo, with the original `_b` as the fallback (A1)', async () => {
    const body = { results: [{
      url: 'https://live.staticflickr.com/65535/50394724127_04da0937bf_b.jpg',
      width: 1024, license: 'cc0', license_version: '1.0', title: 'Rocket', creator: 'A', source: 'nasa',
    }] };
    const got = await findCandidates('rocket', { fetchImpl: fakeFetch(body) });
    expect(got[0]).toMatchObject({
      fetchUrl: 'https://live.staticflickr.com/65535/50394724127_04da0937bf_z.jpg',
      fallbackUrl: 'https://live.staticflickr.com/65535/50394724127_04da0937bf_b.jpg',
    });
  });

  it('never asks for a Wikimedia original wider than 960 px, only a standard thumbnail', async () => {
    const got = await findCandidates('panda', { limit: 20, fetchImpl: fakeFetch() });
    const wideOriginals = fixture.results
      .filter((r) => String(r.url).startsWith('https://upload.wikimedia.org/') && Number(r.width ?? 0) > 960)
      .map((r) => String(r.url));
    expect(wideOriginals.length).toBeGreaterThan(0);
    for (const c of got) {
      expect(wideOriginals).not.toContain(c.fetchUrl);
      if (c.fallbackUrl !== undefined) expect(wideOriginals).not.toContain(c.fallbackUrl);
    }
    for (const c of got.filter((x) => x.fetchUrl.includes('/thumb/'))) expect(c.fetchUrl).toMatch(/\/(640|960|500)px-[^/]+$/);
  });

  it('drops NC and ND licences', async () => {
    const got = await findCandidates('panda', { limit: 20, fetchImpl: fakeFetch() });
    expect(got.some((c) => /nc|nd/.test(c.license))).toBe(false);
    expect(got.map((c) => c.title)).not.toContain('Panda NC');
    expect(got.map((c) => c.title)).not.toContain('Panda ND');
  });

  it('drops a fetch URL whose host is not allowlisted', async () => {
    const got = await findCandidates('panda', { limit: 20, fetchImpl: fakeFetch() });
    for (const t of ['Panda elsewhere', 'Panda over http', 'Panda lookalike host', 'Panda userinfo host', 'Panda odd port']) {
      expect(got.map((c) => c.title)).not.toContain(t);
    }
    for (const c of got) expect(ALLOWLIST_HOSTS.has(new URL(c.fetchUrl).hostname)).toBe(true);
  });

  it('honours the limit (default 5)', async () => {
    const many = { results: Array.from({ length: 8 }, () => fixture.results[0]) };
    expect(await findCandidates('red panda', { fetchImpl: fakeFetch(many) })).toHaveLength(5);
    expect(await findCandidates('red panda', { limit: 2, fetchImpl: fakeFetch(many) })).toHaveLength(2);
  });

  it('searches Openverse safely, with nasa only for space words', async () => {
    const plain = fakeFetch();
    await findCandidates('elephant', { fetchImpl: plain });
    const url = requested(plain);
    expect(url.origin + url.pathname).toBe('https://api.openverse.org/v1/images/');
    expect(url.searchParams.get('mature')).toBe('false');
    expect(url.searchParams.get('page_size')).toBe('20');
    expect(url.searchParams.get('source')).toBe('wikimedia');

    const rocket = fakeFetch();
    await findCandidates('rocket', { fetchImpl: rocket });
    expect(requested(rocket).searchParams.get('source')).toBe('wikimedia,nasa');

    const forced = fakeFetch();
    await findCandidates('a shiny thing', { space: true, fetchImpl: forced });
    expect(requested(forced).searchParams.get('source')).toBe('wikimedia,nasa');
  });

  it('stops when the signal aborts', async () => {
    const aborted = AbortSignal.abort();
    const f = fakeFetch();
    await expect(findCandidates('panda', { fetchImpl: f, signal: aborted })).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();

    const ctrl = new AbortController();
    const hanging = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })) as unknown as typeof fetch;
    const pending = findCandidates('panda', { fetchImpl: hanging, signal: ctrl.signal });
    ctrl.abort();
    await expect(pending).rejects.toThrow();
  });

  it('sends a generic User-Agent naming nothing private', async () => {
    const f = fakeFetch();
    await findCandidates('panda', { fetchImpl: f });
    const init = f.mock.calls[0]?.[1] as RequestInit;
    const ua = new Headers(init.headers).get('user-agent') ?? '';
    expect(ua).toBe('PictureFetch/1.0');
    expect(ua).not.toMatch(/bob|bob|github|suzworx|@/i);
  });
});

describe('isAllowedUrl', () => {
  it('allows an https URL on an allowlisted host', () => {
    expect(isAllowedUrl('https://upload.wikimedia.org/x')).toBe(true);
  });

  it.each([
    ['http', 'http://upload.wikimedia.org/x'],
    ['an off-list host', 'https://evil.example.com/x'],
    ['a port', 'https://upload.wikimedia.org:8443/x'],
    ['a username', 'https://a@upload.wikimedia.org/x'],
    ['a password only', 'https://:pw@upload.wikimedia.org/x'],
    ['a trailing-dot host', 'https://upload.wikimedia.org./x'],
    ['not a URL', 'not a url'],
  ])('refuses %s', (_name, url) => {
    expect(isAllowedUrl(url)).toBe(false);
  });
});
