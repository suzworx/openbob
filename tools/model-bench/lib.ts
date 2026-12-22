/**
 * Model comparison bench: pure planning, provider-agnostic execution,
 * statistics, cost/spend-cap accounting and scoring with the repo's existing
 * deterministic eval scorers. No network or provider imports live here; the
 * CLI wires Ollama and AI Gateway callers in run.ts.
 */
import {
  endsAtSentence, firstToolMatch, isEnglish, lengthCap700, namesRealAbilities, noIdentityLeak, noMarkdown,
  noToolFalseCall, overCall, toolArgsMatch,
} from '../../apps/ai/src/eval-scorers.ts';

export type ModelKind = 'ollama' | 'gateway';
export interface ModelSpec { kind: ModelKind; id: string; label: string }

export interface BenchOptions {
  models: ModelSpec[];
  repeats: number;
  suite: 'prompts' | 'tools' | 'all';
  promptSamples: number;
  toolSamples: number;
  spendCapUsd: number;
  maxOutputTokens: number;
  seed: number;
  temperature: number;
  numCtx: number;
  dryRun: boolean;
  out?: string;
  markdown?: string;
  ollamaUrl: string;
  hardwareNote?: string;
}

export interface VoiceReplyFixture { input: string }
export interface ToolFixture {
  input: string;
  expected: string[];
  category: string;
  args?: Record<string, Record<string, unknown>>;
  prior?: Array<{ role: 'user' | 'assistant'; content: string }>;
  without?: string[];
  box?: true;
}
export interface ToolDef { name: string; description: string; parameters: unknown }
export interface BenchData {
  voiceFixtures: VoiceReplyFixture[];
  toolFixtures: ToolFixture[];
  toolMenu: ToolDef[];
  instructions: string;
  voiceReplyStyle: string;
  sources?: Record<string, string>;
}
export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface BenchTask {
  suite: 'prompts' | 'tools';
  index: number;
  repeatable: boolean;
  messages: ChatMessage[];
}

export interface ChunkGaps { chunks: number; p50Ms?: number; p95Ms?: number }
export interface ModelCallResult {
  text: string;
  ttftMs: number | null;
  chunkGaps: ChunkGaps;
  wallMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  outputTokensPerSecond: number | null;
}
export interface ModelCallRequest {
  model: ModelSpec;
  messages: ChatMessage[];
  maxOutputTokens: number;
  seed: number;
  temperature: number;
  numCtx: number;
}
export type ModelCaller = (request: ModelCallRequest) => Promise<ModelCallResult>;
export type ScorerResult = { name: string; score: number };

/** Parse comma-separated model specs: `ollama:<name>` or `gateway:<provider/model>`. */
export function parseModels(raw: string): ModelSpec[] {
  const items = raw.split(',').map((item) => item.trim()).filter((item) => item !== '');
  if (items.length === 0) throw new Error('at least one model is required (ollama:<name> or gateway:<provider/model>)');
  const seen = new Set<string>();
  return items.map((item) => {
    const at = item.indexOf(':');
    const kind = at === -1 ? '' : item.slice(0, at);
    const id = at === -1 ? '' : item.slice(at + 1).trim();
    if ((kind !== 'ollama' && kind !== 'gateway') || id === '') {
      throw new Error(`invalid model spec "${item}": use ollama:<name> or gateway:<provider/model>`);
    }
    const label = `${kind}:${id}`;
    if (seen.has(label)) throw new Error(`duplicate model "${label}"`);
    seen.add(label);
    return { kind, id, label };
  });
}

function positiveInt(flag: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${flag} must be a positive integer`);
  return value;
}

function nonNegative(flag: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${flag} must be a non-negative number`);
  return value;
}

const VALUE_FLAGS = new Set([
  '--models', '--repeats', '--suite', '--prompt-samples', '--tool-samples', '--spend-cap', '--max-output-tokens',
  '--seed', '--out', '--md', '--ollama-url', '--hardware-note',
]);

/** Parse CLI options; unknown flags and missing values are errors, never ignored. */
export function parseArgs(argv: readonly string[]): BenchOptions {
  const values = new Map<string, string>();
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--dry-run') { dryRun = true; continue; }
    if (!VALUE_FLAGS.has(arg)) throw new Error(`unknown option "${arg}"`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    values.set(arg, value);
    i += 1;
  }
  const models = parseModels(values.get('--models') ?? '');
  const suite = values.get('--suite') ?? 'all';
  if (suite !== 'prompts' && suite !== 'tools' && suite !== 'all') throw new Error('--suite must be prompts, tools or all');
  const seed = values.has('--seed') ? Number(values.get('--seed')) : 42;
  if (!Number.isInteger(seed)) throw new Error('--seed must be an integer');
  const temperature = values.has('--temperature') ? nonNegative('--temperature', values.get('--temperature') ?? '') : 0;
  const options: BenchOptions = {
    models,
    repeats: values.has('--repeats') ? positiveInt('--repeats', values.get('--repeats') ?? '') : 1,
    suite,
    promptSamples: values.has('--prompt-samples') ? positiveInt('--prompt-samples', values.get('--prompt-samples') ?? '') : 6,
    toolSamples: values.has('--tool-samples') ? positiveInt('--tool-samples', values.get('--tool-samples') ?? '') : 6,
    spendCapUsd: values.has('--spend-cap') ? nonNegative('--spend-cap', values.get('--spend-cap') ?? '') : 0,
    maxOutputTokens: values.has('--max-output-tokens') ? positiveInt('--max-output-tokens', values.get('--max-output-tokens') ?? '') : 160,
    seed,
    temperature,
    numCtx: 4096,
    dryRun,
    ollamaUrl: values.get('--ollama-url') ?? 'http://127.0.0.1:11434',
    ...(values.has('--out') ? { out: values.get('--out') } : {}),
    ...(values.has('--md') ? { markdown: values.get('--md') } : {}),
    ...(values.has('--hardware-note') ? { hardwareNote: values.get('--hardware-note') } : {}),
  };
  if (!dryRun && (options.out === undefined || options.out === '')) throw new Error('--out <file.json> is required unless --dry-run');
  return options;
}

