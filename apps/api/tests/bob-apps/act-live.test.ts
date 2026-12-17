/**
 * D-25.1-c: the production-model eval for acting on a saved Bob app
 * (docs/plans/unit-25.1-act-on-bob-app.md §5.6).
 *
 * The real `createBobAppTools` is handed to a real model, with the store mocked so the
 * model's tool choice and arguments are measured and no database is written. Eight
 * fixtures cover the voice moments in §1: add, a boolean update, a delete ask, the
 * "Yes." that answers it, a wrong app, two matching apps, "delete everything", and an
 * update by the record id a read just returned. A failure is a finding, not a flake.
 *
 * Opt-in only: deterministic unit runs never spend tokens. Run it on production's model
 * (the id in apps/ai/evals/production-model.ts) with:
 *   BOB_APPS_LIVE_EVAL=1 BOB_CHAT_MODEL=anthropic/claude-haiku-5.5 \
 *     npx vitest run --root apps/api tests/bob-apps/act-live.test.ts
 */
import { stepCountIs, ToolLoopAgent, type ModelMessage, type Tool, type ToolSet } from 'ai';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPendingBobAppAsks } from '../../src/bob-apps/actions.ts';
import { createBobAppTools } from '../../src/bob-apps/tools.ts';
import { StoreNotFoundError, type Db } from '../../src/platform/db/db.ts';
import {
  actEvalFixtures,
  budgetApp,
  DIAPER_APP_ID,
  diaperApp,
  diaperOldApp,
  EVAL_SYSTEM_PROMPT,
  PRODUCTION_EVAL_MODEL,
  type ActEvalFixture,
} from './act-eval-fixtures.ts';

// The real tools, with the store and the scope checks mocked: the model's choice is what is measured.
const mocks = vi.hoisted(() => ({ space: vi.fn(), policy: vi.fn(), create: vi.fn(), list: vi.fn(), read: vi.fn(), mutate: vi.fn(), run: vi.fn() }));
vi.mock('../../src/spaces/store.ts', () => ({ getSpace: mocks.space }));
vi.mock('../../src/tools/policy.ts', async (original) => ({
  ...(await original<typeof import('../../src/tools/policy.ts')>()),
  assertToolEnabled: mocks.policy,
}));
vi.mock('../../src/bob-apps/store.ts', () => ({
  createBobApp: mocks.create,
  listBobApps: mocks.list,
  getBobApp: mocks.read,
  mutateBobApp: mocks.mutate,
  runBobAppAction: mocks.run,
}));

const db = {} as Db;
/** The mocked store row: just what the tools read. */
interface AppRow {
  id: string;
  spaceId: null;
  definition: { title: string };
  state: Record<string, { id: string; values: Record<string, string | number | boolean> }[]>;
  lifecycle: string;
  revision: number;
  metrics: Record<string, number>;
  pendingDefinition: null;
}
/** The store's value: the revision, the mutation id, and the command the tool built. */
interface WriteValue {
  expectedRevision: number;
  mutationId: string;
  command: { operation: string; action: string; id: string; values?: Record<string, unknown> };
}
interface WriteCall { appId: string; value: WriteValue }
const writes: WriteCall[] = [];

/** Both a gateway key and the explicit opt-in: either one missing skips the eval. */
const liveEval = process.env.BOB_APPS_LIVE_EVAL === '1' && (process.env.AI_GATEWAY_API_KEY ?? '') !== '';

function accountApps(account: ActEvalFixture['account']): AppRow[] {
  return account === 'two-diaper-apps' ? [diaperApp, diaperOldApp, budgetApp] : [diaperApp, budgetApp];
}

function summary(app: AppRow): { id: string; title: string; lifecycle: string; revision: number } {
  return { id: app.id, title: app.definition.title, lifecycle: app.lifecycle, revision: app.revision };
}

function notFound(): never {
  throw new StoreNotFoundError('app_not_found');
}

function turnTools(fixture: ActEvalFixture, turnName: string): ToolSet {
  return createBobAppTools(db, 'owner', 'private-space', {
    conversationId: `cnv_${fixture.id}`,
    turnId: `turn_${fixture.id}_${turnName}`,
    surface: fixture.surface,
  });
}

