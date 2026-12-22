import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateText, Output, stepCountIs, tool } from 'ai';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runEvalSuite, type EvalSuiteReport } from '../evals/eval-runner.ts';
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
  type Scorecard,
  type ScorecardSuite,
} from '../evals/scorecard-lib.ts';
import { chatModelFor } from '../src/chat-model.ts';
import { evalNow } from '../src/eval-clock.ts';
import { wilson } from '../src/eval-stats.ts';
import { judge } from '../src/eval-judge.ts';
import { createOllamaModel } from '../src/ollama-model.ts';
import { createSpendCapState, resetSpendCapState, withSpendCap } from '../src/spend-cap.ts';

const ENV_KEYS = [
  'BOB_EVAL_REPORT_FILE',
  'BOB_EVAL_BACKEND',
  'BOB_EVAL_MAX_CONCURRENCY',
  'BOB_CHAT_PROVIDER',
  'BOB_EVAL_SPEND_CAP_USD',
  'AI_GATEWAY_API_KEY',
  'BOB_PROD_KEY_FINGERPRINT',
  'BOB_ALLOW_PROD_KEY',
] as const;

const savedEnv = new Map<string, string | undefined>();

function resetEnv(): void {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
});

beforeEach(() => {
  resetEnv();
  for (const key of ENV_KEYS) delete process.env[key];
  resetSpendCapState();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  resetEnv();
  resetSpendCapState();
});

describe('eval clock', () => {
  it('pins the date context only when BOB_EVAL_NOW is a valid ISO instant', () => {
    const pinned = evalNow({ BOB_EVAL_NOW: '2026-12-22T12:00:00.000Z' });
    expect(pinned.toISOString()).toBe('2026-12-22T12:00:00.000Z');
    expect(evalNow({ BOB_EVAL_NOW: 'not-a-date' }).getTime()).toBeGreaterThan(0);
    expect(Math.abs(evalNow({}).getTime() - Date.now())).toBeLessThan(1_000);
  });
});

describe('eval statistics helper', () => {
  it('returns a Wilson 95% interval and handles an empty sample', () => {
    expect(wilson(0, 0)).toEqual({ n: 0, mean: 0, ci95Low: 0, ci95High: 0, method: 'wilson' });
    const half = wilson(1, 2);
    expect(half.mean).toBe(0.5);
    expect(half.ci95Low).toBeCloseTo(0.0945, 3);
    expect(half.ci95High).toBeCloseTo(0.9055, 3);
    const perfect = wilson(10, 10);
    expect(perfect.mean).toBe(1);
    expect(perfect.ci95Low).toBeGreaterThan(0.6);
    expect(perfect.ci95High).toBe(1);
  });
});

function syntheticReports(): EvalSuiteReport[][] {
  const first: EvalSuiteReport = {
    experimentName: 'demo',
    itemCount: 3,
    durationMs: 10,
    errors: { judge: 1, scorer: 0, task: 0 },
    spendUsd: 0,
    rows: [
      { index: 0, metadata: { id: 'one' }, scores: { accuracy: 1 }, errors: [] },
      { index: 1, metadata: { id: 'two' }, scores: {}, errors: [{ scorer: 'helpfulness', kind: 'judge' }] },
      { index: 2, metadata: { id: 'three' }, scores: { accuracy: 0 }, errors: [] },
    ],
  };
  const second: EvalSuiteReport = {
    experimentName: 'demo',
    itemCount: 3,
    durationMs: 12,
    errors: { judge: 0, scorer: 0, task: 1 },
    spendUsd: 0,
    rows: [
      { index: 0, metadata: { id: 'one' }, scores: { accuracy: 1 }, errors: [] },
      { index: 1, metadata: { id: 'two' }, scores: { accuracy: 0 }, errors: [] },
      { index: 2, metadata: { id: 'three' }, scores: {}, errors: [], taskError: true },
    ],
  };
  return [[first], [second]];
}

