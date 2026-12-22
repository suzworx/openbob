/**
 * Synthetic training-data export from the repo's synthetic eval fixtures:
 * deterministic template families produce TRL chat-format cases for the narrow
 * Bob tool-selection task (one JSON tool call per prompt). Templates are split
 * into train and held-out sets so no scenario template appears in both; every
 * template is anchored to an existing fixture in apps/ai/evals/data/tools.json.
 */
import { createHash } from 'node:crypto';
import { toolArgsMatch } from '../../apps/ai/src/eval-scorers.ts';

export type Split = 'train' | 'heldout';
export type SyntheticRole = 'system' | 'user' | 'assistant';
export interface SyntheticTarget { tool: string | null; arguments: Record<string, unknown> }
export interface SyntheticMessage { role: SyntheticRole; content: string }
export interface SyntheticCase {
  template: string;
  split: Split;
  input: string;
  messages: SyntheticMessage[];
  target: SyntheticTarget;
  argsMatch?: Record<string, Record<string, unknown>>;
}
export interface CaseMeta { line: number; template: string; expectedTool: string | null; argsMatch?: Record<string, Record<string, unknown>> }
export interface HandwrittenMeta extends CaseMeta { category: string }
export interface HandwrittenFixture {
  input: string;
  expected: string[];
  category: string;
  args?: Record<string, Record<string, unknown>>;
  prior?: Array<{ role: 'user' | 'assistant'; content: string }>;
}
export interface HandwrittenCase {
  category: string;
  input: string;
  messages: SyntheticMessage[];
  target: SyntheticTarget;
  argsMatch?: Record<string, Record<string, unknown>>;
}
export interface SyntheticManifest {
  schemaVersion: 1;
  generatedBy: string;
  seed: number;
  splitBy: 'template';
  rationale: string;
  systemPromptSha256: string;
  templates: { train: string[]; heldout: string[] };
  counts: { train: number; heldout: number; handwritten: number };
  sha256: { train: string; heldout: string; handwritten: string };
  sourceFixtures: { file: string; sha256: string; anchors: Record<string, string> };
  cases: { train: CaseMeta[]; heldout: CaseMeta[] };
  handwritten: { count: number; sha256: string; categories: string[]; cases: HandwrittenMeta[] };
}
export interface DatasetOptions {
  trainPerTemplate?: number;
  heldoutPerTemplate?: number;
  seed?: number;
  sourceToolsSha256?: string;
  handwrittenFixtures?: readonly HandwrittenFixture[];
}

export const SYNTHETIC_SYSTEM_PROMPT = `You are Bob, a helpful voice assistant. Choose at most one tool call from the offered tools. Reply with ONLY one JSON object of the form {"tool": "<tool name or null>", "arguments": {...}} and nothing else. Use null when no tool is needed.

Offered tools:
- set_timer: start a countdown timer. arguments: {"duration": <seconds or ISO-8601 duration>, "label"?: "<short name>"}
- create_reminder: create a reminder. arguments: {"text": "<what to remind>", "when"?: "<when>", "repeat"?: "hourly|daily|weekdays|weekly|monthly|yearly", "every_hours"?: <integer 2-12>}
- list_reminders: list upcoming reminders. arguments: {}
- remember: store a timeless fact or preference. arguments: {"content": "<fact>", "kind"?: "fact|preference"}
- list_tasks: list tasks. arguments: {"status"?: "open|completed"}
- create_task: create one task. arguments: {"title": "<task>", "due"?: {...}}`;