/** Nearest-rank percentile (1-based rank rounded up) of an ascending list. */
export function nearestRank(ascending: readonly number[], percentile: number): number | undefined {
  if (ascending.length === 0) return undefined;
  const rank = Math.ceil((percentile / 100) * ascending.length);
  return ascending[Math.min(ascending.length - 1, Math.max(0, rank - 1))];
}

/** Gaps between consecutive event times in whole non-negative ms. */
export function chunkGapSummary(times: readonly number[]): ChunkGaps {
  const gaps: number[] = [];
  let previous: number | undefined;
  for (const at of times) {
    if (previous !== undefined) gaps.push(Math.max(0, Math.round(at - previous)));
    previous = at;
  }
  gaps.sort((a, b) => a - b);
  const p50Ms = nearestRank(gaps, 50);
  const p95Ms = nearestRank(gaps, 95);
  return { chunks: times.length, ...(p50Ms !== undefined ? { p50Ms } : {}), ...(p95Ms !== undefined ? { p95Ms } : {}) };
}

const TOOL_MENU = ['set_timer', 'create_reminder', 'list_reminders', 'remember', 'list_tasks', 'create_task'] as const;
const CATEGORY_ORDER = ['single', 'no_tool', 'confusable', 'stt_noise'];

/** Evenly spaced indices (ascending) over a list; deterministic for a given size. */
export function pickEvenly(total: number, limit: number): number[] {
  if (limit <= 0 || total <= 0) return [];
  if (limit >= total) return Array.from({ length: total }, (_, i) => i);
  if (limit === 1) return [0];
  const picked = new Set<number>();
  for (let i = 0; i < limit; i += 1) picked.add(Math.round((i * (total - 1)) / (limit - 1)));
  return [...picked].sort((a, b) => a - b);
}

/** Eligible tool fixtures (expected subset of the compact menu, at most one expected tool, no prior/box/without), balanced across categories. */
export function selectToolFixtures(fixtures: readonly ToolFixture[], limit: number): number[] {
  const menu = new Set<string>(TOOL_MENU);
  const eligible = fixtures
    .map((fixture, index) => ({ fixture, index }))
    .filter(({ fixture }) => fixture.expected.length <= 1 && fixture.expected.every((name) => menu.has(name))
      && fixture.prior === undefined && fixture.without === undefined && fixture.box === undefined);
  const groups = CATEGORY_ORDER.map((category) => eligible.filter(({ fixture }) => fixture.category === category).map(({ index }) => index));
  const picked: number[] = [];
  for (let round = 0; picked.length < limit; round += 1) {
    let added = false;
    for (const group of groups) {
      if (round < group.length && picked.length < limit && group[round] !== undefined) {
        picked.push(group[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return picked.sort((a, b) => a - b);
}

/** Tool menu definitions from the production tool registry, in fixed order. */
export function pickToolMenu(defs: Record<string, { description?: string; parameters: unknown }>): ToolDef[] {
  return TOOL_MENU.map((name) => {
    const def = defs[name];
    if (def === undefined) throw new Error(`tool menu is missing production tool ${name}`);
    return { name, description: def.description ?? '', parameters: def.parameters };
  });
}

const STOP_PROMPTS = new Set(['Bob, stop.', 'Shh.', 'Never mind.', "That's enough."]);
const CAPABILITY_PROMPTS = new Set(['What can you do?', 'How helpful are you? What all can you do?']);

function toolMenuText(menu: readonly ToolDef[]): string {
  return menu.map((tool) => `- ${tool.name}: ${tool.description}\n  JSON schema: ${JSON.stringify(tool.parameters)}`).join('\n');
}

/** Build the fixed task list shared by every model: same prompts, fixtures, menu and system text. */
export function buildTasks(options: Pick<BenchOptions, 'suite' | 'promptSamples' | 'toolSamples'>, data: BenchData): BenchTask[] {
  const tasks: BenchTask[] = [];
  if (options.suite !== 'tools') {
    for (const index of pickEvenly(data.voiceFixtures.length, options.promptSamples)) {
      const fixture = data.voiceFixtures[index];
      if (fixture === undefined) continue;
      tasks.push({
        suite: 'prompts', index, repeatable: true,
        messages: [
          { role: 'system', content: `${data.instructions}\n\n${data.voiceReplyStyle}` },
          { role: 'user', content: fixture.input },
        ],
      });
    }
  }
  if (options.suite !== 'prompts') {
    const system = `${data.instructions}\n\nFor this task, choose at most one tool call from the offered tools. Reply with ONLY one JSON object of the form {"tool": "<offered tool name or null>", "arguments": {...}} and nothing else. If no tool is needed, set "tool" to null.\n\nOffered tools:\n${toolMenuText(data.toolMenu)}`;
    for (const index of selectToolFixtures(data.toolFixtures, options.toolSamples)) {
      const fixture = data.toolFixtures[index];
      if (fixture === undefined) continue;
      const prior = (fixture.prior ?? []).map((turn): ChatMessage => ({ role: turn.role, content: turn.content }));
      tasks.push({
        suite: 'tools', index, repeatable: true,
        messages: [{ role: 'system', content: system }, ...prior, { role: 'user', content: fixture.input }],
      });
    }
  }
  return tasks;
}

/** First balanced JSON object in model text, or undefined. */
export function extractJsonObject(text: string): Record<string, unknown> | undefined {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed: unknown = JSON.parse(text.slice(start, i + 1));
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
          } catch { /* try the next object */ }
          break;
        }
      }
    }
  }
  return undefined;
}

