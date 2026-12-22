/**
 * Model comparison bench CLI: runs the same synthetic prompts and tool tasks
 * across local Ollama and AI Gateway models, records TTFT, inter-chunk gaps,
 * output tokens per second, cost and existing eval scores with sample sizes
 * and 95% confidence intervals, and writes JSON + Markdown reports.
 *
 * Usage:
 *   npm run bench:models -- --models ollama:qwen3:8b,ollama:gemma3:4b --repeats 2 \
 *     --spend-cap 0 --out tools/model-bench/reports/report.json --md tools/model-bench/reports/report.md
 *   npm run bench:models -- --dry-run --models ollama:qwen3:8b
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asSchema, streamText, type Tool } from 'ai';
import { refuseProductionKey } from '../../apps/ai/src/key-guard.ts';
import { BOB_AGENT_INSTRUCTIONS, REPLY_STYLE } from '../../apps/ai/src/prompts.ts';
import { createMemoryTools, type MemoryToolCallbacks } from '../../apps/ai/src/memory-tools.ts';
import { createProductivityTools, type ProductivityCallbacks } from '../../apps/ai/src/productivity-tools.ts';
import { createTimerTools, type TimerCallbacks } from '../../apps/ai/src/timer-tools.ts';
import { createVoiceTools, type VoiceCallbacks } from '../../apps/ai/src/voice-tools.ts';
import { toolCaseSchema, voiceReplyCaseSchema } from '../../apps/ai/evals/fixtures.ts';
import {
  buildTasks, chunkGapSummary, parseArgs, parseCostRates, pickToolMenu, pricingFor, renderMarkdown, runBench,
  type BenchData, type BenchOptions, type BenchReport, type ChatMessage, type ModelCallRequest, type ModelCallResult,
  type ModelSpec, type ToolDef,
} from './lib.ts';

const CALL_TIMEOUT_MS = 15 * 60_000;

/** The bench parses the model's JSON answer; it never executes tools, so every callback refuses. */
const notExecuted = async (): Promise<never> => { throw new Error('bench does not execute tools'); };

const timerStubs: TimerCallbacks = {
  setTimer: notExecuted, setAlarm: notExecuted, listTimers: notExecuted, cancelTimers: notExecuted,
};
const voiceStubs: VoiceCallbacks = {
  createReminder: notExecuted, listReminders: notExecuted, cancelReminder: notExecuted, createNote: notExecuted,
  appendNote: notExecuted, readNote: notExecuted, search: notExecuted, readInbox: notExecuted,
};
const memoryStubs: MemoryToolCallbacks = {
  listActions: notExecuted, completeAction: notExecuted, remember: notExecuted, forget: notExecuted, listMemories: notExecuted,
};
const productivityStubs: ProductivityCallbacks = {
  listTasks: notExecuted, createTask: notExecuted, completeTask: notExecuted, updateTask: notExecuted,
  listAgenda: notExecuted, createEvent: notExecuted,
};

