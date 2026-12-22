/**
 * Eval scorecard command: runs every eval suite that uses eval-runner.ts on
 * one named model (local Ollama or an AI Gateway model), repeats as asked, and
 * writes a dated Markdown + JSON scorecard. Also renders a comparison between
 * two scorecards and supports a dry run that prints the plan without calling a
 * model.
 *
 * Usage:
 *   npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0
 *   npm run eval:scorecard -- --model ollama:qwen3:8b --dry-run
 *   npm run eval:scorecard -- --compare old.json new.json [--out diff.md]
 */
import '../src/config.ts';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseProductionKey } from '../src/key-guard.ts';
import type { EvalSuiteReport } from './eval-runner.ts';
import {
  buildErrorSuite,
  buildNotRunSuite,
  buildRanSuites,
  compareScorecards,
  parseModelSpec,
  parseScorecard,
  renderScorecardMarkdown,
  RUNNER_SUITES,
  STANDALONE_SUITES,
  type ModelDetails,
  type ModelSpec,
  type Scorecard,
  type ScorecardCommit,
  type ScorecardHardware,
  type ScorecardSuite,
} from './scorecard-lib.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

interface CliOptions {
  model?: string;
  repeats: number;
  spendCapUsd: number;
  outDir: string;
  dryRun: boolean;
  hardwareNote?: string;
  compare?: [string, string];
  out?: string;
}

function parseCli(argv: readonly string[]): CliOptions {
  const values = new Map<string, string>();
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--compare') {
      const first = argv[index + 1];
      const second = argv[index + 2];
      if (first === undefined || second === undefined || first.startsWith('--') || second.startsWith('--')) {
        throw new Error('--compare needs two scorecard JSON files');
      }
      values.set('--compare', `${first}\u0000${second}`);
      index += 2;
      continue;
    }
    if (!['--model', '--repeats', '--spend-cap', '--out-dir', '--hardware-note', '--out'].includes(arg)) {
      throw new Error(`unknown option "${arg}"`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    values.set(arg, value);
    index += 1;
  }
  const repeatsRaw = values.get('--repeats');
  const repeats = repeatsRaw === undefined ? 1 : Number(repeatsRaw);
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error('--repeats must be a positive integer');
  const spendRaw = values.get('--spend-cap');
  const spendCapUsd = spendRaw === undefined ? 0 : Number(spendRaw);
  if (!Number.isFinite(spendCapUsd) || spendCapUsd < 0) throw new Error('--spend-cap must be a non-negative USD amount');
  const compareRaw = values.get('--compare');
  const compare = compareRaw === undefined ? undefined : (compareRaw.split('\u0000') as [string, string]);
  return {
    ...(values.has('--model') ? { model: values.get('--model') } : {}),
    repeats,
    spendCapUsd,
    outDir: values.get('--out-dir') ?? 'apps/ai/evals/reports',
    dryRun,
    ...(values.has('--hardware-note') ? { hardwareNote: values.get('--hardware-note') } : {}),
    ...(compare !== undefined ? { compare } : {}),
    ...(values.has('--out') ? { out: values.get('--out') } : {}),
  };
}

function hardwareInfo(note: string | undefined): ScorecardHardware {
  const cpus = os.cpus();
  return {
    cpu: cpus[0]?.model ?? 'unknown',
    logicalProcessors: cpus.length,
    memoryGiB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    node: process.version,
    ...(note === undefined ? {} : { note }),
  };
}

function gitInfo(): ScorecardCommit {
  try {
    const hash = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    return { hash, dirty: status !== '' };
  } catch {
    return { hash: 'unknown', dirty: false };
  }
}

interface OllamaTag {
  name?: string;
  model?: string;
  digest?: string;
  details?: {
    parameter_size?: string;
    quantization_level?: string;
    family?: string;
    context_length?: number;
  };
}

async function fetchOllamaVersion(baseUrl: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === 'string' ? body.version : undefined;
  } catch {
    return undefined;
  }
}

