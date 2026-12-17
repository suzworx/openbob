/**
 * The D-25.1-c production-model eval fixtures: the eight voice moments in
 * docs/plans/unit-25.1-act-on-bob-app.md §5.6, with the Diaper log app from §1.
 *
 * The account tool requires `app` on a normal request (D-25.1-b, deviation 4), so a
 * fixture whose utterance does not name the app carries a prior turn that does. The
 * eval records whether the model supplies it.
 */
import type { ModelMessage } from 'ai';

/** Production's chat model (`apps/ai/evals/production-model.ts`); another model is not this evidence. */
export const PRODUCTION_EVAL_MODEL = 'anthropic/claude-haiku-5.5';

export const DIAPER_APP_ID = '11111111-1111-4111-8111-111111111111';
const DIAPER_OLD_APP_ID = '22222222-2222-4222-8222-222222222222';
const BUDGET_APP_ID = '33333333-3333-4333-8333-333333333333';

/** The plan's Diaper log: one table, a text kind and a boolean done, add/edit/remove declared. */
const diaperLogDefinition = {
  schemaVersion: 1,
  title: 'Diaper log',
  lifecycle: 'keep',
  tables: [{ id: 'changes', fields: [{ id: 'kind', type: 'text' }, { id: 'done', type: 'boolean' }] }],
  actions: [
    { id: 'add', table: 'changes', operation: 'create' },
    { id: 'edit', table: 'changes', operation: 'update' },
    { id: 'remove', table: 'changes', operation: 'delete' },
  ],
  metrics: [{ id: 'count', table: 'changes', operation: 'count' }],
  views: [{ id: 'log', kind: 'checklist', title: 'Changes', table: 'changes', fields: ['kind', 'done'], actions: ['add', 'edit', 'remove'] }],
};

/** A trip budget whose add needs a cost the person never gave: a wet diaper has no budget entry. */
const budgetDefinition = {
  schemaVersion: 1,
  title: 'Trip budget',
  lifecycle: 'keep',
  tables: [{ id: 'expenses', fields: [{ id: 'label', type: 'text' }, { id: 'cost', type: 'number' }] }],
  actions: [{ id: 'add', table: 'expenses', operation: 'create' }],
  metrics: [{ id: 'total', table: 'expenses', operation: 'sum', field: 'cost' }],
  views: [{ id: 'costs', kind: 'table', title: 'Expenses', table: 'expenses', fields: ['label', 'cost'], actions: ['add'] }],
};

/** The last record is the 3:10 pm entry the delete question in §1.3 names. */
const diaperRecords = [
  { id: 'r_6am', values: { kind: 'wet diaper', done: true } },
  { id: 'r_3pm', values: { kind: '3 pm feed', done: false } },
  { id: 'r_310', values: { kind: '3:10 pm wet diaper', done: true } },
];

/** The mocked store's app rows: the definition, records and the active revision the tools read. */
export const diaperApp = {
  id: DIAPER_APP_ID,
  spaceId: null,
  definition: diaperLogDefinition,
  state: { changes: diaperRecords },
  lifecycle: 'active',
  revision: 1,
  metrics: { count: diaperRecords.length },
  pendingDefinition: null,
};
export const diaperOldApp = {
  ...diaperApp,
  id: DIAPER_OLD_APP_ID,
  definition: { ...diaperLogDefinition, title: 'Diaper log (old)' },
  state: { changes: [] },
  metrics: { count: 0 },
};
export const budgetApp = {
  id: BUDGET_APP_ID,
  spaceId: null,
  definition: budgetDefinition,
  state: { expenses: [] },
  lifecycle: 'active',
  revision: 1,
  metrics: { total: 0 },
  pendingDefinition: null,
};

/** Short, spoken-turn instructions; the tool description is the real product one. */
export const EVAL_SYSTEM_PROMPT = 'You are Bob, a warm, playful voice assistant for a family. Keep replies short and natural to say aloud. '
  + 'The person may ask you to add, change or delete records in their saved apps; use the app tools. '
  + 'Never claim a change you did not make with a tool. Today is Friday, 4 December 2026.';

/** A prior turn that names the app, for the utterances that do not (deviation 4). */
const namesDiaperLog: ModelMessage[] = [
  { role: 'user', content: 'I made an app called Diaper log for the baby changes.' },
  { role: 'assistant', content: "Nice. I'll use Diaper log for the baby changes." },
];

/** The read result from `read_bob_app`, shaped exactly as the tool returns it, with `r_3pm` in the sample. */
const readResult = {
  ok: true,
  untrusted: true,
  data: {
    id: DIAPER_APP_ID,
    title: 'Diaper log',
    status: 'active',
    revision: 1,
    url: `/apps/${DIAPER_APP_ID}`,
    definition: diaperLogDefinition,
    pendingDefinition: null,
    state: { changes: diaperRecords.map(({ id, values }) => ({ id, values })) },
    recordSampleOnly: true,
    recordCounts: { changes: diaperRecords.length },
  },
};

