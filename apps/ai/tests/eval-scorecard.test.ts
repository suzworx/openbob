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
  buildNotSelectedSuite,
  buildPendingSuite,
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
  type Scorecard,
  type ScorecardRunManifest,
  type ScorecardSuite,
} from '../evals/scorecard-lib.ts';
import { chatModelFor } from '../src/chat-model.ts';
import { evalNow } from '../src/eval-clock.ts';
import { fixtureScoreInterval, wilson } from '../src/eval-stats.ts';
import { judge } from '../src/eval-judge.ts';
import { createOllamaModel } from '../src/ollama-model.ts';
import { validateChatProvider } from '../src/provider.ts';
import { createSpendCapState, resetSpendCapState, withSpendCap } from '../src/spend-cap.ts';

const ENV_KEYS = [
  'BOB_EVAL_REPORT_FILE',
  'BOB_EVAL_BACKEND',
  'BOB_EVAL_MAX_CONCURRENCY',
  'BOB_CHAT_PROVIDER',
  'BOB_CHAT_MODEL',
  'BOB_MEMORY_EXTRACT_MODEL',
  'BOB_EVAL_JUDGE_MODEL',
  'BOB_EVAL_SPEND_CAP_USD',
  'BOB_GATEWAY_BASE_URL',
  'BOB_OLLAMA_BASE_URL',
  'BOB_OLLAMA_NUM_CTX',
  'BOB_OLLAMA_MAX_TOKENS',
  'BOB_SELF_HOSTED_BASE_URL',
  'BOB_GOOGLE_BASE_URL',
  'GEMINI_API_KEY',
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
      { index: 0, fixtureId: 'one', metadata: { id: 'one' }, scores: { accuracy: 1 }, scorerKinds: { accuracy: 'rule' }, errors: [] },
      { index: 1, fixtureId: 'two', metadata: { id: 'two' }, scores: {}, errors: [{ scorer: 'helpfulness', kind: 'judge' }] },
      { index: 2, fixtureId: 'three', metadata: { id: 'three' }, scores: { accuracy: 0 }, scorerKinds: { accuracy: 'rule' }, errors: [] },
    ],
  };
  const second: EvalSuiteReport = {
    experimentName: 'demo',
    itemCount: 3,
    durationMs: 12,
    errors: { judge: 0, scorer: 0, task: 1 },
    spendUsd: 0,
    rows: [
      { index: 0, fixtureId: 'one', metadata: { id: 'one' }, scores: { accuracy: 1 }, scorerKinds: { accuracy: 'rule' }, errors: [] },
      { index: 1, fixtureId: 'two', metadata: { id: 'two' }, scores: { accuracy: 0 }, scorerKinds: { accuracy: 'rule' }, errors: [] },
      { index: 2, fixtureId: 'three', metadata: { id: 'three' }, scores: {}, errors: [], taskError: true },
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
    expect(accuracy?.fixtures).toBe(3);
    expect(accuracy?.observations).toBe(5);
    expect(accuracy?.scorerKind).toBe('rule');
    expect(accuracy?.ciMethod).toBe('wilson');
    // Case 0 = 1, case 1 = 0 (judge error in repeat 1 excluded, repeat 2 scored 0), case 2 = 0 (0 then task error 0).
    expect(accuracy?.score).toBeCloseTo(1 / 3, 4);
    expect(accuracy?.ci95).not.toBeNull();
    expect(accuracy?.failures.map((failure) => failure.case)).toEqual([1, 2]);
    expect(accuracy?.failures[0]?.label).toBe('two');
    const helpfulness = suite.scores.find((score) => score.name === 'helpfulness');
    // Case 1 is a judge error (excluded, never a pass); case 2 is a task error (0 for every scorer).
    expect(helpfulness?.cases).toBe(1);
    expect(helpfulness?.scorerKind).toBe('judge');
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
      status: 'complete',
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
    expect(markdown).toContain('| demo | accuracy | 3 | 5 | 2 | 33.3% |');
    expect(markdown).toContain('| Judge errors |');
    expect(markdown).toContain('## Not run');
    expect(markdown).toContain('pictionary');
    expect(markdown).toContain('## Failures and errors');
    expect(markdown).toContain('1 two');
    expect(markdown).toContain('judge 1');
    expect(parseScorecard(JSON.parse(JSON.stringify(card))).suites).toHaveLength(2);
  });

  it('counts duplicate rows of one fixture once: interval matches the distinct fixture count', () => {
    // 10 fixtures, each run 4 times in one suite run (40 rows); 7 pass every time.
    const rows = Array.from({ length: 40 }, (_, index) => {
      const fixture = index % 10;
      return {
        index,
        fixtureId: `dup-${fixture}`,
        metadata: { fixtureId: `dup-${fixture}` },
        scores: { accuracy: fixture < 7 ? 1 : 0 },
        scorerKinds: { accuracy: 'rule' as const },
        errors: [],
      };
    });
    const report: EvalSuiteReport = {
      experimentName: 'dup',
      itemCount: 40,
      durationMs: 1,
      errors: { judge: 0, scorer: 0, task: 0 },
      spendUsd: 0,
      rows,
    };
    const suite = buildRanSuites('dup', [[report]])[0]!;
    expect(suite.cases).toBe(10);
    const accuracy = suite.scores[0]!;
    expect(accuracy.fixtures).toBe(10);
    expect(accuracy.observations).toBe(40);
    expect(accuracy.score).toBeCloseTo(0.7, 4);
    expect(accuracy.ciMethod).toBe('wilson');
    const expected = wilson(7, 10);
    expect(accuracy.ci95).toEqual([expected.ci95Low, expected.ci95High]);
    expect(accuracy.failures).toHaveLength(3);
    expect(accuracy.failures.map((failure) => failure.label)).toEqual(['dup-7', 'dup-8', 'dup-9']);
  });

  it('uses a seeded bootstrap when fixture means are fractional, never Wilson', () => {
    const graded: EvalSuiteReport = {
      experimentName: 'graded',
      itemCount: 4,
      durationMs: 1,
      errors: { judge: 0, scorer: 0, task: 0 },
      spendUsd: 0,
      rows: [0.2, 0.4, 0.6, 0.8].map((score, index) => ({
        index,
        fixtureId: `g-${index}`,
        scores: { quality: score },
        scorerKinds: { quality: 'judge' as const },
        errors: [],
      })),
    };
    const suite = buildRanSuites('graded', [[graded]])[0]!;
    const quality = suite.scores[0]!;
    expect(quality.ciMethod).toBe('bootstrap');
    expect(quality.ci95).not.toBeNull();
    expect(quality.ci95![0]).toBeLessThan(0.5);
    expect(quality.ci95![1]).toBeGreaterThan(0.5);
    // Repeat means are fractional too (1 and 0 averaged), so Wilson must not be used.
    expect(fixtureScoreInterval([1, 0.5, 0]).ciMethod).toBe('bootstrap');
    expect(fixtureScoreInterval([1, 0, 1]).ciMethod).toBe('wilson');
    expect(fixtureScoreInterval([0.5])).toEqual({ mean: 0.5, ci95: null, ciMethod: null });
    // Seeded: the same input always yields the same interval.
    expect(fixtureScoreInterval([0.2, 0.4, 0.6, 0.8])).toEqual(fixtureScoreInterval([0.2, 0.4, 0.6, 0.8]));
  });

  it('splits rule-scored and model-judged rows and warns about self-judging at the top', () => {
    const suite = buildRanSuites('demo', syntheticReports())[0]!;
    const card: Scorecard = {
      schemaVersion: 1,
      status: 'partial',
      generatedAt: '2026-12-22T12:00:00.000Z',
      date: '2026-12-22',
      model: { provider: 'ollama', id: 'qwen3:8b', label: 'ollama:qwen3:8b' },
      judgeModel: 'qwen3:8b',
      hardware: { cpu: 'Test CPU', logicalProcessors: 4, memoryGiB: 8, platform: 'test', release: '1', arch: 'x64', node: 'v22' },
      commit: { hash: 'abc123', dirty: false },
      config: { repeats: 2, spendCapUsd: 0, spentUsd: 0, selectedSuites: ['demo'] },
      suites: [suite, buildPendingSuite('tools')],
    };
    const markdown = renderScorecardMarkdown(card);
    const selfJudging = markdown.indexOf('Self-judging');
    const ruleHeading = markdown.indexOf('## Rule-scored results');
    const judgeHeading = markdown.indexOf('## Model-judged results');
    expect(selfJudging).toBeGreaterThan(-1);
    expect(selfJudging).toBeLessThan(ruleHeading);
    expect(ruleHeading).toBeGreaterThan(-1);
    expect(judgeHeading).toBeGreaterThan(ruleHeading);
    expect(markdown.slice(ruleHeading, judgeHeading)).toContain('accuracy');
    expect(markdown.slice(ruleHeading, judgeHeading)).not.toContain('helpfulness');
    expect(markdown.slice(judgeHeading)).toContain('helpfulness');
    expect(markdown).toContain('Partial scorecard');
    expect(markdown).toContain('tools');
    expect(markdown).toContain('bootstrap');
  });

  it('parses --suites, rejects unknown and duplicate names, and lists left-out suites as not selected', () => {
    expect(parseSuitesOption('advice,planning')).toEqual(['advice', 'planning']);
    expect(parseSuitesOption(undefined)).toBeUndefined();
    expect(() => parseSuitesOption('advice,nope')).toThrow(/unknown suite "nope"/);
    expect(() => parseSuitesOption('advice,,planning')).toThrow(/empty suite name/);
    expect(() => parseSuitesOption('advice,advice')).toThrow(/duplicate suite "advice"/);
    expect(selectedRunnerSuites(['planning', 'advice']).map((suite) => suite.name)).toEqual(['advice', 'planning']);
    const spec = parseModelSpec('ollama:qwen3:8b');
    const initial = initialScorecardSuites(spec, ['advice']);
    const helpfulness = initial.find((suite) => suite.name === 'helpfulness')!;
    expect(helpfulness.status).toBe('not_run');
    expect(helpfulness.reason).toBe('not run: not selected');
    expect(buildNotSelectedSuite('tools').reason).toBe('not run: not selected');
    expect(initial.find((suite) => suite.name === 'advice')?.status).toBe('pending');
    expect(initial.find((suite) => suite.name === 'documents')?.reason).toContain('Ollama');
  });

  it('replaces a pending suite entry with its built entries in place', () => {
    const pending = buildPendingSuite('helpfulness');
    const built = ['helpfulness-text', 'helpfulness-group', 'helpfulness-voice'].map((name) => ({ ...pending, name, status: 'ran' as const }));
    const suites = [buildPendingSuite('advice'), pending, buildPendingSuite('planning')];
    const replaced = replaceSuiteEntries(suites, 'helpfulness', built);
    expect(replaced.map((suite) => suite.name)).toEqual([
      'advice', 'helpfulness-text', 'helpfulness-group', 'helpfulness-voice', 'planning',
    ]);
  });

  it('refuses resume when model digest, commit or settings differ', () => {
    const manifest: ScorecardRunManifest = {
      schemaVersion: 1,
      baseName: '2026-12-22-qwen3-8b',
      date: '2026-12-22',
      startedAt: '2026-12-22T12:00:00.000Z',
      commit: { hash: 'abc123', dirty: false },
      settings: {
        provider: 'ollama',
        modelId: 'qwen3:8b',
        digest: 'sha256:aaa',
        judgeModel: 'qwen3:8b',
        repeats: 1,
        spendCapUsd: 0,
        selectedSuites: ['advice'],
        maxConcurrency: 1,
        ollamaNumCtx: 16_384,
        ollamaMaxTokens: 512,
      },
      suites: { advice: { status: 'complete', reportFiles: ['advice-0.jsonl'] } },
    };
    const matching = resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings });
    expect(matching).toEqual([]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: true }, { ...manifest.settings })).toEqual([
      expect.stringMatching(/dirty/),
    ]);
    const recordedDirty: ScorecardRunManifest = { ...manifest, commit: { hash: 'abc123', dirty: true } };
    expect(resumeMismatchReasons(recordedDirty, { hash: 'abc123', dirty: false }, { ...manifest.settings })).toEqual([
      expect.stringMatching(/dirty/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings, ollamaNumCtx: 8192 })).toEqual([
      expect.stringMatching(/BOB_OLLAMA_NUM_CTX/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings, ollamaMaxTokens: 256 })).toEqual([
      expect.stringMatching(/BOB_OLLAMA_MAX_TOKENS/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'def456', dirty: false }, { ...manifest.settings })).toEqual([
      expect.stringMatching(/commit/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings, digest: 'sha256:bbb' })).toEqual([
      expect.stringMatching(/digest/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings, repeats: 2 })).toEqual([
      expect.stringMatching(/repeats/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings, selectedSuites: ['planning'] })).toEqual([
      expect.stringMatching(/suites/),
    ]);
    expect(resumeMismatchReasons(manifest, { hash: 'abc123', dirty: false }, { ...manifest.settings, modelId: 'other:8b', judgeModel: 'other:8b' })).toEqual([
      expect.stringMatching(/model/),
      expect.stringMatching(/judge/),
    ]);
  });
});