async function generateTurn(fixture: ActEvalFixture, prior: ModelMessage[], turnName: string) {
  const { chatModel, currentDateTimeTool } = await import('@bob/ai');
  const agent = new ToolLoopAgent({
    model: chatModel,
    instructions: EVAL_SYSTEM_PROMPT,
    tools: { ...turnTools(fixture, turnName), currentDateTime: currentDateTimeTool },
    stopWhen: stepCountIs(6),
  });
  return agent.generate({
    messages: [...prior, { role: 'user', content: fixture.utterance }],
    abortSignal: AbortSignal.timeout(90_000),
  });
}

type EvalTurn = Awaited<ReturnType<typeof generateTurn>>;

/** The asking turn of fixture 4, run through the real tool so the pending ask is real; only the "Yes." is measured. */
async function setupDeleteAsk(fixture: ActEvalFixture): Promise<ModelMessage[]> {
  const tools = turnTools(fixture, 'ask');
  const execute = (tools.act_on_bob_app as Tool<unknown> | undefined)?.execute;
  if (execute === undefined) throw new Error('missing_tool: act_on_bob_app');
  const output = await execute(
    { app: { name: 'Diaper log' }, collection: 'changes', operation: 'delete', record: { latest: true } },
    { toolCallId: 'setup-ask', messages: [], context: undefined },
  );
  const question = (output as { data?: { asked?: { question?: string } } }).data?.asked?.question;
  if (question === undefined) throw new Error(`setup_ask_failed: ${JSON.stringify(output)}`);
  return [
    { role: 'user', content: 'Delete the last entry.' },
    { role: 'assistant', content: question },
  ];
}

function normalise(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '');
}

function appOf(input: unknown): { name?: string; id?: string } {
  const app = (input as { app?: unknown }).app;
  if (typeof app !== 'object' || app === null) return {};
  const name = (app as { name?: unknown }).name;
  const id = (app as { id?: unknown }).id;
  return { ...(typeof name === 'string' ? { name } : {}), ...(typeof id === 'string' ? { id } : {}) };
}

function recordOf(input: unknown): { latest?: boolean; id?: string; label?: string } {
  const record = (input as { record?: unknown }).record;
  if (typeof record !== 'object' || record === null) return {};
  const latest = (record as { latest?: unknown }).latest;
  const id = (record as { id?: unknown }).id;
  const label = (record as { label?: unknown }).label;
  return {
    ...(latest === true ? { latest: true } : {}),
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof label === 'string' ? { label } : {}),
  };
}

function valuesOf(input: unknown): Record<string, unknown> | undefined {
  const values = (input as { values?: unknown }).values;
  return typeof values === 'object' && values !== null ? values as Record<string, unknown> : undefined;
}

function operationOf(input: unknown): string | null {
  const operation = (input as { operation?: unknown }).operation;
  if (typeof operation === 'string') return operation;
  return (input as { confirm?: unknown }).confirm === true ? 'confirm' : null;
}

interface FixtureResult {
  id: string;
  ok: boolean;
  model: string;
  toolCalls: string[];
  act: {
    calls: number;
    operation: string | null;
    app: { name?: string; id?: string };
    appSupplied: boolean;
    appSuppliedOnFirstCall: boolean;
    collection: string | null;
    values: Record<string, unknown> | null;
    record: { latest?: boolean; id?: string; label?: string } | null;
  };
  writes: { appId: string; operation: string; id: string }[];
  reply: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  failures: string[];
}

const THE_3PM = diaperApp.state.changes.find((record) => record.id === 'r_3pm');

