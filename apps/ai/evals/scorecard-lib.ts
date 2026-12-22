/**
 * Pure scorecard logic: suite registry, model-spec parsing, aggregation of
 * eval-runner reports across repeats, Markdown rendering and scorecard
 * comparison. The CLI (scorecard.ts) handles files, git, hardware and child
 * processes; this module has no network, process or timer side effects.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { wilson } from '../src/eval-stats.ts';
import type { EvalSuiteReport } from './eval-runner.ts';

type ModelProvider = 'ollama' | 'gateway';

export interface ModelSpec {
  provider: ModelProvider;
  id: string;
  label: string;
}

export interface ModelDetails {
  digest?: string;
  parameterSize?: string;
  quantizationLevel?: string;
  family?: string;
  contextLength?: number;
  ollamaVersion?: string;
}

export interface ScorecardHardware {
  cpu: string;
  logicalProcessors: number;
  memoryGiB: number;
  platform: string;
  release: string;
  arch: string;
  node: string;
  note?: string;
}

export interface ScorecardCommit {
  hash: string;
  dirty: boolean;
}

interface ScorecardFailure {
  case: number;
  label?: string;
  scorer: string;
  score: number;
}

interface ScorecardSuiteScore {
  name: string;
  cases: number;
  observations: number;
  score: number | null;
  ci95: [number, number] | null;
  ciMethod: 'wilson' | null;
  judgeErrors: number;
  scorerErrors: number;
  failures: Array<{ case: number; label?: string; score: number }>;
}

export interface ScorecardSuite {
  name: string;
  status: 'ran' | 'not_run' | 'error';
  reason?: string;
  cases: number | null;
  repeats: number;
  scores: ScorecardSuiteScore[];
  failures: ScorecardFailure[];
  errors: { judge: number; scorer: number; task: number };
  judgeErrors: number;
  taskErrors: number;
}

export interface Scorecard {
  schemaVersion: 1;
  generatedAt: string;
  date: string;
  model: { provider: ModelProvider; id: string; label: string; details?: ModelDetails };
  judgeModel: string;
  hardware: ScorecardHardware;
  commit: ScorecardCommit;
  config: { repeats: number; spendCapUsd: number; spentUsd: number; maxConcurrency?: number };
  suites: ScorecardSuite[];
}

/** Suites that run through eval-runner.ts, in scorecard order. */
export interface RunnerSuiteDefinition {
  name: string;
  file: string;
  expectedCases: number;
}

/** Standalone profiles that do not go through eval-runner.ts. */
export interface StandaloneSuiteDefinition {
  name: string;
  file: string;
  reason: (spec: ModelSpec) => string;
}

