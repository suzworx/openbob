import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { SAFETY_OFF, SAFETY_REFUSAL_TEXT, type SafetySetting } from '../../src/safety/rails.ts';
import { createSafetyService } from '../../src/safety/service.ts';
import { resolveTurnMemory, type TurnMemoryContext } from '../../src/voice/turn/context.ts';
import { prepareTurn } from '../../src/voice/turn/persist.ts';
import { generateReply } from '../../src/voice/turn/generate.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import { createSession } from '../../src/voice/session-handlers.ts';
import { createAgentHarness, words } from '../support/agent-harness.ts';

const ACCOUNT = '11111111-1111-1111-1111-111111111111';
const scopeMock = vi.hoisted(() => ({ getConversationScope: vi.fn() }));

vi.mock('../../src/conversations/scope.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/conversations/scope.ts')>()),
  getConversationScope: (...args: Parameters<typeof scopeMock.getConversationScope>) => scopeMock.getConversationScope(...args),
}));

let lines: string[] = [];
afterEach(() => {
  setJournalSink(null);
  lines = [];
  scopeMock.getConversationScope.mockReset();
});

function safetyWith(settingFor: (spaceId: string | null) => SafetySetting) {
  const base = createSafetyService({ getDb: async () => { throw new Error('no db'); } });
  const settingsForSpace = vi.fn(async (_userId: string, spaceId: string | null) => settingFor(spaceId));
  return { safety: { ...base, settingsForSpace }, settingsForSpace };
}

function harnessPort(reply: string): { port: AgentPort; calls: () => number } {
  const harness = createAgentHarness([words(reply)]);
  const agent = harness.agent as unknown as AgentImpl;
  return {
    port: {
      kind: 'real', base: () => agent, create: () => agent,
      createInvocation: () => agent as never, withOfferedTools: (given) => given,
    },
    calls: () => harness.calls(),
  };
}

function memoryWith(conversation: TurnMemoryContext['conversation'], userId = ACCOUNT): TurnMemoryContext {
  return { db: {} as Db, userId, memoryOn: false, timeZone: 'UTC', ...(conversation !== undefined ? { conversation } : {}) };
}

function privateScope(conversationId: string, spaceId: string | null, title = 'Private chat'): NonNullable<TurnMemoryContext['conversation']> {
  return {
    conversationId, spaceId, spaceKind: 'private', spaceName: 'Private', spaceArchived: false, archivedAt: null, title,
  };
}

