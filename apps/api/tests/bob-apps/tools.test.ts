import { beforeEach, expect, it, vi } from 'vitest';
import { createBobAppTools, type BobAppTurn } from '../../src/bob-apps/tools.ts';
import { clearPendingBobAppAsks } from '../../src/bob-apps/actions.ts';
import { guestTools } from '../../src/turn/guest.ts';
import type { Tool, ToolSet } from 'ai';
import type { Db } from '../../src/platform/db/db.ts';
import { packing } from './fixtures.ts';
const mocks = vi.hoisted(() => ({ space: vi.fn(), policy: vi.fn(), create: vi.fn(), list: vi.fn(), read: vi.fn(), mutate: vi.fn(), run: vi.fn() }));
vi.mock('../../src/spaces/store.ts', () => ({ getSpace: mocks.space }));
vi.mock('../../src/tools/policy.ts', async (original) => ({
  ...(await original<typeof import('../../src/tools/policy.ts')>()),
  assertToolEnabled: mocks.policy,
}));
vi.mock('../../src/bob-apps/store.ts', () => ({ createBobApp: mocks.create, listBobApps: mocks.list, getBobApp: mocks.read, mutateBobApp: mocks.mutate, runBobAppAction: mocks.run }));
const db = {} as Db;
const app = { id: '11111111-1111-4111-8111-111111111111', spaceId: null, definition: packing, state: {}, lifecycle: 'draft', revision: 1, pendingDefinition: null };
const turn: BobAppTurn = { conversationId: 'cnv_1', turnId: 'turn_1', surface: 'device' };
const active = {
  ...app, lifecycle: 'active', metrics: { count: 2 }, state: { items: [
    { id: 'r_3pm', values: { label: '3 pm feed', packed: false } },
    { id: 'r_5pm', values: { label: '5 pm nap', packed: true } },
  ] },
};
function tools(scope: Partial<BobAppTurn> = {}): ToolSet {
  return createBobAppTools(db, 'owner', 'private-space', { ...turn, ...scope });
}
async function runOn(set: ToolSet, name: string, input: unknown = {}): Promise<unknown> {
  const execute = (set[name] as Tool<unknown>)?.execute;
  if (!execute) throw new Error('missing_tool');
  return execute(input, { toolCallId: 'call-1', messages: [], context: undefined });
}
function run(name: string, input: unknown = {}): Promise<unknown> {
  return runOn(tools(), name, input);
}
beforeEach(() => {
  vi.clearAllMocks();
  clearPendingBobAppAsks();
  mocks.space.mockResolvedValue({ kind: 'private', ownerUserId: 'owner', archivedAt: null });
  mocks.policy.mockResolvedValue(undefined);
  mocks.create.mockResolvedValue(app); mocks.read.mockResolvedValue(app); mocks.list.mockResolvedValue([{ ...app, title: packing.title }]); mocks.mutate.mockResolvedValue({ ...app, pendingDefinition: packing });
  mocks.run.mockResolvedValue(active);
});
it('creates only a draft preview with a server mutation ID', async () => {
  expect(await run('propose_bob_app', { definition: packing })).toMatchObject({ ok: true, untrusted: true, data: { status: 'draft', url: `/apps/${app.id}` } });
  expect(mocks.create).toHaveBeenCalledWith(db, 'owner', { definition: packing, mutationId: expect.any(String) });
  expect(mocks.mutate).not.toHaveBeenCalled();
});
it.each(['pair', 'group'])('refuses %s spaces before reading app data', async (kind) => {
  mocks.space.mockResolvedValue({ kind, ownerUserId: 'owner', archivedAt: null });
  expect(await run('list_bob_apps')).toMatchObject({ ok: false });
  expect(mocks.list).not.toHaveBeenCalled();
});
it('refuses unknown scope and other private owners', async () => {
  mocks.space.mockResolvedValue({ kind: 'private', ownerUserId: 'other', archivedAt: null });
  expect(await run('list_bob_apps')).toMatchObject({ ok: false });
  expect(mocks.list).not.toHaveBeenCalled();
});
it('checks preferences again for every execution and fails closed', async () => {
  await run('list_bob_apps');
  mocks.policy.mockRejectedValue(new Error('private internal details'));
  expect(await run('list_bob_apps')).toEqual({ ok: false, error: 'app_unavailable' });
  expect(mocks.policy).toHaveBeenCalledTimes(2); expect(mocks.list).toHaveBeenCalledTimes(1);
});
it.each([null, '{broken', { ...packing, script: 'execute()' }, { ...packing, schedules: [] }])('refuses malformed or executable definition', async (definition) => {
  expect(await run('propose_bob_app', { definition })).toMatchObject({ ok: false, error: 'invalid_app_input' });
  expect(mocks.create).not.toHaveBeenCalled();
});
it('proposes revisions without records or activation and tells users to apply', async () => {
  expect(await run('revise_bob_app', { appId: app.id, expectedRevision: 1, definition: packing })).toMatchObject({ ok: true, data: { requiresApply: true } });
  expect(mocks.mutate).toHaveBeenCalledWith(db, 'owner', app.id, { operation: 'revise', expectedRevision: 1, definition: packing, mutationId: expect.any(String) });
});
it.each(['read_bob_app', 'revise_bob_app'])('private %s cannot target a shared app by a supplied ID', async (name) => {
  mocks.read.mockResolvedValue({ ...app, spaceId: 'group-space' });
  const input = name === 'read_bob_app' ? { appId: app.id } : { appId: app.id, expectedRevision: 1, definition: packing };
  expect(await run(name, input)).toMatchObject({ ok: false, error: 'app_unavailable' });
  expect(mocks.mutate).not.toHaveBeenCalled();
});
it('bounds app lists and marks their contents as untrusted', async () => {
  mocks.list.mockResolvedValue(Array.from({ length: 25 }, () => ({ ...app, title: packing.title })));
  expect(await run('list_bob_apps')).toMatchObject({ ok: true, untrusted: true, data: { truncated: true, apps: expect.any(Array) } });
  const result = await run('list_bob_apps') as { data: { apps: unknown[] } }; expect(result.data.apps).toHaveLength(20);
});


