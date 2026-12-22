import { describe, expect, it } from 'vitest';
import {
  BENCH_DEFAULTS,
  REPLAY_LATENCY,
  createSeededRandom,
  evaluateBounds,
  parseArgs,
  percentile,
  replayDelayMs,
  replayHedgeCount,
  type PassSummary,
} from '../../scripts/memory-search-bench.ts';

function pass(overrides: Partial<PassSummary> = {}): PassSummary {
  return {
    p50Ms: 400,
    p95Ms: 900,
    p99Ms: 1_100,
    fallbackCount: 0,
    fallbackRate: 0,
    recallMean: 1,
    exactChecked: 500,
    foreignLeaks: 0,
    embeddingCalls: 500,
    ...overrides,
  };
}

function bounds(overrides: Record<string, unknown> = {}) {
  return {
    unhedged: pass({ p95Ms: 1_160 }),
    hedged: pass({ p95Ms: 900 }),
    p95ImprovementRate: 0.224,
    minP95Improvement: 0.1,
    maxP95Ms: 1_200,
    maxFallbackRate: 0.02,
    minRecall: 0.95,
    ...overrides,
  };
}

describe('memory search benchmark options', () => {
  it('uses the claim sample sizes and bounds by default', () => {
    expect(BENCH_DEFAULTS).toMatchObject({
      embedder: 'replay',
      queries: 500,
      warmup: 25,
      memories: 10_000,
      otherAccounts: 2,
      otherRows: 2_000,
      topK: 8,
      maxP95Ms: 1_200,
      maxFallbackRate: 0.02,
      minRecall: 0.95,
      minP95Improvement: 0.1,
    });
    expect(parseArgs([])).toEqual(BENCH_DEFAULTS);
  });

  it('parses both embedder modes and overrides', () => {
    expect(parseArgs(['--embedder=live', '--queries=12', '--warmup=0', '--memories=20', '--seed=7', '--top-k=4', '--max-p95-ms=900', '--max-fallback-rate=0.05', '--min-recall=0.9', '--min-p95-improvement=0.2', '--other-accounts=0', '--other-rows=0'])).toEqual({
      embedder: 'live',
      queries: 12,
      warmup: 0,
      memories: 20,
      otherAccounts: 0,
      otherRows: 0,
      seed: 7,
      topK: 4,
      maxP95Ms: 900,
      maxFallbackRate: 0.05,
      minRecall: 0.9,
      minP95Improvement: 0.2,
    });
    expect(parseArgs(['--embedder=replay']).embedder).toBe('replay');
  });

  it.each([
    ['--embedder=other', /--embedder must be live or replay/],
    ['--queries=0', /positive integer/],
    ['--warmup=-1', /non-negative integer/],
    ['--seed=1.5', /non-negative integer/],
    ['--max-fallback-rate=1.5', /number from 0 to 1/],
    ['--min-recall=-0.1', /number from 0 to 1/],
    ['--min-p95-improvement=1.5', /number from 0 to 1/],
    ['--max-p95-ms=0', /positive number/],
    ['--unknown=1', /unknown option/],
    ['queries=5', /unknown argument/],
    ['--queries', /needs =value/],
    ['--memories=100', /must be at least --warmup \+ --queries/],
  ])('rejects %s', (argument, expected) => {
    expect(() => parseArgs([argument])).toThrow(expected);
  });
});

describe('percentile and stated bounds', () => {
  it('uses nearest rank on ascending values', () => {
    const values = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile(values, 0.99)).toBe(99);
    expect(percentile([4], 0.95)).toBe(4);
    expect(() => percentile([], 0.5)).toThrow(/at least one value/);
  });

  it('passes at the bounds and fails every bound that is crossed', () => {
    expect(evaluateBounds(bounds())).toEqual([]);
    expect(evaluateBounds(bounds({ hedged: pass({ p95Ms: 1_200 }) }))).toContain(
      'hedged p95 1200.0 ms is >= the 1200 ms bound',
    );
    expect(evaluateBounds(bounds({ p95ImprovementRate: 0.05 }))).toEqual([
      'hedged p95 900.0 ms is only 5.0% lower than unhedged 1160.0 ms; needs at least 10.0% lower',
    ]);
    expect(evaluateBounds(bounds({ hedged: pass({ fallbackRate: 0.0201 }) }))).toEqual([
      'hedged fallback rate 2.01% is above the 2.00% bound',
    ]);
    expect(evaluateBounds(bounds({ hedged: pass({ recallMean: 0.949 }) }))).toEqual([
      'replay recall@K 0.949 is below the 0.950 bound',
    ]);
    expect(evaluateBounds(bounds({ hedged: pass({ foreignLeaks: 1 }), unhedged: pass({ foreignLeaks: 1 }) }))).toEqual([
      '2 other-account row(s) appeared in results',
    ]);
  });

  it('does not gate or report recall in live mode (recallMean null)', () => {
    expect(evaluateBounds(bounds({ hedged: pass({ recallMean: null }), unhedged: pass({ recallMean: null }) }))).toEqual([]);
    expect(evaluateBounds(bounds({ hedged: pass({ p95Ms: 1_100 }), p95ImprovementRate: 0.06 }))).toHaveLength(1);
  });
});

describe('replay latency distribution', () => {
  it('documents the measured median and p95 it is calibrated to', () => {
    expect(REPLAY_LATENCY).toEqual({ medianMs: 399, p95Ms: 1162 });
  });

  it('draws deterministic positive log-normal delays close to the measured p50 and p95', () => {
    const first = createSeededRandom(42);
    const second = createSeededRandom(42);
    expect(replayDelayMs(first)).toBe(replayDelayMs(second));
    const random = createSeededRandom(99);
    const draws = Array.from({ length: 20_000 }, () => replayDelayMs(random)).sort((a, b) => a - b);
    expect(draws.every((value) => Number.isFinite(value) && value > 0)).toBe(true);
    expect(percentile(draws, 0.5)).toBeGreaterThan(350);
    expect(percentile(draws, 0.5)).toBeLessThan(450);
    expect(percentile(draws, 0.95)).toBeGreaterThan(1_050);
    expect(percentile(draws, 0.95)).toBeLessThan(1_280);
  });

  it('counts the queries that fire a hedge under the seed-1 replay plan', () => {
    const count = replayHedgeCount(1, 25, 500, 500);
    expect(count).toBe(190);
    expect(replayHedgeCount(1, 25, 500, 500)).toBe(count);
    expect(replayHedgeCount(1, 25, 500, 0)).toBe(0);
  });
});
