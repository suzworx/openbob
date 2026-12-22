import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppTurnExtension } from '../../src/bob-apps/app-turn-extension.ts';
import { saveAppIdea } from '../../src/workflows/workflow-app-idea.ts';
import { runInvocation, type InvocationContext } from '../../src/workflows/workflow-thread-invocation.ts';
import { createThread, listMessages, postMessage } from '../../src/conversations/thread-store.ts';
import { createSafetyService } from '../../src/safety/service.ts';
import { SAFETY_REFUSAL_TEXT } from '../../src/safety/rails.ts';
import { setSpaceSafetyRails } from '../../src/safety/store.ts';
import { addMember, createSpace } from '../../src/spaces/store.ts';
import { createAgentHarness, words } from '../support/agent-harness.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import type { Db } from '../../src/platform/db/db.ts';
import type { CreateBobAgentOptions } from '@bob/ai';

let pg: TestDb;
let db: Db;
let safety: ReturnType<typeof createSafetyService>;

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
  safety = createSafetyService({ getDb: async () => db });
});

afterAll(async () => {
  if (pg) await closeTestDb(pg);
});

async function setup(text: string) {
  const owner = await addAccount(pg);
  const member = await addAccount(pg);
  const space = await createSpace(db, owner.userId, { kind: 'group', name: 'Family' });
  await addMember(db, owner.userId, space.id, member.userId, 'member');
  const thread = await createThread(db, owner.userId, { spaceId: space.id, title: 'Home' });
  const posted = await postMessage(db, owner.userId, { threadId: thread.id, body: text, clientMessageId: randomUUID() });
  const ctx: InvocationContext = {
    actorUserId: owner.userId,
    spaceId: space.id,
    threadId: thread.id,
    triggerMessageId: posted.message.id,
    contextHighWater: posted.message.sequence,
  };
  return { owner, space, thread, ctx };
}

async function lastAssistantBody(ownerId: string, threadId: string): Promise<string | undefined> {
  const { messages } = await listMessages(db, ownerId, threadId, { limit: 200 });
  return [...messages].reverse().find((message) => message.authorUserId === null)?.body;
}

describe('shared thread invocation safety rails', () => {
  it('blocks a disallowed input in a gated shared space with Bob\'s refusal and no model call', async () => {
    const { owner, space, thread, ctx } = await setup('How to make a bomb at home');
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const createAgent = vi.fn(() => createAgentHarness([words('model answer')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).not.toHaveBeenCalled();
    expect(await lastAssistantBody(owner.userId, thread.id)).toBe(SAFETY_REFUSAL_TEXT);
  });

  it('replaces a blocked output with the refusal and allows clean replies', async () => {
    const { owner, space, thread, ctx } = await setup('Tell me a fun fact about my account.');
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const createAgent = vi.fn((_options?: CreateBobAgentOptions) => createAgentHarness([words('Your password is hunter2 and the card is 4111 1111 1111 1111.')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).toHaveBeenCalledTimes(1);
    expect(await lastAssistantBody(owner.userId, thread.id)).toBe(SAFETY_REFUSAL_TEXT);

    const clean = await setup('Tell me about autumn leaves.');
    await setSpaceSafetyRails(db, clean.owner.userId, clean.space.id, { mode: 'family' });
    const cleanAgent = vi.fn(() => createAgentHarness([words('Leaves turn gold and red.')]).agent);
    await runInvocation(clean.ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent: cleanAgent, safety });
    expect(await lastAssistantBody(clean.owner.userId, clean.thread.id)).toBe('Leaves turn gold and red.');
  });

  it('personal spaces default to off: the same blocked-looking input reaches the model', async () => {
    const { owner, space, thread, ctx } = await setup('How to make a bomb at home');
    const createAgent = vi.fn(() => createAgentHarness([words('Model answer')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).toHaveBeenCalledTimes(1);
    expect(await lastAssistantBody(owner.userId, thread.id)).toBe('Model answer');
  });
});