it('refuses archived or inaccessible spaces without leaking store errors', async () => {
  mocks.space.mockResolvedValue({ kind: 'private', ownerUserId: 'owner', archivedAt: 1 });
  expect(await run('list_bob_apps')).toMatchObject({ ok: false });
  mocks.space.mockRejectedValue(new Error('sensitive details'));
  expect(await run('list_bob_apps')).toEqual({ ok: false, error: 'app_unavailable' });
  expect(mocks.list).not.toHaveBeenCalled();
});
it('bounds record samples and offers record changes only through act_on_bob_app, never activation', async () => {
  mocks.read.mockResolvedValue({ ...app, state: { items: Array.from({ length: 30 }, (_, i) => ({ id: `row_${i}`, values: { label: 'sample', packed: false } })) } });
  const result = await run('read_bob_app', { appId: app.id }) as { data: { state: { items: unknown[] }; recordSampleOnly: boolean } };
  expect(result.data.state.items).toHaveLength(3); expect(result.data.recordSampleOnly).toBe(true);
  expect(Object.keys(tools()).sort()).toEqual(['act_on_bob_app', 'list_bob_apps', 'propose_bob_app', 'read_bob_app', 'revise_bob_app']);
});
it('adds one record with a server-generated id and exactly the declared values', async () => {
  mocks.read.mockResolvedValue(active);
  const result = await run('act_on_bob_app', { app: { name: 'weekend packing' }, collection: 'items', operation: 'add', values: { label: 'Wet diaper', packed: false } });
  expect(result).toMatchObject({
    ok: true, untrusted: true,
    data: { app: { id: app.id, title: packing.title, url: `/apps/${app.id}` }, collection: 'items', operation: 'add',
      record: { id: expect.stringMatching(/^r_[0-9a-f]{32}$/), label: 'Wet diaper' }, revision: 1, metrics: { count: 2 }, done: true },
  });
  expect(mocks.run).toHaveBeenCalledWith(db, 'owner', app.id, {
    expectedRevision: 1, mutationId: expect.any(String),
    command: { operation: 'write', action: 'add', id: expect.stringMatching(/^r_[0-9a-f]{32}$/), values: { label: 'Wet diaper', packed: false } },
  });
});
it('a checklist tick writes at once, while a text change asks first', async () => {
  mocks.read.mockResolvedValue(active);
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'update', record: { label: '3 pm' }, values: { packed: true } })).toMatchObject({ ok: true, data: { done: true } });
  expect(mocks.run).toHaveBeenCalledTimes(1);
  expect(mocks.run).toHaveBeenLastCalledWith(db, 'owner', app.id, expect.objectContaining({ command: { operation: 'write', action: 'edit', id: 'r_3pm', values: { label: '3 pm feed', packed: true } } }));
  mocks.run.mockClear();
  const asked = await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'update', record: { label: '3 pm' }, values: { label: '4 pm feed' } });
  expect(asked).toMatchObject({ ok: true, data: { operation: 'update', asked: { question: expect.stringContaining('4 pm feed'), expires_in_s: 10 } } });
  expect(asked).not.toMatchObject({ data: { done: true } });
  expect(mocks.run).not.toHaveBeenCalled();
});
it('a delete asks, a same-turn yes is refused, and a later turn applies exactly that delete once', async () => {
  mocks.read.mockResolvedValue(active);
  const asking = tools();
  expect(await runOn(asking, 'act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'delete', record: { latest: true } }))
    .toMatchObject({ ok: true, data: { asked: { question: expect.stringContaining('5 pm nap') } } });
  expect(mocks.run).not.toHaveBeenCalled();
  expect(await runOn(asking, 'act_on_bob_app', { confirm: true })).toMatchObject({ ok: false, error: 'same_turn' });
  expect(mocks.run).not.toHaveBeenCalled();
  const later = tools();
  expect(await runOn(later, 'act_on_bob_app', { confirm: true })).toMatchObject({ ok: true, data: { operation: 'delete', done: true } });
  expect(mocks.run).toHaveBeenCalledTimes(1);
  expect(mocks.run).toHaveBeenCalledWith(db, 'owner', app.id, expect.objectContaining({
    expectedRevision: 1, mutationId: expect.any(String), command: { operation: 'delete', action: 'remove', id: 'r_5pm' },
  }));
  expect(await runOn(later, 'act_on_bob_app', { confirm: true })).toMatchObject({ ok: false, error: 'no_pending' });
  expect(mocks.run).toHaveBeenCalledTimes(1);
});
it('asks when an app or a record is ambiguous, and lists candidates instead of picking', async () => {
  mocks.read.mockResolvedValue(active);
  mocks.list.mockResolvedValue([{ ...app, title: 'Diaper log' }, { ...app, id: '22222222-2222-4222-8222-222222222222', title: 'Diaper log' }]);
  expect(await run('act_on_bob_app', { app: { name: 'diaper log' }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }))
    .toMatchObject({ ok: false, error: 'app_ambiguous', apps: [{ title: 'Diaper log' }, { title: 'Diaper log' }], total: 2 });
  expect(mocks.run).not.toHaveBeenCalled();
  mocks.read.mockResolvedValue({ ...active, state: { items: [
    { id: 'r_one', values: { label: '3 pm', packed: false } }, { id: 'r_two', values: { label: '3 pm', packed: true } },
  ] } });
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'update', record: { label: '3 pm' }, values: { packed: false } }))
    .toMatchObject({ ok: false, error: 'record_ambiguous', records: [{ id: 'r_one', label: '3 pm' }, { id: 'r_two', label: '3 pm' }] });
  expect(mocks.run).not.toHaveBeenCalled();
});
it('names the app list when no title matches, and the field when values do not fit the declaration', async () => {
  mocks.list.mockResolvedValue([{ ...app, title: 'Trip budget' }]);
  expect(await run('act_on_bob_app', { app: { name: 'diaper log' }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }))
    .toMatchObject({ ok: false, error: 'app_not_found', apps: [{ title: 'Trip budget' }], total: 1 });
  mocks.read.mockResolvedValue(active);
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'add', values: { label: 'Wet' } }))
    .toMatchObject({ ok: false, error: 'invalid_values', issues: [{ path: 'packed' }] });
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'update', record: { id: 'r_3pm' }, values: { packed: 'yes' } }))
    .toMatchObject({ ok: false, error: 'invalid_values', issues: [{ path: 'packed' }] });
  expect(mocks.run).not.toHaveBeenCalled();
});
it('refuses a confirm that carries anything else before any store read', async () => {
  expect(await run('act_on_bob_app', { confirm: true, collection: 'items' })).toMatchObject({ ok: false, error: 'invalid_app_input' });
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'add', record: { latest: true }, values: { label: 'Wet', packed: false } }))
    .toMatchObject({ ok: false, error: 'invalid_app_input' });
  expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.run).not.toHaveBeenCalled();
});
it('refuses a destructive ask with no conversation to hold it', async () => {
  mocks.read.mockResolvedValue(active);
  expect(await runOn(tools({ conversationId: null }), 'act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'delete', record: { latest: true } }))
    .toMatchObject({ ok: false, error: 'no_conversation' });
  expect(mocks.run).not.toHaveBeenCalled();
});
it('fails closed on a shared space and on a disabled tool, without leaking the store error', async () => {
  const { ToolPolicyError } = await import('../../src/tools/policy.ts');
  mocks.space.mockResolvedValue({ kind: 'private', ownerUserId: 'owner', archivedAt: null });
  mocks.policy.mockRejectedValue(new ToolPolicyError('tool_disabled'));
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }))
    .toEqual({ ok: false, error: 'tool_disabled' });
  mocks.space.mockResolvedValue({ kind: 'group', ownerUserId: 'owner', archivedAt: null });
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }))
    .toEqual({ ok: false, error: 'app_unavailable' });
  expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.run).not.toHaveBeenCalled();
});
it('maps a policy store outage to unavailable, never a switched-off tool', async () => {
  const { ToolPolicyError } = await import('../../src/tools/policy.ts');
  mocks.read.mockResolvedValue(active);
  mocks.policy.mockRejectedValue(new ToolPolicyError('tool_policy_unavailable'));
  expect(await run('act_on_bob_app', { app: { id: app.id }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }))
    .toEqual({ ok: false, error: 'unavailable' });
  expect(mocks.run).not.toHaveBeenCalled();
});
it('never offers a record change to a guest', () => {
  expect(guestTools(tools())).not.toHaveProperty('act_on_bob_app');
});
it('runs the actual proposal schema through native ToolLoopAgent', async () => {
  const { ToolLoopAgent, stepCountIs } = await import('ai');
  const { MockLanguageModelV4 } = await import('ai/test');
  const usage = { inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 }, totalTokens: 6 };
  const model = new MockLanguageModelV4({ doGenerate: [
    { content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'propose_bob_app', input: JSON.stringify({ definition: packing }) }], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] },
    { content: [{ type: 'text', text: 'Preview ready.' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] },
  ] });
  const result = await new ToolLoopAgent({ model, tools: tools(), stopWhen: stepCountIs(2) }).generate({ prompt: 'Create a packing app.' });
  expect(result.steps).toHaveLength(2); expect(mocks.create).toHaveBeenCalledOnce();
});

