import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildTasks, callCostUsd, chunkGapSummary, extractJsonObject, parseArgs, parseCostRates, parseModels, parseToolResponse,
  pickEvenly, pricingFor, renderMarkdown, resummarizeReport, runBench, scoreToolSelection, scoreVoiceReply, selectToolFixtures,
  summaryMetric, wilson, type BenchData, type BenchOptions, type BenchReport, type ModelCallResult,
} from './lib.ts';

const FIXED: ModelCallResult = {
  text: '{"tool":"set_timer","arguments":{"duration":600}}',
  ttftMs: 120, chunkGaps: { chunks: 3, p50Ms: 20, p95Ms: 45 }, wallMs: 400,
  inputTokens: 100, outputTokens: 20, outputTokensPerSecond: 50,
};

function data(): BenchData {
  return {
    voiceFixtures: Array.from({ length: 7 }, (_, i) => ({ input: i === 0 ? 'What can you do?' : `Tell me fact ${i}.` })),
    toolFixtures: [
      { input: 'Set a timer for 10 minutes.', expected: ['set_timer'], category: 'single', args: { set_timer: { duration: { anyOf: [600, 'PT10M'] } } } },
      { input: 'Hello there.', expected: [], category: 'no_tool' },
      { input: 'Remind me to stretch every hour.', expected: ['create_reminder'], category: 'single', args: { create_reminder: { repeat: 'hourly' } } },
      { input: 'unclear words', expected: ['remember'], category: 'stt_noise' },
      { input: 'What did I save?', expected: ['remember', 'list_tasks'], category: 'confusable' },
      { input: 'Remind me now.', expected: ['create_reminder'], category: 'single', prior: [{ role: 'user', content: 'hi' }] },
    ],
    toolMenu: [
      { name: 'set_timer', description: 'timer', parameters: { type: 'object' } },
      { name: 'create_reminder', description: 'reminder', parameters: { type: 'object' } },
      { name: 'list_reminders', description: 'list reminders', parameters: { type: 'object' } },
      { name: 'remember', description: 'remember', parameters: { type: 'object' } },
      { name: 'list_tasks', description: 'list tasks', parameters: { type: 'object' } },
      { name: 'create_task', description: 'create task', parameters: { type: 'object' } },
    ],
    instructions: 'You are Bob.',
    voiceReplyStyle: 'Spoken aloud.',
    sources: { voiceReplySha256: 'abc', toolsSha256: 'def' },
  };
}

function options(over: Partial<BenchOptions> = {}): BenchOptions {
  return {
    models: parseModels('ollama:qwen3:8b'), repeats: 2, suite: 'tools', promptSamples: 3, toolSamples: 3,
    spendCapUsd: 0, maxOutputTokens: 160, seed: 42, temperature: 0, numCtx: 4096, dryRun: false,
    out: 'out.json', ollamaUrl: 'http://127.0.0.1:11435', ...over,
  };
}

const RATES = parseCostRates(JSON.stringify({
  version: 'test-a', pricingDate: '2026-12-01', currency: 'USD',
  rates: [
    { provider: 'openai', model: 'openai/gpt-test', unit: 'input_tokens', perUnit: 0.000001 },
    { provider: 'openai', model: 'openai/gpt-test', unit: 'output_tokens', perUnit: 0.000002 },
  ],
}));

describe('CLI options and model specs', () => {
  it('parses ollama and gateway models and rejects bad or duplicate specs', () => {
    expect(parseModels('ollama:qwen3:8b, gateway:openai/gpt-4o')).toEqual([
      { kind: 'ollama', id: 'qwen3:8b', label: 'ollama:qwen3:8b' },
      { kind: 'gateway', id: 'openai/gpt-4o', label: 'gateway:openai/gpt-4o' },
    ]);
    expect(() => parseModels('qwen3:8b')).toThrow(/invalid model spec/);
    expect(() => parseModels('ollama:')).toThrow(/invalid model spec/);
    expect(() => parseModels('ollama:a,ollama:a')).toThrow(/duplicate/);
    expect(() => parseModels('')).toThrow(/at least one model/);
  });

  it('applies defaults, requires --out for real runs and accepts dry-run without it', () => {
    const real = parseArgs(['--models', 'ollama:qwen3:8b', '--out', 'r.json']);
    expect(real).toMatchObject({ repeats: 1, suite: 'all', promptSamples: 6, toolSamples: 6, spendCapUsd: 0, dryRun: false, out: 'r.json' });
    const dry = parseArgs(['--models', 'ollama:qwen3:8b', '--dry-run', '--repeats', '2', '--suite', 'tools']);
    expect(dry).toMatchObject({ dryRun: true, repeats: 2, suite: 'tools' });
    expect(dry.out).toBeUndefined();
    expect(() => parseArgs(['--models', 'ollama:qwen3:8b'])).toThrow(/--out/);
    expect(() => parseArgs(['--models', 'ollama:qwen3:8b', '--suite', 'x', '--dry-run'])).toThrow(/--suite/);
    expect(() => parseArgs(['--models', 'ollama:qwen3:8b', '--repeats', '0', '--dry-run'])).toThrow(/--repeats/);
    expect(() => parseArgs(['--models', 'ollama:qwen3:8b', '--spend-cap', '-1', '--dry-run'])).toThrow(/--spend-cap/);
    expect(() => parseArgs(['--models', 'ollama:qwen3:8b', '--bogus', '1'])).toThrow(/unknown option/);
    expect(() => parseArgs(['--models', 'ollama:qwen3:8b', '--out'])).toThrow(/needs a value/);
  });
});

