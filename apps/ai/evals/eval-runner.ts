/**
 * Eval runner: the single backend seam for the tsx eval suites in this
 * directory. Every suite runs its rows/scorers in-process and prints its
 * scores. By default (or with BOB_EVAL_BACKEND=local) nothing is uploaded.
 *
 * Opt-in upload: BOB_EVAL_BACKEND=braintrust plus BRAINTRUST_API_KEY sends
 * every row, score, metadata and expected value to a Braintrust experiment
 * (project "openbob", named after the suite) through the official `braintrust`
 * SDK. Only the synthetic fixtures under apps/ai/evals/data may be uploaded;
 * the dependency is a devDependency that the server runtime and Docker image
 * never install or import.
 *
 * The suite shape ({ experimentName, data, task, scores, maxConcurrency })
 * mirrors the Braintrust `Eval('bob', {...})` call, so a suite keeps its
 * data/task/scores bodies byte-identical across runners.
 *
 * Null-drop rule: a scorer may return null (or an array containing null
 * scores) to mean "does not apply to this fixture". Null scores are dropped
 * -- never coerced to 0, which would drag the mean down.
 *
 * Scorecard report: when BOB_EVAL_REPORT_FILE is set (the scorecard command
 * sets it), every run appends one JSON line with per-row scores and error
 * counts (judge/scorer/task) to that file, and a failing row or scorer is
 * recorded instead of aborting the suite. Judge errors are never counted as a
 * pass. BOB_EVAL_MAX_CONCURRENCY optionally caps a suite's concurrency.
 *
 * Every reported row carries a stable `fixtureId` (metadata.fixtureId, else
 * metadata.id, else `<experiment>:<index>`) so the scorecard can average
 * repeats and duplicated rows of one fixture before computing intervals, and
 * a per-scorer kind (`rule` or `judge`) so rule-scored and model-judged
 * results are never merged.
 */
import { appendFileSync } from 'node:fs';
import { refuseProductionKey } from '../src/key-guard.ts';
import { currentSpendUsd } from '../src/spend-cap.ts';

/** One eval fixture row: the task input plus optional ground truth. */
export interface SuiteCase<I, E> {
  input: I;
  expected?: E;
  metadata?: Record<string, string>;
}

/** How a scorer produced its score: deterministic rule or model judge. */
export type EvalScorerKind = 'rule' | 'judge';

/** One scorer verdict; `score: null` means "does not apply", dropped downstream. */
export interface SuiteScorerResult {
  name: string;
  score: number | null;
  /** Scoring kind; omitted means a deterministic rule. The judge sets `judge`. */
  kind?: EvalScorerKind;
  metadata?: Record<string, unknown>;
}

/** A Braintrust-shaped scorer: sync or async, single result, array, or null. */
export type SuiteScorer<I, O, E> = (args: {
  input: I;
  output: O;
  expected?: E;
  metadata?: Record<string, string>;
}) => SuiteScorerResult | SuiteScorerResult[] | null | Promise<SuiteScorerResult | SuiteScorerResult[] | null>;

/** A Braintrust-shaped eval suite: named experiment over fixture rows. */
export interface EvalSuite<I, O, E> {
  experimentName: string;
  data: SuiteCase<I, E>[];
  task: (input: I) => Promise<O>;
  scores: SuiteScorer<I, O, E>[];
  maxConcurrency?: number;
}

type EvalBackend = 'local' | 'braintrust';

/** A scorer failure recorded for one row. */
export interface EvalRowError {
  scorer: string;
  kind: 'judge' | 'scorer';
}

/** One row's scores and errors, written to the scorecard report. */
export interface EvalRowResult {
  index: number;
  /** Stable fixture identity across repeats and duplicated rows of one fixture. */
  fixtureId?: string;
  metadata?: Record<string, string>;
  scores: Record<string, number>;
  /** Scoring kind per scorer name (older reports may omit this). */
  scorerKinds?: Record<string, EvalScorerKind>;
  errors: EvalRowError[];
  taskError?: true;
}

/** The per-run report appended to BOB_EVAL_REPORT_FILE. */
export interface EvalSuiteReport {
  experimentName: string;
  itemCount: number;
  durationMs: number;
  rows: EvalRowResult[];
  errors: { judge: number; scorer: number; task: number };
  /** Gateway dollars spent by this process while running the suite (0 for local Ollama). */
  spendUsd: number;
}

interface EvalRow {
  input: unknown;
  output: unknown;
  expected?: unknown;
  metadata?: Record<string, string>;
  /** Only the non-null scores of this row, by scorer name. */
  scores: Record<string, number>;
}

