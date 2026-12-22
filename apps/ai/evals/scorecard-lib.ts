/**
 * Pure scorecard logic: suite registry, model-spec parsing, aggregation of
 * eval-runner reports across repeats, Markdown rendering and scorecard
 * comparison. The CLI (scorecard.ts) handles files, git, hardware and child
 * processes; this module has no network, process or timer side effects.
 *
 * Statistics: rows are grouped by stable fixture id first (repeats and
 * duplicated executions of one fixture average into a single fixture mean),
 * and intervals are computed over the distinct fixtures, never over raw
 * observations. Wilson intervals are used only when every fixture mean is
 * 0 or 1; fractional means use a seeded bootstrap over fixtures (named in
 * the report). Rule-scored and model-judged scorers are reported in separate
 * tables and never merged into one overall score.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { BOOTSTRAP_ITERATIONS, BOOTSTRAP_SEED, fixtureScoreInterval } from '../src/eval-stats.ts';
import type { EvalRowResult, EvalScorerKind, EvalSuiteReport } from './eval-runner.ts';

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

/** Whether a scorer is a deterministic rule or a model judge. */
type ScorecardScorerKind = EvalScorerKind;

/** How a score interval was computed over distinct fixtures. */
type ScorecardCiMethod = 'wilson' | 'bootstrap';

interface ScorecardSuiteScore {
  name: string;
  scorerKind: ScorecardScorerKind;
  /** Distinct fixtures where the scorer applied (same value as `fixtures`). */
  cases: number;
  /** Distinct fixtures behind the score and interval. */
  fixtures: number;
  /** Raw scored rows, including repeats and duplicated executions. */
  observations: number;
  score: number | null;
  ci95: [number, number] | null;
  ciMethod: ScorecardCiMethod | null;
  judgeErrors: number;
  scorerErrors: number;
  failures: Array<{ case: number; label?: string; score: number }>;
}

export interface ScorecardSuite {
  name: string;
  status: 'ran' | 'not_run' | 'error' | 'pending';
  reason?: string;
  /** Distinct fixtures in this suite entry, or null when it did not run. */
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
  /** `partial` until every selected suite has finished (ran or errored). */
  status: 'partial' | 'complete';
  generatedAt: string;
  date: string;
  model: { provider: ModelProvider; id: string; label: string; details?: ModelDetails };
  judgeModel: string;
  hardware: ScorecardHardware;
  commit: ScorecardCommit;
  config: {
    repeats: number;
    spendCapUsd: number;
    spentUsd: number;
    maxConcurrency?: number;
    /** Runner suites selected for this run (all of them when --suites is omitted). */
    selectedSuites?: string[];
    /** True when finished suites were reused from an earlier partial run. */
    resumed?: boolean;
  };
  suites: ScorecardSuite[];
}