async function ollamaDetails(spec: ModelSpec, baseUrl: string): Promise<ModelDetails> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    throw new Error(`cannot reach Ollama at ${baseUrl} (${error instanceof Error ? error.name : 'fetch failed'}); is ollama serve running?`);
  }
  if (!response.ok) throw new Error(`Ollama at ${baseUrl} returned HTTP ${response.status} for /api/tags`);
  const body = (await response.json()) as { models?: OllamaTag[] };
  const match = (body.models ?? []).find(
    (model) => model.name === spec.id || model.model === spec.id || model.name === `${spec.id}:latest`,
  );
  if (match === undefined) throw new Error(`Ollama model "${spec.id}" is not installed at ${baseUrl}`);
  const version = await fetchOllamaVersion(baseUrl);
  const details = match.details ?? {};
  return {
    ...(match.digest === undefined ? {} : { digest: match.digest }),
    ...(details.parameter_size === undefined ? {} : { parameterSize: details.parameter_size }),
    ...(details.quantization_level === undefined ? {} : { quantizationLevel: details.quantization_level }),
    ...(details.family === undefined ? {} : { family: details.family }),
    ...(details.context_length === undefined ? {} : { contextLength: details.context_length }),
    ...(version === undefined ? {} : { ollamaVersion: version }),
  };
}

interface ProcessResult {
  code: number | null;
  stderrTail: string;
}

function runSuiteProcess(file: string, env: NodeJS.ProcessEnv): Promise<ProcessResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const suitePath = join(REPO_ROOT, 'apps/ai/evals', file);
    const child = spawn(process.execPath, ['--import', 'tsx', suitePath], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stdout.on('data', () => undefined);
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-8_000);
    });
    child.on('error', rejectPromise);
    child.on('close', (code) => resolvePromise({ code, stderrTail: stderr }));
  });
}

function readReports(path: string): EvalSuiteReport[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as EvalSuiteReport);
}

function lastLine(text: string): string {
  const lines = text.trim().split(/\r?\n/u).filter((line) => line.trim() !== '');
  return lines.at(-1) ?? '';
}

function printPlan(spec: ModelSpec, options: CliOptions): void {
  const totalCases = RUNNER_SUITES.reduce((sum, suite) => sum + suite.expectedCases, 0);
  console.log('Eval scorecard dry run');
  console.log(`model: ${spec.label} (provider ${spec.provider})`);
  console.log(`judge model: ${spec.id}`);
  console.log(`repeats: ${options.repeats}`);
  console.log(`spend cap: $${options.spendCapUsd}`);
  console.log(`Suites to run (${RUNNER_SUITES.length}):`);
  for (const suite of RUNNER_SUITES) {
    console.log(`  - ${suite.name}: ${suite.expectedCases} cases (${suite.file})`);
  }
  console.log(`  total: ${totalCases} cases per repeat, ${totalCases * options.repeats} planned rows across ${options.repeats} repeat(s)`);
  console.log(`Not run (${STANDALONE_SUITES.length}):`);
  for (const suite of STANDALONE_SUITES) console.log(`  - ${suite.name}: ${suite.reason(spec)}`);
  console.log('No model calls were made.');
}