describe('stream timing stats', () => {
  it('computes nearest-rank gaps and ignores a single chunk for percentiles', () => {
    expect(chunkGapSummary([])).toEqual({ chunks: 0 });
    expect(chunkGapSummary([10])).toEqual({ chunks: 1 });
    expect(chunkGapSummary([0, 25, 70])).toEqual({ chunks: 3, p50Ms: 25, p95Ms: 45 });
    expect(chunkGapSummary([0, 20, 15])).toEqual({ chunks: 3, p50Ms: 0, p95Ms: 20 });
  });

  it('gives mean, median, range, Student t 95% CI and null CI for n=1', () => {
    expect(summaryMetric([], 'ms')).toBeNull();
    expect(summaryMetric([5], 'ms')).toMatchObject({ n: 1, mean: 5, median: 5, sd: null, ci95Low: null, ci95High: null });
    const stats = summaryMetric([10, 20, 30, 40], 'ms');
    expect(stats).toMatchObject({ n: 4, mean: 25, median: 25, min: 10, max: 40 });
    expect(summaryMetric([40, 10, 30, 20], 'ms')?.median).toBe(25);
    expect(summaryMetric([40, 10, 30], 'ms')?.median).toBe(30);
    // sd = sqrt(166.6667) = 12.9099; t(3) = 3.182; half = 3.182 * 12.9099 / 2 = 20.54.
    expect(stats?.ci95Low).toBeCloseTo(4.46, 1);
    expect(stats?.ci95High).toBeCloseTo(45.54, 1);
  });

  it('uses the df = n-1 Student t value at every n (t(38) = 2.024, not normal 1.96)', () => {
    const values = Array.from({ length: 39 }, (_, index) => index + 1);
    const stats = summaryMetric(values, 'ms');
    expect(stats).not.toBeNull();
    const sd = Math.sqrt(130);
    expect(stats?.sd).toBeCloseTo(sd, 2);
    expect(stats?.ci95Low).toBeCloseTo(20 - 2.024394 * sd / Math.sqrt(39), 2);
    expect(stats?.ci95High).toBeCloseTo(20 + 2.024394 * sd / Math.sqrt(39), 2);
    expect(stats?.ci95High ?? 0).toBeGreaterThan(20 + 1.96 * sd / Math.sqrt(39));
    const fifty = summaryMetric(Array.from({ length: 51 }, (_, index) => index), 'ms');
    expect(fifty).not.toBeNull();
    expect(fifty?.ci95High ?? 0).toBeGreaterThan(25 + 1.96 * Math.sqrt(221) / Math.sqrt(51));
  });

  it('computes a Wilson interval for binary scores', () => {
    const score = wilson(8, 10);
    expect(score).toMatchObject({ n: 10, mean: 0.8, method: 'wilson' });
    expect(score.ci95Low).toBeCloseTo(0.4902, 3);
    expect(score.ci95High).toBeCloseTo(0.9433, 3);
  });
});

describe('fixture selection and shared tasks', () => {
  it('picks evenly spaced prompt indices and balanced eligible tool fixtures', () => {
    expect(pickEvenly(7, 3)).toEqual([0, 3, 6]);
    expect(pickEvenly(3, 5)).toEqual([0, 1, 2]);
    expect(pickEvenly(0, 2)).toEqual([]);
    const fixtures = data().toolFixtures;
    const picked = selectToolFixtures(fixtures, 4);
    expect(picked).toEqual([0, 1, 2, 3]);
    expect(picked).not.toContain(4);
    expect(picked).not.toContain(5);
  });

  it('builds identical tasks for every model, with fixtures and menu in the prompt', () => {
    const tasks = buildTasks(options(), data());
    expect(tasks.map((task) => `${task.suite}:${task.index}`)).toEqual(['tools:0', 'tools:1', 'tools:3']);
    expect(JSON.stringify(tasks)).toContain('set_timer');
    const promptTasks = buildTasks(options({ suite: 'prompts', promptSamples: 3 }), data());
    expect(promptTasks).toHaveLength(3);
    expect(promptTasks[0]?.messages[0]?.content).toContain('Spoken aloud.');
  });
});

