/**
 * Eval scorecard command: runs selected eval suites that use eval-runner.ts on
 * one named model (local Ollama or an AI Gateway model), repeats as asked, and
 * writes a dated Markdown + JSON scorecard. The scorecard is rewritten after
 * every suite (marked `partial` until the last selected suite finishes) and
 * raw per-suite reports are kept in a run directory next to it, so an
 * interrupted run can be finished with `--resume <run-dir>` when the model
 * digest, commit and settings still match. Also renders a comparison between
 * two scorecards and supports a dry run that prints the plan without calling
 * a model.
 *
 * Usage:
 *   npm run eval:scorecard -- --model ollama:qwen3:8b --repeats 1 --spend-cap 0
 *   npm run eval:scorecard -- --model ollama:qwen3:8b --suites advice,planning --spend-cap 0
 *   npm run eval:scorecard -- --model ollama:qwen3:8b --dry-run
 *   npm run eval:scorecard -- --model ollama:qwen3:8b --resume apps/ai/evals/reports/<date>-<model>.run
 *   npm run eval:scorecard -- --compare old.json new.json [--out diff.md]
 */
import '../src/config.ts';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseProductionKey } from '../src/key-guard.ts';
import type { EvalSuiteReport } from './eval-runner.ts';
import {
  ALL_SUITE_NAMES,
  buildErrorSuite,
  buildRanSuites,
  compareScorecards,
  initialScorecardSuites,
  parseModelSpec,
  parseScorecard,
  parseSuitesOption,
  renderScorecardMarkdown,
  replaceSuiteEntries,
  resumeMismatchReasons,
  RUNNER_SUITES,
  selectedRunnerSuites,
  STANDALONE_SUITES,
  type ModelDetails,
  type ModelSpec,
  type RunnerSuiteDefinition,
  type Scorecard,
  type ScorecardCommit,
  type ScorecardHardware,
  type ScorecardRunManifest,
  type ScorecardRunSettings,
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
  suites?: string[];
  resume?: string;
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
    if (!['--model', '--repeats', '--spend-cap', '--out-dir', '--hardware-note', '--out', '--suites', '--resume'].includes(arg)) {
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
  const suites = parseSuitesOption(values.get('--suites'));
  const resume = values.get('--resume');
  if (compare !== undefined && (suites !== undefined || resume !== undefined)) {
    throw new Error('--compare cannot be combined with --suites or --resume');
  }
  if (dryRun && resume !== undefined) throw new Error('--resume cannot be used with --dry-run');
  return {
    ...(values.has('--model') ? { model: values.get('--model') } : {}),
    repeats,
    spendCapUsd,
    outDir: values.get('--out-dir') ?? 'apps/ai/evals/reports',
    dryRun,
    ...(values.has('--hardware-note') ? { hardwareNote: values.get('--hardware-note') } : {}),
    ...(compare !== undefined ? { compare } : {}),
    ...(values.has('--out') ? { out: values.get('--out') } : {}),
    ...(suites !== undefined ? { suites } : {}),
    ...(resume !== undefined ? { resume } : {}),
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
  const selected = selectedRunnerSuites(options.suites);
  const selectedNames = new Set(selected.map((suite) => suite.name));
  const notSelected = RUNNER_SUITES.filter((suite) => !selectedNames.has(suite.name));
  const totalFixtures = selected.reduce((sum, suite) => sum + suite.expectedFixtures, 0);
  const totalObservations = selected.reduce((sum, suite) => sum + suite.expectedObservationsPerRepeat, 0);
  console.log('Eval scorecard dry run');
  console.log(`model: ${spec.label} (provider ${spec.provider})`);
  console.log(`judge model: ${spec.id}`);
  console.log(`repeats: ${options.repeats}`);
  console.log(`spend cap: $${options.spendCapUsd}`);
  console.log(`Suites to run (${selected.length}):`);
  for (const suite of selected) {
    console.log(`  - ${suite.name}: ${suite.expectedFixtures} fixtures, ${suite.expectedObservationsPerRepeat} rows per repeat (${suite.file})`);
  }
  console.log(`  total: ${totalFixtures} distinct fixtures, ${totalObservations} rows per repeat, ${totalObservations * options.repeats} planned rows across ${options.repeats} repeat(s)`);
  console.log(`Not selected (${notSelected.length}):`);
  for (const suite of notSelected) console.log(`  - ${suite.name}: not run: not selected`);
  console.log(`Standalone profiles not run by the scorecard (${STANDALONE_SUITES.length}):`);
  for (const suite of STANDALONE_SUITES) console.log(`  - ${suite.name}: ${suite.reason(spec)}`);
  console.log(`Known suites for --suites: ${ALL_SUITE_NAMES.join(', ')}`);
  console.log('No model calls were made.');
}

interface PreparedRun {
  baseName: string;
  date: string;
  startedAt: string;
  pinnedNow: string;
  outDir: string;
  runDir: string;
  manifest: ScorecardRunManifest;
  selected: RunnerSuiteDefinition[];
  initialSuites: ScorecardSuite[];
  resumed: boolean;
}

function modelSlug(spec: ModelSpec): string {
  return spec.id.replace(/[^A-Za-z0-9._-]+/gu, '-');
}

/** Effective positive-integer Ollama setting, mirroring provider.ts validation defaults. */
function ollamaIntSetting(raw: string | undefined, fallback: number): number {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function buildSettings(
  spec: ModelSpec,
  modelDetails: ModelDetails | undefined,
  options: CliOptions,
  selectedRaw: readonly string[] | null,
  maxConcurrency: number | undefined,
): ScorecardRunSettings {
  return {
    provider: spec.provider,
    modelId: spec.id,
    ...(modelDetails?.digest === undefined ? {} : { digest: modelDetails.digest }),
    judgeModel: spec.id,
    repeats: options.repeats,
    spendCapUsd: options.spendCapUsd,
    selectedSuites: selectedRaw === null ? null : [...selectedRaw],
    ...(maxConcurrency === undefined ? {} : { maxConcurrency }),
    ...(spec.provider === 'ollama'
      ? {
          ollamaNumCtx: ollamaIntSetting(process.env.BOB_OLLAMA_NUM_CTX, 16_384),
          ollamaMaxTokens: ollamaIntSetting(process.env.BOB_OLLAMA_MAX_TOKENS, 512),
        }
      : {}),
  };
}

function loadManifest(runDir: string): ScorecardRunManifest {
  const path = join(runDir, 'manifest.json');
  if (!existsSync(path)) {
    throw new Error(`--resume ${runDir} has no manifest.json; pass the run directory of an earlier partial scorecard run (it holds manifest.json and the raw per-suite reports)`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`--resume manifest in ${runDir} is not valid JSON: ${error instanceof Error ? error.message : 'parse failed'}`);
  }
  if (typeof parsed !== 'object' || parsed === null || (parsed as { schemaVersion?: unknown }).schemaVersion !== 1) {
    throw new Error(`--resume manifest in ${runDir} is not a scorecard run manifest`);
  }
  return parsed as ScorecardRunManifest;
}

function writeManifest(runDir: string, manifest: ScorecardRunManifest): void {
  writeFileSync(join(runDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function freshManifest(
  baseName: string,
  date: string,
  startedAt: string,
  commit: ScorecardCommit,
  settings: ScorecardRunSettings,
  selected: readonly RunnerSuiteDefinition[],
): ScorecardRunManifest {
  const suites: ScorecardRunManifest['suites'] = {};
  for (const definition of selected) suites[definition.name] = { status: 'pending', reportFiles: [] };
  return { schemaVersion: 1, baseName, date, startedAt, commit, settings, suites };
}

function prepareRun(
  spec: ModelSpec,
  options: CliOptions,
  modelDetails: ModelDetails | undefined,
  commit: ScorecardCommit,
  maxConcurrency: number | undefined,
): PreparedRun {
  const outDir = resolve(REPO_ROOT, options.outDir);
  if (options.resume !== undefined) {
    const runDir = resolve(REPO_ROOT, options.resume);
    const manifest = loadManifest(runDir);
    const selectedRaw = options.suites ?? (manifest.settings.selectedSuites === null ? undefined : manifest.settings.selectedSuites);
    const settings = buildSettings(spec, modelDetails, options, selectedRaw ?? null, maxConcurrency);
    const mismatches = resumeMismatchReasons(manifest, commit, settings);
    if (mismatches.length > 0) {
      throw new Error(`refusing to --resume ${runDir}: ${mismatches.join('; ')}`);
    }
    const selected = selectedRunnerSuites(selectedRaw);
    return {
      baseName: manifest.baseName,
      date: manifest.date,
      startedAt: manifest.startedAt,
      pinnedNow: manifest.startedAt,
      outDir,
      runDir,
      manifest,
      selected,
      initialSuites: initialScorecardSuites(spec, selectedRaw),
      resumed: true,
    };
  }
  const startedAt = new Date().toISOString();
  const date = startedAt.slice(0, 10);
  const baseName = `${date}-${modelSlug(spec)}`;
  const selected = selectedRunnerSuites(options.suites);
  const settings = buildSettings(spec, modelDetails, options, options.suites ?? null, maxConcurrency);
  return {
    baseName,
    date,
    startedAt,
    pinnedNow: startedAt,
    outDir,
    runDir: join(outDir, `${baseName}.run`),
    manifest: freshManifest(baseName, date, startedAt, commit, settings, selected),
    selected,
    initialSuites: initialScorecardSuites(spec, options.suites),
    resumed: false,
  };
}

interface SnapshotArgs {
  spec: ModelSpec;
  modelDetails?: ModelDetails;
  hardware: ScorecardHardware;
  commit: ScorecardCommit;
  repeats: number;
  spendCapUsd: number;
  spentUsd: number;
  maxConcurrency?: number;
  date: string;
  status: 'partial' | 'complete';
  suites: readonly ScorecardSuite[];
  selectedNames: readonly string[];
  resumed: boolean;
}

function buildSnapshot(args: SnapshotArgs): Scorecard {
  return {
    schemaVersion: 1,
    status: args.status,
    generatedAt: new Date().toISOString(),
    date: args.date,
    model: {
      provider: args.spec.provider,
      id: args.spec.id,
      label: args.spec.label,
      ...(args.modelDetails === undefined ? {} : { details: args.modelDetails }),
    },
    judgeModel: args.spec.id,
    hardware: args.hardware,
    commit: args.commit,
    config: {
      repeats: args.repeats,
      spendCapUsd: args.spendCapUsd,
      spentUsd: args.spec.provider === 'ollama' ? 0 : Math.round(args.spentUsd * 1e6) / 1e6,
      ...(args.maxConcurrency === undefined ? {} : { maxConcurrency: args.maxConcurrency }),
      selectedSuites: [...args.selectedNames],
      ...(args.resumed ? { resumed: true } : {}),
    },
    suites: [...args.suites],
  };
}

function writeSnapshot(prepared: PreparedRun, args: SnapshotArgs): void {
  const card = buildSnapshot(args);
  writeFileSync(join(prepared.outDir, `${prepared.baseName}.json`), `${JSON.stringify(card, null, 2)}\n`, 'utf8');
  writeFileSync(join(prepared.outDir, `${prepared.baseName}.md`), renderScorecardMarkdown(card, `${prepared.baseName}.json`), 'utf8');
}

interface SuiteExecution {
  entries: ScorecardSuite[];
  errorReason?: string;
  reportFiles: string[];
  spentUsd: number;
}

interface ExecuteArgs {
  spec: ModelSpec;
  definition: RunnerSuiteDefinition;
  repeats: number;
  spendCapUsd: number;
  remainingSpendUsd: number;
  runDir: string;
  ollamaBaseUrl: string;
  pinnedNow: string;
}

async function executeSuite(args: ExecuteArgs): Promise<SuiteExecution> {
  const { spec, definition } = args;
  const reportsByRepeat: EvalSuiteReport[][] = [];
  const reportFiles: string[] = [];
  let spentUsd = 0;
  for (let repeat = 0; repeat < args.repeats; repeat += 1) {
    if (spec.provider === 'gateway' && args.remainingSpendUsd - spentUsd <= 0) {
      return {
        entries: [buildErrorSuite(definition.name, `spend cap of $${args.spendCapUsd} reached before this suite ran`)],
        errorReason: `spend cap of $${args.spendCapUsd} reached before this suite ran`,
        reportFiles,
        spentUsd,
      };
    }
    const fileName = `${definition.name}-${repeat}.jsonl`;
    const reportPath = join(args.runDir, fileName);
    rmSync(reportPath, { force: true });
    console.log(`[${definition.name}] repeat ${repeat + 1}/${args.repeats} starting`);
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      BOB_EVAL_BACKEND: 'local',
      BOB_EVAL_REPORT_FILE: reportPath,
      BOB_CHAT_PROVIDER: spec.provider,
      BOB_CHAT_MODEL: spec.id,
      BOB_EVAL_JUDGE_MODEL: spec.id,
      BOB_EVAL_NOW: args.pinnedNow,
      BOB_EVAL_SPEND_CAP_USD: String(Math.max(0, args.remainingSpendUsd - spentUsd)),
      ...(spec.provider === 'ollama'
        ? { BOB_OLLAMA_BASE_URL: args.ollamaBaseUrl, BOB_EVAL_MAX_CONCURRENCY: '1' }
        : {}),
    };
    const result = await runSuiteProcess(definition.file, childEnv);
    const reports = readReports(reportPath);
    if (existsSync(reportPath)) reportFiles.push(fileName);
    spentUsd += reports.reduce((sum, report) => sum + (report.spendUsd ?? 0), 0);
    if (result.code !== 0 || reports.length === 0) {
      const detail = lastLine(result.stderrTail);
      const errorReason = `suite exited with code ${result.code ?? 'null'}${detail === '' ? '' : `: ${detail}`}`;
      if (result.stderrTail.trim() !== '') console.error(`[${definition.name}] ${result.stderrTail.trim()}`);
      return { entries: [buildErrorSuite(definition.name, errorReason)], errorReason, reportFiles, spentUsd };
    }
    reportsByRepeat.push(reports);
  }
  const built = buildRanSuites(definition.name, reportsByRepeat);
  for (const entry of built) {
    console.log(`[${definition.name}] ${entry.name}: ${entry.cases ?? 0} fixtures x ${entry.repeats} repeat(s), ${entry.scores.length} scorer(s)`);
  }
  return { entries: built, reportFiles, spentUsd };
}

/** Rebuilds finished suites from their raw reports; refuses when a recorded report is missing. */
function loadReusableSuites(
  prepared: PreparedRun,
): { suites: ScorecardSuite[]; spentUsd: number } {
  let suites = prepared.initialSuites;
  let spentUsd = 0;
  for (const definition of prepared.selected) {
    const state = prepared.manifest.suites[definition.name];
    if (state?.status !== 'complete') continue;
    const reportsByRepeat: EvalSuiteReport[][] = [];
    for (let repeat = 0; repeat < prepared.manifest.settings.repeats; repeat += 1) {
      const fileName = `${definition.name}-${repeat}.jsonl`;
      if (!state.reportFiles.includes(fileName) || basename(fileName) !== fileName) {
        throw new Error(`refusing to --resume: suite "${definition.name}" is marked complete but ${fileName} is not recorded in ${prepared.runDir}`);
      }
      const path = join(prepared.runDir, fileName);
      if (!existsSync(path)) {
        throw new Error(`refusing to --resume: raw report ${fileName} for suite "${definition.name}" is missing in ${prepared.runDir}`);
      }
      const reports = readReports(path);
      spentUsd += reports.reduce((sum, report) => sum + (report.spendUsd ?? 0), 0);
      reportsByRepeat.push(reports);
    }
    suites = replaceSuiteEntries(suites, definition.name, buildRanSuites(definition.name, reportsByRepeat));
    console.log(`[${definition.name}] reused finished suite from ${prepared.runDir}`);
  }
  return { suites, spentUsd };
}

function hasPending(suites: readonly ScorecardSuite[]): boolean {
  return suites.some((suite) => suite.status === 'pending');
}

async function runScorecard(spec: ModelSpec, options: CliOptions): Promise<number> {
  refuseProductionKey();
  if (spec.provider === 'gateway' && options.spendCapUsd <= 0) {
    throw new Error('--spend-cap must be a positive USD amount for a Gateway model; the scorecard refuses to run uncapped');
  }
  const ollamaBaseUrl = (process.env.BOB_OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/u, '');
  const modelDetails = spec.provider === 'ollama' ? await ollamaDetails(spec, ollamaBaseUrl) : undefined;
  const maxConcurrency = spec.provider === 'ollama' ? 1 : undefined;
  const hardware = hardwareInfo(options.hardwareNote);
  const commit = gitInfo();
  const prepared = prepareRun(spec, options, modelDetails, commit, maxConcurrency);
  if (!prepared.resumed && existsSync(prepared.runDir)) rmSync(prepared.runDir, { recursive: true, force: true });
  mkdirSync(prepared.outDir, { recursive: true });
  mkdirSync(prepared.runDir, { recursive: true });
  const selectedNames = prepared.selected.map((definition) => definition.name);
  let suites: ScorecardSuite[] = prepared.initialSuites;
  let spentUsd = 0;
  if (prepared.resumed) {
    const reused = loadReusableSuites(prepared);
    suites = reused.suites;
    spentUsd = reused.spentUsd;
  }
  const snapshot = (status: 'partial' | 'complete'): void => {
    writeSnapshot(prepared, {
      spec,
      ...(modelDetails === undefined ? {} : { modelDetails }),
      hardware,
      commit,
      repeats: options.repeats,
      spendCapUsd: options.spendCapUsd,
      spentUsd,
      ...(maxConcurrency === undefined ? {} : { maxConcurrency }),
      date: prepared.date,
      status,
      suites,
      selectedNames,
      resumed: prepared.resumed,
    });
  };
  writeManifest(prepared.runDir, prepared.manifest);
  snapshot(hasPending(suites) ? 'partial' : 'complete');
  let currentSuite = '';
  try {
    for (const definition of prepared.selected) {
      if (prepared.manifest.suites[definition.name]?.status === 'complete') continue;
      currentSuite = definition.name;
      const execution = await executeSuite({
        spec,
        definition,
        repeats: options.repeats,
        spendCapUsd: options.spendCapUsd,
        remainingSpendUsd: options.spendCapUsd - spentUsd,
        runDir: prepared.runDir,
        ollamaBaseUrl,
        pinnedNow: prepared.pinnedNow,
      });
      spentUsd += execution.spentUsd;
      suites = replaceSuiteEntries(suites, definition.name, execution.entries);
      prepared.manifest.suites[definition.name] = {
        status: execution.errorReason === undefined ? 'complete' : 'error',
        reportFiles: execution.reportFiles,
      };
      writeManifest(prepared.runDir, prepared.manifest);
      snapshot(hasPending(suites) ? 'partial' : 'complete');
      if (execution.errorReason !== undefined) console.error(`[${definition.name}] ERROR: ${execution.errorReason}`);
    }
  } catch (error) {
    writeManifest(prepared.runDir, prepared.manifest);
    snapshot('partial');
    console.error(`scorecard run stopped during suite "${currentSuite}"; partial scorecard and raw reports kept in ${prepared.runDir}`);
    throw error;
  }
  snapshot('complete');
  const jsonPath = join(prepared.outDir, `${prepared.baseName}.json`);
  const mdPath = join(prepared.outDir, `${prepared.baseName}.md`);
  console.log(`wrote ${jsonPath}`);
  console.log(`wrote ${mdPath}`);
  const hadError = suites.some((suite) => suite.status === 'error');
  if (hadError) {
    console.error(`raw per-suite reports kept in ${prepared.runDir}; finish this run with --resume ${prepared.runDir} (same model, commit and settings)`);
  } else {
    rmSync(prepared.runDir, { recursive: true, force: true });
  }
  return hadError ? 1 : 0;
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