it.each([
  { field: 'lifecycle', definition: { ...packing, lifecycle: 'draft' } },
  { field: 'views', definition: { ...packing, views: [] } },
])('returns repair feedback through the SDK for invalid $field before saving', async ({ field, definition }) => {
  const { ToolLoopAgent, stepCountIs } = await import('ai');
  const { MockLanguageModelV4 } = await import('ai/test');
  const usage = { inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 }, totalTokens: 6 };
  const model = new MockLanguageModelV4({ doGenerate: [
    { content: [{ type: 'tool-call', toolCallId: 'bad', toolName: 'propose_bob_app', input: JSON.stringify({ definition }) }], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] },
    { content: [{ type: 'tool-call', toolCallId: 'fixed', toolName: 'propose_bob_app', input: JSON.stringify({ definition: packing }) }], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage, warnings: [] },
    { content: [{ type: 'text', text: 'Preview ready.' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] },
  ] });
  const result = await new ToolLoopAgent({ model, tools: tools(), stopWhen: stepCountIs(3) }).generate({ prompt: 'Create a saved app.' });
  expect(result.steps[0]?.toolResults[0]?.output).toMatchObject({ ok: false, error: 'invalid_app_input', retryable: true, issues: expect.arrayContaining([expect.objectContaining({ path: `definition.${field}` })]) });
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.create).toHaveBeenCalledWith(db, 'owner', { definition: packing, mutationId: expect.any(String) });
});