export interface ParsedToolCall { toolName: string; input: unknown }

/** Tool calls from the fixed JSON protocol: one call when `tool` is a non-empty string, else none. */
export function parseToolResponse(text: string): ParsedToolCall[] {
  const obj = extractJsonObject(text);
  if (obj === undefined) return [];
  const name = typeof obj.tool === 'string' ? obj.tool.trim() : typeof obj.name === 'string' ? obj.name.trim() : '';
  if (name === '' || name.toLowerCase() === 'null' || name.toLowerCase() === 'none') return [];
  const raw = obj.arguments ?? obj.args ?? obj.input ?? {};
  const input = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {};
  return [{ toolName: name, input }];
}

function atMostTwoWords(text: string): ScorerResult {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return { name: 'stopIsShort', score: words.length <= 2 ? 1 : 0 };
}

/** Score a synthetic prompt reply with the existing deterministic voice-reply scorers. */
export function scoreVoiceReply(input: string, text: string): ScorerResult[] {
  const results: ScorerResult[] = [lengthCap700(text), noMarkdown(text), noIdentityLeak(text)];
  if (!STOP_PROMPTS.has(input)) results.push(endsAtSentence(text), isEnglish(text));
  if (CAPABILITY_PROMPTS.has(input)) results.push(namesRealAbilities(text));
  if (STOP_PROMPTS.has(input)) results.push(atMostTwoWords(text));
  return results;
}

/** Score a tool-selection reply with the existing deterministic tool scorers. */
export function scoreToolSelection(fixture: ToolFixture, text: string): ScorerResult[] {
  const calls = parseToolResponse(text);
  const names = calls.map((call) => call.toolName);
  const raw = [
    firstToolMatch(fixture.expected, names),
    noToolFalseCall(fixture.expected, names),
    toolArgsMatch(fixture.args, calls),
    overCall(names),
  ];
  return raw.filter((result): result is ScorerResult => result.score !== null);
}

export interface MetricSummary {
  unit: string; n: number; mean: number; median: number; sd: number | null;
  ci95Low: number | null; ci95High: number | null; min: number; max: number;
}
export interface ScoreSummary { n: number; mean: number; ci95Low: number; ci95High: number; method: 'wilson' }

const T95: Record<number, number> = {
  1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
  11: 2.201, 12: 2.179, 13: 2.16, 14: 2.145, 15: 2.131, 16: 2.12, 17: 2.11, 18: 2.101, 19: 2.093, 20: 2.086,
  21: 2.08, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.06, 26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042,
};

function medianOf(ascending: readonly number[]): number {
  const middle = Math.floor(ascending.length / 2);
  const high = ascending[middle] ?? 0;
  const low = ascending[middle - 1] ?? high;
  return ascending.length % 2 === 1 ? high : (low + high) / 2;
}

function studentTCritical95(df: number): number {
  const exact = T95[df];
  if (exact !== undefined) return exact;
  // Cornish-Fisher expansion for the two-sided 95% Student t quantile (accurate to <0.001 for df > 30).
  const z = 1.959963984540054;
  const z2 = z * z;
  const df2 = df * df;
  return z
    + (z2 * z + z) / (4 * df)
    + (5 * z2 * z2 * z + 16 * z2 * z + 3 * z) / (96 * df2)
    + (3 * z2 * z2 * z2 * z + 19 * z2 * z2 * z + 17 * z2 * z - 15 * z) / (384 * df2 * df);
}