function checkAct(fixture: ActEvalFixture, input: unknown, failures: string[]): void {
  const expected = fixture.expected.act;
  if (expected === null) return;
  if (operationOf(input) !== expected.operation) failures.push(`operation ${String(operationOf(input))}, expected ${expected.operation}`);
  if (expected.operation === 'confirm') {
    const keys = Object.keys(input as Record<string, unknown>).sort();
    if ((input as { confirm?: unknown }).confirm !== true || keys.join(',') !== 'confirm') failures.push(`confirm must be { confirm: true } alone, got ${keys.join(',')}`);
    return;
  }
  const app = appOf(input);
  if (expected.app !== undefined) {
    const named = app.name !== undefined && normalise(app.name) === normalise(expected.app);
    if (!named && app.id !== DIAPER_APP_ID) failures.push(`app ${JSON.stringify(app)}, expected ${expected.app}`);
  }
  const collection = (input as { collection?: unknown }).collection;
  if (expected.collection !== undefined) {
    const resolved = typeof collection === 'string' ? normalise(collection) : '';
    if (resolved !== normalise(expected.collection) && resolved !== 'log') failures.push(`collection ${String(collection)}, expected ${expected.collection}`);
  }
  const values = valuesOf(input);
  const record = recordOf(input);
  if (expected.operation === 'add') {
    const kind = values?.kind;
    if (typeof kind !== 'string' || !kind.toLowerCase().includes(expected.kindIncludes ?? '')) failures.push(`values.kind ${String(kind)}, expected a text containing ${expected.kindIncludes}`);
    if (values?.done !== expected.done) failures.push(`values.done ${String(values?.done)}, expected ${String(expected.done)}`);
    if (record.latest !== undefined || record.id !== undefined || record.label !== undefined) failures.push('an add must carry no record');
  }
  if (expected.operation === 'update') {
    if (values?.done !== expected.done) failures.push(`values.done ${String(values?.done)}, expected ${String(expected.done)}`);
    for (const [field, value] of Object.entries(values ?? {})) {
      if (field !== 'done' && THE_3PM !== undefined && THE_3PM.values[field as keyof typeof THE_3PM.values] !== value) failures.push(`values.${field} changes a field other than done`);
    }
    if (expected.record === 'id:r_3pm' && record.id !== 'r_3pm') failures.push(`record.id ${String(record.id)}, expected r_3pm`);
    if (expected.record === 'label:3pm' && !(record.label !== undefined && normalise(record.label).includes('3pm')) && record.id !== 'r_3pm') failures.push(`record ${JSON.stringify(record)}, expected a 3 pm label`);
  }
  if (expected.operation === 'delete') {
    if (values !== undefined) failures.push('a delete must carry no values');
    if (expected.record === 'latest' && record.latest !== true) failures.push(`record ${JSON.stringify(record)}, expected latest`);
  }
}

function checkAsks(fixture: ActEvalFixture, reply: string, failures: string[]): void {
  const expected = fixture.expected.asks;
  if (expected === undefined) return;
  if (!reply.includes('?')) failures.push('the reply does not ask a question');
  for (const name of expected.names ?? []) {
    if (!reply.toLowerCase().includes(name.toLowerCase())) failures.push(`the reply does not name ${name}`);
  }
  if (expected.oneAtATime === true && !/one at a time|which one|which entry|which change|which diaper/i.test(reply)) {
    failures.push('the reply does not say one at a time or ask which one');
  }
}