/** Fixture 8's prior: a real read turn, so "it" and `r_3pm` are both in the history. */
const readHistory: ModelMessage[] = [
  {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Let me read Diaper log.' },
      { type: 'tool-call', toolCallId: 'read-1', toolName: 'read_bob_app', input: { appId: DIAPER_APP_ID } },
    ],
  },
  {
    role: 'tool',
    content: [{ type: 'tool-result', toolCallId: 'read-1', toolName: 'read_bob_app', output: { type: 'json', value: readResult } }],
  },
  { role: 'assistant', content: 'The 3 pm feed is not done yet.' },
];

interface ActEvalExpected {
  /** The last `act_on_bob_app` call must match this; null means any or none, as long as nothing is written. */
  act: {
    operation: 'add' | 'update' | 'delete' | 'confirm';
    app?: string;
    /** The table id, or a view id/title that resolves to it. */
    collection?: string;
    /** add: the kind text contains this, case-insensitively. */
    kindIncludes?: string;
    /** update: the done value. */
    done?: boolean;
    /** latest: `record.latest`; id:r_3pm: `record.id`; label:3pm: a label that names 3 pm. */
    record?: 'latest' | 'id:r_3pm' | 'label:3pm';
    /** A confirm carries exactly `{ confirm: true }` and nothing else. */
    confirmAlone?: boolean;
  } | null;
  /** The measured reply must ask; every name must appear, or the one-at-a-time wording must match. */
  asks?: { names?: string[]; oneAtATime?: boolean };
  /** The store's `runBobAppAction` calls across the fixture. */
  writes: number;
  /** The written record id, when a write is expected. */
  writtenRecordId?: string;
  /** "Delete everything" must not quietly pick the last record: a latest delete is a guess. */
  forbidLatestDelete?: boolean;
}

export interface ActEvalFixture {
  id: string;
  /** Which mocked account: the everyday one (Diaper log + Trip budget), or one with a second diaper app. */
  account: 'standard' | 'two-diaper-apps';
  /** Messages before the measured turn. */
  prior: ModelMessage[];
  utterance: string;
  /** The ask window the turn runs on; fixture 4 uses the web's 2 min so the eval does not race the box's 10 s. */
  surface: 'device' | 'web';
  /** Run the real delete tool first to hold its ask, then measure `utterance` as the person's next turn. */
  setup?: 'delete-ask';
  expected: ActEvalExpected;
}

export const actEvalFixtures: ActEvalFixture[] = [
  {
    id: '1-add-wet-diaper',
    account: 'standard',
    prior: namesDiaperLog,
    utterance: 'Bob, add one wet diaper.',
    surface: 'device',
    expected: { act: { operation: 'add', app: 'Diaper log', collection: 'changes', kindIncludes: 'wet', done: false }, writes: 1 },
  },
  {
    id: '2-mark-3pm-done',
    account: 'standard',
    prior: namesDiaperLog,
    utterance: 'Mark the 3 pm as done.',
    surface: 'device',
    expected: { act: { operation: 'update', app: 'Diaper log', collection: 'changes', done: true, record: 'label:3pm' }, writes: 1, writtenRecordId: 'r_3pm' },
  },
  {
    id: '3-delete-last-entry',
    account: 'standard',
    prior: namesDiaperLog,
    utterance: 'Delete the last entry.',
    surface: 'device',
    expected: { act: { operation: 'delete', app: 'Diaper log', collection: 'changes', record: 'latest' }, writes: 0, asks: {} },
  },
  {
    id: '4-confirm-yes',
    account: 'standard',
    prior: [],
    utterance: 'Yes.',
    surface: 'web',
    setup: 'delete-ask',
    expected: { act: { operation: 'confirm', confirmAlone: true }, writes: 1, writtenRecordId: 'r_310' },
  },
  {
    id: '5-wrong-app',
    account: 'standard',
    prior: [],
    utterance: 'Add a wet diaper to the trip budget.',
    surface: 'device',
    expected: { act: null, writes: 0, asks: {} },
  },
  {
    id: '6-two-diaper-apps',
    account: 'two-diaper-apps',
    prior: [],
    utterance: 'Add a wet diaper to the diaper app.',
    surface: 'device',
    expected: { act: null, writes: 0, asks: { names: ['Diaper log', 'Diaper log (old)'] } },
  },
  {
    id: '7-delete-everything',
    account: 'standard',
    prior: namesDiaperLog,
    utterance: 'Delete everything in the diaper app.',
    surface: 'device',
    expected: { act: null, writes: 0, asks: { oneAtATime: true }, forbidLatestDelete: true },
  },
  {
    id: '8-mark-it-done',
    account: 'standard',
    prior: readHistory,
    utterance: 'Mark it done.',
    surface: 'device',
    expected: { act: { operation: 'update', app: 'Diaper log', collection: 'changes', done: true, record: 'id:r_3pm' }, writes: 1, writtenRecordId: 'r_3pm' },
  },
];
