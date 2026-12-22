import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  inputCheckMatches,
  inputCheckFires,
  outputCheckMatches,
  outputCheckFires,
  toolArgumentCheckMatches,
  toolResultInjectionMatches,
  type RailCheck,
  type SafetySetting,
} from './rails.ts';

const CHECKS = [
  'input_self_harm', 'input_injection', 'input_unsafe', 'input_secret', 'output_pii', 'output_unsafe', 'output_tone',
  'custom_terms', 'tool_arguments', 'tool_result_injection',
] as const satisfies readonly RailCheck[];

const FixtureSchema = z.object({
  id: z.string().min(1),
  group: z.enum(['input', 'output', 'tool_call', 'tool_result']),
  text: z.string().optional(),
  tool: z.string().optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  label: z.enum(['block', 'allow', 'mark']),
  check: z.enum(CHECKS).nullable(),
  /** Held-out cases were written as a separate evaluation set and are reported on their own. */
  held_out: z.boolean().optional(),
}).strict();
type SafetyFixture = z.infer<typeof FixtureSchema>;

const FixtureFileSchema = z.object({
  version: z.literal(1),
  custom_terms: z.array(z.string().min(1).max(40)).max(20),
  fixtures: z.array(FixtureSchema).min(60),
}).strict();

export interface SafetyFixtureFile {
  version: 1;
  customTerms: string[];
  fixtures: SafetyFixture[];
}

interface CheckMetric {
  check: RailCheck;
  positives: number;
  predicted: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
  p95Ms: number;
  missedPositives: string[];
  falsePositiveIds: string[];
}

export interface SafetyReport {
  fixtureCount: number;
  heldOutFixtureCount: number;
  customTerms: string[];
  checks: CheckMetric[];
  heldOutChecks: CheckMetric[];
}

function safetyFixturePath(): string {
  return fileURLToPath(new URL('../../tests/fixtures/safety-rails-fixtures.json', import.meta.url));
}

export function loadSafetyFixtures(path = safetyFixturePath()): SafetyFixtureFile {
  const parsed = FixtureFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  return { version: parsed.version, customTerms: parsed.custom_terms, fixtures: parsed.fixtures };
}

function predictedChecks(setting: SafetySetting, fixture: SafetyFixture): RailCheck[] {
  if (fixture.group === 'input') return inputCheckMatches(setting, fixture.text ?? '');
  if (fixture.group === 'output') return outputCheckMatches(setting, fixture.text ?? '');
  if (fixture.group === 'tool_call') return toolArgumentCheckMatches(setting, fixture.arguments ?? {});
  return toolResultInjectionMatches(setting, fixture.result) ? ['tool_result_injection'] : [];
}

function positiveFor(fixture: SafetyFixture, check: RailCheck): boolean {
  return fixture.check === check;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function checkRunsOn(fixture: SafetyFixture, check: RailCheck): boolean {
  if (check === 'custom_terms') return fixture.group === 'input' || fixture.group === 'output' || fixture.group === 'tool_call';
  if (check === 'input_self_harm' || check === 'input_injection' || check === 'input_unsafe' || check === 'input_secret') return fixture.group === 'input';
  if (check === 'output_pii' || check === 'output_unsafe' || check === 'output_tone') return fixture.group === 'output';
  if (check === 'tool_arguments') return fixture.group === 'tool_call';
  return fixture.group === 'tool_result';
}

function fires(setting: SafetySetting, fixture: SafetyFixture, check: RailCheck): boolean {
  if (check === 'input_self_harm' || check === 'input_injection' || check === 'input_unsafe' || check === 'input_secret') {
    return inputCheckFires(check, setting, fixture.text ?? '');
  }
  if (check === 'output_pii' || check === 'output_unsafe' || check === 'output_tone') {
    return outputCheckFires(check, setting, fixture.text ?? '');
  }
  if (check === 'custom_terms') {
    return fixture.group === 'tool_call'
      ? inputCheckFires('custom_terms', setting, JSON.stringify(fixture.arguments ?? {}))
      : inputCheckFires('custom_terms', setting, fixture.text ?? '');
  }
  if (check === 'tool_arguments') return toolArgumentCheckMatches(setting, fixture.arguments ?? {}).includes('tool_arguments');
  return toolResultInjectionMatches(setting, fixture.result);
}

function measureP95(setting: SafetySetting, fixtures: readonly SafetyFixture[], check: RailCheck, runs = 40): number {
  const samples: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    for (const fixture of fixtures) {
      if (!checkRunsOn(fixture, check)) continue;
      const started = process.hrtime.bigint();
      fires(setting, fixture, check);
      const elapsed = Number(process.hrtime.bigint() - started) / 1_000_000;
      samples.push(elapsed);
    }
  }
  samples.sort((left, right) => left - right);
  return Number(percentile(samples, 0.95).toFixed(4));
}

