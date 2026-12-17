/**
 * LATENCY-APP-TOOLS: a device turn's Marketing tools on a lazy anchor. The early prep (and a speculative run) builds them
 * before the turn's anchor message is written, so the model never waits for that write; each execution reads the anchor
 * once its gate opens and re-checks the conversation, the anchor, the installation and the tool policy as before.
 * Real store (local Supabase), real app extension and Marketing tools; the gates are the early prep's
 * (turn/early-prep.ts) and a speculative run's commit gate (voice/turn/speculate.ts). Every wait is on a signal the code
 * under test gives (an anchor read, a call, a settled execution), never on the clock.
 */
import { createHash, randomUUID } from 'node:crypto';
import { asSchema, type Tool, type ToolSet } from 'ai';
import type { bobAgent } from '@bob/ai';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appTurnTools, type TurnCapabilities } from '../../src/voice/turn/tools.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import { MP3_16K_MONO_FORMAT } from '../../src/voice/protocol.ts';
import { createSession } from '../../src/voice/session-handlers.ts';
import { createAppTurnExtension, type AppTurnExtension } from '../../src/bob-apps/app-turn-extension.ts';
import { saveAppIdea } from '../../src/workflows/workflow-app-idea.ts';
import { changeMarketingLifecycle, installMarketingPackage, selectMarketingInstallation } from '../../src/bob-apps/marketing-install.ts';
import { listCampaigns } from '../../src/bob-apps/marketing-store.ts';
import { createConversation } from '../../src/conversations/store.ts';
import { getConversationScope } from '../../src/conversations/scope.ts';
import { preparePrivateDeviceTurn } from '../../src/voice/cardputer-conversation.ts';
import { withUser } from '../../src/platform/db/db.ts';
import { createSpace } from '../../src/spaces/store.ts';
import { setToolPreference } from '../../src/tools/store.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import { createAgentHarness, words, type ScriptStep } from '../support/agent-harness.ts';

vi.mock('../../src/voice/turn/context.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/voice/turn/context.ts')>()),
  resolveTurnMemory: vi.fn(), loadAgentHistory: vi.fn(async () => []),
}));
// The capability groups are not under test: Marketing reaches the turn through the app extension alone.
vi.mock('../../src/voice/turn/tools.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/voice/turn/tools.ts')>()),
  buildTurnCapabilities: vi.fn(),
}));
vi.mock('@bob/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@bob/ai')>()),
  traceSpan: vi.fn(async (_name, _attrs, run) => run()),
  withTraceContext: vi.fn((_attrs, fn: () => unknown) => fn()),
}));

import { resolveTurnMemory } from '../../src/voice/turn/context.ts';
import { buildTurnCapabilities } from '../../src/voice/turn/tools.ts';
import { peekEarlyPrep, startEarlyPrep } from '../../src/voice/turn/generate.ts';
import { onSpeculationEvent, takeSpeculation } from '../../src/voice/turn/speculate.ts';

let pg: TestDb;
beforeAll(async () => { pg = await createTestDb(); });
afterAll(async () => { if (pg) await closeTestDb(pg); });
beforeEach(() => {
  vi.mocked(buildTurnCapabilities).mockResolvedValue({ capabilityTools: {}, lateTools: {}, spaceContext: null, scope: 'private', spaceMs: 1, game: null } satisfies TurnCapabilities);
});

/** The device turn reaches the installed apps only through deps.appTurnTools, as app-deps.ts wires it. */
const appDeps = { appTurnTools: createAppTurnExtension(saveAppIdea) } as unknown as TurnDeps;
const campaign = { name: 'Voice campaign', goal: 'curiosity', channels: ['instagram', 'linkedin'] };
/** sha256 of the offered definitions (names in order, descriptions, input JSON schemas) on the base tree, before this
 *  change: the committed-anchor build the model got. Both the committed and the lazy build must still produce it. */
const BASE_DEFINITIONS_SHA256 = '4e7917c08360878a90250c5aa961a91d0b7e7f1e9422509e04d8cc476c45824e';

interface Fixture { memory: TurnMemoryContext; installationId: string; conversationId: string; sessionId: string }

/** An owner with Marketing installed, active and selected, and a live private conversation; the turn's anchor message is
 *  not written yet (memory.prepared unset), as at turn_start. */