describe('scorecard aggregation', () => {
  it('averages repeats per case, excludes judge errors and counts task errors as failures', () => {
    const suites = buildRanSuites('demo', syntheticReports());
    expect(suites).toHaveLength(1);
    const suite = suites[0]!;
    expect(suite.status).toBe('ran');
    expect(suite.cases).toBe(3);
    expect(suite.repeats).toBe(2);
    expect(suite.judgeErrors).toBe(1);
    expect(suite.taskErrors).toBe(1);
    expect(suite.errors).toEqual({ judge: 1, scorer: 0, task: 1 });
    const accuracy = suite.scores.find((score) => score.name === 'accuracy');
    expect(accuracy).toBeDefined();
    expect(accuracy?.cases).toBe(3);
    expect(accuracy?.observations).toBe(5);
    // Case 0 = 1, case 1 = 0 (judge error in repeat 1 excluded, repeat 2 scored 0), case 2 = 0 (0 then task error 0).
    expect(accuracy?.score).toBeCloseTo(1 / 3, 4);
    expect(accuracy?.ci95).not.toBeNull();
    expect(accuracy?.failures.map((failure) => failure.case)).toEqual([1, 2]);
    expect(accuracy?.failures[0]?.label).toBe('two');
    const helpfulness = suite.scores.find((score) => score.name === 'helpfulness');
    // Case 1 is a judge error (excluded, never a pass); case 2 is a task error (0 for every scorer).
    expect(helpfulness?.cases).toBe(1);
    expect(helpfulness?.score).toBe(0);
    expect(helpfulness?.judgeErrors).toBe(1);
    expect(helpfulness?.failures.map((failure) => failure.case)).toEqual([2]);
  });

  it('builds not-run and error suites and refuses all-task-error scores', () => {
    const spec = parseModelSpec('ollama:qwen3:8b');
    const notRun = buildNotRunSuite(STANDALONE_SUITES[0]!, spec);
    expect(notRun.status).toBe('not_run');
    expect(notRun.reason).toContain('Ollama');
    const error = buildErrorSuite('tools', 'suite exited with code 1');
    expect(error.status).toBe('error');
    const allFailed: EvalSuiteReport[] = [{
      experimentName: 'demo',
      itemCount: 1,
      durationMs: 1,
      errors: { judge: 0, scorer: 0, task: 1 },
      spendUsd: 0,
      rows: [{ index: 0, scores: {}, errors: [], taskError: true }],
    }];
    const suite = buildRanSuites('demo', [[allFailed[0]!]])[0]!;
    expect(suite.status).toBe('error');
    expect(suite.taskErrors).toBe(1);
  });

  it('renders Markdown with setup, scores, not-run reasons, failures and limits', () => {
    const suite = buildRanSuites('demo', syntheticReports())[0]!;
    const card: Scorecard = {
      schemaVersion: 1,
      generatedAt: '2026-12-22T12:00:00.000Z',
      date: '2026-12-22',
      model: { provider: 'ollama', id: 'qwen3:8b', label: 'ollama:qwen3:8b', details: { parameterSize: '8.2B', quantizationLevel: 'Q4_K_M' } },
      judgeModel: 'qwen3:8b',
      hardware: { cpu: 'Test CPU', logicalProcessors: 4, memoryGiB: 8, platform: 'test', release: '1', arch: 'x64', node: 'v22', note: 'CPU only' },
      commit: { hash: 'abc123', dirty: false },
      config: { repeats: 2, spendCapUsd: 0, spentUsd: 0, maxConcurrency: 1 },
      suites: [suite, buildNotRunSuite(STANDALONE_SUITES[1]!, parseModelSpec('ollama:qwen3:8b'))],
    };
    const markdown = renderScorecardMarkdown(card, 'report.json');
    expect(markdown).toContain('# Eval scorecard: ollama:qwen3:8b (2026-12-22)');
    expect(markdown).toContain('| accuracy | 3 | 2 | 33.3% |');
    expect(markdown).toContain('| Judge errors |');
    expect(markdown).toContain('## Not run');
    expect(markdown).toContain('pictionary');
    expect(markdown).toContain('## Failures and errors');
    expect(markdown).toContain('1 two');
    expect(markdown).toContain('judge 1');
    expect(parseScorecard(JSON.parse(JSON.stringify(card))).suites).toHaveLength(2);
  });
});