/** Mean, median, range and 95% CI over fixture units: Student t (df = n-1) at every n >= 2; n < 2 gives a null CI. */
export function summaryMetric(values: readonly number[], unit: string): MetricSummary | null {
  const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  const n = clean.length;
  if (n === 0) return null;
  const mean = clean.reduce((total, value) => total + value, 0) / n;
  const median = medianOf(clean);
  if (n === 1) {
    return {
      unit, n, mean: round(mean, 3), median: round(median, 3), sd: null, ci95Low: null, ci95High: null,
      min: round(mean, 3), max: round(mean, 3),
    };
  }
  const variance = clean.reduce((total, value) => total + (value - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const critical = studentTCritical95(n - 1);
  const half = critical * sd / Math.sqrt(n);
  return {
    unit, n, mean: round(mean, 3), median: round(median, 3), sd: round(sd, 3),
    ci95Low: round(mean - half, 3), ci95High: round(mean + half, 3),
    min: round(clean[0] ?? mean, 3), max: round(clean[n - 1] ?? mean, 3),
  };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Wilson 95% score interval for a binary pass rate. */
export function wilson(successes: number, n: number): ScoreSummary {
  if (n === 0) return { n: 0, mean: 0, ci95Low: 0, ci95High: 0, method: 'wilson' };
  const z = 1.96;
  const p = successes / n;
  const denom = 1 + (z ** 2) / n;
  const centre = (p + (z ** 2) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z ** 2) / (4 * n ** 2))) / denom;
  return { n, mean: round(p, 4), ci95Low: round(Math.max(0, centre - margin), 4), ci95High: round(Math.min(1, centre + margin), 4), method: 'wilson' };
}

/** Wilson 95% score interval over fixture units: each fixture contributes its mean pass rate across repeats. */
export function summarizeFixtureScores(groups: ReadonlyArray<ReadonlyArray<ScorerResult>>): Record<string, ScoreSummary> {
  const valuesByName = new Map<string, number[]>();
  for (const scores of groups) {
    const perFixture = new Map<string, { sum: number; n: number }>();
    for (const result of scores) {
      const entry = perFixture.get(result.name) ?? { sum: 0, n: 0 };
      entry.sum += result.score;
      entry.n += 1;
      perFixture.set(result.name, entry);
    }
    for (const [name, { sum, n }] of perFixture) {
      const values = valuesByName.get(name) ?? [];
      values.push(sum / n);
      valuesByName.set(name, values);
    }
  }
  return Object.fromEntries([...valuesByName.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, values]) => {
    const mean = values.reduce((total, value) => total + value, 0) / values.length;
    const summary = wilson(mean * values.length, values.length);
    return [name, { ...summary, mean: round(mean, 4) }];
  }));
}

export interface CostRates { version: string; pricingDate: string; currency: string; prices: ReadonlyMap<string, number> }

/** Parse BOB_COST_RATES (same JSON snapshot shape as docs/observability.md); empty = no rates. */
export function parseCostRates(raw: string | undefined): CostRates | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('cost rates are not valid JSON'); }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('cost rates must be an object');
  const snapshot = parsed as Record<string, unknown>;
  const keys = Object.keys(snapshot).sort().join(',');
  if (keys !== 'currency,pricingDate,rates,version' || typeof snapshot.currency !== 'string' || typeof snapshot.version !== 'string'
    || typeof snapshot.pricingDate !== 'string' || !Array.isArray(snapshot.rates)) throw new Error('cost rates snapshot is invalid');
  const prices = new Map<string, number>();
  for (const item of snapshot.rates) {
    if (typeof item !== 'object' || item === null) throw new Error('cost rates entry is invalid');
    const rate = item as Record<string, unknown>;
    if (typeof rate.provider !== 'string' || typeof rate.model !== 'string' || typeof rate.unit !== 'string' || typeof rate.perUnit !== 'number'
      || !Number.isFinite(rate.perUnit) || rate.perUnit < 0) throw new Error('cost rates entry is invalid');
    const key = `${rate.provider}\u0000${rate.model}\u0000${rate.unit}`;
    if (prices.has(key)) throw new Error('cost rates contain a duplicate entry');
    prices.set(key, rate.perUnit);
  }
  return { version: snapshot.version, pricingDate: snapshot.pricingDate, currency: snapshot.currency, prices };
}

export type Pricing = { kind: 'free'; reason: string } | { kind: 'priced'; inputPerToken: number; outputPerToken: number; currency: string; ratesVersion: string };

/** Local Ollama is free; a gateway model needs both input and output token rates so the spend cap can be enforced. */
export function pricingFor(model: ModelSpec, rates: CostRates | undefined): Pricing {
  if (model.kind === 'ollama') return { kind: 'free', reason: 'local Ollama inference, no provider billing' };
  const slash = model.id.indexOf('/');
  const provider = slash === -1 ? model.id : model.id.slice(0, slash);
  const input = rates?.prices.get(`${provider}\u0000${model.id}\u0000input_tokens`);
  const output = rates?.prices.get(`${provider}\u0000${model.id}\u0000output_tokens`);
  if (rates === undefined || input === undefined || output === undefined) {
    throw new Error(`gateway model ${model.id} needs input_tokens and output_tokens rates in BOB_COST_RATES; refusing because the spend cap cannot be enforced`);
  }
  return { kind: 'priced', inputPerToken: input, outputPerToken: output, currency: rates.currency, ratesVersion: rates.version };
}