/** Suites that run through eval-runner.ts, in scorecard order. */
export interface RunnerSuiteDefinition {
  name: string;
  file: string;
  /** Distinct fixtures in one run (duplicated executions counted once). */
  expectedFixtures: number;
  /** Rows one suite process runs per repeat, duplicates included. */
  expectedObservationsPerRepeat: number;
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
  { name: 'advice', file: 'advice.eval.ts', expectedFixtures: jsonArrayLength('advice.json'), expectedObservationsPerRepeat: jsonArrayLength('advice.json') },
  { name: 'continuity', file: 'continuity.eval.ts', expectedFixtures: jsonArrayLength('continuity.json'), expectedObservationsPerRepeat: jsonArrayLength('continuity.json') },
  // 10 fixtures x 4 repetitions x 3 reply styles in one process, but only 10 distinct fixtures.
  { name: 'helpfulness', file: 'helpfulness.eval.ts', expectedFixtures: jsonArrayLength('helpfulness.json'), expectedObservationsPerRepeat: jsonArrayLength('helpfulness.json') * 4 * 3 },
  { name: 'memory', file: 'memory.eval.ts', expectedFixtures: memoryFixtureCount(), expectedObservationsPerRepeat: memoryFixtureCount() },
  // Each fixture runs once per reply style (text, voice): 2 observations, 1 fixture.
  { name: 'planning', file: 'planning.eval.ts', expectedFixtures: jsonArrayLength('planning.json'), expectedObservationsPerRepeat: jsonArrayLength('planning.json') * 2 },
  { name: 'quality', file: 'quality.eval.ts', expectedFixtures: jsonArrayLength('quality.json'), expectedObservationsPerRepeat: jsonArrayLength('quality.json') },
  { name: 'tools', file: 'tools.eval.ts', expectedFixtures: jsonArrayLength('tools.json'), expectedObservationsPerRepeat: jsonArrayLength('tools.json') },
  { name: 'voice-reply', file: 'voice-reply.eval.ts', expectedFixtures: jsonArrayLength('voice-reply.json'), expectedObservationsPerRepeat: jsonArrayLength('voice-reply.json') },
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

/** Every suite name `--suites` accepts: runner suites plus standalone profiles. */
export const ALL_SUITE_NAMES: readonly string[] = [
  ...RUNNER_SUITES.map((suite) => suite.name),
  ...STANDALONE_SUITES.map((suite) => suite.name),
];

/**
 * Parses a `--suites a,b,c` value. Unknown, empty or duplicate names are
 * rejected so a typo cannot silently shrink a run.
 */
export function parseSuitesOption(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const names = raw.split(',').map((name) => name.trim());
  const seen = new Set<string>();
  for (const name of names) {
    if (name === '') throw new Error('--suites has an empty suite name');
    if (!ALL_SUITE_NAMES.includes(name)) {
      throw new Error(`unknown suite "${name}" in --suites (known suites: ${ALL_SUITE_NAMES.join(', ')})`);
    }
    if (seen.has(name)) throw new Error(`duplicate suite "${name}" in --suites`);
    seen.add(name);
  }
  return names;
}

/** The runner suites to execute, in registry order; omitted selection means all of them. */
export function selectedRunnerSuites(selected: readonly string[] | undefined): RunnerSuiteDefinition[] {
  if (selected === undefined) return [...RUNNER_SUITES];
  const wanted = new Set(selected);
  return RUNNER_SUITES.filter((suite) => wanted.has(suite.name));
}

function emptySuite(name: string, status: ScorecardSuite['status'], reason?: string): ScorecardSuite {
  return {
    name,
    status,
    ...(reason === undefined ? {} : { reason }),
    cases: null,
    repeats: 0,
    scores: [],
    failures: [],
    errors: { judge: 0, scorer: 0, task: 0 },
    judgeErrors: 0,
    taskErrors: 0,
  };
}

/** A selected suite that has not finished yet in a partial scorecard. */
export function buildPendingSuite(name: string): ScorecardSuite {
  return emptySuite(name, 'pending', 'pending: run not finished');
}

/** A runner suite left out by `--suites`. */
export function buildNotSelectedSuite(name: string): ScorecardSuite {
  return emptySuite(name, 'not_run', 'not run: not selected');
}

/**
 * The suite entries a run starts with: selected runner suites pending,
 * unselected runner suites not run, standalone profiles not run with their
 * reason. Finished entries replace pending ones as suites complete.
 */
export function initialScorecardSuites(spec: ModelSpec, selected: readonly string[] | undefined): ScorecardSuite[] {
  const wanted = selected === undefined ? undefined : new Set(selected);
  const suites = RUNNER_SUITES.map((suite) =>
    wanted === undefined || wanted.has(suite.name) ? buildPendingSuite(suite.name) : buildNotSelectedSuite(suite.name));
  for (const definition of STANDALONE_SUITES) suites.push(buildNotRunSuite(definition, spec));
  return suites;
}

/** Replaces the entry for `suiteName` (a pending placeholder) with its built entries, in place. */
export function replaceSuiteEntries(
  suites: readonly ScorecardSuite[],
  suiteName: string,
  built: readonly ScorecardSuite[],
): ScorecardSuite[] {
  const next = [...suites];
  const index = next.findIndex((suite) => suite.name === suiteName);
  if (index === -1) return [...next, ...built];
  next.splice(index, 1, ...built);
  return next;
}

/** Settings a resumed run must match before finished suites may be reused. */
export interface ScorecardRunSettings {
  provider: ModelProvider;
  modelId: string;
  /** Ollama model digest; absent for Gateway models. */
  digest?: string;
  judgeModel: string;
  repeats: number;
  spendCapUsd: number;
  /** The `--suites` selection as passed, or null when omitted (all runner suites). */
  selectedSuites: string[] | null;
  maxConcurrency?: number;
  /** Effective BOB_OLLAMA_NUM_CTX for an Ollama run; absent for Gateway models. */
  ollamaNumCtx?: number;
  /** Effective BOB_OLLAMA_MAX_TOKENS for an Ollama run; absent for Gateway models. */
  ollamaMaxTokens?: number;
}

/** Per-suite state persisted next to the raw reports of an unfinished run. */
interface ScorecardRunSuiteState {
  status: 'pending' | 'complete' | 'error';
  /** Raw report file basenames inside the run directory, one per finished repeat. */
  reportFiles: string[];
}

/** Manifest of one scorecard run, written into its run directory for `--resume`. */
export interface ScorecardRunManifest {
  schemaVersion: 1;
  baseName: string;
  date: string;
  startedAt: string;
  commit: ScorecardCommit;
  settings: ScorecardRunSettings;
  suites: Record<string, ScorecardRunSuiteState>;
}

function sameSuiteSelection(a: string[] | null, b: string[] | null): boolean {
  if (a === null || b === null) return a === b;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.length === sortedB.length && sortedA.every((name, index) => name === sortedB[index]);
}

/**
 * Why a resume must be refused: the recorded model digest, commit or settings
 * differ from the current run, or either worktree is dirty. Empty means the
 * finished suites may be reused.
 */
export function resumeMismatchReasons(
  manifest: ScorecardRunManifest,
  commit: ScorecardCommit,
  settings: ScorecardRunSettings,
): string[] {
  const reasons: string[] = [];
  const recorded = manifest.settings;
  if (manifest.commit.hash !== commit.hash) {
    reasons.push(`commit differs (recorded ${manifest.commit.hash}, current ${commit.hash})`);
  }
  if (manifest.commit.dirty) {
    reasons.push(`recorded worktree was dirty at commit ${manifest.commit.hash} (uncommitted changes are not the code that ran)`);
  }
  if (commit.dirty) {
    reasons.push(`current worktree is dirty at commit ${commit.hash} (uncommitted changes are not the code that ran)`);
  }
  if (recorded.provider !== settings.provider || recorded.modelId !== settings.modelId) {
    reasons.push(`model differs (recorded ${recorded.provider}:${recorded.modelId}, current ${settings.provider}:${settings.modelId})`);
  }
  if (recorded.digest !== settings.digest) {
    reasons.push('model digest differs (the local model on disk changed)');
  }
  if (recorded.judgeModel !== settings.judgeModel) {
    reasons.push(`judge model differs (recorded ${recorded.judgeModel}, current ${settings.judgeModel})`);
  }
  if (recorded.repeats !== settings.repeats) reasons.push(`repeats differ (recorded ${recorded.repeats}, current ${settings.repeats})`);
  if (recorded.spendCapUsd !== settings.spendCapUsd) {
    reasons.push(`spend cap differs (recorded $${recorded.spendCapUsd}, current $${settings.spendCapUsd})`);
  }
  if (recorded.maxConcurrency !== settings.maxConcurrency) {
    reasons.push(`max concurrency differs (recorded ${recorded.maxConcurrency ?? 'none'}, current ${settings.maxConcurrency ?? 'none'})`);
  }
  if (!sameSuiteSelection(recorded.selectedSuites, settings.selectedSuites)) {
    reasons.push(`selected suites differ (recorded ${(recorded.selectedSuites ?? []).join(',') || 'all'}, current ${(settings.selectedSuites ?? []).join(',') || 'all'})`);
  }
  if (recorded.ollamaNumCtx !== settings.ollamaNumCtx) {
    reasons.push(`BOB_OLLAMA_NUM_CTX differs (recorded ${recorded.ollamaNumCtx ?? 'none'}, current ${settings.ollamaNumCtx ?? 'none'})`);
  }
  if (recorded.ollamaMaxTokens !== settings.ollamaMaxTokens) {
    reasons.push(`BOB_OLLAMA_MAX_TOKENS differs (recorded ${recorded.ollamaMaxTokens ?? 'none'}, current ${settings.ollamaMaxTokens ?? 'none'})`);
  }
  return reasons;
}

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
  return metadata.fixtureId ?? metadata.id ?? metadata.fixture ?? metadata.category;
}