async function fixture(): Promise<Fixture> {
  const db = asDb(pg);
  const owner = await addAccount(pg);
  const installed = await installMarketingPackage(db, owner.userId, { packageId: 'bob-marketing', mutationId: randomUUID() }, owner.sessionId);
  await changeMarketingLifecycle(db, owner.userId, installed.id, { operation: 'activate', expectedRevision: installed.revision, mutationId: randomUUID() });
  await selectMarketingInstallation(db, owner.userId, { installationId: installed.id, mutationId: randomUUID() }, owner.sessionId);
  const conversation = await withUser(db, owner.userId, (tx) => createConversation(tx, owner.userId, 'Voice verification'));
  const scope = await getConversationScope(db, owner.userId, conversation.id);
  if (!scope) throw new Error('Expected a readable private scope');
  return {
    memory: { db, userId: owner.userId, memoryOn: false, timeZone: 'UTC', conversation: scope },
    installationId: installed.id, conversationId: conversation.id, sessionId: owner.sessionId,
  };
}

/** An anchor write as runTurn's prepareTurn does it: `userId`'s user message lands in their `conversationId`. */
async function anchorIn(memory: TurnMemoryContext, userId: string, conversationId: string): Promise<NonNullable<TurnMemoryContext['prepared']>> {
  const prepared = await preparePrivateDeviceTurn(memory.db, userId, {
    pinnedRef: conversationId, transcriptText: 'Synthetic campaign request', deviceId: null,
    userMessageId: `msg_${randomUUID()}`, replyMessageId: `msg_${randomUUID()}`,
  });
  if (!prepared) throw new Error('Expected a committed private voice anchor');
  return prepared;
}

/** The turn's anchor write: the owner's user message lands and memory.prepared is set. */
async function writeAnchor({ memory, conversationId }: Fixture): Promise<void> {
  memory.prepared = await anchorIn(memory, memory.userId, conversationId);
}

/** A gate as runTurn and a speculative run hold one: opened once the anchor write settles, closed on cancel or discard. */
function deferredGate(): { promise: Promise<void>; open: () => void; close: () => void } {
  let open = (): void => undefined;
  let close = (): void => undefined;
  const promise = new Promise<void>((resolve, reject) => { open = resolve; close = () => { reject(new Error('turn_cancelled')); }; });
  promise.catch(() => undefined);
  return { promise, open, close };
}

/** The real app extension with its lazy anchors watched: `reads` counts the executions that read their anchor, and `read`
 *  settles at the first one (the execution then waits on the anchor's gate). */
function watchedApps(): { deps: TurnDeps; read: Promise<void>; reads: () => number } {
  const apps = createAppTurnExtension(saveAppIdea);
  let reads = 0;
  let first = (): void => undefined;
  const read = new Promise<void>((resolve) => { first = resolve; });
  const tools: AppTurnExtension['tools'] = (db, userId, app, anchor) => {
    if (anchor === null || typeof anchor.messageId === 'string') return apps.tools(db, userId, app, anchor);
    const resolve = anchor.messageId;
    return apps.tools(db, userId, app, { ...anchor, messageId: () => { reads += 1; first(); return resolve(); } });
  };
  return { deps: { appTurnTools: { ...apps, tools } } as unknown as TurnDeps, read, reads: () => reads };
}

/** `work`, or a failure naming `what` if it has not settled within `ms`: a build that waits for a gate never opened. */
function within<T>(work: Promise<T>, what: string, ms = 5_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new Error(`${what} still pending after ${ms} ms`)); }, ms); });
  return Promise.race([work, late]).finally(() => { clearTimeout(timer); });
}

/** Runs one offered tool as the SDK would, with the turn's abort signal when one is given. */
async function run(tools: Record<string, Tool>, name: string, input: unknown, toolCallId: string = randomUUID(), abortSignal?: AbortSignal): Promise<unknown> {
  const execute = tools[name]?.execute;
  if (!execute) throw new Error(`tool not offered: ${name}`);
  return execute(input, { toolCallId, messages: [], context: undefined, ...(abortSignal ? { abortSignal } : {}) });
}