function makeCard(overrides: Partial<Scorecard>, suite: ScorecardSuite): Scorecard {
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-22T12:00:00.000Z',
    date: '2026-12-22',
    model: { provider: 'ollama', id: 'old', label: 'ollama:old' },
    judgeModel: 'old',
    hardware: { cpu: 'Test CPU', logicalProcessors: 4, memoryGiB: 8, platform: 'test', release: '1', arch: 'x64', node: 'v22' },
    commit: { hash: 'oldhash', dirty: false },
    config: { repeats: 1, spendCapUsd: 0, spentUsd: 0 },
    suites: [suite],
    ...overrides,
  };
}

describe('scorecard comparison', () => {
  it('shows score changes, new and resolved failures, judge errors and status changes', () => {
    const oldSuite: ScorecardSuite = {
      name: 'tools',
      status: 'ran',
      cases: 2,
      repeats: 1,
      scores: [{
        name: 'firstToolMatch',
        cases: 2,
        observations: 2,
        score: 0.5,
        ci95: [0.0945, 0.9055],
        ciMethod: 'wilson',
        judgeErrors: 0,
        scorerErrors: 0,
        failures: [{ case: 1, score: 0 }],
      }],
      failures: [{ case: 1, scorer: 'firstToolMatch', score: 0 }],
      errors: { judge: 0, scorer: 0, task: 0 },
      judgeErrors: 0,
      taskErrors: 0,
    };
    const newSuite: ScorecardSuite = {
      ...oldSuite,
      scores: [{
        ...oldSuite.scores[0]!,
        score: 1,
        failures: [{ case: 2, score: 0 }],
        judgeErrors: 2,
      }],
      failures: [{ case: 2, scorer: 'firstToolMatch', score: 0 }],
      errors: { judge: 2, scorer: 0, task: 0 },
      judgeErrors: 2,
    };
    const oldCard = makeCard({}, oldSuite);
    const newCard = makeCard(
      { model: { provider: 'ollama', id: 'new', label: 'ollama:new' }, judgeModel: 'new', commit: { hash: 'newhash', dirty: false } },
      { ...newSuite, name: 'tools' },
    );
    const diff = compareScorecards(oldCard, newCard);
    expect(diff).toContain('# Eval scorecard comparison');
    expect(diff).toContain('| tools | firstToolMatch | 50.0% [9.4%, 90.5%] | 100.0%');
    expect(diff).toContain('+50.0 pp');
    expect(diff).toContain('| 2 | 1 | 0 → 2 |');
    const withStatus = compareScorecards(
      makeCard({}, buildNotRunSuite(STANDALONE_SUITES[0]!, parseModelSpec('ollama:old'))),
      makeCard({}, { ...oldSuite, name: 'documents' }),
    );
    expect(withStatus).toContain('## Suite status changes');
    expect(withStatus).toContain('not_run → ran');
  });
});

describe('model spec parsing', () => {
  it('parses Ollama, explicit Gateway and bare Gateway ids and rejects bad values', () => {
    expect(parseModelSpec('ollama:qwen3:8b')).toEqual({ provider: 'ollama', id: 'qwen3:8b', label: 'ollama:qwen3:8b' });
    expect(parseModelSpec('gateway:anthropic/claude-haiku-5.5').provider).toBe('gateway');
    expect(parseModelSpec('anthropic/claude-haiku-5.5').id).toBe('anthropic/claude-haiku-5.5');
    expect(() => parseModelSpec('qwen3:8b')).toThrow(/ollama:<name>/);
    expect(() => parseModelSpec('')).toThrow(/--model is required/);
  });

  it('registers every eval suite either as a runner suite or as a not-run standalone profile', () => {
    expect(RUNNER_SUITES.map((suite) => suite.name)).toEqual([
      'advice', 'continuity', 'helpfulness', 'memory', 'planning', 'quality', 'tools', 'voice-reply',
    ]);
    expect(RUNNER_SUITES.reduce((sum, suite) => sum + suite.expectedCases, 0)).toBe(472);
    expect(STANDALONE_SUITES.map((suite) => suite.name)).toEqual(['documents', 'pictionary', 'picture-callers']);
  });
});

