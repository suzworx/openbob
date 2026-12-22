import { describe, expect, it } from 'vitest';
import {
  BENCH_DEFAULTS,
  REPLAY_LATENCY,
  createSeededRandom,
  evaluateBounds,
  parseArgs,
  percentile,
  replayDelayMs,
} from '../../scripts/memory-search-bench.ts';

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
    });
    expect(parseArgs([])).toEqual(BENCH_DEFAULTS);
  });

  it('parses both embedder modes and overrides', () => {
    expect(parseArgs(['--embedder=live', '--queries=12', '--warmup=0', '--memories=20', '--seed=7', '--top-k=4', '--max-p95-ms=900', '--max-fallback-rate=0.05', '--min-recall=0.9', '--other-accounts=0', '--other-rows=0'])).toEqual({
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
    const passing = {
      p95Ms: 1_199.9,
      fallbackRate: 0.02,
      recallMean: 0.95,
      foreignLeaks: 0,
      maxP95Ms: 1_200,
      maxFallbackRate: 0.02,
      minRecall: 0.95,
    };
    expect(evaluateBounds(passing)).toEqual([]);
    expect(evaluateBounds({ ...passing, p95Ms: 1_200 })).toEqual([
      'p95 1200.0 ms is >= the 1200 ms bound',
    ]);
    expect(evaluateBounds({ ...passing, fallbackRate: 0.0201 })).toEqual([
      'fallback rate 2.01% is above the 2.00% bound',
    ]);
    expect(evaluateBounds({ ...passing, recallMean: 0.949 })).toEqual([
      'recall@K 0.949 is below the 0.950 bound',
    ]);
    expect(evaluateBounds({ ...passing, foreignLeaks: 1 })).toEqual([
      '1 other-account row(s) appeared in results',
    ]);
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
});