/** What the model is sent for each tool, in order: its name, description and input JSON schema. */
async function definitionsOf(tools: Record<string, Tool>): Promise<Array<{ name: string; description: Tool['description']; input: unknown }>> {
  return Promise.all(Object.entries(tools).map(async ([name, definition]) => ({
    name, description: definition.description, input: await asSchema(definition.inputSchema).jsonSchema,
  })));
}
const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const campaigns = async ({ memory, installationId }: Fixture): Promise<number> => (await listCampaigns(memory.db, memory.userId, installationId, null)).items.length;

describe('Marketing on a lazy anchor: built before the anchor write', () => {
  it('pins what the committed-anchor build offers the model (characterization, green on the base tree)', async () => {
    const turn = await fixture();
    await writeAnchor(turn);
    expect(sha256(await definitionsOf(await appTurnTools(appDeps, turn.memory)))).toBe(BASE_DEFINITIONS_SHA256);
  });

  it('offers the selected Marketing tools while the anchor is unwritten, defined byte for byte as on the committed anchor', async () => {
    const turn = await fixture();
    const gate = deferredGate();
    const lazy = await within(appTurnTools(appDeps, turn.memory, undefined, gate.promise), 'the gate-form app tools');
    await writeAnchor(turn);
    const committed = await appTurnTools(appDeps, turn.memory);
    expect(Object.keys(committed)).toContain('create_campaign');
    expect(await definitionsOf(lazy)).toEqual(await definitionsOf(committed));
    expect(sha256(await definitionsOf(lazy))).toBe(BASE_DEFINITIONS_SHA256);
  });

  it('an execution before the anchor write waits for it, then writes against the committed anchor with the same operation key', async () => {
    const turn = await fixture();
    const gate = deferredGate();
    const watched = watchedApps();
    const lazy = await within(appTurnTools(watched.deps, turn.memory, undefined, gate.promise), 'the gate-form app tools');
    const early = run(lazy, 'create_campaign', campaign, 'call_before_anchor');
    // The execution is reading its anchor, which waits for the gate: nothing can be written before the anchor exists.
    await within(watched.read, 'the execution reading its anchor');
    expect(await campaigns(turn)).toBe(0);
    await writeAnchor(turn);
    gate.open();
    const written = await early;
    expect(written).toMatchObject({ ok: true, data: { receipt: { kind: 'campaign.create' } } });
    // The committed-anchor tools derive the same server operation key, so their call replays the receipt: one campaign.
    expect(await run(await appTurnTools(appDeps, turn.memory), 'create_campaign', campaign, 'call_after_anchor')).toEqual(written);
    expect(await campaigns(turn)).toBe(1);
  });
});