describe('eval-runner scorecard report', () => {
  it('records judge errors separately and never as a pass, and records task errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-eval-test-'));
    try {
      const reportFile = join(dir, 'report.jsonl');
      process.env.BOB_EVAL_REPORT_FILE = reportFile;
      const suite = {
        experimentName: 'report-demo',
        data: [
          { input: 'one', metadata: { id: 'one' } },
          { input: 'two', metadata: { id: 'two' } },
          { input: 'three', metadata: { id: 'three' } },
        ],
        task: async (input: string) => {
          if (input === 'two') throw new Error('task failed');
          return input;
        },
        scores: [
          ({ input }: { input: string }) => {
            if (input === 'one') {
              const error = new Error('judge failed');
              error.name = 'JudgeError';
              (error as { scorerName?: string }).scorerName = 'rubric';
              throw error;
            }
            return { name: 'exact', score: 1 };
          },
          ({ input }: { input: string }) => ({ name: 'rubric', score: input === 'three' ? 1 : 0 }),
        ],
      };
      const report = await runEvalSuite(suite);
      expect(report.errors).toEqual({ judge: 1, scorer: 0, task: 1 });
      expect(report.rows).toHaveLength(3);
      expect(report.rows[0]?.errors).toEqual([{ scorer: 'rubric', kind: 'judge' }]);
      expect(report.rows[1]?.taskError).toBe(true);
      expect(report.rows[2]?.scores).toEqual({ exact: 1, rubric: 1 });
      const lines = readFileSync(reportFile, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({ experimentName: 'report-demo', itemCount: 3 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps concurrency with BOB_EVAL_MAX_CONCURRENCY', async () => {
    process.env.BOB_EVAL_MAX_CONCURRENCY = '1';
    let active = 0;
    let maxActive = 0;
    await runEvalSuite({
      experimentName: 'concurrency-demo',
      maxConcurrency: 4,
      data: [{ input: 1 }, { input: 2 }, { input: 3 }],
      task: async (input: number) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return input;
      },
      scores: [() => ({ name: 'ok', score: 1 })],
    });
    expect(maxActive).toBe(1);
  });
});

describe('judge errors', () => {
  it('wraps a failing judge model call as a JudgeError carrying the criteria name', async () => {
    const failing = {
      specificationVersion: 'v4' as const,
      provider: 'test',
      modelId: 'failing',
      supportedUrls: {},
      doGenerate: async () => {
        throw new Error('model down');
      },
      doStream: async () => {
        throw new Error('model down');
      },
    };
    await expect(judge({ criteria: 'factual agreement', input: 'q', output: 'a' }, { model: failing as never }))
      .rejects.toMatchObject({ name: 'JudgeError', scorerName: 'factual agreement' });
  });
});

interface RecordedBody {
  model?: string;
  stream?: boolean;
  think?: boolean;
  format?: unknown;
  tools?: Array<{ function?: { name?: string } }>;
  messages?: Array<{ role?: string; content?: string; tool_name?: string }>;
}

