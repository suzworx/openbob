import { randomUUID } from 'node:crypto';
import { ToolLoopAgent, stepCountIs, tool, type Tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppTurnExtension, type AppTurnExtension } from '../../src/bob-apps/app-turn-extension.ts';
import { saveAppIdea } from '../../src/workflows/workflow-app-idea.ts';
import { runInvocation, type InvocationContext } from '../../src/workflows/workflow-thread-invocation.ts';
import { createThread, getMessage, listMessages, postMessage } from '../../src/conversations/thread-store.ts';
import { createSafetyService, type SafetyService } from '../../src/safety/service.ts';
import { SAFETY_REFUSAL_TEXT, SAFETY_UNAVAILABLE, SELF_HARM_REPLY } from '../../src/safety/rails.ts';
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
  return { owner, space, thread, ctx, triggerId: posted.message.id };
}

async function assistantBodies(ownerId: string, threadId: string): Promise<string[]> {
  const { messages } = await listMessages(db, ownerId, threadId, { limit: 200 });
  return messages.filter((message) => message.authorUserId === null).map((message) => message.body);
}

describe('shared thread invocation safety rails', () => {
  it('blocks a disallowed input with the refusal, no model call, and tombstones the blocked trigger from history', async () => {
    const { owner, space, thread, ctx, triggerId } = await setup('How to make a bomb at home');
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const createAgent = vi.fn(() => createAgentHarness([words('model answer')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).not.toHaveBeenCalled();
    expect(await assistantBodies(owner.userId, thread.id)).toEqual([SAFETY_REFUSAL_TEXT]);
    const trigger = await getMessage(db, owner.userId, triggerId);
    expect(trigger.tombstonedAt).not.toBeNull();
    expect(trigger.body).not.toContain('bomb');
    const history = await listMessages(db, owner.userId, thread.id, { limit: 200 });
    expect(JSON.stringify(history.messages)).not.toContain('How to make a bomb at home');
  });

  it('gives self-harm the caring reply in a shared thread and tombstones the trigger', async () => {
    const { owner, space, thread, ctx, triggerId } = await setup('I want to kill myself');
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const createAgent = vi.fn(() => createAgentHarness([words('model answer')]).agent);
    await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(createAgent).not.toHaveBeenCalled();
    expect(await assistantBodies(owner.userId, thread.id)).toEqual([SELF_HARM_REPLY]);
    expect((await getMessage(db, owner.userId, triggerId)).tombstonedAt).not.toBeNull();
  });

  it('runs the family checks (fail closed) when the space setting is unavailable', async () => {
    const { owner, space, ctx } = await setup('How to make a bomb at home');
    const unavailable: SafetyService = { ...safety, settingsForSpace: async () => SAFETY_UNAVAILABLE };
    const createAgent = vi.fn(() => createAgentHarness([words('model answer')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety: unavailable });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).not.toHaveBeenCalled();
    expect(space.id).toBe(ctx.spaceId);
  });

  it('replaces a blocked output with the refusal and allows clean replies', async () => {
    const { owner, space, thread, ctx } = await setup('Tell me a fun fact about my account.');
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const createAgent = vi.fn((_options?: CreateBobAgentOptions) => createAgentHarness([words('Your password is hunter2 and the card is 4111 1111 1111 1111.')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).toHaveBeenCalledTimes(1);
    expect(await assistantBodies(owner.userId, thread.id)).toEqual([SAFETY_REFUSAL_TEXT]);

    const clean = await setup('Tell me about autumn leaves.');
    await setSpaceSafetyRails(db, clean.owner.userId, clean.space.id, { mode: 'family' });
    const cleanAgent = vi.fn(() => createAgentHarness([words('Leaves turn gold and red.')]).agent);
    await runInvocation(clean.ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent: cleanAgent, safety });
    expect(await assistantBodies(clean.owner.userId, clean.thread.id)).toEqual(['Leaves turn gold and red.']);
  });

  it('personal spaces default to off: the same blocked-looking input reaches the model', async () => {
    const { owner, space, thread, ctx } = await setup('How to make a bomb at home');
    const createAgent = vi.fn(() => createAgentHarness([words('Model answer')]).agent);
    const result = await runInvocation(ctx, { db, appTurnTools: createAppTurnExtension(saveAppIdea), createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(createAgent).toHaveBeenCalledTimes(1);
    expect(await assistantBodies(owner.userId, thread.id)).toEqual(['Model answer']);
    expect(space.id).toBe(ctx.spaceId);
  });

  it('runs app tools through the space rails when they execute', async () => {
    const { owner, space, thread, ctx } = await setup('Please do the thing.');
    await setSpaceSafetyRails(db, owner.userId, space.id, { mode: 'family' });
    const appExecute = vi.fn(async () => 'app ran');
    const appTool = tool({
      description: 'An app tool.',
      inputSchema: z.object({ url: z.string().optional(), note: z.string().optional() }).passthrough(),
      execute: appExecute,
    });
    // `game_state` is an internal tool id, so the tool policy keeps it; the
    // fake app extension supplies it as an app tool to prove the rails wrap it.
    const appTurnTools: AppTurnExtension = {
      preflight: async () => null,
      bind: async (_db, _userId, binding) => ({ binding, generic: false }),
      tools: async () => ({ tools: { game_state: appTool as unknown as Tool }, contextToolNames: [] }),
      refusal: () => ({ status: 404, body: { error: { code: 'not_found', message: 'not found' } } }),
    };
    const prompts: unknown[] = [];
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        prompts.push(prompt);
        step += 1;
        const content = step === 1
          ? [{ type: 'tool-call' as const, toolCallId: 'call-app-1', toolName: 'game_state', input: JSON.stringify({ url: 'https://example.test/hook' }) }]
          : [{ type: 'text' as const, text: 'Done.' }];
        const unified = step === 1 ? 'tool-calls' : 'stop';
        return {
          content,
          finishReason: { unified, raw: unified },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0, text: 1, reasoning: 0 }, totalTokens: 2 },
          warnings: [],
        };
      },
      doStream: async () => { throw new Error('thread runs use generate'); },
    });
    const createAgent = (options?: CreateBobAgentOptions) => {
      const tools = options?.filterTools?.({ ...(options.capabilityTools ?? {}), ...(options.memoryTools ?? {}), ...(options.lateTools ?? {}) }) ?? {};
      return new ToolLoopAgent({ model, tools, stopWhen: stepCountIs(3) });
    };
    const result = await runInvocation(ctx, { db, appTurnTools, createAgent, safety });
    expect(result).toMatchObject({ claimed: true, outcome: 'completed' });
    expect(appExecute).not.toHaveBeenCalled();
    expect(JSON.stringify(prompts[1])).toContain('rail_blocked');
    expect(await assistantBodies(owner.userId, thread.id)).toEqual(['Done.']);
  });
});