async function runScorecard(spec: ModelSpec, options: CliOptions): Promise<number> {
  refuseProductionKey();
  if (spec.provider === 'gateway' && options.spendCapUsd <= 0) {
    throw new Error('--spend-cap must be a positive USD amount for a Gateway model; the scorecard refuses to run uncapped');
  }
  const ollamaBaseUrl = (process.env.BOB_OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/u, '');
  const modelDetails = spec.provider === 'ollama' ? await ollamaDetails(spec, ollamaBaseUrl) : undefined;
  const generatedAt = new Date().toISOString();
  const date = generatedAt.slice(0, 10);
  const maxConcurrency = spec.provider === 'ollama' ? 1 : undefined;
  const tempDir = mkdtempSync(join(os.tmpdir(), 'bob-scorecard-'));
  const suites: ScorecardSuite[] = [];
  let hadError = false;
  let remainingSpendUsd = options.spendCapUsd;
  try {
    for (const suite of RUNNER_SUITES) {
      const reportsByRepeat: EvalSuiteReport[][] = [];
      let failedReason: string | undefined;
      for (let repeat = 0; repeat < options.repeats; repeat += 1) {
        if (spec.provider === 'gateway' && remainingSpendUsd <= 0) {
          failedReason = `spend cap of $${options.spendCapUsd} reached before this suite ran`;
          break;
        }
        console.log(`[${suite.name}] repeat ${repeat + 1}/${options.repeats} starting`);
        const reportPath = join(tempDir, `${suite.name}-${repeat}.jsonl`);
        const childEnv: NodeJS.ProcessEnv = {
          ...process.env,
          BOB_EVAL_BACKEND: 'local',
          BOB_EVAL_REPORT_FILE: reportPath,
          BOB_CHAT_PROVIDER: spec.provider,
          BOB_CHAT_MODEL: spec.id,
          BOB_EVAL_JUDGE_MODEL: spec.id,
          BOB_EVAL_NOW: generatedAt,
          BOB_EVAL_SPEND_CAP_USD: String(remainingSpendUsd),
          ...(spec.provider === 'ollama'
            ? { BOB_OLLAMA_BASE_URL: ollamaBaseUrl, BOB_EVAL_MAX_CONCURRENCY: '1' }
            : {}),
        };
        const result = await runSuiteProcess(suite.file, childEnv);
        const reports = readReports(reportPath);
        if (result.code !== 0 || reports.length === 0) {
          const detail = lastLine(result.stderrTail);
          failedReason = `suite exited with code ${result.code ?? 'null'}${detail === '' ? '' : `: ${detail}`}`;
          if (result.stderrTail.trim() !== '') console.error(`[${suite.name}] ${result.stderrTail.trim()}`);
          break;
        }
        const spent = reports.reduce((sum, report) => sum + (report.spendUsd ?? 0), 0);
        remainingSpendUsd = Math.max(0, remainingSpendUsd - spent);
        reportsByRepeat.push(reports);
      }
      if (failedReason !== undefined) {
        hadError = true;
        suites.push(buildErrorSuite(suite.name, failedReason));
        console.error(`[${suite.name}] ERROR: ${failedReason}`);
      } else {
        const built = buildRanSuites(suite.name, reportsByRepeat);
        suites.push(...built);
        for (const entry of built) {
          console.log(`[${suite.name}] ${entry.name}: ${entry.cases ?? 0} cases x ${entry.repeats} repeat(s), ${entry.scores.length} scorer(s)`);
        }
      }
    }
    for (const definition of STANDALONE_SUITES) suites.push(buildNotRunSuite(definition, spec));
    const scorecard: Scorecard = {
      schemaVersion: 1,
      generatedAt,
      date,
      model: { provider: spec.provider, id: spec.id, label: spec.label, ...(modelDetails === undefined ? {} : { details: modelDetails }) },
      judgeModel: spec.id,
      hardware: hardwareInfo(options.hardwareNote),
      commit: gitInfo(),
      config: {
        repeats: options.repeats,
        spendCapUsd: options.spendCapUsd,
        spentUsd: spec.provider === 'ollama' ? 0 : Math.round((options.spendCapUsd - remainingSpendUsd) * 1e6) / 1e6,
        ...(maxConcurrency === undefined ? {} : { maxConcurrency }),
      },
      suites,
    };
    const slug = spec.id.replace(/[^A-Za-z0-9._-]+/gu, '-');
    const baseName = `${date}-${slug}`;
    const outDir = resolve(REPO_ROOT, options.outDir);
    mkdirSync(outDir, { recursive: true });
    const jsonPath = join(outDir, `${baseName}.json`);
    const mdPath = join(outDir, `${baseName}.md`);
    writeFileSync(jsonPath, `${JSON.stringify(scorecard, null, 2)}\n`, 'utf8');
    writeFileSync(mdPath, renderScorecardMarkdown(scorecard, `${baseName}.json`), 'utf8');
    console.log(`wrote ${jsonPath}`);
    console.log(`wrote ${mdPath}`);
    return hadError ? 1 : 0;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const options = parseCli(process.argv.slice(2));
  if (options.compare !== undefined) {
    const [oldPath, newPath] = options.compare;
    const oldCard = parseScorecard(JSON.parse(readFileSync(resolve(oldPath), 'utf8')));
    const newCard = parseScorecard(JSON.parse(readFileSync(resolve(newPath), 'utf8')));
    const markdown = compareScorecards(oldCard, newCard);
    if (options.out === undefined) {
      process.stdout.write(markdown);
    } else {
      writeFileSync(resolve(options.out), markdown, 'utf8');
      console.log(`wrote ${resolve(options.out)}`);
    }
    return;
  }
  if (options.model === undefined) throw new Error('--model is required (ollama:<name> or gateway:<provider/model>)');
  const spec = parseModelSpec(options.model);
  if (options.dryRun) {
    refuseProductionKey();
    printPlan(spec, options);
    return;
  }
  process.exitCode = await runScorecard(spec, options);
}

await main();