describe('Ollama model adapter', () => {
  let server: Server;
  let url = '';
  let bodies: RecordedBody[] = [];

  beforeAll(async () => {
    server = createServer((request: IncomingMessage, response: ServerResponse) => {
      let raw = '';
      request.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });
      request.on('end', () => {
        const body = JSON.parse(raw) as RecordedBody;
        bodies.push(body);
        const hasToolResult = (body.messages ?? []).some((message) => message.role === 'tool');
        const payload = body.format !== undefined
          ? { model: 'qwen3:8b', message: { role: 'assistant', content: '{"score":1,"rationale":"ok"}' }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 3 }
          : hasToolResult
            ? { model: 'qwen3:8b', message: { role: 'assistant', content: 'Tokyo is UTC+9.' }, done_reason: 'stop', prompt_eval_count: 8, eval_count: 4 }
            : {
                model: 'qwen3:8b',
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [{ id: 'call_1', function: { name: 'currentDateTime', arguments: { timeZone: 'Asia/Tokyo' } } }],
                },
                done_reason: 'stop',
                prompt_eval_count: 7,
                eval_count: 2,
              };
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(payload));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('fake Ollama did not bind');
    url = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  beforeEach(() => {
    bodies = [];
  });

  it('maps tool calls, tool results, JSON-schema output and usage through the AI SDK', async () => {
    const model = createOllamaModel({ modelId: 'qwen3:8b', baseUrl: url });
    const result = await generateText({
      model,
      prompt: 'What time is it in Tokyo? Use the tool, then answer.',
      stopWhen: stepCountIs(3),
      tools: {
        currentDateTime: tool({
          description: 'Get the time in a zone.',
          inputSchema: z.object({ timeZone: z.string() }),
          execute: async ({ timeZone }) => ({ timeZone, now: '12:00' }),
        }),
      },
    });
    expect(result.text).toBe('Tokyo is UTC+9.');
    expect(result.steps.flatMap((step) => step.toolCalls.map((call) => call.toolName))).toEqual(['currentDateTime']);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ model: 'qwen3:8b', stream: false, think: false });
    expect(bodies[0]?.tools?.[0]?.function?.name).toBe('currentDateTime');
    expect(bodies[1]?.messages?.some((message) => message.role === 'tool' && message.tool_name === 'currentDateTime')).toBe(true);

    const structured = await generateText({
      model,
      prompt: 'Score it.',
      output: Output.object({ schema: z.object({ score: z.number(), rationale: z.string() }) }),
    });
    expect(structured.output).toEqual({ score: 1, rationale: 'ok' });
    expect(bodies[2]?.format).toMatchObject({ type: 'object' });
  });
});

function fakeGatewayModel(cost: number | undefined, provider = 'gateway') {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    specificationVersion: 'v4' as const,
    provider,
    modelId: 'fake',
    supportedUrls: {},
    doGenerate: async () => {
      calls += 1;
      return {
        content: [{ type: 'text' as const, text: 'ok' }],
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        ...(cost === undefined ? {} : { providerMetadata: { gateway: { cost } } }),
        warnings: [],
      };
    },
    doStream: async () => {
      throw new Error('not used');
    },
  };
}

describe('chat model provider and eval spend cap', () => {
  it('resolves the local provider only when BOB_CHAT_PROVIDER=ollama', () => {
    expect(chatModelFor('qwen3:8b', { BOB_CHAT_PROVIDER: 'ollama' }).provider).toBe('ollama');
    expect(chatModelFor('anthropic/claude-haiku-5.5', {}).provider).toBe('gateway');
    expect(() => chatModelFor('x', { BOB_CHAT_PROVIDER: 'nope' })).toThrow(/gateway or ollama/);
    expect(() => chatModelFor('x', { BOB_CHAT_PROVIDER: 'ollama', BOB_EVAL_SPEND_CAP_USD: 'bad' })).toThrow(/non-negative/);
  });

  it('stops a Gateway model once the cap is reached and fails closed when cost is missing', async () => {
    const state = createSpendCapState(0.5);
    const model = fakeGatewayModel(0.3);
    const wrapped = withSpendCap(model as never, state);
    await generateText({ model: wrapped, prompt: 'one' });
    expect(state.spentUsd).toBeCloseTo(0.3, 6);
    await expect(generateText({ model: wrapped, prompt: 'two' })).rejects.toThrow(/exceeded/);
    expect(state.calls).toBe(2);

    const missingState = createSpendCapState(1);
    const missing = withSpendCap(fakeGatewayModel(undefined) as never, missingState);
    await expect(generateText({ model: missing, prompt: 'one' })).rejects.toThrow(/reported no cost/);
    expect(missingState.spentUsd).toBe(1);
  });

  it('lets local Ollama calls run under a zero cap', async () => {
    const state = createSpendCapState(0);
    const wrapped = withSpendCap(fakeGatewayModel(undefined, 'ollama') as never, state);
    await generateText({ model: wrapped, prompt: 'one' });
    await generateText({ model: wrapped, prompt: 'two' });
    expect(state.calls).toBe(2);
    expect(state.spentUsd).toBe(0);
  });
});
