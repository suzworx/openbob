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

/** Resamples behind every bootstrap interval, so reports can name the method exactly. */
export const BOOTSTRAP_ITERATIONS = 2000;
/** Fixed seed: the same fixture means always give the same bootstrap interval. */
export const BOOTSTRAP_SEED = 20261222;

/** A 95% interval over fixture means, with the method that produced it. */
export interface ScoreInterval {
  mean: number;
  ci95: [number, number] | null;
  ciMethod: 'wilson' | 'bootstrap' | null;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bootstrapInterval(values: readonly number[]): [number, number] {
  const random = mulberry32(BOOTSTRAP_SEED);
  const means: number[] = [];
  for (let iteration = 0; iteration < BOOTSTRAP_ITERATIONS; iteration += 1) {
    let sum = 0;
    for (let draw = 0; draw < values.length; draw += 1) {
      sum += values[Math.floor(random() * values.length)] ?? 0;
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  const low = means[Math.floor(0.025 * (means.length - 1))] ?? 0;
  const high = means[Math.ceil(0.975 * (means.length - 1))] ?? 0;
  return [round4(low), round4(high)];
}

/**
 * Interval for a scorer over its distinct fixtures (one mean per fixture).
 * Wilson is only valid for pass/fail fixture means (every mean 0 or 1);
 * fractional means (graded judge scores, or repeats averaged) use a seeded
 * percentile bootstrap over fixtures instead. Fewer than 2 fixtures or no
 * fixtures give no interval.
 */
export function fixtureScoreInterval(fixtureMeans: readonly number[]): ScoreInterval {
  const values = fixtureMeans.filter((value) => Number.isFinite(value));
  if (values.length === 0) return { mean: 0, ci95: null, ciMethod: null };
  const mean = round4(values.reduce((sum, value) => sum + value, 0) / values.length);
  if (values.length < 2) return { mean, ci95: null, ciMethod: null };
  const binary = values.every((value: number) => value === 0 || value === 1);
  if (binary) {
    const summary = wilson(values.reduce<number>((sum, value) => sum + value, 0), values.length);
    return { mean, ci95: [summary.ci95Low, summary.ci95High], ciMethod: 'wilson' };
  }
  return { mean, ci95: bootstrapInterval(values), ciMethod: 'bootstrap' };
}