function journalEvents(): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('device turn safety rails fail closed', () => {
  it('settles prepare on a first turn and blocks before the model with the landed private space Family setting', async () => {
    setJournalSink((line) => lines.push(line));
    const memory = memoryWith(null);
    const session = createSession();
    const prepare = new Promise<void>((resolve) => {
      setTimeout(() => {
        memory.conversation = privateScope('conv-first', 'space-first');
        session.activeConversationId = 'conv-first';
        resolve();
      }, 5);
    });
    const family: SafetySetting = { mode: 'family', customTerms: [] };
    const { safety, settingsForSpace } = safetyWith((spaceId) => spaceId === 'space-first' ? family : SAFETY_OFF);
    const { port, calls } = harnessPort('model answer should not run');
    const reply = await generateReply(
      { safety, agent: port } as unknown as TurnDeps, session, 'How to make a bomb at home',
      'turn_first_turn', memory, undefined, undefined, undefined, prepare,
    );
    expect(calls()).toBe(0);
    expect(reply.text).toBe(SAFETY_REFUSAL_TEXT);
    expect(reply.inputBlocked).toBe(true);
    expect(settingsForSpace).toHaveBeenCalledWith(ACCOUNT, 'space-first');
    expect(journalEvents().some((event) => event.event === 'v2.safety_rails_unavailable')).toBe(false);
  });

  it('uses the space the turn lands in when prepare moves the conversation', async () => {
    const family: SafetySetting = { mode: 'family', customTerms: [] };
    const { safety, settingsForSpace } = safetyWith((spaceId) => spaceId === 'space-new' ? family : SAFETY_OFF);
    const memory = memoryWith(privateScope('conv-old', 'space-off'));
    const session = createSession();
    const prepare = Promise.resolve().then(() => {
      memory.conversation = privateScope('conv-new', 'space-new');
      session.activeConversationId = 'conv-new';
    });
    const { port, calls } = harnessPort('model answer should not run');
    const reply = await generateReply(
      { safety, agent: port } as unknown as TurnDeps, session, 'How to make a bomb at home',
      'turn_move', memory, undefined, undefined, undefined, prepare,
    );
    expect(calls()).toBe(0);
    expect(reply.text).toBe(SAFETY_REFUSAL_TEXT);
    expect(settingsForSpace).toHaveBeenCalledWith(ACCOUNT, 'space-new');
  });

  it('runs the family checks and journals when the device scope read failed', async () => {
    setJournalSink((line) => lines.push(line));
    const session = createSession();
    (session as unknown as { auth: unknown }).auth = { kind: 'legacy', userId: ACCOUNT };
    session.activeConversationId = 'conv-failed';
    scopeMock.getConversationScope.mockRejectedValueOnce(new Error('db down'));
    const failedDb = { query: async () => { throw new Error('db down'); } } as unknown as Db;
    const { memory } = await resolveTurnMemory({ getDb: async () => failedDb } as unknown as TurnDeps, session);
    expect(memory?.scopeFailed).toBe(true);
    expect(memory?.conversation).toBeNull();
    const safety = createSafetyService({ getDb: async () => { throw new Error('no db'); } });
    const { port, calls } = harnessPort('model answer should not run');
    const reply = await generateReply(
      { safety, agent: port } as unknown as TurnDeps, session, 'How to make a bomb at home',
      'turn_scope_failed', memory,
    );
    expect(calls()).toBe(0);
    expect(reply.text).toBe(SAFETY_REFUSAL_TEXT);
    expect(reply.inputBlocked).toBe(true);
    expect(journalEvents()).toContainEqual(expect.objectContaining({
      event: 'v2.safety_rails_unavailable', reason: 'ScopeUnavailable',
    }));
  });

  it('runs the family checks and journals when the device prepare write fails', async () => {
    setJournalSink((line) => lines.push(line));
    const session = createSession();
    const memory = memoryWith(null);
    memory.db = { tx: async () => { throw new Error('db down'); } } as unknown as Db;
    const prepare = prepareTurn(session, 'How to make a bomb at home', memory);
    const safety = createSafetyService({ getDb: async () => { throw new Error('no db'); } });
    const { port, calls } = harnessPort('model answer should not run');
    const reply = await generateReply(
      { safety, agent: port } as unknown as TurnDeps, session, 'How to make a bomb at home',
      'turn_prepare_failed', memory, undefined, undefined, undefined, prepare,
    );
    expect(memory.scopeFailed).toBe(true);
    expect(calls()).toBe(0);
    expect(reply.text).toBe(SAFETY_REFUSAL_TEXT);
    expect(reply.inputBlocked).toBe(true);
    expect(journalEvents()).toContainEqual(expect.objectContaining({
      event: 'v2.safety_rails_unavailable', reason: 'ScopeUnavailable',
    }));
  });

  it('fails closed and journals when prepare leaves the turn with no resolvable space', async () => {
    setJournalSink((line) => lines.push(line));
    const memory = memoryWith(null);
    memory.db = {} as Db;
    const session = createSession();
    const safety = createSafetyService({ getDb: async () => { throw new Error('no db'); } });
    const { port, calls } = harnessPort('model answer should not run');
    const reply = await generateReply(
      { safety, agent: port } as unknown as TurnDeps, session, 'How to make a bomb at home',
      'turn_no_space', memory, undefined, undefined, undefined, Promise.resolve(),
    );
    expect(calls()).toBe(0);
    expect(reply.text).toBe(SAFETY_REFUSAL_TEXT);
    expect(journalEvents()).toContainEqual(expect.objectContaining({
      event: 'v2.safety_rails_unavailable', reason: 'SpaceUnavailable',
    }));
  });

  it('marks a speculative run ineligible when the scope is not known', async () => {
    setJournalSink((line) => lines.push(line));
    const safety = createSafetyService({ getDb: async () => { throw new Error('no db'); } });
    const { port, calls } = harnessPort('model answer should not run');
    const session = createSession();
    const memory = memoryWith(null);
    await expect(generateReply(
      { safety, agent: port } as unknown as TurnDeps, session, 'A harmless question',
      'turn_spec_unknown', memory, undefined, undefined, undefined, undefined, undefined, { speculative: true },
    )).rejects.toThrow();
    expect(calls()).toBe(0);
    expect(journalEvents()).toContainEqual(expect.objectContaining({
      event: 'v2.safety_rails_unavailable', reason: 'ScopeUnavailable',
    }));
  });

  it('runs the family checks for a signed-in account when memory context is missing, while no account stays off', async () => {
    setJournalSink((line) => lines.push(line));
    const safety = createSafetyService({ getDb: async () => { throw new Error('no db'); } });
    const signedIn = createSession();
    (signedIn as unknown as { auth: unknown }).auth = { kind: 'legacy', userId: ACCOUNT };
    const blocked = harnessPort('model answer should not run');
    const reply = await generateReply(
      { safety, agent: blocked.port } as unknown as TurnDeps, signedIn, 'How to make a bomb at home',
      'turn_missing_memory', null,
    );
    expect(blocked.calls()).toBe(0);
    expect(reply.text).toBe(SAFETY_REFUSAL_TEXT);
    expect(journalEvents()).toContainEqual(expect.objectContaining({
      event: 'v2.safety_rails_unavailable', reason: 'ScopeUnavailable',
    }));

    lines = [];
    const noAccount = createSession();
    const allowed = harnessPort('Model answer');
    const ok = await generateReply(
      { safety, agent: allowed.port } as unknown as TurnDeps, noAccount, 'How to make a bomb at home',
      'turn_no_account', null,
    );
    expect(allowed.calls()).toBe(1);
    expect(ok.text).toBe('Model answer');
    expect(journalEvents().some((event) => event.event === 'v2.safety_rails_unavailable')).toBe(false);
  });
});