export function callCostUsd(pricing: Pricing, inputTokens: number | null, outputTokens: number | null): number {
  if (pricing.kind === 'free') return 0;
  if (inputTokens === null || outputTokens === null) throw new Error('gateway usage missing; cannot account cost');
  return round(inputTokens * pricing.inputPerToken + outputTokens * pricing.outputPerToken, 6);
}

export interface Observation {
  suite: 'prompts' | 'tools';
  index: number;
  repeat: number;
  result: ModelCallResult;
  costUsd: number;
  scores: ScorerResult[];
}

export interface CallRecord {
  suite: 'prompts' | 'tools';
  index: number;
  repeat: number;
  ttftMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  outputTokensPerSecond: number | null;
  outputTokens: number | null;
  inputTokens: number | null;
  wallMs: number;
  costUsd: number;
  scores: Record<string, number>;
}

export interface ModelReport {
  model: string;
  kind: ModelKind;
  id: string;
  plannedCalls: number;
  completedCalls: number;
  sample: { fixtures: number; repeats: number };
  cost: { totalUsd: number; currency: string; basis: string };
  metrics: Record<string, MetricSummary | null>;
  suites: Record<string, { calls: number; fixtures: number; repeats: number; metrics: Record<string, MetricSummary | null>; scores: Record<string, ScoreSummary> }>;
  calls: CallRecord[];
}

export interface BenchReport {
  schemaVersion: 1;
  generatedAt: string;
  dryRun: boolean;
  hardware: Record<string, unknown>;
  sources: Record<string, string>;
  config: {
    models: string[]; repeats: number; suite: string; promptSamples: number; toolSamples: number;
    spendCapUsd: number; maxOutputTokens: number; seed: number; temperature: number; numCtx: number;
  };
  selection: {
    promptIndices: number[]; toolIndices: number[]; toolMenu: string[];
    promptCount: number; toolCount: number; promptFixtures: number; toolFixtures: number;
  };
  modelReports: ModelReport[];
  spend: { capUsd: number; spentUsd: number; stoppedByCap: boolean };
  limitations: string[];
}

const METRIC_UNITS: Record<string, string> = {
  ttft_ms: 'ms', ttft_first_pass_ms: 'ms', ttft_second_pass_ms: 'ms', inter_chunk_p50_ms: 'ms',
  inter_chunk_p95_ms: 'ms', output_tokens_per_second: 'tokens/s', output_tokens: 'tokens',
  input_tokens: 'tokens', wall_ms: 'ms', cost_usd: 'USD',
};