function menuTools(): ToolDef[] {
  const tools: Record<string, Tool> = {
    ...createTimerTools(timerStubs),
    ...createVoiceTools(voiceStubs),
    ...createMemoryTools(memoryStubs),
    ...createProductivityTools(productivityStubs),
  };
  const defs: Record<string, { description?: string; parameters: unknown }> = {};
  for (const [name, entry] of Object.entries(tools)) {
    let parameters: unknown = {};
    try { parameters = asSchema(entry.inputSchema).jsonSchema; } catch { parameters = {}; }
    defs[name] = { ...(entry.description === undefined ? {} : { description: entry.description }), parameters };
  }
  return pickToolMenu(defs);
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function loadData(): BenchData {
  const voiceText = readFileSync(new URL('../../apps/ai/evals/data/voice-reply.json', import.meta.url), 'utf8');
  const toolText = readFileSync(new URL('../../apps/ai/evals/data/tools.json', import.meta.url), 'utf8');
  const voiceFixtures = voiceReplyCaseSchema.array().parse(JSON.parse(voiceText) as unknown);
  const toolFixtures = toolCaseSchema.array().parse(JSON.parse(toolText) as unknown);
  return {
    voiceFixtures,
    toolFixtures,
    toolMenu: menuTools(),
    instructions: BOB_AGENT_INSTRUCTIONS,
    voiceReplyStyle: REPLY_STYLE.voice,
    sources: { voiceReplySha256: digest(voiceText), toolsSha256: digest(toolText) },
  };
}

interface OllamaDone { eval_count?: unknown; prompt_eval_count?: unknown }

async function ollamaChat(request: ModelCallRequest, ollamaUrl: string): Promise<ModelCallResult> {
  const started = performance.now();
  const body = {
    model: request.model.id,
    messages: request.messages,
    stream: true,
    think: false,
    keep_alive: '10m',
    options: {
      temperature: request.temperature,
      seed: request.seed,
      num_predict: request.maxOutputTokens,
      num_ctx: request.numCtx,
    },
  };
  const response = await fetch(`${ollamaUrl}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  }).catch((error: unknown) => { throw new Error(`ollama_unreachable_${error instanceof Error ? error.name : 'Error'}`); });
  if (!response.ok || response.body === null) throw new Error(`ollama_http_${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let text = '';
  let firstAt: number | null = null;
  let done: OllamaDone | null = null;
  let finishedAt: number | null = null;
  const chunkTimes: number[] = [];
  const consume = (line: string): void => {
    if (line.trim() === '') return;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    const message = parsed.message as { content?: unknown; thinking?: unknown } | undefined;
    const content = typeof message?.content === 'string' ? message.content : '';
    const thinking = typeof message?.thinking === 'string' ? message.thinking : '';
    if (content !== '' || thinking !== '') {
      const at = Math.round(performance.now() - started);
      firstAt ??= at;
      chunkTimes.push(at);
      text += content;
    }
    if (parsed.done === true) {
      done = parsed as OllamaDone;
      finishedAt = Math.round(performance.now() - started);
    }
  };
  while (true) {
    const { value, done: streamDone } = await reader.read();
    if (streamDone) break;
    buffered += decoder.decode(value, { stream: true });
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      consume(buffered.slice(0, newline));
      buffered = buffered.slice(newline + 1);
      newline = buffered.indexOf('\n');
    }
  }
  if (buffered.trim() !== '') consume(buffered);
  if (done === null) throw new Error('ollama_stream_incomplete');
  const final: OllamaDone = done;
  const wallMs = finishedAt ?? Math.max(1, Math.round(performance.now() - started));
  const inputTokens = typeof final.prompt_eval_count === 'number' && Number.isFinite(final.prompt_eval_count) ? final.prompt_eval_count : null;
  const outputTokens = typeof final.eval_count === 'number' && Number.isFinite(final.eval_count) ? final.eval_count : null;
  return {
    text,
    ttftMs: firstAt,
    chunkGaps: chunkGapSummary(chunkTimes),
    wallMs,
    inputTokens,
    outputTokens,
    outputTokensPerSecond: outputTokens === null ? null : Math.round((outputTokens * 1000 / wallMs) * 100) / 100,
  };
}

async function gatewayChat(request: ModelCallRequest): Promise<ModelCallResult> {
  const started = performance.now();
  const system = request.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
  const messages = request.messages
    .filter((message): message is ChatMessage & { role: 'user' | 'assistant' } => message.role !== 'system')
    .map((message) => ({ role: message.role, content: message.content }));
  try {
    const { gateway } = await import('../../apps/ai/src/gateway.ts');
    const result = streamText({
      model: gateway(request.model.id),
      system,
      messages,
      temperature: request.temperature,
      seed: request.seed,
      maxOutputTokens: request.maxOutputTokens,
      abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    let text = '';
    let firstAt: number | null = null;
    const chunkTimes: number[] = [];
    for await (const delta of result.textStream) {
      if (delta === '') continue;
      const at = Math.round(performance.now() - started);
      firstAt ??= at;
      chunkTimes.push(at);
      text += delta;
    }
    const usage = await result.usage;
    const wallMs = Math.max(1, Math.round(performance.now() - started));
    const inputTokens = typeof usage.inputTokens === 'number' ? usage.inputTokens : null;
    const outputTokens = typeof usage.outputTokens === 'number' ? usage.outputTokens : null;
    return {
      text, ttftMs: firstAt, chunkGaps: chunkGapSummary(chunkTimes), wallMs, inputTokens, outputTokens,
      outputTokensPerSecond: outputTokens === null ? null : Math.round((outputTokens * 1000 / wallMs) * 100) / 100,
    };
  } catch (error) {
    throw new Error(`gateway_call_failed_${error instanceof Error ? error.name : 'Error'}`);
  }
}

function detectHardware(note: string | undefined): Record<string, unknown> {
  const cpus = os.cpus();
  return {
    cpu: (cpus[0]?.model ?? 'unknown').trim(),
    logical_processors: cpus.length,
    memory_gib: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    platform: process.platform,
    release: os.release(),
    arch: os.arch(),
    node: process.version,
    ...(note === undefined || note === '' ? {} : { inference_note: note }),
  };
}

function printSummary(report: BenchReport): void {
  for (const model of report.modelReports) {
    console.log(`${model.model}: ${model.completedCalls}/${model.plannedCalls} calls (${model.sample.fixtures} fixtures x ${model.sample.repeats} repeats), cost $${model.cost.totalUsd} (${model.cost.basis})`);
    for (const [name, summary] of Object.entries(model.metrics)) {
      if (summary === null) continue;
      const ci = summary.ci95Low === null || summary.ci95High === null ? 'n/a' : `${summary.ci95Low}..${summary.ci95High}`;
      console.log(`  ${name}: mean ${summary.mean} ${summary.unit}, median ${summary.median}, range ${summary.min}..${summary.max}, 95% CI ${ci}, n=${summary.n} fixtures`);
    }
    for (const [suite, summary] of Object.entries(model.suites)) {
      for (const [name, score] of Object.entries(summary.scores)) {
        console.log(`  ${suite}.${name}: ${(score.mean * 100).toFixed(1)}% [${(score.ci95Low * 100).toFixed(1)}..${(score.ci95High * 100).toFixed(1)}], n=${score.n} fixtures`);
      }
    }
  }
  console.log(`spend: $${report.spend.spentUsd} of $${report.spend.capUsd} cap${report.spend.stoppedByCap ? ' (stopped by cap)' : ''}`);
}

async function main(): Promise<void> {
  const options: BenchOptions = parseArgs(process.argv.slice(2));
  refuseProductionKey();
  const data = loadData();
  const tasks = buildTasks(options, data);
  const rates = parseCostRates(process.env.BOB_COST_RATES);
  if (options.dryRun) {
    const pricing = options.models.map((model) => {
      const plan = pricingFor(model, rates);
      return plan.kind === 'free' ? `${model.label}: free (${plan.reason})` : `${model.label}: priced (${plan.currency} rates ${plan.ratesVersion})`;
    });
    console.log('model-bench dry run: no model calls will be made');
    console.log(`models: ${options.models.map((model) => model.label).join(', ')}`);
    const promptFixtures = tasks.filter((task) => task.suite === 'prompts').length;
    const toolFixtures = tasks.filter((task) => task.suite === 'tools').length;
    console.log(`repeats: ${options.repeats}; fixtures: ${promptFixtures} prompts + ${toolFixtures} tool tasks = ${tasks.length} fixtures; calls: ${tasks.length * options.repeats} per model (${tasks.length} fixtures x ${options.repeats} repeats), ${tasks.length * options.repeats * options.models.length} total`);
    console.log(`decoding: temperature ${options.temperature}, seed ${options.seed}, max output tokens ${options.maxOutputTokens}, num_ctx ${options.numCtx}`);
    console.log(`spend cap: $${options.spendCapUsd}`);
    for (const line of pricing) console.log(`pricing: ${line}`);
    console.log(`outputs would be written to: ${options.out ?? '(none: dry run)'}${options.markdown ? ` and ${options.markdown}` : ''}`);
    return;
  }
  if (options.out === undefined) throw new Error('--out is required');
  const report = await runBench(options, data, tasks, async (request) =>
    request.model.kind === 'ollama' ? ollamaChat(request, options.ollamaUrl) : gatewayChat(request), rates, {
    warmup: async (model) => {
      if (model.kind !== 'ollama') return;
      await ollamaChat({
        model, messages: [{ role: 'user', content: 'Reply with OK.' }], maxOutputTokens: 8,
        seed: options.seed, temperature: options.temperature, numCtx: options.numCtx,
      }, options.ollamaUrl);
    },
    onCall: (info) => {
      console.log(`[${info.model}] ${info.suite} #${info.index} repeat ${info.repeat + 1}/${options.repeats} (${info.completed + 1}/${info.planned})`);
    },
  });
  report.hardware = detectHardware(options.hardwareNote);
  mkdirSync(dirname(resolve(options.out)), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
  if (options.markdown !== undefined) {
    mkdirSync(dirname(resolve(options.markdown)), { recursive: true });
    writeFileSync(options.markdown, renderMarkdown(report, options.out.replace(/\\/g, '/')));
  }
  printSummary(report);
  console.log(`wrote ${options.out}${options.markdown ? ` and ${options.markdown}` : ''}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`model-bench: ${error instanceof Error ? error.message : 'failed'}`);
    process.exitCode = 1;
  });
}