/** The stable fixture identity of a reported row (older reports fall back to row index). */
function fixtureIdOf(row: EvalRowResult): string {
  return row.fixtureId ?? row.metadata?.fixtureId ?? row.metadata?.id ?? `index-${row.index}`;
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

/**
 * The scoring kind of every scorer in these reports. Judge errors always
 * mark their scorer as model-judged; older reports without recorded kinds
 * fall back to the criteria-as-name convention (judge scorer names are
 * sentences, rule scorer names are identifiers).
 */
function collectScorerKinds(reports: readonly EvalSuiteReport[]): Map<string, ScorecardScorerKind> {
  const kinds = new Map<string, ScorecardScorerKind>();
  for (const report of reports) {
    for (const row of report.rows) {
      for (const [name, kind] of Object.entries(row.scorerKinds ?? {})) kinds.set(name, kind);
      for (const error of row.errors) {
        if (error.kind === 'judge') kinds.set(error.scorer, 'judge');
        else if (!kinds.has(error.scorer)) kinds.set(error.scorer, 'rule');
      }
    }
  }
  return kinds;
}

function kindForScorer(name: string, kinds: ReadonlyMap<string, ScorecardScorerKind>): ScorecardScorerKind {
  const recorded = kinds.get(name);
  if (recorded !== undefined) return recorded;
  return name.includes(' ') ? 'judge' : 'rule';
}

interface CaseValue {
  fixtureId: string;
  firstIndex: number;
  label?: string;
  values: number[];
}

function caseValuesFor(reports: readonly EvalSuiteReport[], scorerName: string): {
  cases: Map<string, CaseValue>;
  judgeErrors: number;
  scorerErrors: number;
} {
  const cases = new Map<string, CaseValue>();
  let judgeErrors = 0;
  let scorerErrors = 0;
  for (const report of reports) {
    for (const row of report.rows) {
      const fixtureId = fixtureIdOf(row);
      const entry = cases.get(fixtureId) ?? { fixtureId, firstIndex: row.index, values: [] };
      entry.firstIndex = Math.min(entry.firstIndex, row.index);
      const label = caseLabel(row.metadata) ?? (row.fixtureId === undefined ? undefined : row.fixtureId);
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
      cases.set(fixtureId, entry);
    }
  }
  return { cases, judgeErrors, scorerErrors };
}

function scoreForScorer(reports: readonly EvalSuiteReport[], scorerName: string, scorerKind: ScorecardScorerKind): ScorecardSuiteScore {
  const { cases, judgeErrors, scorerErrors } = caseValuesFor(reports, scorerName);
  const fixtureMeans = [...cases.values()]
    .filter((entry) => entry.values.length > 0)
    .map((entry) => ({
      fixtureId: entry.fixtureId,
      firstIndex: entry.firstIndex,
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      mean: entry.values.reduce((sum, value) => sum + value, 0) / entry.values.length,
      observations: entry.values.length,
    }))
    .sort((a, b) => a.firstIndex - b.firstIndex || a.fixtureId.localeCompare(b.fixtureId));
  const observations = fixtureMeans.reduce((sum, item) => sum + item.observations, 0);
  const base = {
    name: scorerName,
    scorerKind,
    cases: fixtureMeans.length,
    fixtures: fixtureMeans.length,
    observations,
    judgeErrors,
    scorerErrors,
  };
  if (fixtureMeans.length === 0) {
    return { ...base, score: null, ci95: null, ciMethod: null, failures: [] };
  }
  // One mean per distinct fixture first; the interval is over fixtures, not observations.
  const interval = fixtureScoreInterval(fixtureMeans.map((item) => item.mean));
  return {
    ...base,
    score: interval.mean,
    ci95: interval.ci95,
    ciMethod: interval.ciMethod,
    failures: fixtureMeans
      .filter((item) => item.mean < 1 - 1e-9)
      .map((item) => ({
        case: item.firstIndex,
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
  const kinds = collectScorerKinds(reports);
  const scores = scorerNames.map((scorerName) => scoreForScorer(reports, scorerName, kindForScorer(scorerName, kinds)));
  const errors = sumErrors(reports);
  const fixtureIds = new Set<string>();
  for (const report of reports) for (const row of report.rows) fixtureIds.add(fixtureIdOf(row));
  const failures: ScorecardFailure[] = scores
    .flatMap((score) => score.failures.map((failure) => ({ ...failure, scorer: score.name })))
    .sort((a, b) => a.case - b.case || a.scorer.localeCompare(b.scorer));
  if (scores.length === 0 && errors.task > 0) {
    return {
      name,
      status: 'error',
      reason: `all ${errors.task} rows failed before scoring`,
      cases: fixtureIds.size,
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
    cases: fixtureIds.size,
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

interface ScoreRow {
  suite: ScorecardSuite;
  score: ScorecardSuiteScore;
}

function scoreRowsOfKind(card: Scorecard, kind: ScorecardScorerKind): ScoreRow[] {
  const rows: ScoreRow[] = [];
  for (const suite of card.suites) {
    if (suite.status !== 'ran') continue;
    for (const score of suite.scores) {
      if ((score.scorerKind ?? 'rule') === kind) rows.push({ suite, score });
    }
  }
  return rows;
}

function scoreTableLines(title: string, rows: readonly ScoreRow[], emptyText: string): string[] {
  const lines = [`## ${title}`, ''];
  if (rows.length === 0) {
    lines.push(emptyText, '');
    return lines;
  }
  lines.push('| Suite | Scorer | Fixtures | Observations | Repeats | Score | 95% CI | CI method | Failures | Judge errors |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const { suite, score } of rows) {
    lines.push(
      `| ${suite.name} | ${score.name} | ${score.fixtures ?? score.cases} | ${score.observations} | ${suite.repeats} | ${formatScore(score.score)} | ` +
        `${formatCi(score.ci95)} | ${score.ciMethod ?? '—'} | ${score.failures.length} | ${score.judgeErrors} |`,
    );
  }
  lines.push('');
  return lines;
}

/** Human-readable Markdown generated only from the scorecard JSON. */
export function renderScorecardMarkdown(card: Scorecard, jsonName?: string): string {
  const lines: string[] = [];
  lines.push(`# Eval scorecard: ${card.model.label} (${card.date})`, '');
  lines.push(
    `> **Self-judging:** the judge model is the same model as the one under test ` +
      `(\`${card.judgeModel}\` judging \`${card.model.id}\`). Model-judged rows are therefore not an ` +
      `independent assessment. Rule-scored and model-judged rows are reported in separate tables below ` +
      `and are never merged into a single overall score.`,
    '',
  );
  if (card.status === 'partial') {
    const pending = card.suites.filter((suite) => suite.status === 'pending').map((suite) => suite.name);
    lines.push(
      `> **Partial scorecard:** this run has not finished yet` +
        `${pending.length === 0 ? '' : `; still pending: ${pending.join(', ')}`}. ` +
        `Rows below cover only the suites finished so far.`,
      '',
    );
  }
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
  lines.push(`| status | ${card.status ?? 'complete'} |`);
  lines.push(`| repeats | ${card.config.repeats} |`);
  if (card.config.selectedSuites !== undefined) lines.push(`| selected suites | ${card.config.selectedSuites.join(', ')} |`);
  if (card.config.resumed === true) lines.push('| resumed | finished suites reused from an earlier partial run |');
  lines.push(`| spend cap | $${card.config.spendCapUsd} (spent $${card.config.spentUsd.toFixed(4)}) |`);
  if (card.config.maxConcurrency !== undefined) lines.push(`| max concurrency | ${card.config.maxConcurrency} |`);
  lines.push('', '## Results', '');
  const ran = card.suites.filter((suite) => suite.status === 'ran');
  lines.push(...scoreTableLines('Rule-scored results', scoreRowsOfKind(card, 'rule'), '_No rule-scored rows._'));
  lines.push(...scoreTableLines('Model-judged results', scoreRowsOfKind(card, 'judge'), '_No model-judged rows._'));
  const notRun = card.suites.filter((suite) => suite.status === 'not_run' || suite.status === 'pending');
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
    `- Fixtures are the distinct cases behind a score; observations are the raw scored rows, including repeats and duplicated executions of one fixture. Each fixture's score is the mean of its observations first, and intervals are computed over fixtures only, so repeats never shrink an interval.`,
    `- Intervals are Wilson 95% intervals only when every fixture mean is 0 or 1. Fractional fixture means (graded judge scores, or repeats averaged into fractions) use a seeded bootstrap over fixtures (${BOOTSTRAP_ITERATIONS} resamples, seed ${BOOTSTRAP_SEED}); the method is named in the CI method column. Fewer than 2 fixtures give no interval. A wide interval means few fixtures.`,
    '- The judge is the same model as the one under test (see the self-judging note at the top); model-judged scores are not independent evidence and are never merged with rule-scored rows into one overall score.',
    '- Judge errors are excluded from scores and never counted as a pass; task errors count as a failed fixture for every scorer and are reported separately.',
    '- Fixtures is the number of distinct fixtures where the scorer applied; null scores are dropped, never coerced to zero.',
    '- A local model\'s numbers depend on its hardware and quantisation; other machines will differ.',
    '',
  );
  return lines.join('\n');
}

const scorecardSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.enum(['partial', 'complete']).optional(),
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
    selectedSuites: z.array(z.string()).optional(),
    resumed: z.boolean().optional(),
  }),
  suites: z.array(z.object({
    name: z.string(),
    status: z.enum(['ran', 'not_run', 'error', 'pending']),
    reason: z.string().optional(),
    cases: z.number().nullable(),
    repeats: z.number(),
    scores: z.array(z.object({
      name: z.string(),
      scorerKind: z.enum(['rule', 'judge']).optional(),
      cases: z.number(),
      fixtures: z.number().optional(),
      observations: z.number(),
      score: z.number().nullable(),
      ci95: z.tuple([z.number(), z.number()]).nullable(),
      ciMethod: z.enum(['wilson', 'bootstrap']).nullable().optional(),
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
}).transform((card) => ({
  ...card,
  // Scorecards written before these fields existed: fill today's defaults.
  status: card.status ?? 'complete',
  suites: card.suites.map((suite) => ({
    ...suite,
    scores: suite.scores.map((score) => ({
      ...score,
      scorerKind: score.scorerKind ?? (score.name.includes(' ') ? 'judge' : 'rule'),
      fixtures: score.fixtures ?? score.cases,
      ciMethod: score.ciMethod ?? (score.ci95 === null ? null : 'wilson'),
    })),
  })),
}));

/** Validates a parsed JSON scorecard before reading or comparing it. */
export function parseScorecard(value: unknown): Scorecard {
  return scorecardSchema.parse(value) as unknown as Scorecard;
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
  const oldEntries = scoreEntries(oldCard);
  const newEntries = scoreEntries(newCard);
  const keys = [...new Set([...oldEntries.keys(), ...newEntries.keys()])].sort();
  for (const kind of ['rule', 'judge'] as const) {
    const kindKeys = keys.filter((key) => {
      const entry = newEntries.get(key) ?? oldEntries.get(key);
      return (entry?.score.scorerKind ?? 'rule') === kind;
    });
    lines.push(kind === 'rule' ? '### Rule-scored' : '### Model-judged', '');
    if (kindKeys.length === 0) {
      lines.push('_No rows._', '');
      continue;
    }
    lines.push('| Suite | Scorer | Old score [95% CI] | New score [95% CI] | Change | New failures | Resolved failures | Judge errors (old → new) |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const key of kindKeys) {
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
  }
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
    '- Rule-scored and model-judged rows are compared separately and never merged into one overall score.',
    '- Judge errors are excluded from scores and never counted as a pass; task errors count as a failed fixture for every scorer.',
    '',
  );
  return lines.join('\n');
}