interface SuiteOutcome {
  totals: Map<string, { sum: number; count: number }>;
  report: EvalSuiteReport;
}

const BRAINTRUST_PROJECT = 'openbob';
// Commit and branch only: never author name/email or commit message. The org's
// login reply may ask for git_metadata collect:"all"; this cap wins over it.
const BRAINTRUST_GIT_METADATA = { collect: 'some', fields: ['commit', 'branch', 'dirty'] } as const;

function resolveEvalBackend(env: NodeJS.ProcessEnv = process.env): EvalBackend {
  const raw = (env.BOB_EVAL_BACKEND ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'local') return 'local';
  if (raw === 'braintrust') return 'braintrust';
  throw new Error(`BOB_EVAL_BACKEND must be local or braintrust, got "${env.BOB_EVAL_BACKEND}"`);
}

function reportFilePath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = (env.BOB_EVAL_REPORT_FILE ?? '').trim();
  return path === '' ? undefined : path;
}

function appendReport(report: EvalSuiteReport): void {
  const path = reportFilePath();
  if (path !== undefined) appendFileSync(path, `${JSON.stringify(report)}\n`, 'utf8');
}

/** The suite's concurrency, optionally capped by BOB_EVAL_MAX_CONCURRENCY (1 for local Ollama). */
function concurrencyFor(suiteMax: number | undefined): number {
  const requested = Math.max(1, suiteMax ?? 1);
  const raw = (process.env.BOB_EVAL_MAX_CONCURRENCY ?? '').trim();
  if (raw === '') return requested;
  const cap = Number.parseInt(raw, 10);
  return Number.isFinite(cap) && cap > 0 ? Math.min(requested, cap) : requested;
}

function judgeErrorName(error: unknown, scorerIndex: number): string {
  if (error instanceof Error && typeof (error as { scorerName?: unknown }).scorerName === 'string') {
    return (error as { scorerName: string }).scorerName;
  }
  return `scorer-${scorerIndex}`;
}

function errorKind(error: unknown): 'judge' | 'scorer' {
  return error instanceof Error && error.name === 'JudgeError' ? 'judge' : 'scorer';
}

function fixtureIdFor<I, E>(experimentName: string, row: SuiteCase<I, E>, index: number): string {
  return row.metadata?.fixtureId ?? row.metadata?.id ?? `${experimentName}:${index}`;
}

async function scoreRow<I, O, E>(
  suite: EvalSuite<I, O, E>,
  row: SuiteCase<I, E>,
  output: O,
  totals: Map<string, { sum: number; count: number }>,
  captureErrors: boolean,
): Promise<{ scores: Record<string, number>; scorerKinds: Record<string, EvalScorerKind>; errors: EvalRowError[] }> {
  const scores: Record<string, number> = {};
  const scorerKinds: Record<string, EvalScorerKind> = {};
  const errors: EvalRowError[] = [];
  for (const [scorerIndex, scorer] of suite.scores.entries()) {
    let scored: SuiteScorerResult | SuiteScorerResult[] | null;
    try {
      scored = await scorer({
        input: row.input,
        output,
        ...(row.expected !== undefined ? { expected: row.expected } : {}),
        ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
      });
    } catch (error) {
      if (!captureErrors) throw error;
      const kind = errorKind(error);
      const scorerName = judgeErrorName(error, scorerIndex);
      errors.push({ scorer: scorerName, kind });
      scorerKinds[scorerName] = kind === 'judge' ? 'judge' : 'rule';
      continue;
    }
    for (const result of scored === null ? [] : Array.isArray(scored) ? scored : [scored]) {
      if (result.score === null) continue;
      const total = totals.get(result.name) ?? { sum: 0, count: 0 };
      totals.set(result.name, { sum: total.sum + result.score, count: total.count + 1 });
      scores[result.name] = result.score;
      // A judge error recorded for this name on this row wins over a rule result of the same name.
      scorerKinds[result.name] = result.kind === 'judge' || scorerKinds[result.name] === 'judge' ? 'judge' : 'rule';
    }
  }
  return { scores, scorerKinds, errors };
}