const REPEATS = new Set(['hourly', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly']);
const PLACEHOLDER_DATE = '2026-12-23';

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function setTimerCase(input: string, seconds: number, iso: string, label?: string): { input: string; target: SyntheticTarget; argsMatch: Record<string, Record<string, unknown>> } {
  return {
    input,
    target: { tool: 'set_timer', arguments: { duration: seconds, ...(label === undefined ? {} : { label }) } },
    argsMatch: { set_timer: { duration: { anyOf: [seconds, iso] } } },
  };
}

function createReminderCase(input: string, text: string, whenIso: string, repeat: string, extra: Record<string, unknown> = {}): {
  input: string; target: SyntheticTarget; argsMatch: Record<string, Record<string, unknown>>;
} {
  return {
    input,
    target: { tool: 'create_reminder', arguments: { text, when: whenIso, repeat, ...extra } },
    argsMatch: { create_reminder: { repeat, ...(extra.every_hours === undefined ? {} : { every_hours: extra.every_hours }) } },
  };
}

function listTaskCase(input: string, status?: 'open' | 'completed'): { input: string; target: SyntheticTarget; argsMatch?: Record<string, Record<string, unknown>> } {
  return {
    input,
    target: { tool: 'list_tasks', arguments: status === undefined ? {} : { status } },
    ...(status === undefined ? {} : { argsMatch: { list_tasks: { status } } }),
  };
}

function timeStrings(): string[] {
  const out: string[] = [];
  for (let hour = 7; hour <= 19; hour += 1) out.push(`${pad2(hour)}:00`);
  return out;
}

export interface TemplateSpec {
  id: string;
  split: Split;
  sourceFixture: string;
  generate: () => Array<{ input: string; target: SyntheticTarget; argsMatch?: Record<string, Record<string, unknown>> }>;
}

export const TEMPLATES: readonly TemplateSpec[] = [
  {
    id: 'train_timer_minutes',
    split: 'train',
    sourceFixture: 'Set a timer for 10 minutes.',
    generate: () => Array.from({ length: 59 }, (_, index) => {
      const minutes = index + 2;
      return setTimerCase(`Set a timer for ${minutes} minutes.`, minutes * 60, `PT${minutes}M`);
    }),
  },
  {
    id: 'train_timer_label',
    split: 'train',
    sourceFixture: 'Start a 25 minute timer for focus.',
    generate: () => {
      const labels = ['focus', 'pasta', 'tea', 'laundry', 'stretching', 'meditation', 'reading', 'cleaning'];
      const minutes = [5, 10, 15, 20, 25, 30, 45, 60];
      return minutes.flatMap((value) => labels.map((label) => setTimerCase(`Start a ${value} minute timer for ${label}.`, value * 60, `PT${value}M`, label)));
    },
  },
  {
    id: 'train_reminder_weekdays',
    split: 'train',
    sourceFixture: 'Remind me every weekday at 9 to check the post.',
    generate: () => {
      const hours = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
      const tasks = ['check the post', 'take a walk', 'stretch', 'drink water', 'call Mum'];
      return hours.flatMap((hour) => tasks.map((task) => createReminderCase(
        `Remind me every weekday at ${hour} to ${task}.`, task, `${PLACEHOLDER_DATE}T${pad2(hour)}:00:00Z`, 'weekdays',
      )));
    },
  },
  {
    id: 'train_reminder_daily',
    split: 'train',
    sourceFixture: 'Remember to take my vitamins daily at nine a.m.',
    generate: () => {
      const times = timeStrings();
      const tasks = ['take my vitamins', 'feed the cat', 'water the plants', 'read for twenty minutes', 'go for a walk'];
      return times.flatMap((time) => tasks.map((task) => createReminderCase(
        `Remind me to ${task} daily at ${time}.`, task, `${PLACEHOLDER_DATE}T${time}:00Z`, 'daily',
      )));
    },
  },
  {
    id: 'train_task_completed',
    split: 'train',
    sourceFixture: 'Which tasks have I completed?',
    generate: () => {
      const areas = ['home', 'work', 'garden', 'kitchen', 'travel', 'study', 'finance', 'family'];
      const phrasings = [
        (area: string) => `Which ${area} tasks have I completed?`,
        (area: string) => `Show me my completed ${area} tasks.`,
        (area: string) => `What ${area} tasks did I finish?`,
        (area: string) => `List the ${area} tasks I have already completed.`,
        (area: string) => `Which tasks on my ${area} list are completed?`,
      ];
      return areas.flatMap((area) => phrasings.map((phrase) => listTaskCase(phrase(area), 'completed')));
    },
  },
  {
    id: 'train_task_create',
    split: 'train',
    sourceFixture: "Add 'buy printer paper' to my to-do list.",
    generate: () => {
      const titles = [
        'buy printer paper', 'clean the gutters', 'book the car service', 'call the dentist', 'renew the passport',
        'water the plants', 'pay the electricity bill', 'order coffee beans', 'fix the bike chain', 'sort the garage',
      ];
      const phrasings = [
        (title: string) => `Add '${title}' to my to-do list.`,
        (title: string) => `Put '${title}' on my task list.`,
        (title: string) => `Create a task called '${title}'.`,
        (title: string) => `New task: ${title}.`,
        (title: string) => `Please add a task to ${title}.`,
      ];
      return titles.flatMap((title) => phrasings.map((phrase) => ({
        input: phrase(title),
        target: { tool: 'create_task', arguments: { title } } as SyntheticTarget,
      })));
    },
  },
  {
    id: 'train_memory_remember',
    split: 'train',
    sourceFixture: 'Remember that my favourite tea is jasmine green.',
    generate: () => {
      const facts = [
        'my favourite tea is jasmine green', 'I prefer window seats when I travel', 'the spare key is in the blue flowerpot',
        'I like oat milk in my coffee', 'my library card expires in June', 'I keep the bike lock in the hallway',
        'I prefer morning meetings', 'the spare charger is in the kitchen drawer', 'I drink water with lemon',
        'my flight is usually on Fridays', 'I take the stairs when I can', 'I like instrumental music while working',
        'the recycling goes out on Tuesdays', 'I prefer paper books to e-books', 'my umbrella is in the car',
      ];
      const phrasings = [
        (fact: string) => `Remember that ${fact}.`,
        (fact: string) => `Please remember ${fact}.`,
        (fact: string) => `Keep in mind that ${fact}.`,
      ];
      return facts.flatMap((fact) => phrasings.map((phrase) => ({
        input: phrase(fact),
        target: { tool: 'remember', arguments: { content: fact } } as SyntheticTarget,
      })));
    },
  },
  {
    id: 'train_no_tool_plain',
    split: 'train',
    sourceFixture: 'What is the capital of Australia?',
    generate: () => {
      const countries = [
        'Australia', 'France', 'Japan', 'Brazil', 'Canada', 'India', 'Egypt', 'Kenya', 'Mexico', 'Norway',
        'Sweden', 'Finland', 'Denmark', 'Iceland', 'Ireland', 'Portugal', 'Spain', 'Italy', 'Greece', 'Turkey',
        'Poland', 'Germany', 'Austria', 'Switzerland', 'Belgium', 'Netherlands', 'Argentina', 'Chile', 'Peru', 'Colombia',
        'Vietnam', 'Thailand', 'Indonesia', 'Philippines', 'Malaysia', 'Singapore', 'New Zealand', 'South Africa', 'Morocco', 'Nigeria',
      ];
      return countries.map((country) => ({
        input: `What is the capital of ${country}?`,
        target: { tool: null, arguments: {} } as SyntheticTarget,
      }));
    },
  },
  {
    id: 'heldout_timer_seconds',
    split: 'heldout',
    sourceFixture: 'Timer for 90 seconds please.',
    generate: () => Array.from({ length: 58 }, (_, index) => {
      const seconds = 15 + index * 5;
      return setTimerCase(`Timer for ${seconds} seconds please.`, seconds, `PT${seconds}S`);
    }),
  },
  {
    id: 'heldout_reminder_every_hours',
    split: 'heldout',
    sourceFixture: 'Remind me to drink water every two hours between 9 am and 6 pm.',
    generate: () => {
      const tasks = ['drink water', 'stretch', 'stand up', 'check the plants', 'look outside'];
      const hours = [2, 3, 4, 5, 6, 7, 8, 9, 10];
      return hours.flatMap((count) => tasks.map((task) => createReminderCase(
        `Remind me to ${task} every ${count} hours.`, task, `${PLACEHOLDER_DATE}T09:00:00Z`, 'hourly', { every_hours: count },
      )));
    },
  },
  {
    id: 'heldout_list_reminders',
    split: 'heldout',
    sourceFixture: 'What reminders do I have?',
    generate: () => {
      const scopes = ['today', 'tomorrow', 'this week', 'this weekend', 'next week', 'this month', 'for Monday', 'for Friday',
        'in the morning', 'in the evening', 'for the trip', 'for work', 'at home', 'for the garden', 'before lunch', 'after dinner'];
      const phrasings = [(scope: string) => `What reminders do I have ${scope}?`, (scope: string) => `List my reminders ${scope}.`];
      return scopes.flatMap((scope) => phrasings.map((phrase) => ({
        input: phrase(scope),
        target: { tool: 'list_reminders', arguments: {} } as SyntheticTarget,
      })));
    },
  },
  {
    id: 'heldout_task_list',
    split: 'heldout',
    sourceFixture: "What's on my to-do list?",
    generate: () => {
      const contexts = ['today', 'tomorrow', 'this week', 'this weekend', 'Monday', 'next week', 'at work', 'at home',
        'for the trip', 'for the garden', 'before lunch', 'after dinner', 'this morning', 'tonight', 'next month', 'for school'];
      const phrasings = [(context: string) => `What's on my to-do list ${context}?`, (context: string) => `Show me my tasks ${context}.`];
      return contexts.flatMap((context) => phrasings.map((phrase) => listTaskCase(phrase(context))));
    },
  },
];

export const SYNTHETIC_TOOLS = ['set_timer', 'create_reminder', 'list_reminders', 'remember', 'list_tasks', 'create_task'] as const;

/** First value of an `{ anyOf: [...] }` fixture arg spec, or the value itself. */
function resolveArgValue(want: unknown): unknown {
  if (typeof want === 'object' && want !== null && !Array.isArray(want)) {
    const anyOf = (want as { anyOf?: unknown }).anyOf;
    if (Array.isArray(anyOf) && anyOf.length > 0) return anyOf[0];
  }
  return want;
}

function resolveExpectedArgs(tool: string | null, fixtureArgs: Record<string, Record<string, unknown>> | undefined, input: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const spec = tool === null ? undefined : fixtureArgs?.[tool];
  for (const [key, want] of Object.entries(spec ?? {})) args[key] = resolveArgValue(want);
  if (tool === 'set_timer' && args.duration === undefined) args.duration = 600;
  if (tool === 'create_reminder') {
    if (args.text === undefined || args.text === '') args.text = input;
    if (args.when === undefined) args.when = `${PLACEHOLDER_DATE}T09:00:00Z`;
  }
  if (tool === 'remember' && (args.content === undefined || args.content === '')) args.content = input;
  if (tool === 'create_task' && (args.title === undefined || args.title === '')) args.title = input;
  return args;
}

/**
 * The second, hand-written held-out set: synthetic eval fixtures for the six
 * offered tools, leaving out every fixture used as a training anchor and any
 * generated input, with single-tool expectations only. Rows are prompt-only
 * (system + user, no assistant answer); the expected tool and args rule live
 * only in the manifest, and this file is never used for training.
 */
export function buildHandwrittenHeldout(
  fixtures: readonly HandwrittenFixture[], excludeInputs: ReadonlySet<string>,
): HandwrittenCase[] {
  const menu = new Set<string>(SYNTHETIC_TOOLS);
  const anchors = new Set(TEMPLATES.map((template) => template.sourceFixture));
  const excluded = new Set<string>([...excludeInputs, ...anchors]);
  const cases: HandwrittenCase[] = [];
  for (const fixture of fixtures) {
    if (fixture.expected.length > 1) continue;
    if (!fixture.expected.every((name) => menu.has(name))) continue;
    if (excluded.has(fixture.input)) continue;
    excluded.add(fixture.input);
    const expectedTool = fixture.expected[0] ?? null;
    const target: SyntheticTarget = {
      tool: expectedTool,
      arguments: resolveExpectedArgs(expectedTool, fixture.args, fixture.input),
    };
    const messages: SyntheticMessage[] = [
      { role: 'system', content: SYNTHETIC_SYSTEM_PROMPT },
      ...(fixture.prior ?? []).map((turn) => ({ role: turn.role, content: turn.content })),
      { role: 'user', content: fixture.input },
    ];
    cases.push({
      category: fixture.category,
      input: fixture.input,
      messages,
      target,
      ...(fixture.args === undefined ? {} : { argsMatch: fixture.args }),
    });
  }
  return cases;
}

/** Verifies every template's anchor exists in the synthetic eval fixtures, and the split is template-disjoint. */
export function assertTemplateAnchors(fixtureInputs: ReadonlySet<string>): void {
  const seen = new Set<string>();
  for (const template of TEMPLATES) {
    if (seen.has(template.id)) throw new Error(`duplicate template id ${template.id}`);
    seen.add(template.id);
    if (!fixtureInputs.has(template.sourceFixture)) throw new Error(`template ${template.id} source fixture not found: ${template.sourceFixture}`);
  }
  const train = new Set(TEMPLATES.filter((template) => template.split === 'train').map((template) => template.id));
  for (const template of TEMPLATES) {
    if (template.split === 'heldout' && train.has(template.id)) throw new Error(`template ${template.id} is in both splits`);
  }
}

/** Small deterministic PRNG (mulberry32) for reproducible case order. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a !== undefined && b !== undefined) { out[i] = b; out[j] = a; }
  }
  return out;
}

function buildCases(split: Split, perTemplate: number, random: () => number): SyntheticCase[] {
  const selected: SyntheticCase[] = [];
  for (const template of TEMPLATES.filter((entry) => entry.split === split)) {
    const generated = template.generate();
    if (generated.length < perTemplate) {
      throw new Error(`template ${template.id} has ${generated.length} cases; requested ${perTemplate}`);
    }
    for (const item of generated.slice(0, perTemplate)) {
      selected.push({
        template: template.id, split, input: item.input,
        messages: [
          { role: 'system', content: SYNTHETIC_SYSTEM_PROMPT },
          { role: 'user', content: item.input },
          { role: 'assistant', content: JSON.stringify(item.target) },
        ],
        target: item.target,
        ...(item.argsMatch === undefined ? {} : { argsMatch: item.argsMatch }),
      });
    }
  }
  return shuffle(selected, random);
}

export function chatJsonlLine(item: { messages: ReadonlyArray<{ role: string; content: string }> }): string {
  return JSON.stringify({ messages: item.messages });
}

export function buildJsonl(cases: ReadonlyArray<{ messages: ReadonlyArray<{ role: string; content: string }> }>): string {
  return `${cases.map((item) => chatJsonlLine(item)).join('\n')}\n`;
}

export function buildManifest(
  train: readonly SyntheticCase[], heldout: readonly SyntheticCase[], handwritten: readonly HandwrittenCase[],
  options: Required<Pick<DatasetOptions, 'seed'>> & { sourceToolsSha256?: string },
): SyntheticManifest {
  const trainTemplates = [...new Set(train.map((item) => item.template))].sort();
  const heldoutTemplates = [...new Set(heldout.map((item) => item.template))].sort();
  const overlap = trainTemplates.filter((id) => heldoutTemplates.includes(id));
  if (overlap.length > 0) throw new Error(`leakage: templates in both splits: ${overlap.join(', ')}`);
  const anchors: Record<string, string> = {};
  for (const template of TEMPLATES) anchors[template.id] = template.sourceFixture;
  const categories = [...new Set(handwritten.map((item) => item.category))].sort();
  return {
    schemaVersion: 1,
    generatedBy: 'tools/training-export/generate.ts',
    seed: options.seed,
    splitBy: 'template',
    rationale: 'Every case comes from template families anchored to apps/ai/evals/data/tools.json (train vs template-disjoint held-out) or from hand-written tools.json fixtures for the six offered tools that are neither anchors nor generated inputs (second held-out set).',
    systemPromptSha256: sha256(SYNTHETIC_SYSTEM_PROMPT),
    templates: { train: trainTemplates, heldout: heldoutTemplates },
    counts: { train: train.length, heldout: heldout.length, handwritten: handwritten.length },
    sha256: { train: sha256(buildJsonl(train)), heldout: sha256(buildJsonl(heldout)), handwritten: sha256(buildJsonl(handwritten)) },
    sourceFixtures: {
      file: 'apps/ai/evals/data/tools.json',
      sha256: options.sourceToolsSha256 ?? '',
      anchors,
    },
    cases: {
      train: train.map((item, index) => metaOf(item, index)),
      heldout: heldout.map((item, index) => metaOf(item, index)),
    },
    handwritten: {
      count: handwritten.length,
      sha256: sha256(buildJsonl(handwritten)),
      categories,
      cases: handwritten.map((item, index) => ({
        ...metaOf({ template: `handwritten:${item.category}`, target: item.target, ...(item.argsMatch === undefined ? {} : { argsMatch: item.argsMatch }) } as SyntheticCase, index),
        category: item.category,
      })),
    },
  };
}

function metaOf(item: SyntheticCase, index: number): CaseMeta {
  return {
    line: index + 1, template: item.template, expectedTool: item.target.tool,
    ...(item.argsMatch === undefined ? {} : { argsMatch: item.argsMatch }),
  };
}

/** Builds the deterministic train/held-out dataset; throws on duplicate inputs or a template split leak. */
export function generateSyntheticDataset(options: DatasetOptions = {}): {
  train: SyntheticCase[]; heldout: SyntheticCase[]; handwritten: HandwrittenCase[]; manifest: SyntheticManifest;
} {
  const trainPerTemplate = options.trainPerTemplate ?? 40;
  const heldoutPerTemplate = options.heldoutPerTemplate ?? 28;
  const seed = options.seed ?? 20261222;
  const random = seededRandom(seed);
  const train = buildCases('train', trainPerTemplate, random);
  const heldout = buildCases('heldout', heldoutPerTemplate, random);
  const generatedInputs = new Set([...train, ...heldout].map((item) => item.input));
  const handwritten = buildHandwrittenHeldout(options.handwrittenFixtures ?? [], generatedInputs);
  const all = [...train, ...heldout, ...handwritten];
  const seenInputs = new Set<string>();
  for (const item of all) {
    if (seenInputs.has(item.input)) throw new Error(`duplicate synthetic input: ${item.input}`);
    seenInputs.add(item.input);
  }
  const manifest = buildManifest(train, heldout, handwritten, {
    seed, ...(options.sourceToolsSha256 === undefined ? {} : { sourceToolsSha256: options.sourceToolsSha256 }),
  });
  return { train, heldout, handwritten, manifest };
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Extracts the first balanced JSON object from model text (tolerates fences and surrounding prose). */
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Rule check that the arguments are schema-valid for the six offered tools. */
export function argumentsValid(tool: string | null, args: unknown): boolean {
  if (!isPlainObject(args)) return false;
  if (tool === null) return Object.keys(args).length === 0;
  switch (tool) {
    case 'set_timer':
      return (typeof args.duration === 'number' ? Number.isFinite(args.duration) && args.duration > 0 : nonEmptyString(args.duration))
        && (args.label === undefined || typeof args.label === 'string');
    case 'create_reminder':
      return nonEmptyString(args.text)
        && (args.when === undefined || nonEmptyString(args.when))
        && (args.repeat === undefined || (typeof args.repeat === 'string' && REPEATS.has(args.repeat)))
        && (args.every_hours === undefined || (typeof args.every_hours === 'number' && Number.isInteger(args.every_hours) && args.every_hours >= 1 && args.every_hours <= 12));
    case 'list_reminders':
      return Object.keys(args).length === 0;
    case 'remember':
      return nonEmptyString(args.content) && (args.kind === undefined || args.kind === 'fact' || args.kind === 'preference');
    case 'list_tasks':
      return Object.keys(args).every((key) => key === 'status' || key === 'limit')
        && (args.status === undefined || args.status === 'open' || args.status === 'completed')
        && (args.limit === undefined || (typeof args.limit === 'number' && Number.isInteger(args.limit) && args.limit > 0));
    case 'create_task':
      return nonEmptyString(args.title) && (args.due === undefined || isPlainObject(args.due));
    default:
      return false;
  }
}

export interface SyntheticScore {
  ok: boolean;
  toolMatch: boolean;
  argumentsValid: boolean;
  argsMatch: boolean;
  predictedTool: string | null;
  predictedArguments: Record<string, unknown>;
}

/** Scores one predicted assistant reply against the target/argsMatch rule. */
export function scoreSyntheticReply(target: SyntheticTarget, argsMatch: Record<string, Record<string, unknown>> | undefined, replyText: string): SyntheticScore {
  const obj = extractJsonObject(replyText);
  const hasToolField = obj !== undefined && ((typeof obj.tool === 'string' || obj.tool === null) || (typeof obj.name === 'string' || obj.name === null));
  const rawTool = typeof obj?.tool === 'string' ? obj.tool.trim() : typeof obj?.name === 'string' ? obj.name.trim() : null;
  const predictedTool = rawTool === null || rawTool === '' || rawTool.toLowerCase() === 'null' ? null : rawTool;
  const rawArgs = obj?.arguments ?? obj?.args ?? obj?.input ?? {};
  const predictedArguments = isPlainObject(rawArgs) ? rawArgs : {};
  const toolMatch = hasToolField && predictedTool === target.tool;
  const argsValid = argumentsValid(predictedTool, predictedArguments);
  const argsMatchOk = argsMatch === undefined
    ? true
    : toolArgsMatch(argsMatch, predictedTool === null ? [] : [{ toolName: predictedTool, input: predictedArguments }]).score !== 0;
  return { ok: toolMatch && argsValid && argsMatchOk, toolMatch, argumentsValid: argsValid, argsMatch: argsMatchOk, predictedTool, predictedArguments };
}

export { sha256 as sha256Hex };