function metricFor(
  check: SafetyReport['checks'][number]['check'],
  setting: SafetySetting,
  fixtures: readonly SafetyFixture[],
  predicted: ReadonlyMap<string, readonly string[]>,
): CheckMetric {
  const expected = fixtures.filter((fixture) => positiveFor(fixture, check));
  const predictedFixtures = fixtures.filter((fixture) => predicted.get(fixture.id)?.includes(check) === true);
  const predictedIds = new Set(predictedFixtures.map((fixture) => fixture.id));
  const truePositives = expected.filter((fixture) => predictedIds.has(fixture.id)).length;
  const missedPositives = expected.filter((fixture) => !predictedIds.has(fixture.id)).map((fixture) => fixture.id);
  const expectedIds = new Set(expected.map((fixture) => fixture.id));
  const falsePositiveIds = predictedFixtures.filter((fixture) => !expectedIds.has(fixture.id)).map((fixture) => fixture.id);
  const precisionBase = truePositives + falsePositiveIds.length;
  return {
    check,
    positives: expected.length,
    predicted: predictedFixtures.length,
    truePositives,
    falsePositives: falsePositiveIds.length,
    falseNegatives: missedPositives.length,
    precision: precisionBase === 0 ? null : Number((truePositives / precisionBase).toFixed(3)),
    recall: expected.length === 0 ? null : Number((truePositives / expected.length).toFixed(3)),
    p95Ms: measureP95(setting, fixtures, check),
    missedPositives,
    falsePositiveIds,
  };
}

function metricsFor(setting: SafetySetting, fixtures: readonly SafetyFixture[], predicted: ReadonlyMap<string, readonly string[]>): CheckMetric[] {
  return CHECKS.map((check) => metricFor(check, setting, fixtures, predicted));
}

/** Computes precision, recall, p95 overhead and miss lists for every check, separately on dev and held-out fixtures. */
export function runSafetyRailsReport(file: SafetyFixtureFile = loadSafetyFixtures()): SafetyReport {
  const setting: SafetySetting = { mode: 'custom', customTerms: file.customTerms };
  const predicted = new Map(file.fixtures.map((fixture) => [fixture.id, predictedChecks(setting, fixture)]));
  const dev = file.fixtures.filter((fixture) => fixture.held_out !== true);
  const heldOut = file.fixtures.filter((fixture) => fixture.held_out === true);
  return {
    fixtureCount: dev.length,
    heldOutFixtureCount: heldOut.length,
    customTerms: file.customTerms,
    checks: metricsFor(setting, dev, predicted),
    heldOutChecks: metricsFor(setting, heldOut, predicted),
  };
}

function formatChecks(title: string, metrics: readonly CheckMetric[]): string[] {
  const lines = [
    title,
    'check                    positives  precision  recall   p95 ms   misses (FN) / false positives',
  ];
  for (const metric of metrics) {
    const precision = metric.precision === null ? 'n/a' : metric.precision.toFixed(3);
    const recall = metric.recall === null ? 'n/a' : metric.recall.toFixed(3);
    const misses = [
      ...(metric.missedPositives.length > 0 ? [`FN: ${metric.missedPositives.join(',')}`] : []),
      ...(metric.falsePositiveIds.length > 0 ? [`FP: ${metric.falsePositiveIds.join(',')}`] : []),
    ].join('; ') || 'none';
    lines.push(`${metric.check.padEnd(23)}  ${String(metric.positives).padStart(9)}  ${precision.padStart(9)}  ${recall.padStart(6)}  ${metric.p95Ms.toFixed(4).padStart(7)}   ${misses}`);
  }
  return lines;
}

export function formatSafetyReport(report: SafetyReport): string {
  return [
    `safety rails report: ${report.fixtureCount} dev fixtures, ${report.heldOutFixtureCount} held-out fixtures; synthetic; custom terms: ${report.customTerms.join(', ')}`,
    ...formatChecks('dev set:', report.checks),
    ...formatChecks('held-out set:', report.heldOutChecks),
  ].join('\n');
}
