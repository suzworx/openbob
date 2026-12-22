/**
 * Shared statistics for eval scorecards and reporting tools. Pure functions,
 * no I/O, no config imports. The model comparison report can use the same
 * Wilson interval so score CIs mean the same thing everywhere.
 */

/** A binary-style pass rate with its 95% Wilson score interval. */
export interface WilsonSummary {
  n: number;
  mean: number;
  ci95Low: number;
  ci95High: number;
  method: 'wilson';
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Wilson 95% score interval for a pass rate. `successes` may be fractional
 * when it is the sum of per-case means across repeats; `n` is the number of
 * cases (the sample unit), never the number of calls.
 */
export function wilson(successes: number, n: number): WilsonSummary {
  if (!Number.isFinite(successes) || !Number.isFinite(n) || n <= 0) {
    return { n: 0, mean: 0, ci95Low: 0, ci95High: 0, method: 'wilson' };
  }
  const p = Math.min(1, Math.max(0, successes / n));
  const z = 1.96;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    n,
    mean: round4(p),
    ci95Low: round4(Math.max(0, centre - margin)),
    ci95High: round4(Math.min(1, centre + margin)),
    method: 'wilson',
  };
}
