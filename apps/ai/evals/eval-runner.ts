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
 */
import { refuseProductionKey } from '../src/key-guard.ts';

/** One eval fixture row: the task input plus optional ground truth. */
export interface SuiteCase<I, E> {
  input: I;
  expected?: E;
  metadata?: Record<string, string>;
}

/** One scorer verdict; `score: null` means "does not apply", dropped downstream. */
export interface SuiteScorerResult {
  name: string;
  score: number | null;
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

interface EvalRow {
  input: unknown;
  output: unknown;
  expected?: unknown;
  metadata?: Record<string, string>;
  /** Only the non-null scores of this row, by scorer name. */
  scores: Record<string, number>;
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

/** Runs every row and scorer in-process, optionally handing each row to a backend. */
async function runSuiteRows<I, O, E>(
  suite: EvalSuite<I, O, E>,
  onRow?: (row: EvalRow) => void,
): Promise<Map<string, { sum: number; count: number }>> {
  const totals = new Map<string, { sum: number; count: number }>();
  const limit = Math.max(1, suite.maxConcurrency ?? 1);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < suite.data.length; index = next++) {
      const row = suite.data[index];
      if (row === undefined) continue;
      const output = await suite.task(row.input);
      const scores: Record<string, number> = {};
      for (const scorer of suite.scores) {
        const scored = await scorer({
          input: row.input,
          output,
          ...(row.expected !== undefined ? { expected: row.expected } : {}),
          ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
        });
        for (const result of scored === null ? [] : Array.isArray(scored) ? scored : [scored]) {
          if (result.score === null) continue;
          const total = totals.get(result.name) ?? { sum: 0, count: 0 };
          totals.set(result.name, { sum: total.sum + result.score, count: total.count + 1 });
          scores[result.name] = result.score;
        }
      }
      onRow?.({
        input: row.input,
        output,
        ...(row.expected !== undefined ? { expected: row.expected } : {}),
        ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
        scores,
      });
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return totals;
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

async function runLocalSuite<I, O, E>(suite: EvalSuite<I, O, E>): Promise<void> {
  const totals = await runSuiteRows(suite);
  printSummary(suite.experimentName, suite.data.length, totals, 'local, not uploaded');
}

async function runBraintrustSuite<I, O, E>(suite: EvalSuite<I, O, E>): Promise<void> {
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
  const totals = await runSuiteRows(suite, (row) => {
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
}

/** Runs every row and scorer; uploads only when BOB_EVAL_BACKEND=braintrust is opted in. */
export async function runEvalSuite<I, O, E>(suite: EvalSuite<I, O, E>): Promise<void> {
  // #1041: an eval never spends the production key's budget.
  refuseProductionKey();
  const backend = resolveEvalBackend();
  if (backend === 'local') {
    await runLocalSuite(suite);
    return;
  }
  await runBraintrustSuite(suite);
}