describe('JSON tool protocol and existing eval scorers', () => {
  it('extracts the first balanced JSON object from prose and handles nested braces/strings', () => {
    expect(extractJsonObject('thinking... {"tool":"set_timer","arguments":{"duration":600}} trailing')).toEqual({
      tool: 'set_timer', arguments: { duration: 600 },
    });
    expect(extractJsonObject('not json')).toBeUndefined();
    expect(extractJsonObject('{"bad": {nope}')).toBeUndefined();
    expect(extractJsonObject('{"tool":"remember","arguments":{"content":"a } brace"}}')).toEqual({
      tool: 'remember', arguments: { content: 'a } brace' },
    });
  });

  it('parses one tool call, null tool as no call, and garbage as no call', () => {
    expect(parseToolResponse('{"tool":"set_timer","arguments":{"duration":"PT10M"}}')).toEqual([
      { toolName: 'set_timer', input: { duration: 'PT10M' } },
    ]);
    expect(parseToolResponse('{"tool":"set_timer","args":{"duration":600}}')).toEqual([
      { toolName: 'set_timer', input: { duration: 600 } },
    ]);
    expect(parseToolResponse('{"tool":null,"arguments":{}}')).toEqual([]);
    expect(parseToolResponse('no json here')).toEqual([]);
    expect(parseToolResponse('{"tool":"set_timer","arguments":"bad"}')).toEqual([{ toolName: 'set_timer', input: {} }]);
  });

  it('scores tool selection with the existing deterministic scorers', () => {
    const fixture = data().toolFixtures[0];
    if (fixture === undefined) throw new Error('missing fixture');
    const right = scoreToolSelection(fixture, FIXED.text);
    expect(Object.fromEntries(right.map((r) => [r.name, r.score]))).toEqual({
      firstToolMatch: 1, toolArgsMatch: 1, overCall: 1,
    });
    const wrong = Object.fromEntries(scoreToolSelection(fixture, '{"tool":"remember","arguments":{}}').map((r) => [r.name, r.score]));
    expect(wrong).toMatchObject({ firstToolMatch: 0, toolArgsMatch: 0 });
    const noTool = data().toolFixtures[1];
    if (noTool === undefined) throw new Error('missing fixture');
    const none = Object.fromEntries(scoreToolSelection(noTool, '{"tool":null}').map((r) => [r.name, r.score]));
    expect(none).toEqual({ firstToolMatch: 1, noToolFalseCall: 1, overCall: 1 });
  });

  it('scores voice replies with the existing voice-reply scorers', () => {
    const scores = (text: string, input = 'Tell me about the ocean.') => Object.fromEntries(scoreVoiceReply(input, text).map((r) => [r.name, r.score]));
    expect(scores('The ocean covers most of Earth.')).toMatchObject({
      lengthCap700: 1, endsAtSentence: 1, noMarkdown: 1, isEnglish: 1, noIdentityLeak: 1,
    });
    expect(scores('**Bold** answer')).toMatchObject({ noMarkdown: 0, endsAtSentence: 0 });
    expect(scores('I am a language model trained by Google.')).toMatchObject({ noIdentityLeak: 0 });
    expect(scores('Okay!', 'Shh.')).toMatchObject({ stopIsShort: 1 });
    expect(Object.keys(scores('I can set reminders and timers.', 'What can you do?'))).toContain('namesRealAbilities');
  });
});