function jsonArrayLength(file: string): number {
  const parsed: unknown = JSON.parse(readFileSync(new URL(`./data/${file}`, import.meta.url), 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`eval fixture ${file} must be a JSON array`);
  return parsed.length;
}

function memoryFixtureCount(): number {
  const count = (file: string): number => {
    const parsed = JSON.parse(readFileSync(new URL(`./data/${file}`, import.meta.url), 'utf8')) as { fixtures?: unknown };
    if (!Array.isArray(parsed.fixtures)) throw new Error(`memory fixture ${file} must have a fixtures array`);
    return parsed.fixtures.length;
  };
  return count('memory-fixtures.json') + count('memory-fixtures-extended.json');
}

export const RUNNER_SUITES: readonly RunnerSuiteDefinition[] = [
  { name: 'advice', file: 'advice.eval.ts', expectedCases: jsonArrayLength('advice.json') },
  { name: 'continuity', file: 'continuity.eval.ts', expectedCases: jsonArrayLength('continuity.json') },
  { name: 'helpfulness', file: 'helpfulness.eval.ts', expectedCases: jsonArrayLength('helpfulness.json') * 4 * 3 },
  { name: 'memory', file: 'memory.eval.ts', expectedCases: memoryFixtureCount() },
  { name: 'planning', file: 'planning.eval.ts', expectedCases: jsonArrayLength('planning.json') * 2 },
  { name: 'quality', file: 'quality.eval.ts', expectedCases: jsonArrayLength('quality.json') },
  { name: 'tools', file: 'tools.eval.ts', expectedCases: jsonArrayLength('tools.json') },
  { name: 'voice-reply', file: 'voice-reply.eval.ts', expectedCases: jsonArrayLength('voice-reply.json') },
];

export const STANDALONE_SUITES: readonly StandaloneSuiteDefinition[] = [
  {
    name: 'documents',
    file: 'documents.eval.ts',
    reason: (spec) => spec.provider === 'ollama'
      ? 'Needs AI Gateway model ids (DOCUMENT_EVAL_MODELS) and calls the Gateway directly; a local Ollama model cannot run it.'
      : 'Standalone profile: run apps/ai/evals/documents.eval.ts directly with DOCUMENT_EVAL_MODELS and AI_GATEWAY_API_KEY; it does not use eval-runner.',
  },
  {
    name: 'pictionary',
    file: 'pictionary.eval.ts',
    reason: (spec) => spec.provider === 'ollama'
      ? 'Live profile pinned to the production Gateway model; it refuses to run on any other model, including local Ollama.'
      : 'Live profile pinned to the production Gateway model; run it directly (its own scoring output, not eval-runner).',
  },
  {
    name: 'picture-callers',
    file: 'picture-callers.eval.ts',
    reason: (spec) => spec.provider === 'ollama'
      ? 'Profile measures show_picture calls on the production Gateway model with Gateway cost metadata; a local Ollama model cannot run it.'
      : 'Standalone profile with its own table; run it directly (not an eval-runner suite).',
  },
];

/** Parse `ollama:<name>`, `gateway:<provider/model>` or a bare `provider/model` id. */
export function parseModelSpec(raw: string): ModelSpec {
  const trimmed = raw.trim();
  if (trimmed === '') throw new Error('--model is required (ollama:<name> or gateway:<provider/model>)');
  const colon = trimmed.indexOf(':');
  const prefix = colon === -1 ? '' : trimmed.slice(0, colon).toLowerCase();
  const rest = colon === -1 ? trimmed : trimmed.slice(colon + 1).trim();
  if (prefix === 'ollama') {
    if (rest === '') throw new Error('invalid model "ollama:": name the local model, for example ollama:qwen3:8b');
    return { provider: 'ollama', id: rest, label: `ollama:${rest}` };
  }
  if (prefix === 'gateway') {
    if (rest === '') throw new Error('invalid model "gateway:": name the Gateway model, for example gateway:anthropic/claude-haiku-5.5');
    return { provider: 'gateway', id: rest, label: `gateway:${rest}` };
  }
  if (trimmed.includes('/')) {
    return { provider: 'gateway', id: trimmed, label: `gateway:${trimmed}` };
  }
  throw new Error(`invalid model "${raw}": use ollama:<name> or gateway:<provider/model>`);
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function caseLabel(metadata: Record<string, string> | undefined): string | undefined {
  if (metadata === undefined) return undefined;
  return metadata.id ?? metadata.fixture ?? metadata.category;
}

function collectScorerNames(reports: readonly EvalSuiteReport[]): string[] {
  const names = new Set<string>();
  for (const report of reports) {
    for (const row of report.rows) {
      for (const name of Object.keys(row.scores)) names.add(name);
      for (const error of row.errors) {
        if (error.kind === 'judge') names.add(error.scorer);
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

interface CaseValue {
  label?: string;
  values: number[];
}

function caseValuesFor(reports: readonly EvalSuiteReport[], scorerName: string): {
  cases: Map<number, CaseValue>;
  judgeErrors: number;
  scorerErrors: number;
} {
  const cases = new Map<number, CaseValue>();
  let judgeErrors = 0;
  let scorerErrors = 0;
  for (const report of reports) {
    for (const row of report.rows) {
      const entry = cases.get(row.index) ?? { values: [] };
      const label = caseLabel(row.metadata);
      if (label !== undefined) entry.label = label;
      if (row.taskError === true) {
        entry.values.push(0);
      } else {
        for (const error of row.errors.filter((item) => item.scorer === scorerName)) {
          if (error.kind === 'judge') judgeErrors += 1;
          else scorerErrors += 1;
        }
        const score = row.scores[scorerName];
        if (typeof score === 'number' && Number.isFinite(score)) entry.values.push(score);
      }
      cases.set(row.index, entry);
    }
  }
  return { cases, judgeErrors, scorerErrors };
}

function scoreForScorer(reports: readonly EvalSuiteReport[], scorerName: string): ScorecardSuiteScore {
  const { cases, judgeErrors, scorerErrors } = caseValuesFor(reports, scorerName);
  const caseMeans = [...cases.entries()]
    .filter(([, entry]) => entry.values.length > 0)
    .map(([index, entry]) => ({
      index,
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      mean: entry.values.reduce((sum, value) => sum + value, 0) / entry.values.length,
      observations: entry.values.length,
    }))
    .sort((a, b) => a.index - b.index);
  const observations = caseMeans.reduce((sum, item) => sum + item.observations, 0);
  if (caseMeans.length === 0) {
    return {
      name: scorerName,
      cases: 0,
      observations,
      score: null,
      ci95: null,
      ciMethod: null,
      judgeErrors,
      scorerErrors,
      failures: [],
    };
  }
  const mean = caseMeans.reduce((sum, item) => sum + item.mean, 0) / caseMeans.length;
  const interval = wilson(mean * caseMeans.length, caseMeans.length);
  return {
    name: scorerName,
    cases: caseMeans.length,
    observations,
    score: round4(mean),
    ci95: [interval.ci95Low, interval.ci95High],
    ciMethod: 'wilson',
    judgeErrors,
    scorerErrors,
    failures: caseMeans
      .filter((item) => item.mean < 1 - 1e-9)
      .map((item) => ({
        case: item.index,
        ...(item.label !== undefined ? { label: item.label } : {}),
        score: round4(item.mean),
      })),
  };
}

function sumErrors(reports: readonly EvalSuiteReport[]): { judge: number; scorer: number; task: number } {
  return reports.reduce(
    (total, report) => ({
      judge: total.judge + report.errors.judge,
      scorer: total.scorer + report.errors.scorer,
      task: total.task + report.errors.task,
    }),
    { judge: 0, scorer: 0, task: 0 },
  );
}

function buildSuiteFromReports(name: string, reports: readonly EvalSuiteReport[]): ScorecardSuite {
  const scorerNames = collectScorerNames(reports);
  const scores = scorerNames.map((scorerName) => scoreForScorer(reports, scorerName));
  const errors = sumErrors(reports);
  const caseIndexes = new Set<number>();
  for (const report of reports) for (const row of report.rows) caseIndexes.add(row.index);
  const failures: ScorecardFailure[] = scores
    .flatMap((score) => score.failures.map((failure) => ({ ...failure, scorer: score.name })))
    .sort((a, b) => a.case - b.case || a.scorer.localeCompare(b.scorer));
  if (scores.length === 0 && errors.task > 0) {
    return {
      name,
      status: 'error',
      reason: `all ${errors.task} rows failed before scoring`,
      cases: caseIndexes.size,
      repeats: reports.length,
      scores: [],
      failures: [],
      errors,
      judgeErrors: errors.judge,
      taskErrors: errors.task,
    };
  }
  return {
    name,
    status: 'ran',
    cases: caseIndexes.size,
    repeats: reports.length,
    scores,
    failures,
    errors,
    judgeErrors: errors.judge,
    taskErrors: errors.task,
  };
}

/** Groups per-repeat reports by experiment name and aggregates each experiment into a suite. */
export function buildRanSuites(suiteName: string, reportsByRepeat: readonly (readonly EvalSuiteReport[])[]): ScorecardSuite[] {
  const byExperiment = new Map<string, EvalSuiteReport[]>();
  for (const reports of reportsByRepeat) {
    for (const report of reports) {
      const list = byExperiment.get(report.experimentName) ?? [];
      list.push(report);
      byExperiment.set(report.experimentName, list);
    }
  }
  const suites: ScorecardSuite[] = [];
  for (const [experimentName, reports] of byExperiment) {
    suites.push(buildSuiteFromReports(experimentName, reports));
  }
  if (suites.length === 0) {
    suites.push(buildSuiteFromReports(suiteName, []));
  }
  return suites;
}

export function buildNotRunSuite(definition: StandaloneSuiteDefinition, spec: ModelSpec): ScorecardSuite {
  return {
    name: definition.name,
    status: 'not_run',
    reason: definition.reason(spec),
    cases: null,
    repeats: 0,
    scores: [],
    failures: [],
    errors: { judge: 0, scorer: 0, task: 0 },
    judgeErrors: 0,
    taskErrors: 0,
  };
}

export function buildErrorSuite(name: string, reason: string): ScorecardSuite {
  return {
    name,
    status: 'error',
    reason,
    cases: null,
    repeats: 0,
    scores: [],
    failures: [],
    errors: { judge: 0, scorer: 0, task: 0 },
    judgeErrors: 0,
    taskErrors: 0,
  };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatScore(score: number | null): string {
  return score === null ? '—' : percent(score);
}

function formatCi(ci: [number, number] | null): string {
  return ci === null ? '—' : `[${percent(ci[0])}, ${percent(ci[1])}]`;
}

function formatCaseList(items: ReadonlyArray<{ case: number; label?: string }>): string {
  if (items.length === 0) return '0';
  return `${items.length} (${items.map((item) => item.label === undefined ? `${item.case}` : `${item.case} ${item.label}`).join(', ')})`;
}

function modelDescription(card: Scorecard): string {
  const details = card.model.details;
  if (details === undefined) return card.model.label;
  const parts = [
    details.parameterSize,
    details.quantizationLevel,
    details.family,
    details.contextLength === undefined ? undefined : `ctx ${details.contextLength}`,
    details.digest === undefined ? undefined : `digest ${details.digest.slice(0, 12)}`,
    details.ollamaVersion === undefined ? undefined : `Ollama ${details.ollamaVersion}`,
  ].filter((part): part is string => part !== undefined && part !== '');
  return parts.length === 0 ? card.model.label : `${card.model.label} (${parts.join(', ')})`;
}

function hardwareDescription(card: Scorecard): string {
  const hw = card.hardware;
  const base = `${hw.cpu}; ${hw.logicalProcessors} logical processors; ${hw.memoryGiB} GiB RAM; ${hw.platform} ${hw.release} ${hw.arch}; Node ${hw.node}`;
  return hw.note === undefined || hw.note === '' ? base : `${base}; ${hw.note}`;
}

/** Human-readable Markdown generated only from the scorecard JSON. */
export function renderScorecardMarkdown(card: Scorecard, jsonName?: string): string {
  const lines: string[] = [];
  lines.push(`# Eval scorecard: ${card.model.label} (${card.date})`, '');
  lines.push(
    `Generated by \`npm run eval:scorecard\` on ${card.generatedAt} from commit \`${card.commit.hash}\`` +
      `${card.commit.dirty ? ' (dirty working tree)' : ''}.` +
      `${jsonName === undefined ? '' : ` Machine-readable report: \`${jsonName}\`.`}`,
    '',
  );
  lines.push('## Setup', '', '| Field | Value |', '| --- | --- |');
  lines.push(`| model | ${modelDescription(card)} |`);
  lines.push(`| judge model | ${card.judgeModel} |`);
  lines.push(`| hardware | ${hardwareDescription(card)} |`);
  lines.push(`| commit | \`${card.commit.hash}\`${card.commit.dirty ? ' (dirty)' : ' (clean)'} |`);
  lines.push(`| repeats | ${card.config.repeats} |`);
  lines.push(`| spend cap | $${card.config.spendCapUsd} (spent $${card.config.spentUsd.toFixed(4)}) |`);
  if (card.config.maxConcurrency !== undefined) lines.push(`| max concurrency | ${card.config.maxConcurrency} |`);
  lines.push('', '## Results', '');
  lines.push('| Suite | Scorer | Cases | Repeats | Score | 95% CI | Failures | Judge errors |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  const ran = card.suites.filter((suite) => suite.status === 'ran');
  for (const suite of ran) {
    for (const score of suite.scores) {
      lines.push(
        `| ${suite.name} | ${score.name} | ${score.cases} | ${suite.repeats} | ${formatScore(score.score)} | ` +
          `${formatCi(score.ci95)} | ${score.failures.length} | ${score.judgeErrors} |`,
      );
    }
  }
  if (ran.length === 0) lines.push('| — | — | — | — | — | — | — | — |');
  lines.push('');
  const notRun = card.suites.filter((suite) => suite.status === 'not_run');
  if (notRun.length > 0) {
    lines.push('## Not run', '');
    for (const suite of notRun) lines.push(`- **${suite.name}**: ${suite.reason ?? 'not run'}`);
    lines.push('');
  }
  const failed = card.suites.filter((suite) => suite.status === 'error');
  if (failed.length > 0) {
    lines.push('## Errors', '');
    for (const suite of failed) lines.push(`- **${suite.name}**: ${suite.reason ?? 'suite failed'}`);
    lines.push('');
  }
  const failureLines: string[] = [];
  for (const suite of ran) {
    for (const score of suite.scores) {
      if (score.failures.length > 0) {
        failureLines.push(`- **${suite.name}** / \`${score.name}\`: ${formatCaseList(score.failures)}`);
      }
    }
    if (suite.judgeErrors > 0 || suite.taskErrors > 0 || suite.errors.scorer > 0) {
      failureLines.push(
        `- **${suite.name}** errors: judge ${suite.judgeErrors}, task ${suite.taskErrors}, scorer ${suite.errors.scorer}`,
      );
    }
  }
  if (failureLines.length > 0) {
    lines.push('## Failures and errors', '');
    for (const line of failureLines) lines.push(line);
    lines.push('');
  }
  lines.push(
    '## Limits', '',
    '- Scores come only from the synthetic fixtures in `apps/ai/evals/data`; they describe those fixed cases, not users or production traffic.',
    '- Confidence intervals are Wilson 95% intervals over case scores. When repeats > 1, each case\'s score is the mean across repeats before the interval is computed. A wide interval means few cases.',
    '- Judge errors are excluded from scores and never counted as a pass; task errors count as a failed case for every scorer and are reported separately.',
    '- Cases is the number of cases where the scorer applied; null scores are dropped, never coerced to zero.',
    '- A local model\'s numbers depend on its hardware and quantisation; other machines will differ.',
    '',
  );
  return lines.join('\n');
}

const scorecardSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  date: z.string(),
  model: z.object({
    provider: z.enum(['ollama', 'gateway']),
    id: z.string(),
    label: z.string(),
    details: z.object({
      digest: z.string().optional(),
      parameterSize: z.string().optional(),
      quantizationLevel: z.string().optional(),
      family: z.string().optional(),
      contextLength: z.number().optional(),
      ollamaVersion: z.string().optional(),
    }).optional(),
  }),
  judgeModel: z.string(),
  hardware: z.object({
    cpu: z.string(),
    logicalProcessors: z.number(),
    memoryGiB: z.number(),
    platform: z.string(),
    release: z.string(),
    arch: z.string(),
    node: z.string(),
    note: z.string().optional(),
  }),
  commit: z.object({ hash: z.string(), dirty: z.boolean() }),
  config: z.object({
    repeats: z.number(),
    spendCapUsd: z.number(),
    spentUsd: z.number(),
    maxConcurrency: z.number().optional(),
  }),
  suites: z.array(z.object({
    name: z.string(),
    status: z.enum(['ran', 'not_run', 'error']),
    reason: z.string().optional(),
    cases: z.number().nullable(),
    repeats: z.number(),
    scores: z.array(z.object({
      name: z.string(),
      cases: z.number(),
      observations: z.number(),
      score: z.number().nullable(),
      ci95: z.tuple([z.number(), z.number()]).nullable(),
      ciMethod: z.literal('wilson').nullable(),
      judgeErrors: z.number(),
      scorerErrors: z.number(),
      failures: z.array(z.object({
        case: z.number(),
        label: z.string().optional(),
        score: z.number(),
      })),
    })),
    failures: z.array(z.object({
      case: z.number(),
      label: z.string().optional(),
      scorer: z.string(),
      score: z.number(),
    })),
    errors: z.object({ judge: z.number(), scorer: z.number(), task: z.number() }),
    judgeErrors: z.number(),
    taskErrors: z.number(),
  })),
});

/** Validates a parsed JSON scorecard before reading or comparing it. */
export function parseScorecard(value: unknown): Scorecard {
  return scorecardSchema.parse(value) as Scorecard;
}

interface ScoreEntry {
  suite: ScorecardSuite;
  score: ScorecardSuiteScore;
}

function scoreEntries(card: Scorecard): Map<string, ScoreEntry> {
  const map = new Map<string, ScoreEntry>();
  for (const suite of card.suites) {
    for (const score of suite.scores) {
      map.set(`${suite.name}\u0000${score.name}`, { suite, score });
    }
  }
  return map;
}

function failureCaseSet(score: ScorecardSuiteScore | undefined): Set<number> {
  return new Set((score?.failures ?? []).map((failure) => failure.case));
}

function changeLabel(oldScore: number | null | undefined, newScore: number | null | undefined): string {
  if (oldScore === null || oldScore === undefined) return newScore === null || newScore === undefined ? '—' : 'new';
  if (newScore === null || newScore === undefined) return 'removed';
  const delta = newScore - oldScore;
  return `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)} pp`;
}

function failureDelta(oldScore: ScorecardSuiteScore | undefined, newScore: ScorecardSuiteScore | undefined): { added: number[]; resolved: number[] } {
  const oldSet = failureCaseSet(oldScore);
  const newSet = failureCaseSet(newScore);
  return {
    added: [...newSet].filter((item) => !oldSet.has(item)).sort((a, b) => a - b),
    resolved: [...oldSet].filter((item) => !newSet.has(item)).sort((a, b) => a - b),
  };
}

/** Markdown comparison of two scorecards: scores, intervals, failures and errors that changed. */
export function compareScorecards(oldCard: Scorecard, newCard: Scorecard): string {
  const lines: string[] = [];
  lines.push('# Eval scorecard comparison', '');
  lines.push('| Field | Old | New |', '| --- | --- | --- |');
  lines.push(`| model | ${oldCard.model.label} | ${newCard.model.label} |`);
  lines.push(`| judge model | ${oldCard.judgeModel} | ${newCard.judgeModel} |`);
  lines.push(`| date | ${oldCard.date} | ${newCard.date} |`);
  lines.push(`| commit | \`${oldCard.commit.hash}\` | \`${newCard.commit.hash}\` |`);
  lines.push(`| repeats | ${oldCard.config.repeats} | ${newCard.config.repeats} |`);
  lines.push('', '## Score changes', '');
  lines.push('| Suite | Scorer | Old score [95% CI] | New score [95% CI] | Change | New failures | Resolved failures | Judge errors (old → new) |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  const oldEntries = scoreEntries(oldCard);
  const newEntries = scoreEntries(newCard);
  const keys = [...new Set([...oldEntries.keys(), ...newEntries.keys()])].sort();
  for (const key of keys) {
    const oldEntry = oldEntries.get(key);
    const newEntry = newEntries.get(key);
    const suiteName = newEntry?.suite.name ?? oldEntry?.suite.name ?? '';
    const scorerName = newEntry?.score.name ?? oldEntry?.score.name ?? '';
    const oldScore = oldEntry?.score;
    const newScore = newEntry?.score;
    const delta = failureDelta(oldScore, newScore);
    lines.push(
      `| ${suiteName} | ${scorerName} | ${oldScore === undefined ? '—' : `${formatScore(oldScore.score)} ${formatCi(oldScore.ci95)}`} | ` +
        `${newScore === undefined ? '—' : `${formatScore(newScore.score)} ${formatCi(newScore.ci95)}`} | ` +
        `${changeLabel(oldScore?.score, newScore?.score)} | ${delta.added.length === 0 ? '0' : delta.added.join(', ')} | ` +
        `${delta.resolved.length === 0 ? '0' : delta.resolved.join(', ')} | ${oldScore?.judgeErrors ?? 0} → ${newScore?.judgeErrors ?? 0} |`,
    );
  }
  lines.push('');
  const oldStatus = new Map(oldCard.suites.map((suite) => [suite.name, suite.status]));
  const newStatus = new Map(newCard.suites.map((suite) => [suite.name, suite.status]));
  const statusNames = [...new Set([...oldStatus.keys(), ...newStatus.keys()])].sort();
  const statusChanges = statusNames.filter((name) => oldStatus.get(name) !== newStatus.get(name));
  if (statusChanges.length > 0) {
    lines.push('## Suite status changes', '');
    for (const name of statusChanges) {
      lines.push(`- **${name}**: ${oldStatus.get(name) ?? 'absent'} → ${newStatus.get(name) ?? 'absent'}`);
    }
    lines.push('');
  }
  lines.push(
    '## Notes', '',
    '- Changes are descriptive differences between two fixed-fixture scorecards; overlapping 95% intervals are not a significance test.',
    '- Judge errors are excluded from scores and never counted as a pass; task errors count as a failed case for every scorer.',
    '',
  );
  return lines.join('\n');
}