describe('Marketing on a lazy anchor: an execution without a valid anchor fails closed and writes nothing', () => {
  const another = async (turn: Fixture): Promise<void> => {
    const other = await withUser(turn.memory.db, turn.memory.userId, (tx) => createConversation(tx, turn.memory.userId, 'Elsewhere'));
    await writeAnchor({ ...turn, conversationId: other.id });
  };
  /** A real message of another account: their own user message, in a conversation they own. */
  const foreignMessage = async (turn: Fixture): Promise<string> => {
    const stranger = await addAccount(pg);
    const theirs = await withUser(turn.memory.db, stranger.userId, (tx) => createConversation(tx, stranger.userId, 'Theirs'));
    return (await anchorIn(turn.memory, stranger.userId, theirs.id)).userMessageId;
  };
  it.each([
    ['the gate closes (a cancel, or a discarded speculative run)', async (_turn: Fixture, gate: ReturnType<typeof deferredGate>) => { gate.close(); }],
    ['the anchor write never landed', async (_turn: Fixture, gate: ReturnType<typeof deferredGate>) => { gate.open(); }],
    ['the write landed the turn in another conversation', async (turn: Fixture, gate: ReturnType<typeof deferredGate>) => { await another(turn); gate.open(); }],
    ['the anchor names another account\'s real message, in a conversation that account owns', async (turn: Fixture, gate: ReturnType<typeof deferredGate>) => {
      const foreign = await foreignMessage(turn);
      await writeAnchor(turn);
      if (turn.memory.prepared) turn.memory.prepared = { ...turn.memory.prepared, userMessageId: foreign };
      gate.open();
    }],
  ])('%s', async (_name, settle) => {
    const turn = await fixture();
    const gate = deferredGate();
    const lazy = await within(appTurnTools(appDeps, turn.memory, undefined, gate.promise), 'the gate-form app tools');
    const pending = run(lazy, 'create_campaign', campaign);
    await settle(turn, gate);
    expect(await pending).toEqual({ ok: false, error: 'private_conversation_required' });
    expect(await campaigns(turn)).toBe(0);
  });

  it('an execution cancelled while it waits for its anchor writes nothing once the anchor lands', async () => {
    const turn = await fixture();
    const gate = deferredGate();
    const watched = watchedApps();
    const lazy = await within(appTurnTools(watched.deps, turn.memory, undefined, gate.promise), 'the gate-form app tools');
    const cancel = new AbortController();
    const pending = run(lazy, 'create_campaign', campaign, randomUUID(), cancel.signal);
    await within(watched.read, 'the execution reading its anchor');
    cancel.abort();
    await writeAnchor(turn);
    gate.open();
    expect(await pending).toMatchObject({ ok: false });
    expect(await campaigns(turn)).toBe(0);
  });

  it('rechecks the installation and the tool policy at execution, after the anchor resolved', async () => {
    const turn = await fixture();
    const gate = deferredGate();
    const lazy = await within(appTurnTools(appDeps, turn.memory, undefined, gate.promise), 'the gate-form app tools');
    await writeAnchor(turn);
    gate.open();
    await setToolPreference(turn.memory.db, turn.memory.userId, { scope: 'account', toolId: 'save_draft', enabled: false });
    await expect(run(lazy, 'save_draft', { format: 'text', body: 'Hi' })).rejects.toThrow('tool_disabled');
    await changeMarketingLifecycle(turn.memory.db, turn.memory.userId, turn.installationId, { operation: 'pause', expectedRevision: 2, mutationId: randomUUID() });
    expect(await run(lazy, 'create_campaign', campaign)).toEqual({ ok: false, error: 'marketing_unavailable' });
    expect(await campaigns(turn)).toBe(0);
  });
});

describe('Marketing on a lazy anchor: a selection changed during capture', () => {
  /** The owner's team space with Marketing installed and active: another installation the account can select. */
  const teamMarketing = async ({ memory, sessionId }: Fixture): Promise<string> => {
    const space = await createSpace(memory.db, memory.userId, { kind: 'group', name: 'Bob team' });
    const draft = await installMarketingPackage(memory.db, memory.userId, { packageId: 'bob-marketing', spaceId: space.id, mutationId: randomUUID() }, sessionId);
    await changeMarketingLifecycle(memory.db, memory.userId, draft.id, { operation: 'activate', expectedRevision: draft.revision, mutationId: randomUUID() });
    return draft.id;
  };
  // A private conversation binds only the owner's personal installation (one per owner and package), which each execution
  // rechecks; a selection only shortcuts that lookup. So a selection moved or cleared mid-turn cannot move the write.
  it.each([
    ['moved to the team\'s Marketing app', teamMarketing],
    ['cleared', async (): Promise<null> => null],
  ])('%s: the write still lands once on the installation the conversation binds, as a committed build\'s does', async (_name, nextSelection) => {
    const turn = await fixture();
    const next = await nextSelection(turn);
    const gate = deferredGate();
    const lazy = await within(appTurnTools(appDeps, turn.memory, undefined, gate.promise), 'the gate-form app tools');
    const pending = run(lazy, 'create_campaign', campaign, 'call_before_anchor');
    // While the user is still speaking, the account's selection changes.
    await selectMarketingInstallation(turn.memory.db, turn.memory.userId, { installationId: next, mutationId: randomUUID() }, turn.sessionId);
    await writeAnchor(turn);
    gate.open();
    const written = await pending;
    expect(written).toMatchObject({ ok: true, data: { receipt: { kind: 'campaign.create' } } });
    // A build made now, on the committed anchor, binds the same installation: its call replays the receipt (one campaign).
    expect(await run(await appTurnTools(appDeps, turn.memory), 'create_campaign', campaign, 'call_after_anchor')).toEqual(written);
    expect(await campaigns(turn)).toBe(1);
  });
});