/** Runs every row and scorer in-process, optionally handing each row to a backend. */
async function runSuiteRows<I, O, E>(
  suite: EvalSuite<I, O, E>,
  captureErrors: boolean,
  onRow?: (row: EvalRow) => void,
): Promise<SuiteOutcome> {
  const startedAt = performance.now();
  const totals = new Map<string, { sum: number; count: number }>();
  const rows: Array<EvalRowResult | undefined> = new Array(suite.data.length);
  const errors = { judge: 0, scorer: 0, task: 0 };
  const limit = concurrencyFor(suite.maxConcurrency);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < suite.data.length; index = next++) {
      const row = suite.data[index];
      if (row === undefined) continue;
      let output: O;
      try {
        output = await suite.task(row.input);
      } catch (error) {
        if (!captureErrors) throw error;
        errors.task += 1;
        rows[index] = {
          index,
          fixtureId: fixtureIdFor(suite.experimentName, row, index),
          ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
          scores: {},
          scorerKinds: {},
          errors: [],
          taskError: true,
        };
        continue;
      }
      const scored = await scoreRow(suite, row, output, totals, captureErrors);
      for (const failure of scored.errors) errors[failure.kind] += 1;
      rows[index] = {
        index,
        fixtureId: fixtureIdFor(suite.experimentName, row, index),
        ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
        scores: scored.scores,
        scorerKinds: scored.scorerKinds,
        errors: scored.errors,
      };
      onRow?.({
        input: row.input,
        output,
        ...(row.expected !== undefined ? { expected: row.expected } : {}),
        ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
        scores: scored.scores,
      });
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  const report: EvalSuiteReport = {
    experimentName: suite.experimentName,
    itemCount: suite.data.length,
    durationMs: Math.round(performance.now() - startedAt),
    rows: rows.filter((row): row is EvalRowResult => row !== undefined),
    errors,
    spendUsd: currentSpendUsd(),
  };
  return { totals, report };
}

function printSummary(
  experimentName: string,
  itemCount: number,
  totals: Map<string, { sum: number; count: number }>,
  destination: string,
): void {
  console.log(`experiment ${experimentName} (${destination}): ${itemCount} items`);
  for (const [name, { sum, count }] of totals) console.log(`  ${name}: mean ${(sum / count).toFixed(3)} over ${count}`);
}

async function runLocalSuite<I, O, E>(suite: EvalSuite<I, O, E>, captureErrors: boolean): Promise<EvalSuiteReport> {
  const { totals, report } = await runSuiteRows(suite, captureErrors);
  printSummary(suite.experimentName, suite.data.length, totals, 'local, not uploaded');
  return report;
}

async function runBraintrustSuite<I, O, E>(suite: EvalSuite<I, O, E>, captureErrors: boolean): Promise<EvalSuiteReport> {
  const apiKey = (process.env.BRAINTRUST_API_KEY ?? '').trim();
  if (apiKey === '') {
    throw new Error(
      'BOB_EVAL_BACKEND=braintrust requires BRAINTRUST_API_KEY; unset BOB_EVAL_BACKEND to run locally without uploading',
    );
  }
  // Loaded only for an opted-in upload, so local runs need no SDK and no network.
  const { init } = await import('braintrust');
  // flush() resolves even when /logs3 rejects; only onFlushError reports a failed upload.
  const flushErrors: unknown[] = [];
  const experiment = init({
    project: BRAINTRUST_PROJECT,
    experiment: suite.experimentName,
    apiKey,
    gitMetadataSettings: BRAINTRUST_GIT_METADATA,
    onFlushError: (error: unknown) => {
      flushErrors.push(error);
    },
  });
  // Register the experiment (and fail on a bad key/URL) before spending model calls.
  await experiment.id;
  const { totals, report } = await runSuiteRows(suite, captureErrors, (row) => {
    experiment.log({
      input: row.input,
      output: row.output,
      ...(row.expected !== undefined ? { expected: row.expected } : {}),
      ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
      scores: row.scores,
    });
  });
  // Print the paid run's scores before flushing so a failed upload never loses them.
  printSummary(suite.experimentName, suite.data.length, totals, 'local results, Braintrust upload not confirmed');
  await experiment.flush();
  if (flushErrors.length > 0) {
    throw new Error(
      `Braintrust upload failed: ${flushErrors.length} log flush error(s); the experiment rows were not confirmed stored`,
    );
  }
  console.log(`experiment ${suite.experimentName} (Braintrust, uploaded): ${suite.data.length} items`);
  return report;
}

/** Runs every row and scorer; uploads only when BOB_EVAL_BACKEND=braintrust is opted in. */
export async function runEvalSuite<I, O, E>(suite: EvalSuite<I, O, E>): Promise<EvalSuiteReport> {
  // #1041: an eval never spends the production key's budget.
  refuseProductionKey();
  const backend = resolveEvalBackend();
  const captureErrors = reportFilePath() !== undefined;
  const report = backend === 'local'
    ? await runLocalSuite(suite, captureErrors)
    : await runBraintrustSuite(suite, captureErrors);
  appendReport(report);
  return report;
}