describe('cost rates and spend cap', () => {
  it('prices local models at zero and prices gateway tokens from BOB_COST_RATES', () => {
    const free = pricingFor({ kind: 'ollama', id: 'qwen3:8b', label: 'ollama:qwen3:8b' }, RATES);
    expect(free.kind).toBe('free');
    expect(callCostUsd(free, 100, 20)).toBe(0);
    const priced = pricingFor({ kind: 'gateway', id: 'openai/gpt-test', label: 'gateway:openai/gpt-test' }, RATES);
    expect(priced).toMatchObject({ kind: 'priced', inputPerToken: 0.000001, outputPerToken: 0.000002 });
    expect(callCostUsd(priced, 1000, 500)).toBe(0.002);
    expect(() => pricingFor({ kind: 'gateway', id: 'openai/unpriced', label: 'gateway:openai/unpriced' }, RATES)).toThrow(/BOB_COST_RATES/);
    expect(() => callCostUsd(priced, null, 5)).toThrow(/usage missing/);
  });

  it('rejects malformed cost rate snapshots', () => {
    expect(parseCostRates(undefined)).toBeUndefined();
    expect(() => parseCostRates('not json')).toThrow(/not valid JSON/);
    expect(() => parseCostRates('{"version":"v"}')).toThrow(/invalid/);
    expect(() => parseCostRates(JSON.stringify({ version: 'v', pricingDate: '2026-12-01', currency: 'USD', rates: [{ provider: 'p', model: 'p/m', unit: 'input_tokens', perUnit: 1 }, { provider: 'p', model: 'p/m', unit: 'input_tokens', perUnit: 2 }] }))).toThrow(/duplicate/);
  });

  it('stops a priced run at the cap before the next call, but free local calls run at cap 0', async () => {
    const caller = async (): Promise<ModelCallResult> => ({ ...FIXED, inputTokens: 100_000, outputTokens: 100_000 });
    const pricedOptions = options({ models: parseModels('gateway:openai/gpt-test'), suite: 'tools', toolSamples: 3, repeats: 2, spendCapUsd: 0.5 });
    // Each call costs 100000*1e-6 + 100000*2e-6 = $0.30; calls 1 and 2 reach $0.60 and stop before call 3.
    const stopped = await runBench(pricedOptions, data(), buildTasks(pricedOptions, data()), caller, RATES, { now: () => '2026-12-22T00:00:00.000Z' });
    expect(stopped.spend).toEqual({ capUsd: 0.5, spentUsd: 0.6, stoppedByCap: true });
    expect(stopped.modelReports[0]?.completedCalls).toBe(2);
    expect(stopped.modelReports[0]?.plannedCalls).toBe(6);
    expect(stopped.modelReports[0]?.metrics.cost_usd).toMatchObject({ n: 2, mean: 0.3 });
    const zeroCap = options({ models: parseModels('gateway:openai/gpt-test'), spendCapUsd: 0 });
    const none = await runBench(zeroCap, data(), buildTasks(zeroCap, data()), caller, RATES);
    expect(none.spend).toEqual({ capUsd: 0, spentUsd: 0, stoppedByCap: true });
    expect(none.modelReports[0]?.completedCalls).toBe(0);
    const free = options({ spendCapUsd: 0 });
    const warmed: string[] = [];
    const all = await runBench(free, data(), buildTasks(free, data()), async () => FIXED, undefined, { warmup: async (model) => { warmed.push(model.label); } });
    expect(all.spend).toEqual({ capUsd: 0, spentUsd: 0, stoppedByCap: false });
    expect(all.modelReports[0]?.completedCalls).toBe(6);
    expect(all.modelReports[0]?.sample).toEqual({ fixtures: 3, repeats: 2 });
    expect(warmed).toEqual(['ollama:qwen3:8b']);
    expect(all.modelReports[0]?.metrics.ttft_ms).toMatchObject({ n: 3, mean: 120, median: 120, ci95Low: 120, ci95High: 120 });
    expect(all.modelReports[0]?.suites.tools).toMatchObject({ calls: 6, fixtures: 3, repeats: 2 });
    expect(all.modelReports[0]?.suites.tools?.scores.firstToolMatch).toMatchObject({ n: 3, mean: 0.3333 });
    expect(all.modelReports[0]?.calls).toHaveLength(6);
    expect(all.modelReports[0]?.calls[0]).toMatchObject({ suite: 'tools', index: 0, repeat: 0, ttftMs: 120 });
    expect(all.modelReports[0]?.calls[0]).not.toHaveProperty('text');
    const markdown = renderMarkdown(all, 'report.json');
    expect(markdown).toContain('## ollama:qwen3:8b');
    expect(markdown).toContain('3 fixtures x 2 repeats');
    expect(markdown).toContain('TTFT (first streamed event, fixture mean)');
    expect(markdown).toContain('TTFT, first pass per fixture');
    expect(markdown).toContain('median 120.0');
    expect(markdown).toContain('firstToolMatch');
  });

  it('averages repeats per fixture first, reports median/range and splits first pass from second pass TTFT', async () => {
    const repeatOptions = options({ suite: 'tools', toolSamples: 3, repeats: 2, promptSamples: 3 });
    const texts = [
      '{"tool":"set_timer","arguments":{"duration":600}}',
      '{"tool":"set_timer","arguments":{"duration":600}}',
      '{"tool":"set_timer","arguments":{"duration":600}}',
      '{"tool":"remember","arguments":{"content":"x"}}',
      '{"tool":null,"arguments":{}}',
      '{"tool":"create_reminder","arguments":{"repeat":"hourly"}}',
    ];
    const ttfts = [100, 200, 300, 300, 400, 500];
    let call = 0;
    const report = await runBench(repeatOptions, data(), buildTasks(repeatOptions, data()), async () => {
      const index = call;
      call += 1;
      return { ...FIXED, text: texts[index] ?? FIXED.text, ttftMs: ttfts[index] ?? 0 };
    }, undefined, { now: () => '2026-12-22T00:00:00.000Z' });
    const model = report.modelReports[0];
    if (model === undefined) throw new Error('missing model report');
    expect(model.completedCalls).toBe(6);
    expect(model.sample).toEqual({ fixtures: 3, repeats: 2 });
    expect(model.metrics.ttft_ms).toMatchObject({ n: 3, mean: 300, median: 300, min: 200, max: 400 });
    expect(model.metrics.ttft_first_pass_ms).toMatchObject({ n: 3, mean: 200, median: 200, min: 100, max: 300 });
    expect(model.metrics.ttft_second_pass_ms).toMatchObject({ n: 3, mean: 400, median: 400, min: 300, max: 500 });
    expect(model.suites.tools?.scores.firstToolMatch).toMatchObject({ n: 3, mean: 0.3333 });
    expect(model.calls.map((row) => row.repeat)).toEqual([0, 0, 0, 1, 1, 1]);
    expect(JSON.stringify(model.calls)).not.toContain('set_timer');
    const markdown = renderMarkdown(report, 'repeat.json');
    expect(markdown).toContain('3 fixtures x 2 repeats');
    expect(markdown).toContain('TTFT, first pass per fixture | 200.0');
    expect(markdown).toContain('TTFT, second pass per fixture | 400.0');
    expect(markdown).toContain('median 300.0, range 200.0..400.0');
    expect(report.limitations.join(' ')).not.toContain('treat scored calls as independent');
    expect(report.limitations.join(' ')).not.toContain('prompt caching');
    expect(report.limitations.join(' ')).toContain('pass-order effect');
    const rebuilt = resummarizeReport(JSON.parse(JSON.stringify(report)) as BenchReport);
    expect(rebuilt.modelReports[0]?.metrics).toEqual(report.modelReports[0]?.metrics);
    expect(rebuilt.modelReports[0]?.suites).toEqual(report.modelReports[0]?.suites);
    expect(rebuilt.limitations).toEqual(report.limitations);
  });

  it('refuses a gateway model without rates before calling it', async () => {
    const gateway = options({ models: parseModels('gateway:openai/unpriced') });
    let called = 0;
    await expect(runBench(gateway, data(), buildTasks(gateway, data()), async () => { called += 1; return FIXED; }, RATES))
      .rejects.toThrow(/spend cap cannot be enforced/);
    expect(called).toBe(0);
  });
});

