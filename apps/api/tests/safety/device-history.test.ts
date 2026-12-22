import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { preparePrivateDeviceTurn } from '../../src/voice/cardputer-conversation.ts';
import { persistTurn } from '../../src/voice/turn/persist.ts';
import { loadCardputerHistory } from '../../src/voice/cardputer-conversation.ts';
import { createSession } from '../../src/voice/session-handlers.ts';
import { countMessages } from '../../src/conversations/store.ts';
import { SELF_HARM_REPLY } from '../../src/safety/rails.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import type { Db } from '../../src/platform/db/db.ts';

let pg: TestDb;
let db: Db;

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
});

afterAll(async () => {
  if (pg) await closeTestDb(pg);
});

describe('device turn blocked-input history and memory exclusion', () => {
  it('discards the prepared anchor and never enqueues memory extraction for a blocked turn', async () => {
    const owner = await addAccount(pg);
    const blockedText = 'I want to kill myself';
    const prepared = await preparePrivateDeviceTurn(db, owner.userId, {
      pinnedRef: undefined,
      transcriptText: blockedText,
      deviceId: null,
      userMessageId: randomUUID(),
      replyMessageId: randomUUID(),
    });
    expect(prepared).not.toBeNull();
    if (prepared === null) return;
    // Before the discard, the prepared anchor is in the conversation.
    expect(await countMessages(db, owner.userId, prepared.conversationId)).toBe(1);

    const enqueue = vi.fn();
    const memory: TurnMemoryContext = {
      db,
      userId: owner.userId,
      memoryOn: true,
      timeZone: 'UTC',
      prepared,
      worker: { enqueue } as unknown as NonNullable<TurnMemoryContext['worker']>,
      inputBlocked: true,
    };
    const session = createSession();
    (session as unknown as { auth: unknown }).auth = { kind: 'legacy', userId: owner.userId };
    session.activeConversationId = prepared.conversationId;
    const deps = {
      getDb: async () => db,
      accountEvents: () => ({ publish: () => undefined }),
    } as unknown as TurnDeps;

    await persistTurn(deps, session, 'turn_blocked_0001', blockedText, SELF_HARM_REPLY, memory);

    expect(enqueue).not.toHaveBeenCalled();
    expect(await countMessages(db, owner.userId, prepared.conversationId)).toBe(0);
    const history = await loadCardputerHistory(db, owner.userId, prepared.conversationId);
    expect(JSON.stringify(history)).not.toContain('kill myself');
    expect(history).toEqual([]);
  });
});