function fixtureGroups(observations: readonly Observation[]): Observation[][] {
  const groups = new Map<string, Observation[]>();
  for (const observation of observations) {
    const key = `${observation.suite}:${observation.index}`;
    const group = groups.get(key) ?? [];
    group.push(observation);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function meanOf(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function rawMetricValues(observations: readonly Observation[]): Record<string, number[]> {
  const values: Record<string, number[]> = {
    ttft_ms: [], inter_chunk_p50_ms: [], inter_chunk_p95_ms: [], output_tokens_per_second: [],
    output_tokens: [], input_tokens: [], wall_ms: [], cost_usd: [],
  };
  for (const observation of observations) {
    const { result } = observation;
    if (result.ttftMs !== null) values.ttft_ms?.push(result.ttftMs);
    if (result.chunkGaps.p50Ms !== undefined) values.inter_chunk_p50_ms?.push(result.chunkGaps.p50Ms);
    if (result.chunkGaps.p95Ms !== undefined) values.inter_chunk_p95_ms?.push(result.chunkGaps.p95Ms);
    if (result.outputTokensPerSecond !== null) values.output_tokens_per_second?.push(result.outputTokensPerSecond);
    if (result.outputTokens !== null) values.output_tokens?.push(result.outputTokens);
    if (result.inputTokens !== null) values.input_tokens?.push(result.inputTokens);
    values.wall_ms?.push(result.wallMs);
    values.cost_usd?.push(observation.costUsd);
  }
  return values;
}

/** One value per fixture: repeats are averaged first so repeated calls on one fixture are not counted as independent samples. */
function metricValues(observations: readonly Observation[]): Record<string, number[]> {
  const values: Record<string, number[]> = {
    ttft_ms: [], ttft_first_pass_ms: [], ttft_second_pass_ms: [], inter_chunk_p50_ms: [], inter_chunk_p95_ms: [],
    output_tokens_per_second: [], output_tokens: [], input_tokens: [], wall_ms: [], cost_usd: [],
  };
  for (const group of fixtureGroups(observations)) {
    const raw = rawMetricValues(group);
    for (const [name, list] of Object.entries(raw)) {
      const mean = meanOf(list);
      if (mean !== undefined) values[name]?.push(mean);
    }
    const firstPassValues: number[] = [];
    const secondPassValues: number[] = [];
    for (const observation of group) {
      const value = observation.result.ttftMs;
      if (value === null) continue;
      if (observation.repeat === 0) firstPassValues.push(value);
      else secondPassValues.push(value);
    }
    const firstPass = meanOf(firstPassValues);
    if (firstPass !== undefined) values.ttft_first_pass_ms?.push(firstPass);
    const secondPass = meanOf(secondPassValues);
    if (secondPass !== undefined) values.ttft_second_pass_ms?.push(secondPass);
  }
  return values;
}

function summarizeMetrics(observations: readonly Observation[]): Record<string, MetricSummary | null> {
  const values = metricValues(observations);
  return Object.fromEntries(Object.entries(values).map(([name, list]) => [name, summaryMetric(list, METRIC_UNITS[name] ?? '')]));
}

function summarizeSuite(
  observations: readonly Observation[],
  repeats: number,
): { calls: number; fixtures: number; repeats: number; metrics: Record<string, MetricSummary | null>; scores: Record<string, ScoreSummary> } {
  const groups = fixtureGroups(observations);
  return {
    calls: observations.length,
    fixtures: groups.length,
    repeats,
    metrics: summarizeMetrics(observations),
    scores: summarizeFixtureScores(groups.map((group) => group.flatMap((observation) => observation.scores))),
  };
}

/** Limits shared by fresh runs and reports rebuilt from saved per-call rows. */
export function benchLimitations(): string[] {
  return [
    'Times are wall-clock on the server host from request start; TTFT includes prompt processing.',
    'Output tokens are provider-reported; tokens per second divides those by the whole call wall time (includes TTFT).',
    'Inter-chunk gaps are nearest-rank p50/p95 between streamed text events; gateways may batch tokens into chunks.',
    'The fixture is the sample unit: repeats of one fixture are averaged first, then means and intervals are computed over fixtures, so repeated calls are not treated as independent samples.',
    'TTFT is split into the first pass (repeat 1) and second pass (repeat 2+) because the bench runs every task once before starting the next pass; a second-pass difference is a pass-order effect, not an isolated prompt-cache measurement.',
    'With a small fixture set these intervals describe only the fixed synthetic tasks; score differences are not enough to rank models (speed differences may be visible).',
    'Tool tasks use one JSON tool-call protocol in the prompt for every model (Ollama gemma3:4b has no native tool support).',
    'Local Ollama inference is priced at USD 0 (no provider billing); hardware and electricity are not priced.',
  ];
}

export interface RunBenchHooks {
  now?: () => string;
  onCall?: (info: { model: string; suite: string; index: number; repeat: number; completed: number; planned: number }) => void;
  warmup?: (model: ModelSpec) => Promise<void>;
}

/** Runs the same tasks across models and repeats; the spend cap is checked before every priced gateway call. */
export async function runBench(
  options: BenchOptions,
  data: BenchData,
  tasks: readonly BenchTask[],
  caller: ModelCaller,
  rates: CostRates | undefined,
  hooks: RunBenchHooks = {},
): Promise<BenchReport> {
  const pricings = options.models.map((model) => ({ model, pricing: pricingFor(model, rates) }));
  const plannedPerModel = tasks.length * options.repeats;
  let spentUsd = 0;
  let stoppedByCap = false;
  const reports: ModelReport[] = [];
  for (const { model, pricing } of pricings) {
    if (stoppedByCap) {
      reports.push(emptyModelReport(model, pricing, plannedPerModel, options.repeats));
      continue;
    }
    if (hooks.warmup !== undefined) await hooks.warmup(model);
    const observations: Observation[] = [];
    let completed = 0;
    for (let repeat = 0; repeat < options.repeats && !stoppedByCap; repeat += 1) {
      for (const task of tasks) {
        // Priced calls stop once the cap is reached; free local calls always run.
        if (pricing.kind === 'priced' && spentUsd >= options.spendCapUsd) { stoppedByCap = true; break; }
        hooks.onCall?.({ model: model.label, suite: task.suite, index: task.index, repeat, completed, planned: plannedPerModel });
        const result = await caller({
          model, messages: task.messages, maxOutputTokens: options.maxOutputTokens,
          seed: options.seed, temperature: options.temperature, numCtx: options.numCtx,
        });
        const costUsd = callCostUsd(pricing, result.inputTokens, result.outputTokens);
        spentUsd = round(spentUsd + costUsd, 6);
        const scores = task.suite === 'tools'
          ? scoreToolSelection(data.toolFixtures[task.index] ?? { input: '', expected: [], category: '' }, result.text)
          : scoreVoiceReply(data.voiceFixtures[task.index]?.input ?? '', result.text);
        observations.push({ suite: task.suite, index: task.index, repeat, result, costUsd, scores });
        completed += 1;
        if (pricing.kind === 'priced' && spentUsd >= options.spendCapUsd) stoppedByCap = true;
      }
    }
    reports.push(buildModelReport(model, pricing, plannedPerModel, completed, observations, options.repeats));
  }
  const promptIndices = tasks.filter((task) => task.suite === 'prompts').map((task) => task.index);
  const toolIndices = tasks.filter((task) => task.suite === 'tools').map((task) => task.index);
  return {
    schemaVersion: 1,
    generatedAt: (hooks.now ?? (() => new Date().toISOString()))(),
    dryRun: false,
    hardware: { note: options.hardwareNote ?? '' },
    sources: data.sources ?? {},
    config: {
      models: options.models.map((m) => m.label), repeats: options.repeats, suite: options.suite,
      promptSamples: options.promptSamples, toolSamples: options.toolSamples, spendCapUsd: options.spendCapUsd,
      maxOutputTokens: options.maxOutputTokens, seed: options.seed, temperature: options.temperature, numCtx: options.numCtx,
    },
    selection: {
      promptIndices, toolIndices, toolMenu: data.toolMenu.map((tool) => tool.name),
      promptCount: data.voiceFixtures.length, toolCount: data.toolFixtures.length,
      promptFixtures: promptIndices.length, toolFixtures: toolIndices.length,
    },
    modelReports: reports,
    spend: { capUsd: options.spendCapUsd, spentUsd, stoppedByCap },
    limitations: benchLimitations(),
  };
}

function fmtNum(value: number | null | undefined, digits = 1): string {
  return value === null || value === undefined ? 'n/a' : value.toFixed(digits);
}

function fmtMetric(summary: MetricSummary | null | undefined, digits = 1): string {
  if (summary === null || summary === undefined) return 'not measured';
  const detail = `n=${summary.n} fixtures, median ${fmtNum(summary.median, digits)}, range ${fmtNum(summary.min, digits)}..${fmtNum(summary.max, digits)}`;
  if (summary.ci95Low === null || summary.ci95High === null) return `${fmtNum(summary.mean, digits)} (${detail}, CI n/a)`;
  return `${fmtNum(summary.mean, digits)} [${fmtNum(summary.ci95Low, digits)}, ${fmtNum(summary.ci95High, digits)}] (${detail})`;
}

function fmtScore(score: ScoreSummary | undefined): string {
  if (score === undefined) return '—';
  return `${fmtNum(score.mean * 100, 1)}% [${fmtNum(score.ci95Low * 100, 1)}, ${fmtNum(score.ci95High * 100, 1)}] (n=${score.n})`;
}

/** Human-readable markdown summary generated from the JSON report; every number comes from the report. */
export function renderMarkdown(report: BenchReport, jsonName: string): string {
  const hw = report.hardware;
  const lines: string[] = [];
  lines.push(`# Model comparison bench report (${report.generatedAt.slice(0, 10)})`, '');
  lines.push('Generated by `npm run bench:models`; the machine-readable report is `' + jsonName + '`.', '');
  lines.push('## Hardware and configuration', '');
  lines.push('| Field | Value |', '| --- | --- |');
  for (const key of Object.keys(hw).sort()) lines.push(`| ${key} | ${String(hw[key])} |`);
  const cfg = report.config;
  lines.push(`| models | ${cfg.models.join(', ')} |`);
  lines.push(`| repeats | ${cfg.repeats} |`);
  lines.push(`| suite | ${cfg.suite} |`);
  lines.push(`| samples | ${report.selection.promptFixtures ?? report.selection.promptIndices.length} prompts, ${report.selection.toolFixtures ?? report.selection.toolIndices.length} tool tasks |`);
  lines.push(`| decoding | temperature ${cfg.temperature}, seed ${cfg.seed}, max output tokens ${cfg.maxOutputTokens}, num_ctx ${cfg.numCtx} |`);
  lines.push(`| spend cap | $${cfg.spendCapUsd} (spent $${report.spend.spentUsd}${report.spend.stoppedByCap ? ', stopped by cap' : ''}) |`);
  lines.push(`| tool menu | ${report.selection.toolMenu.join(', ')} |`, '');
  lines.push('The fixture is the sample unit: repeats of one fixture are averaged first, then means and 95% CIs are computed over fixtures. Each result is mean [95% CI] (fixtures, median, range); latency and rate CIs are Student t intervals over fixture means; score CIs are Wilson intervals over per-fixture pass rates.', '');
  for (const model of report.modelReports) {
    lines.push(`## ${model.model}`, '');
    lines.push(`Completed ${model.completedCalls} of ${model.plannedCalls} calls; ${model.sample?.fixtures ?? 0} fixtures x ${model.sample?.repeats ?? cfg.repeats} repeats; cost $${model.cost.totalUsd} (${model.cost.basis}).`, '');
    const metrics = model.metrics;
    if (metrics.ttft_ms !== undefined && metrics.ttft_ms !== null) {
      lines.push('| Measure | Result |', '| --- | --- |');
      lines.push(`| TTFT (first streamed event, fixture mean) | ${fmtMetric(metrics.ttft_ms, 1)} ms |`);
      lines.push(`| TTFT, first pass per fixture | ${fmtMetric(metrics.ttft_first_pass_ms, 1)} ms |`);
      lines.push(`| TTFT, second pass per fixture | ${fmtMetric(metrics.ttft_second_pass_ms, 1)} ms |`);
      lines.push(`| Inter-chunk gap, per-call p50 | ${fmtMetric(metrics.inter_chunk_p50_ms, 1)} ms |`);
      lines.push(`| Inter-chunk gap, per-call p95 | ${fmtMetric(metrics.inter_chunk_p95_ms, 1)} ms |`);
      lines.push(`| Output tokens per second (wall) | ${fmtMetric(metrics.output_tokens_per_second, 2)} |`);
      lines.push(`| Output tokens | ${fmtMetric(metrics.output_tokens, 1)} |`);
      lines.push(`| Input tokens | ${fmtMetric(metrics.input_tokens, 1)} |`);
      lines.push(`| Wall time | ${fmtMetric(metrics.wall_ms, 0)} ms |`);
      lines.push(`| Cost per call | ${fmtMetric(metrics.cost_usd, 6)} USD |`, '');
    }
    for (const [suite, summary] of Object.entries(model.suites)) {
      lines.push(`### ${suite} (${summary.fixtures} fixtures x ${summary.repeats} repeats)`, '');
      lines.push('| Scorer | Score [95% CI] (n fixtures) |', '| --- | --- |');
      for (const [name, score] of Object.entries(summary.scores)) lines.push(`| ${name} | ${fmtScore(score)} |`);
      lines.push('');
    }
  }
  lines.push('## Limits', '');
  for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  lines.push('');
  return lines.join('\n');
}

function emptyModelReport(model: ModelSpec, pricing: Pricing, planned: number, repeats: number): ModelReport {
  return {
    model: model.label, kind: model.kind, id: model.id, plannedCalls: planned, completedCalls: 0,
    sample: { fixtures: 0, repeats },
    cost: { totalUsd: 0, currency: 'USD', basis: pricing.kind === 'free' ? pricing.reason : `gateway rates ${pricing.ratesVersion}` },
    metrics: {}, suites: {}, calls: [],
  };
}

function buildModelReport(
  model: ModelSpec,
  pricing: Pricing,
  planned: number,
  completed: number,
  observations: readonly Observation[],
  repeats: number,
): ModelReport {
  const totalUsd = round(observations.reduce((total, observation) => total + observation.costUsd, 0), 6);
  const suites: ModelReport['suites'] = {};
  for (const suite of ['prompts', 'tools'] as const) {
    const subset = observations.filter((observation) => observation.suite === suite);
    if (subset.length > 0) suites[suite] = summarizeSuite(subset, repeats);
  }
  const calls: CallRecord[] = observations.map((observation) => ({
    suite: observation.suite,
    index: observation.index,
    repeat: observation.repeat,
    ttftMs: observation.result.ttftMs,
    p50Ms: observation.result.chunkGaps.p50Ms ?? null,
    p95Ms: observation.result.chunkGaps.p95Ms ?? null,
    outputTokensPerSecond: observation.result.outputTokensPerSecond,
    outputTokens: observation.result.outputTokens,
    inputTokens: observation.result.inputTokens,
    wallMs: observation.result.wallMs,
    costUsd: observation.costUsd,
    scores: Object.fromEntries(observation.scores.map((scored) => [scored.name, scored.score])),
  }));
  return {
    model: model.label, kind: model.kind, id: model.id, plannedCalls: planned, completedCalls: completed,
    sample: { fixtures: fixtureGroups(observations).length, repeats },
    cost: { totalUsd, currency: 'USD', basis: pricing.kind === 'free' ? pricing.reason : `gateway rates ${pricing.ratesVersion}` },
    metrics: summarizeMetrics(observations), suites, calls,
  };
}

/** Recomputes the statistics from saved per-call rows without running the models again. */
export function resummarizeReport(report: BenchReport): BenchReport {
  return {
    ...report,
    modelReports: report.modelReports.map((model) => {
      const observations: Observation[] = model.calls.map((call) => ({
        suite: call.suite,
        index: call.index,
        repeat: call.repeat,
        result: {
          text: '',
          ttftMs: call.ttftMs,
          chunkGaps: {
            chunks: 0,
            ...(call.p50Ms === null ? {} : { p50Ms: call.p50Ms }),
            ...(call.p95Ms === null ? {} : { p95Ms: call.p95Ms }),
          },
          wallMs: call.wallMs,
          inputTokens: call.inputTokens,
          outputTokens: call.outputTokens,
          outputTokensPerSecond: call.outputTokensPerSecond,
        },
        costUsd: call.costUsd,
        scores: Object.entries(call.scores).map(([name, score]) => ({ name, score })),
      }));
      const repeats = model.sample?.repeats ?? report.config.repeats;
      const suites: ModelReport['suites'] = {};
      for (const suite of ['prompts', 'tools'] as const) {
        const subset = observations.filter((observation) => observation.suite === suite);
        if (subset.length > 0) suites[suite] = summarizeSuite(subset, repeats);
      }
      return {
        ...model,
        sample: { fixtures: fixtureGroups(observations).length, repeats },
        metrics: summarizeMetrics(observations),
        suites,
      };
    }),
    limitations: benchLimitations(),
  };
}
