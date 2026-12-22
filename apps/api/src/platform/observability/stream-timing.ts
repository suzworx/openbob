/**
 * Per-turn streaming timing: the gaps between text chunks as a gateway
 * delivers them and the output token rate derived from provider-reported
 * output tokens. Gateways batch tokens into chunks, so a gap is an
 * inter-chunk gap, never asserted to be the gap between two tokens.
 */

/** Per-turn chunk-gap summary; gaps are absent when fewer than two chunks arrived. */
export interface ChunkGapSummary {
  chunks: number;
  p50Ms?: number;
  p95Ms?: number;
}

const MAX_TOKENS_PER_SECOND = 100_000;
const TEXT_DELTA_MARKER = '"type":"text-delta"';
const TAIL_CHARS = TEXT_DELTA_MARKER.length - 1;

/** Nearest-rank percentile (1-based rank, rounded up) of an ascending list; undefined when empty. */
export function nearestRankPercentile(ascending: readonly number[], percentile: number): number | undefined {
  if (ascending.length === 0) return undefined;
  const rank = Math.ceil((percentile / 100) * ascending.length);
  const index = Math.min(ascending.length - 1, Math.max(0, rank - 1));
  return ascending[index];
}

/** Chunk count and nearest-rank p50/p95 of gaps between consecutive arrival times, in whole ms (never negative). */
export function chunkGapSummary(arrivalMs: readonly number[]): ChunkGapSummary {
  const gaps: number[] = [];
  let previous: number | undefined;
  for (const at of arrivalMs) {
    if (previous !== undefined) gaps.push(Math.max(0, Math.round(at - previous)));
    previous = at;
  }
  gaps.sort((a, b) => a - b);
  const p50Ms = nearestRankPercentile(gaps, 50);
  const p95Ms = nearestRankPercentile(gaps, 95);
  return {
    chunks: arrivalMs.length,
    ...(p50Ms !== undefined ? { p50Ms } : {}),
    ...(p95Ms !== undefined ? { p95Ms } : {}),
  };
}

/**
 * Provider-reported output tokens for the turn divided by the model-stage
 * wall time (`modelMs`), rounded to two decimals. Undefined when either value
 * is missing, the duration is non-positive or the rate exceeds the bounded cap.
 */
export function outputTokensPerSecond(outputTokens: number | undefined, modelMs: number | undefined): number | undefined {
  if (outputTokens === undefined || modelMs === undefined) return undefined;
  if (!Number.isFinite(outputTokens) || !Number.isFinite(modelMs)) return undefined;
  if (outputTokens < 0 || modelMs <= 0) return undefined;
  const rate = Math.round((outputTokens * 100_000) / modelMs) / 100;
  return rate > MAX_TOKENS_PER_SECOND ? undefined : rate;
}

/**
 * Reports whether this read of an SSE body carries a `text-delta` part. A
 * marker split across two reads is caught by keeping the previous read's tail.
 */
export function createTextChunkDetector(): (chunkText: string) => boolean {
  let tail = '';
  return (chunkText: string): boolean => {
    const seen = (tail + chunkText).includes(TEXT_DELTA_MARKER);
    tail = chunkText.slice(-TAIL_CHARS);
    return seen;
  };
}