function makeCard(overrides: Partial<Scorecard>, suite: ScorecardSuite): Scorecard {
  return {
    schemaVersion: 1,
    status: 'complete',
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
        scorerKind: 'rule',
        cases: 2,
        fixtures: 2,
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
    expect(RUNNER_SUITES.reduce((sum, suite) => sum + suite.expectedFixtures, 0)).toBe(352);
    expect(RUNNER_SUITES.reduce((sum, suite) => sum + suite.expectedObservationsPerRepeat, 0)).toBe(472);
    const helpfulness = RUNNER_SUITES.find((suite) => suite.name === 'helpfulness')!;
    expect(helpfulness.expectedFixtures).toBe(10);
    expect(helpfulness.expectedObservationsPerRepeat).toBe(120);
    const planning = RUNNER_SUITES.find((suite) => suite.name === 'planning')!;
    expect(planning.expectedFixtures).toBe(10);
    expect(planning.expectedObservationsPerRepeat).toBe(20);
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
      expect(report.rows[0]?.fixtureId).toBe('one');
      expect(report.rows[0]?.scorerKinds).toEqual({ rubric: 'judge' });
      expect(report.rows[1]?.taskError).toBe(true);
      expect(report.rows[1]?.fixtureId).toBe('two');
      expect(report.rows[2]?.scores).toEqual({ exact: 1, rubric: 1 });
      expect(report.rows[2]?.scorerKinds).toEqual({ exact: 'rule', rubric: 'rule' });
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
    expect(validateChatProvider({ BOB_CHAT_PROVIDER: 'ollama', BOB_CHAT_MODEL: 'qwen3:8b' })).toMatchObject({
      ok: true,
      provider: 'ollama',
      setup: { provider: 'ollama', modelId: 'qwen3:8b', baseURL: 'http://127.0.0.1:11434' },
    });
    expect(validateChatProvider({ BOB_CHAT_PROVIDER: 'ollama' })).toMatchObject({ ok: false, provider: 'ollama' });
    expect(chatModelFor('anthropic/claude-haiku-5.5', {}).provider).toBe('gateway');
    expect(() => chatModelFor('x', { BOB_CHAT_PROVIDER: 'nope' })).toThrow(/BOB_CHAT_PROVIDER must be one of/);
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

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

interface FakeGateway {
  url: string;
  paths: string[];
  close(): Promise<void>;
}

/** A local HTTP fake for the AI Gateway language-model endpoint; records every path it receives. */
async function startFakeGateway(text: string, cost: number): Promise<FakeGateway> {
  const paths: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let raw = '';
    request.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    request.on('end', () => {
      paths.push(request.url ?? '');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        providerMetadata: { gateway: { cost } },
        warnings: [],
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fake gateway did not bind');
  return {
    url: `http://127.0.0.1:${address.port}/ai`,
    paths,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

/** Records the URL of every global-fetch call and answers in the shape of the host it was sent to. */
function recordingFetch(text: string): string[] {
  const urls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: Parameters<typeof globalThis.fetch>[0]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    if (url.startsWith('http://ollama.invalid')) {
      return jsonResponse({ model: 'qwen3:8b', message: { role: 'assistant', content: text }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 3 });
    }
    if (url.includes('google.invalid')) {
      return jsonResponse({
        candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      });
    }
    return jsonResponse({
      id: 'chatcmpl-fake', object: 'chat.completion', created: 1, model: 'fake',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  return urls;
}

function clearEvalEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

describe('memory extraction and judge model routing', () => {
  const extractInput = { userText: 'I live in Leeds.', assistantText: '', existing: [], now: new Date('2026-12-22T12:00:00.000Z') };

  it('sends a BOB_MEMORY_EXTRACT_MODEL override to the Gateway, not the NIM chat provider', async () => {
    const gateway = await startFakeGateway('{"ops":[]}', 0.001);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'nim');
      vi.stubEnv('BOB_CHAT_MODEL', 'Qwen/Qwen3-8B');
      vi.stubEnv('BOB_SELF_HOSTED_BASE_URL', 'http://nim.invalid:8000/v1');
      vi.stubEnv('BOB_MEMORY_EXTRACT_MODEL', 'openai/gpt-4o');
      vi.stubEnv('AI_GATEWAY_API_KEY', 'synthetic-gateway-key');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      const urls = recordingFetch('{"ops":[]}');
      const { createMemoryExtractor } = await import('../src/memory-extractor.ts');
      const result = await createMemoryExtractor()(extractInput);
      expect(result.ops).toEqual([]);
      expect(gateway.paths.some((path) => path.includes('/language-model'))).toBe(true);
      expect(urls.some((url) => url.includes('nim.invalid'))).toBe(false);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('sends a BOB_MEMORY_EXTRACT_MODEL override to the Gateway, not the Google chat provider', async () => {
    const gateway = await startFakeGateway('{"ops":[]}', 0.001);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'google');
      vi.stubEnv('BOB_CHAT_MODEL', 'gemini-2.5-flash');
      vi.stubEnv('GEMINI_API_KEY', 'synthetic-google-key');
      vi.stubEnv('BOB_GOOGLE_BASE_URL', 'http://google.invalid/v1beta');
      vi.stubEnv('BOB_MEMORY_EXTRACT_MODEL', 'openai/gpt-4o');
      vi.stubEnv('AI_GATEWAY_API_KEY', 'synthetic-gateway-key');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      const urls = recordingFetch('{"ops":[]}');
      const { createMemoryExtractor } = await import('../src/memory-extractor.ts');
      const result = await createMemoryExtractor()(extractInput);
      expect(result.ops).toEqual([]);
      expect(gateway.paths.some((path) => path.includes('/language-model'))).toBe(true);
      expect(urls.some((url) => url.includes('google.invalid'))).toBe(false);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('sends a BOB_MEMORY_EXTRACT_MODEL override to local Ollama when BOB_CHAT_PROVIDER=ollama', async () => {
    const gateway = await startFakeGateway('{"ops":[]}', 0.001);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'ollama');
      vi.stubEnv('BOB_CHAT_MODEL', 'qwen3:8b');
      vi.stubEnv('BOB_OLLAMA_BASE_URL', 'http://ollama.invalid:11435');
      vi.stubEnv('BOB_MEMORY_EXTRACT_MODEL', 'qwen3:8b');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      const urls = recordingFetch('{"ops":[]}');
      const { createMemoryExtractor } = await import('../src/memory-extractor.ts');
      const result = await createMemoryExtractor()(extractInput);
      expect(result.ops).toEqual([]);
      expect(urls).toEqual([expect.stringContaining('ollama.invalid:11435/api/chat')]);
      expect(gateway.paths).toEqual([]);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('meters a Gateway extraction override call against BOB_EVAL_SPEND_CAP_USD', async () => {
    const gateway = await startFakeGateway('{"ops":[]}', 0.01);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'nim');
      vi.stubEnv('BOB_CHAT_MODEL', 'Qwen/Qwen3-8B');
      vi.stubEnv('BOB_SELF_HOSTED_BASE_URL', 'http://nim.invalid:8000/v1');
      vi.stubEnv('BOB_MEMORY_EXTRACT_MODEL', 'openai/gpt-4o');
      vi.stubEnv('AI_GATEWAY_API_KEY', 'synthetic-gateway-key');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      vi.stubEnv('BOB_EVAL_SPEND_CAP_USD', '0.005');
      recordingFetch('{"ops":[]}');
      const { createMemoryExtractor } = await import('../src/memory-extractor.ts');
      await expect(createMemoryExtractor()(extractInput)).rejects.toThrow(/spend cap/);
      expect(gateway.paths.some((path) => path.includes('/language-model'))).toBe(true);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('sends the eval judge to the Gateway, not the NIM chat provider', async () => {
    const gateway = await startFakeGateway('{"score":0.75,"rationale":"ok"}', 0.001);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'nim');
      vi.stubEnv('BOB_CHAT_MODEL', 'Qwen/Qwen3-8B');
      vi.stubEnv('BOB_SELF_HOSTED_BASE_URL', 'http://nim.invalid:8000/v1');
      vi.stubEnv('AI_GATEWAY_API_KEY', 'synthetic-gateway-key');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      const urls = recordingFetch('{"score":0.75,"rationale":"ok"}');
      const { judge: freshJudge } = await import('../src/eval-judge.ts');
      const result = await freshJudge({ criteria: 'helpful', input: 'q', output: 'a' });
      expect(result.score).toBe(0.75);
      expect(gateway.paths.some((path) => path.includes('/language-model'))).toBe(true);
      expect(urls.some((url) => url.includes('nim.invalid'))).toBe(false);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('sends the eval judge to the Gateway, not the Google chat provider', async () => {
    const gateway = await startFakeGateway('{"score":0.75,"rationale":"ok"}', 0.001);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'google');
      vi.stubEnv('BOB_CHAT_MODEL', 'gemini-2.5-flash');
      vi.stubEnv('GEMINI_API_KEY', 'synthetic-google-key');
      vi.stubEnv('BOB_GOOGLE_BASE_URL', 'http://google.invalid/v1beta');
      vi.stubEnv('AI_GATEWAY_API_KEY', 'synthetic-gateway-key');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      const urls = recordingFetch('{"score":0.75,"rationale":"ok"}');
      const { judge: freshJudge } = await import('../src/eval-judge.ts');
      const result = await freshJudge({ criteria: 'helpful', input: 'q', output: 'a' });
      expect(result.score).toBe(0.75);
      expect(gateway.paths.some((path) => path.includes('/language-model'))).toBe(true);
      expect(urls.some((url) => url.includes('google.invalid'))).toBe(false);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('sends the eval judge to local Ollama when BOB_CHAT_PROVIDER=ollama', async () => {
    const gateway = await startFakeGateway('{"score":0.75,"rationale":"ok"}', 0.001);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'ollama');
      vi.stubEnv('BOB_CHAT_MODEL', 'qwen3:8b');
      vi.stubEnv('BOB_OLLAMA_BASE_URL', 'http://ollama.invalid:11435');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      const urls = recordingFetch('{"score":0.75,"rationale":"ok"}');
      const { judge: freshJudge } = await import('../src/eval-judge.ts');
      const result = await freshJudge({ criteria: 'helpful', input: 'q', output: 'a' });
      expect(result.score).toBe(0.75);
      expect(urls).toEqual([expect.stringContaining('ollama.invalid:11435/api/chat')]);
      expect(gateway.paths).toEqual([]);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });

  it('meters a Gateway judge call against BOB_EVAL_SPEND_CAP_USD', async () => {
    const gateway = await startFakeGateway('{"score":0.75,"rationale":"ok"}', 0.01);
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'nim');
      vi.stubEnv('BOB_CHAT_MODEL', 'Qwen/Qwen3-8B');
      vi.stubEnv('BOB_SELF_HOSTED_BASE_URL', 'http://nim.invalid:8000/v1');
      vi.stubEnv('AI_GATEWAY_API_KEY', 'synthetic-gateway-key');
      vi.stubEnv('BOB_GATEWAY_BASE_URL', gateway.url);
      vi.stubEnv('BOB_EVAL_SPEND_CAP_USD', '0.005');
      recordingFetch('{"score":0.75,"rationale":"ok"}');
      const { judge: freshJudge } = await import('../src/eval-judge.ts');
      const { currentSpendUsd } = await import('../src/spend-cap.ts');
      await expect(freshJudge({ criteria: 'helpful', input: 'q', output: 'a' })).rejects.toMatchObject({ name: 'JudgeError' });
      expect(currentSpendUsd()).toBeGreaterThan(0.005);
      expect(gateway.paths.some((path) => path.includes('/language-model'))).toBe(true);
    } finally {
      await gateway.close();
      vi.unstubAllEnvs();
    }
  });
});

describe('Ollama tool call ids', () => {
  it('gives every tool call a unique id across the steps of one turn', async () => {
    let calls = 0;
    const toolCall = { function: { name: 'getTime', arguments: { timeZone: 'UTC' } } };
    const fakeFetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ model: 'qwen3:8b', message: { role: 'assistant', content: '', tool_calls: [toolCall, toolCall] }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 2 });
      }
      if (calls === 2) {
        return jsonResponse({ model: 'qwen3:8b', message: { role: 'assistant', content: '', tool_calls: [toolCall] }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 2 });
      }
      return jsonResponse({ model: 'qwen3:8b', message: { role: 'assistant', content: 'It is noon UTC.' }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 2 });
    }) as typeof globalThis.fetch;
    const model = createOllamaModel({ modelId: 'qwen3:8b', fetch: fakeFetch });
    const result = await generateText({
      model,
      prompt: 'What time is it?',
      stopWhen: stepCountIs(3),
      tools: {
        getTime: tool({
          description: 'Get the time.',
          inputSchema: z.object({ timeZone: z.string() }),
          execute: async () => '12:00',
        }),
      },
    });
    const ids = result.steps.flatMap((step) => step.toolCalls.map((call) => call.toolCallId));
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => id.startsWith('ollama_call_'))).toBe(true);
    expect(result.text).toBe('It is noon UTC.');
  });
});

describe('agents import with a bad provider config', () => {
  it('imports with BOB_CHAT_PROVIDER=bogus and exports the provider failing model unchanged when no spend cap is set', async () => {
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'bogus');
      const agents = await import('../src/agents.ts');
      const provider = await import('../src/provider.ts');
      expect(agents.chatModel).toBe(provider.chatModel);
      await expect(generateText({ model: agents.chatModel, prompt: 'hi', maxRetries: 0 })).rejects.toThrow(/BOB_CHAT_PROVIDER must be one of/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('wraps the provider chat model only when BOB_EVAL_SPEND_CAP_USD is set', async () => {
    try {
      vi.resetModules();
      clearEvalEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'bogus');
      vi.stubEnv('BOB_EVAL_SPEND_CAP_USD', '1');
      const agents = await import('../src/agents.ts');
      const provider = await import('../src/provider.ts');
      expect(agents.chatModel).not.toBe(provider.chatModel);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
