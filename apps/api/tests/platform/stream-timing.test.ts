import { describe, expect, it } from 'vitest';
import {
  chunkGapSummary, createTextChunkDetector, nearestRankPercentile, outputTokensPerSecond,
} from '../../src/platform/observability/stream-timing.ts';

const MARKER = '"type":"text-delta"';

describe('nearestRankPercentile', () => {
  it('returns undefined for an empty list', () => {
    expect(nearestRankPercentile([], 50)).toBeUndefined();
  });

  it('uses the nearest rank rounded up on an ascending list', () => {
    expect(nearestRankPercentile([10, 20, 30, 40], 50)).toBe(20);
    expect(nearestRankPercentile([10, 20, 30, 40], 95)).toBe(40);
    expect(nearestRankPercentile([10, 20, 30], 50)).toBe(20);
    expect(nearestRankPercentile([7], 95)).toBe(7);
  });
});

describe('chunkGapSummary', () => {
  it('reports no percentiles for zero or one chunk', () => {
    expect(chunkGapSummary([])).toEqual({ chunks: 0 });
    expect(chunkGapSummary([100])).toEqual({ chunks: 1 });
  });

  it('computes nearest-rank p50 and p95 of consecutive gaps', () => {
    expect(chunkGapSummary([0, 25, 70])).toEqual({ chunks: 3, p50Ms: 25, p95Ms: 45 });
    expect(chunkGapSummary([0, 10, 40, 70])).toEqual({ chunks: 4, p50Ms: 30, p95Ms: 30 });
  });

  it('clamps a backwards clock step to zero and rounds fractional gaps', () => {
    expect(chunkGapSummary([100, 90, 115.6])).toEqual({ chunks: 3, p50Ms: 0, p95Ms: 26 });
  });
});

describe('outputTokensPerSecond', () => {
  it('divides provider output tokens by model seconds and rounds to two decimals', () => {
    expect(outputTokensPerSecond(50, 1000)).toBe(50);
    expect(outputTokensPerSecond(1, 3)).toBe(333.33);
    expect(outputTokensPerSecond(0, 500)).toBe(0);
  });

  it('is undefined when unmeasured or outside the bound', () => {
    expect(outputTokensPerSecond(undefined, 1000)).toBeUndefined();
    expect(outputTokensPerSecond(10, undefined)).toBeUndefined();
    expect(outputTokensPerSecond(10, 0)).toBeUndefined();
    expect(outputTokensPerSecond(10, -1)).toBeUndefined();
    expect(outputTokensPerSecond(-1, 1000)).toBeUndefined();
    expect(outputTokensPerSecond(Number.NaN, 1000)).toBeUndefined();
    expect(outputTokensPerSecond(100_000, 500)).toBeUndefined();
  });
});

describe('createTextChunkDetector', () => {
  it('reports each read carrying a text-delta marker and nothing for other events', () => {
    const detect = createTextChunkDetector();
    expect(detect('{"type":"start"}')).toBe(false);
    expect(detect(`{${MARKER},"id":"t","delta":"hi"}`)).toBe(true);
    expect(detect('{"type":"text-end","id":"t"}')).toBe(false);
    expect(detect(`{${MARKER},"id":"t","delta":" there"}`)).toBe(true);
  });

  it('catches a marker split across two reads at every offset', () => {
    for (let at = 1; at < MARKER.length; at += 1) {
      const detect = createTextChunkDetector();
      expect(detect(MARKER.slice(0, at))).toBe(false);
      expect(detect(MARKER.slice(at))).toBe(true);
    }
  });

  it('counts a read ending with the complete marker once, never the next unrelated read', () => {
    const detect = createTextChunkDetector();
    expect(detect(`{"type":"start"}{${MARKER}`)).toBe(true);
    expect(detect('{"type":"text-end","id":"t"}')).toBe(false);
    expect(detect('plain tail without the marker')).toBe(false);
  });
});