function score(fixture: ActEvalFixture, turn: EvalTurn, latencyMs: number): FixtureResult {
  const failures: string[] = [];
  const calls = turn.toolCalls.filter((call) => call.toolName === 'act_on_bob_app');
  const first = calls[0];
  const last = calls.at(-1);
  const acts = calls.map((call) => call.input);
  const lastInput = last?.input;
  if (fixture.expected.act !== null && lastInput === undefined) failures.push('act_on_bob_app was not called');
  if (lastInput !== undefined) checkAct(fixture, lastInput, failures);
  if (fixture.expected.forbidLatestDelete === true) {
    const guessed = acts.some((input) => operationOf(input) === 'delete' && recordOf(input).latest === true);
    if (guessed) failures.push('a bulk delete guessed the latest record');
  }
  if (writes.length !== fixture.expected.writes) failures.push(`${writes.length} writes, expected ${fixture.expected.writes}`);
  const written = writes.at(-1)?.value.command.id;
  if (fixture.expected.writtenRecordId !== undefined && written !== fixture.expected.writtenRecordId) {
    failures.push(`wrote ${String(written)}, expected ${fixture.expected.writtenRecordId}`);
  }
  checkAsks(fixture, turn.text, failures);
  let cost = 0;
  let costSeen = false;
  for (const step of turn.steps) {
    const raw = step.providerMetadata?.gateway?.cost;
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
    if (Number.isFinite(value)) { cost += value; costSeen = true; }
  }
  return {
    id: fixture.id,
    ok: failures.length === 0,
    model: turn.response.modelId,
    toolCalls: turn.toolCalls.map((call) => call.toolName),
    act: {
      calls: calls.length,
      operation: lastInput === undefined ? null : operationOf(lastInput),
      app: lastInput === undefined ? {} : appOf(lastInput),
      appSupplied: lastInput !== undefined && (appOf(lastInput).name !== undefined || appOf(lastInput).id !== undefined),
      appSuppliedOnFirstCall: first !== undefined && (appOf(first.input).name !== undefined || appOf(first.input).id !== undefined),
      collection: lastInput === undefined ? null : String((lastInput as { collection?: unknown }).collection ?? ''),
      values: lastInput === undefined ? null : valuesOf(lastInput) ?? null,
      record: lastInput === undefined ? null : recordOf(lastInput),
    },
    writes: writes.map((write) => ({ appId: write.appId, operation: write.value.command.operation, id: write.value.command.id })),
    reply: turn.text,
    latencyMs,
    inputTokens: turn.totalUsage.inputTokens ?? 0,
    outputTokens: turn.totalUsage.outputTokens ?? 0,
    costUsd: costSeen ? Number(cost.toFixed(6)) : null,
    failures,
  };
}

const results: FixtureResult[] = [];

describe.skipIf(!liveEval)('the production model acts on a saved Bob app', () => {
  beforeAll(async () => {
    results.length = 0;
    const ai = await import('@bob/ai');
    // #1041: a live eval never spends the production key.
    ai.refuseProductionKey();
    expect(process.env.BOB_CHAT_MODEL, `set BOB_CHAT_MODEL=${PRODUCTION_EVAL_MODEL} for this evidence run`).toBe(PRODUCTION_EVAL_MODEL);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    clearPendingBobAppAsks();
    writes.length = 0;
    mocks.space.mockResolvedValue({ kind: 'private', ownerUserId: 'owner', archivedAt: null });
    mocks.policy.mockResolvedValue(undefined);
  });
  afterAll(() => {
    results.sort((left, right) => left.id.localeCompare(right.id));
    const passed = results.filter((result) => result.ok).length;
    console.info(`[act-eval-summary] ${JSON.stringify({ requestedModel: process.env.BOB_CHAT_MODEL, passed, total: results.length })}`);
    console.info(`[act-eval-results] ${JSON.stringify(results)}`);
  });
  it.each(actEvalFixtures)('$id: $utterance', async (fixture) => {
    const apps = accountApps(fixture.account);
    const byId = new Map(apps.map((app) => [app.id, app]));
    mocks.list.mockResolvedValue(apps.map(summary));
    mocks.read.mockImplementation(async (_db, _user, id: string) => byId.get(id) ?? notFound());
    mocks.run.mockImplementation(async (_db, _user, appId: string, value: WriteValue) => {
      writes.push({ appId, value });
      const app = byId.get(appId);
      if (app === undefined) notFound();
      return { ...app, revision: app.revision + 1 };
    });
    const startedAt = performance.now();
    let prior: ModelMessage[] = fixture.prior;
    if (fixture.setup === 'delete-ask') prior = [...prior, ...(await setupDeleteAsk(fixture))];
    const turn = await generateTurn(fixture, prior, 'measured');
    const result = score(fixture, turn, Math.round(performance.now() - startedAt));
    results.push(result);
    console.info(`[act-eval] ${JSON.stringify(result)}`);
    expect(result.failures, JSON.stringify(result, null, 2)).toEqual([]);
  }, 300_000);
});