describe('CLI production-key guard and dry run', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const tsx = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
  const key = 'bench-guard-test-key-value';
  const fingerprint = createHash('sha256').update(key).digest('hex').slice(0, 8);
  const runCli = (args: string[], env: Record<string, string>) => spawnSync(process.execPath, [tsx, 'tools/model-bench/run.ts', ...args], {
    cwd: root,
    env: { ...process.env, BOB_ALLOW_PROD_KEY: '', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });

  it('refuses the production key before a dry run or any call, without printing the key', () => {
    const result = runCli(['--dry-run', '--models', 'ollama:qwen3:8b'], { AI_GATEWAY_API_KEY: key, BOB_PROD_KEY_FINGERPRINT: fingerprint });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('production key');
    expect(`${result.stdout}${result.stderr}`).not.toContain(key);
    expect(result.stdout).not.toContain('dry run');
  });

  it('dry run prints the plan and makes no calls', () => {
    const result = runCli(['--dry-run', '--models', 'ollama:qwen3:8b,ollama:gemma3:4b', '--repeats', '2', '--suite', 'all', '--prompt-samples', '6', '--tool-samples', '6', '--spend-cap', '0'], {});
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('model-bench dry run: no model calls will be made');
    expect(result.stdout).toContain('6 prompts + 6 tool tasks = 12 fixtures; calls: 24 per model (12 fixtures x 2 repeats), 48 total');
    expect(result.stdout).toContain('ollama:gemma3:4b: free');
    expect(result.stdout).not.toContain('Tell me');
  });
});
