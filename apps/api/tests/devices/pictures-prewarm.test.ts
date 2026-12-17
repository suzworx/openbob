/** The picture-path warm-up (A2): three tiny requests, counts/ms only, at most every 5 minutes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPicturePrewarm, warmPictures } from '../../src/devices/pictures/prewarm.ts';
import { resetThumbWidths } from '../../src/devices/pictures/sources.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

let lines: Array<Record<string, unknown>> = [];
beforeEach(() => {
  lines = [];
  resetThumbWidths();
  setJournalSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
});
afterEach(() => {
  setJournalSink(null);
  vi.useRealTimers();
});

const prewarmLines = (): Array<Record<string, unknown>> => lines.filter((line) => line.event === 'v2.picture_prewarm');

describe('warmPictures', () => {
  it('warms Openverse, the Wikimedia thumb and the Gateway with one tiny request each, and journals counts only', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    let now = 1_000;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method });
      return new Response('warm', { status: 200 });
    }) as unknown as typeof fetch;
    const gatewayWarm = vi.fn(async () => 12);

    await warmPictures({ fetchImpl, gatewayWarm, now: () => { now += 5; return now; } });

    expect(calls.map((c) => new URL(c.url).hostname).sort()).toEqual(['api.openverse.org', 'upload.wikimedia.org']);
    expect(calls.find((c) => c.url.includes('upload.wikimedia.org'))?.method).toBe('HEAD');
    expect(gatewayWarm).toHaveBeenCalledTimes(1);
    expect(prewarmLines()).toEqual([expect.objectContaining({ targets: 3, ok: 3, failed: 0 })]);
    const text = JSON.stringify(prewarmLines());
    for (const leak of ['openverse', 'wikimedia', 'gateway', 'http']) expect(text.toLowerCase()).not.toContain(leak);
  });

  it('counts a network failure and a missing gateway key without throwing', async () => {
    const fetchImpl = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    await warmPictures({ fetchImpl, gatewayWarm: async () => null });
    expect(prewarmLines()).toEqual([expect.objectContaining({ targets: 3, ok: 0, failed: 3 })]);
  });

  it('a 400 on the 640 probe teaches the source module that Commons has no 640', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      return new Response('no', { status: url.includes('upload.wikimedia.org') ? 400 : 200 });
    }) as unknown as typeof fetch;
    await warmPictures({ fetchImpl, gatewayWarm: async () => 1 });
    const { findCandidates } = await import('../../src/devices/pictures/sources.ts');
    const search = (async () => new Response(JSON.stringify({
      results: [{
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Panda.jpg', width: 3900,
        license: 'cc0', license_version: '1.0', title: 'Panda', creator: 'A', source: 'wikimedia',
      }],
    }), { status: 200 })) as unknown as typeof fetch;
    const [candidate] = await findCandidates('panda', { fetchImpl: search });
    expect(candidate?.fetchUrl).toMatch(/\/960px-/);
    expect(candidate?.fallbackUrl).toBeUndefined();
  });
});

describe('startPicturePrewarm', () => {
  it('runs at once and then at most every 5 minutes', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => { calls += 1; return new Response('warm'); }) as unknown as typeof fetch;
    const stop = startPicturePrewarm({ fetchImpl, gatewayWarm: async () => 1, enabled: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(4);
    stop();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toBe(4);
  });

  it('is off under vitest and with BOB_PICTURE_PREWARM=0', async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const before = process.env.BOB_PICTURE_PREWARM;
    process.env.BOB_PICTURE_PREWARM = '0';
    try {
      const stop = startPicturePrewarm({ fetchImpl, gatewayWarm: async () => 1 });
      stop();
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      if (before === undefined) delete process.env.BOB_PICTURE_PREWARM;
      else process.env.BOB_PICTURE_PREWARM = before;
    }
  });
});
