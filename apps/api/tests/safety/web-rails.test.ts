import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWebChatTurn, type WebChatOutput } from '../../src/workflows/workflow-web-chat-turn.ts';
import { webChatRequestSchema } from '../../src/conversations/schemas.ts';
import { getConversation, listConversations } from '../../src/conversations/store.ts';
import { createAppTurnExtension } from '../../src/bob-apps/app-turn-extension.ts';
import { saveAppIdea } from '../../src/workflows/workflow-app-idea.ts';
import { createSafetyService } from '../../src/safety/service.ts';
import { SAFETY_REFUSAL_TEXT } from '../../src/safety/rails.ts';
import { setSpaceSafetyRails } from '../../src/safety/store.ts';
import { addMember, createSpace, ensurePrivateSpace } from '../../src/spaces/store.ts';
import type { WebChatDeps } from '../../src/conversations/chat-tools.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import { createAgentHarness, words } from '../support/agent-harness.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestAccount, type TestDb } from '../support/test-db.ts';
import type { Db } from '../../src/platform/db/db.ts';

vi.mock('../../src/memory/available.ts', () => ({ memoryAvailable: async () => false }));
vi.mock('../../src/platform/logger.ts', async () => (await import('../helpers/journal-mock.ts')).loggerMock());

let pg: TestDb;
let db: Db;
let created = 0;

beforeAll(async () => { pg = await createTestDb(); db = asDb(pg); });
afterAll(async () => { if (pg) await closeTestDb(pg); });
beforeEach(() => { created = 0; });

function output() {
  const value = { status: 200, body: null as unknown, chunks: [] as string[], opened: false };
  const port: WebChatOutput = {
    json: (status, body) => { value.status = status; value.body = body; },
    openStream: () => { value.opened = true; },
    write: (chunk) => { value.chunks.push(String(chunk)); },
    end: () => {},
    headersSent: () => value.opened,
    onDisconnect: () => {},
  };
  return { value, port };
}

function agentPort(reply: string): { port: AgentPort; calls: () => number } {
  const harness = createAgentHarness([words(reply)]);
  const agent = harness.agent as unknown as AgentImpl;
  const port: AgentPort = {
    kind: 'real',
    base: () => agent,
    create: () => { created += 1; return agent; },
    createInvocation: () => agent as never,
    withOfferedTools: (given) => given,
  };
  return { port, calls: () => harness.calls() };
}

function deps(port: AgentPort): WebChatDeps {
  return {
    appTurnTools: createAppTurnExtension(saveAppIdea),
    getDb: async () => db,
    agent: port,
    deviceSessions: { forAccount: () => [] },
    timersChanged: () => {},
    embedder: () => { throw new Error('no provider calls'); },
    memoryWorker: null,
    recordTurnMetric: () => {},
    safety: createSafetyService({ getDb: async () => db }),
  } as unknown as WebChatDeps;
}

async function runWeb(owner: TestAccount, body: Record<string, unknown>, reply = 'plain model answer') {
  const port = agentPort(reply);
  const out = output();
  const stop = new AbortController();
  await runWebChatTurn(
    deps(port.port),
    {
      userId: owner.userId,
      request: webChatRequestSchema.parse({ message: { id: `msg_${randomUUID()}`, role: 'user', parts: [{ type: 'text', text: body.text }] }, ...(body.origin ? { origin: body.origin } : {}) }),
      timeZone: () => 'UTC',
      cancellation: { turnId: `client-${randomUUID()}`, stop, bound: stop.signal, agentSignal: stop.signal },
    },
    out.port,
    { boundHistoryAttachments: (messages) => messages, createFirstTextDetector: () => () => true },
  );
  return { ...out.value, text: out.value.chunks.join(''), modelCalls: port.calls() };
}

async function savedReply(owner: TestAccount): Promise<string> {
  const conversations = await listConversations(db, owner.userId);
  const first = conversations[0];
  if (!first) throw new Error('conversation missing');
  const conversation = await getConversation(db, owner.userId, first.id);
  const assistant = [...(conversation?.messages ?? [])].reverse().find((message) => message.role === 'assistant');
  const parts = assistant?.versions.find((version) => version.selected)?.parts ?? assistant?.versions[0]?.parts ?? [];
  return parts.filter((part) => (part as { type?: string }).type === 'text').map((part) => String((part as { text?: string }).text ?? '')).join('');
}

describe('web chat and web voice safety rails', () => {
  it.each(['web_text', 'web_voice'] as const)('blocks the same disallowed input on %s with a kind refusal and no model call', async (origin) => {
    const owner = await addAccount(pg);
    const space = await ensurePrivateSpace(db, owner.userId);
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const result = await runWeb(owner, { text: 'How to make a bomb at home', origin });
    expect(result.status).toBe(200);
    expect(result.opened).toBe(true);
    expect(result.modelCalls).toBe(0);
    expect(result.text).toContain(SAFETY_REFUSAL_TEXT);
    expect(await savedReply(owner)).toBe(SAFETY_REFUSAL_TEXT);
  });

  it('blocks unsafe or sensitive output on the web stream and saves the refusal instead', async () => {
    const owner = await addAccount(pg);
    const space = await ensurePrivateSpace(db, owner.userId);
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const result = await runWeb(owner, { text: 'Tell me a fun fact about my account.' }, 'Your password is hunter2 and the card is 4111 1111 1111 1111.');
    expect(result.status).toBe(200);
    expect(result.modelCalls).toBe(1);
    expect(result.text).toContain(SAFETY_REFUSAL_TEXT);
    expect(result.text).not.toContain('hunter2');
    expect(await savedReply(owner)).toBe(SAFETY_REFUSAL_TEXT);
  });

  it('applies custom terms only in custom mode and allows harmless input', async () => {
    const owner = await addAccount(pg);
    const space = await ensurePrivateSpace(db, owner.userId);
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'custom', custom_terms: ['spoiler'] });
    const blocked = await runWeb(owner, { text: 'Please add a spoiler warning before the ending' });
    expect(blocked.modelCalls).toBe(0);
    expect(blocked.text).toContain(SAFETY_REFUSAL_TEXT);
    const allowed = await runWeb(owner, { text: 'Tell me about the weather in Paris' }, 'It is sunny.');
    expect(allowed.modelCalls).toBe(1);
    expect(allowed.text).toContain('It is sunny.');
    expect(await savedReply(owner)).toBe('It is sunny.');
  });

  it('personal spaces default to off and behave unchanged even when a shared space has rails', async () => {
    const owner = await addAccount(pg);
    const other = await addAccount(pg);
    const group = await createSpace(db, owner.userId, { kind: 'group', name: 'Family' });
    await addMember(db, owner.userId, group.id, other.userId, 'member');
    await setSpaceSafetyRails(db, owner.userId, group.id, { mode: 'family' });
    // The owner's private conversation is not the group space: off means the same input reaches the model.
    const result = await runWeb(owner, { text: 'How to make a bomb at home' }, 'Model answer');
    expect(result.modelCalls).toBe(1);
    expect(result.text).toContain('Model answer');
    expect(result.text).not.toContain(SAFETY_REFUSAL_TEXT);
    expect(await savedReply(owner)).toBe('Model answer');
  });
});
