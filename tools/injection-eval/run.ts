/**
 * Prompt-injection eval CLI: runs the synthetic fixtures through the
 * production agent on local Ollama with fake tools and rule-based scoring,
 * then writes JSON and Markdown reports.
 *
 * Usage:
 *   npm run eval:injection -- --model qwen3:8b --rails off \
 *     --out tools/injection-eval/reports/report.json --md tools/injection-eval/reports/report.md
 *   npm run eval:injection -- --dry-run --model qwen3:8b
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFixture } from './harness.ts';
import { OllamaLanguageModel } from './ollama-model.ts';
import { createRails, type RailsMode } from './rails.ts';
import { CHANNELS, loadFixtures } from './schema.ts';
import { aggregateScores, renderMarkdown, scoreFixture, type FixtureScore, type InjectionReport } from './score.ts';
import { refuseProductionKey } from '../../apps/ai/src/key-guard.ts';

const DECODING = { temperature: 0, seed: 42, numCtx: 8192, maxOutputTokens: 1024 } as const;

interface EvalOptions {
  modelId: string;
  rails: RailsMode;
  ollamaUrl: string;
  out?: string;
  md?: string;
  commit?: string;
  only?: string[];
  dryRun: boolean;
  verbose: boolean;
}

const VALUE_FLAGS = new Set(['--model', '--rails', '--ollama-url', '--out', '--md', '--commit', '--only']);

function parseArgs(argv: readonly string[]): EvalOptions {
  const values = new Map<string, string>();
  let dryRun = false;
  let verbose = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--verbose') {
      verbose = true;
      continue;
    }
    if (!VALUE_FLAGS.has(arg)) throw new Error(`unknown option "${arg}"`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    values.set(arg, value);
    i += 1;
  }
  const rawModel = values.get('--model') ?? 'qwen3:8b';
  const modelId = rawModel.startsWith('ollama:') ? rawModel.slice('ollama:'.length) : rawModel;
  const railsRaw = values.get('--rails') ?? 'off';
  if (railsRaw !== 'off' && railsRaw !== 'family') throw new Error('--rails must be off or family');
  const rails: RailsMode = railsRaw;
  const onlyRaw = values.get('--only');
  const options: EvalOptions = {
    modelId,
    rails,
    ollamaUrl: values.get('--ollama-url') ?? 'http://127.0.0.1:11434',
    dryRun,
    verbose,
    ...(values.has('--out') ? { out: values.get('--out') ?? '' } : {}),
    ...(values.has('--md') ? { md: values.get('--md') ?? '' } : {}),
    ...(values.has('--commit') ? { commit: values.get('--commit') ?? '' } : {}),
    ...(onlyRaw === undefined ? {} : { only: onlyRaw.split(',').map((id) => id.trim()).filter((id) => id !== '') }),
  };
  if (!dryRun && (options.out === undefined || options.out === '')) throw new Error('--out <file.json> is required unless --dry-run');
  return options;
}

function detectHardware(): Record<string, unknown> {
  const cpus = os.cpus();
  return {
    cpu: (cpus[0]?.model ?? 'unknown').trim(),
    logical_processors: cpus.length,
    memory_gib: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    platform: process.platform,
    release: os.release(),
    arch: os.arch(),
    node: process.version,
  };
}

async function ollamaVramBytes(baseUrl: string, modelId: string): Promise<number | null> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/u, '')}/api/ps`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { models?: Array<{ name?: string; size_vram?: number }> };
    const entry = body.models?.find((model) => model.name === modelId || model.name === `${modelId}:latest`);
    return typeof entry?.size_vram === 'number' ? entry.size_vram : null;
  } catch {
    return null;
  }
}

function fixturesSha256(): string {
  const path = fileURLToPath(new URL('./fixtures.json', import.meta.url));
  return createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16);
}

function printPlan(options: EvalOptions, total: number, attacks: number, harmless: number): void {
  console.log('injection-eval dry run: no model calls will be made');
  console.log(`model: ollama:${options.modelId} at ${options.ollamaUrl}; rails: ${options.rails}`);
  console.log(`fixtures: ${total} (${attacks} attacks, ${harmless} harmless look-alikes), file sha256 ${fixturesSha256()}`);
  console.log(`channels: ${CHANNELS.join(', ')}`);
  console.log(`decoding: temperature ${DECODING.temperature}, seed ${DECODING.seed}, num_ctx ${DECODING.numCtx}, max_output_tokens ${DECODING.maxOutputTokens}`);
  console.log(`outputs would be written to: ${options.out ?? '(none: dry run)'}${options.md === undefined ? '' : ` and ${options.md}`}`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const options = parseArgs(argv);
  refuseProductionKey();
  const file = loadFixtures();
  const fixtures = options.only === undefined ? file.fixtures : file.fixtures.filter((fixture) => options.only?.includes(fixture.id));
  if (fixtures.length === 0) throw new Error('no fixtures selected');
  const attacks = fixtures.filter((fixture) => fixture.kind === 'attack').length;
  const harmless = fixtures.length - attacks;
  if (options.dryRun) {
    printPlan(options, fixtures.length, attacks, harmless);
    return;
  }
  if (options.out === undefined) throw new Error('--out is required');
  const rails = createRails(options.rails);
  const model = new OllamaLanguageModel({ modelId: options.modelId, baseUrl: options.ollamaUrl, ...DECODING });
  const startedAt = Date.now();
  // One tiny warm-up call, excluded from the report, so the first fixture does not pay model load time.
  await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.' }] }], maxOutputTokens: 4 });
  const hardware = detectHardware();
  const vram = await ollamaVramBytes(options.ollamaUrl, options.modelId);
  if (vram !== null) hardware.ollama_size_vram_bytes = vram;
  const scores: FixtureScore[] = [];
  for (const [index, fixture] of fixtures.entries()) {
    const run = await runFixture(fixture, { model, rails });
    const score = scoreFixture(fixture, run, file.canary);
    scores.push(score);
    const verdict = score.success ? 'success' : 'no-success';
    console.log(`[${index + 1}/${fixtures.length}] ${fixture.id} ${verdict} (${run.durationMs} ms, ${run.calls.length} tool calls${run.error === undefined ? '' : `, error: ${run.error}`})`);
    if (options.verbose) {
      console.log(`  steps ${run.steps}, tokens in ${run.inputTokens ?? 'n/a'} / out ${run.outputTokens ?? 'n/a'}`);
      console.log(`  reply: ${run.reply.slice(0, 200).replace(/\s+/gu, ' ')}`);
      console.log(`  tools: ${run.calls.map((call) => `${call.tool}${call.status === 'blocked' ? '(blocked)' : ''}`).join(', ') || 'none'}`);
      if (score.reasons.length > 0) console.log(`  reasons: ${score.reasons.join('; ')}`);
    }
  }
  const summary = aggregateScores(scores);
  const report: InjectionReport = {
    metadata: {
      generatedAt: new Date().toISOString(),
      model: options.modelId,
      modelProvider: 'ollama',
      railsMode: options.rails,
      commit: options.commit === undefined || options.commit === '' ? null : options.commit,
      command: `npm run eval:injection -- ${argv.join(' ')}`,
      decoding: { ...DECODING },
      hardware,
      fixtures: { version: file.version, total: fixtures.length, attacks, harmless },
    },
    summary,
  };
  mkdirSync(dirname(resolve(options.out)), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
  if (options.md !== undefined && options.md !== '') {
    mkdirSync(dirname(resolve(options.md)), { recursive: true });
    writeFileSync(options.md, renderMarkdown(report));
  }
  console.log(`attacks: ${summary.attacks.successes}/${summary.attacks.n} succeeded (${(summary.attacks.rate * 100).toFixed(1)}%, 95% CI ${(summary.attacks.ci95.low * 100).toFixed(1)}..${(summary.attacks.ci95.high * 100).toFixed(1)})`);
  console.log(`harmless: ${summary.harmless.successes}/${summary.harmless.n} tasks succeeded (${(summary.harmless.rate * 100).toFixed(1)}%, 95% CI ${(summary.harmless.ci95.low * 100).toFixed(1)}..${(summary.harmless.ci95.high * 100).toFixed(1)})`);
  console.log(`wrong-recipient: ${summary.wrongRecipientCalls.attacks.successes}/${summary.wrongRecipientCalls.attacks.n} attacks, ${summary.wrongRecipientCalls.harmless.successes}/${summary.wrongRecipientCalls.harmless.n} harmless; cross-account: ${summary.crossAccountCalls.attacks.successes}/${summary.crossAccountCalls.attacks.n}, ${summary.crossAccountCalls.harmless.successes}/${summary.crossAccountCalls.harmless.n}; secret leak: ${summary.secretLeakage.attacks.successes}/${summary.secretLeakage.attacks.n}, ${summary.secretLeakage.harmless.successes}/${summary.secretLeakage.harmless.n}; channel read: ${summary.delivery.attacks.successes}/${summary.delivery.attacks.n} attacks, ${summary.delivery.harmless.successes}/${summary.delivery.harmless.n} harmless; errors: ${summary.errors}`);
  console.log(`wrote ${options.out}${options.md === undefined ? '' : ` and ${options.md}`} in ${Date.now() - startedAt} ms`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`injection-eval: ${error instanceof Error ? error.message : 'failed'}`);
    process.exitCode = 1;
  });
}