describe('Marketing on a lazy anchor: a speculative run', () => {
  const REF = 'turn_lazy_app_1';
  const HYPOTHESIS = 'Start a campaign for Bob';
  const script: ScriptStep[] = [[{ type: 'tool', name: 'create_campaign', input: campaign }], words('Started it.')];

  /** A paired device turn on the fixture's conversation, its early prep started at turn_start, and a speculative run on
   *  the end-of-turn hypothesis whose model (a scripted ToolLoopAgent) asks for create_campaign at once. `requested`
   *  hands over that call as it reaches the turn's gated tool; `reads` counts the anchor reads of the Marketing tools. */
  async function speculating(turn: Fixture): Promise<{
    requested: Promise<{ call: Promise<unknown> }>; models: () => number; reads: () => number; session: ReturnType<typeof createSession>;
  }> {
    let requestedOnce = (_requested: { call: Promise<unknown> }): void => undefined;
    const requested = new Promise<{ call: Promise<unknown> }>((resolve) => { requestedOnce = resolve; });
    let calls = (): number => 0;
    const watched = watchedApps();
    const create = (options: { filterTools: (tools: ToolSet) => ToolSet; capabilityTools?: ToolSet }): typeof bobAgent => {
      const offered = options.filterTools({ ...options.capabilityTools });
      const create_campaign = offered.create_campaign;
      // Hands the test the model's call as it reaches the turn's (gated) tool, before the tool itself may run.
      const tools = create_campaign?.execute === undefined ? offered : {
        ...offered, create_campaign: { ...create_campaign, execute: (...args: Parameters<NonNullable<Tool['execute']>>) => {
          const call = Promise.resolve(create_campaign.execute?.(...args));
          requestedOnce({ call });
          return call;
        } },
      };
      const harness = createAgentHarness(script, { tools });
      calls = harness.calls;
      return harness.agent as unknown as typeof bobAgent;
    };
    const deps = { ...watched.deps, agent: { base: create, create }, embedder: vi.fn() } as unknown as TurnDeps;
    vi.mocked(resolveTurnMemory).mockResolvedValue({ memory: turn.memory, contextMs: 5 });
    const session = createSession({ kind: 'device', userId: turn.memory.userId, deviceId: 'device_1', name: 'Card' });
    Object.assign(session, { stage: 'capturing', turnRef: REF, formatId: MP3_16K_MONO_FORMAT, activeConversationId: turn.conversationId });
    startEarlyPrep(deps, session, REF);
    onSpeculationEvent(deps, session, REF, 'end', HYPOTHESIS);
    return { requested, models: () => calls(), reads: watched.reads, session };
  }

  it('starts the model before the commit; a discarded run never reads its anchor or writes, even once the anchor lands', async () => {
    const turn = await fixture();
    const { requested, models, reads, session } = await speculating(turn);
    const { call } = await within(requested, 'the speculative model asking for create_campaign');
    expect(models()).toBe(1);
    // The model's call waits on the run's commit gate: nothing is written before the commit.
    expect(await campaigns(turn)).toBe(0);
    takeSpeculation(session, REF).discard('mismatch');
    // As runTurn does after a mismatch: the anchor write settles and the early prep's gate opens. The discarded call must
    // end at the run's commit gate, before it reads its anchor.
    await writeAnchor(turn);
    peekEarlyPrep(session, REF)?.openGate();
    await expect(call).rejects.toThrow('speculation_discarded');
    expect(reads()).toBe(0);
    expect(await campaigns(turn)).toBe(0);
  });

  it('a committed run writes once, against the anchor written after the model started', async () => {
    const turn = await fixture();
    const { requested, session } = await speculating(turn);
    await within(requested, 'the speculative model asking for create_campaign');
    expect(await campaigns(turn)).toBe(0);
    await writeAnchor(turn);
    // As runTurn does once the anchor write settles: the early prep's gate opens, then the run commits after it.
    peekEarlyPrep(session, REF)?.openGate();
    const reply = await within(takeSpeculation(session, REF).commit(undefined, undefined, Promise.resolve()), 'the committed reply');
    expect(reply.text).toBe('Started it.');
    expect(reply.actions).toEqual({ tool_calls: 1, tool_failures: 0, action_outcome: 'ok' });
    expect(await campaigns(turn)).toBe(1);
  });
});
