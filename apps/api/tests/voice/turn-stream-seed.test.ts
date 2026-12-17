// I-42.8-seed: a preset start moves the box to a fresh stream child. The child starts with the start exchange as its
// history (a copy: the parent keeps the turn), Bob's real reply is replaced by a neutral line (the model chose the
// secret word on that turn), and memory extraction never reads the copied messages.
// I-42.8-dup: the copy is history for the model only; the thread display shows the start line once, from the parent.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUser, type Db } from '../../src/platform/db/db.ts';
import { createConversation, getConversation, loadRecentHistory } from '../../src/conversations/store.ts';
import { loadCardputerHistory } from '../../src/voice/cardputer-conversation.ts';
import { AccountEvents } from '../../src/account/events-bus.ts';
import { persistTurn, streamOpening } from '../../src/voice/turn/persist.ts';
import { createSession } from '../../src/voice/session-handlers.ts';
import { startPresetSession } from '../../src/voice/games-store.ts';
import { listUnextracted } from '../../src/memory/extract-queue.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

let pg: TestDb;
let db: Db;
let owner: string;

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
  owner = (await addAccount(pg)).userId;
});
afterAll(async () => {
  await closeTestDb(pg).catch(() => undefined);
});

const textOf = (parts: unknown[]): string => (parts[0] as { text: string }).text;

describe('persistTurn: a preset start seeds the stream child', () => {
  it('copies the start exchange into the child with a neutral reply; the parent is unchanged; memory skips it', async () => {
    const parent = await createConversation(db, owner, 'Chat');
    const started = await startPresetSession(db, owner, {
      parentConversationId: parent.id, title: 'Pictionary', presetId: 'pictionary', deviceId: null, game: null, players: [], seed: 1, state: {},
    });
    const child = started!.childConversationId;
    const session = { ...createSession(), auth: { kind: 'legacy', userId: owner } } as unknown as Parameters<typeof persistTurn>[1];
    session.activeConversationId = parent.id;
    const deps = { getDb: async () => db, accountEvents: () => new AccountEvents() } as unknown as TurnDeps;
    const memory = {
      db, userId: owner, memoryOn: true, worker: { enqueue: () => undefined }, timeZone: 'UTC',
      gameTurn: { switchTo: child, started: started!.session },
    } as unknown as TurnMemoryContext;
    const reply = 'Here is your first clue. The word is kite.';

    await persistTurn(deps, session, 'turn_a1b2c3d4', "let's play pictionary", reply, memory);

    expect(session.activeConversationId).toBe(child);
    const seeded = await loadRecentHistory(db, owner, child, 40);
    expect(seeded.map((m) => [m.role, textOf(m.parts)])).toEqual([
      ['user', "let's play pictionary"],
      ['assistant', streamOpening('Pictionary')],
    ]);
    expect(JSON.stringify(seeded)).not.toContain('kite');
    // The model reads the copied pair exactly as text, the marker part adding nothing.
    expect(await loadCardputerHistory(db, owner, child)).toEqual([
      { role: 'user', content: "let's play pictionary" },
      { role: 'assistant', content: streamOpening('Pictionary') },
    ]);
    // The display of parent then child: the start line once, Bob's real reply, no stand-in line.
    const shown = [...(await getConversation(db, owner, parent.id))!.messages, ...(await getConversation(db, owner, child))!.messages];
    expect(shown.map((m) => [m.role, textOf(m.versions[0]!.parts)])).toEqual([
      ['user', "let's play pictionary"],
      ['assistant', reply],
    ]);
    // The mock's "duplicate start line" (I-42.2-c8): the DB holds it twice on purpose (the parent turn and the seeded
    // child copy, I-42.8-seed); the display above shows it once (I-42.8-dup).
    const stored = await withUser(db, owner, (tx) => tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM bob.messages WHERE conversation_id IN ($1, $2) AND role = 'user'`, [parent.id, child]));
    expect(stored[0]!.n).toBe(2);
    const unextracted = await withUser(db, owner, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM bob.messages WHERE conversation_id = $1 AND memory_extracted_at IS NULL AND role = 'user'`, [child]));
    expect(unextracted).toEqual([]);
    expect((await listUnextracted(db, owner, 50)).map((m) => m.conversationId)).not.toContain(child);
  });

  it('moving back to the parent when a game ends copies nothing', async () => {
    const parent = await createConversation(db, owner, 'Chat');
    const session = { ...createSession(), auth: { kind: 'legacy', userId: owner } } as unknown as Parameters<typeof persistTurn>[1];
    const other = await createConversation(db, owner, 'Other');
    session.activeConversationId = other.id;
    const deps = { getDb: async () => db, accountEvents: () => new AccountEvents() } as unknown as TurnDeps;
    const memory = { db, userId: owner, memoryOn: false, timeZone: 'UTC', gameTurn: { switchTo: parent.id, started: null } } as unknown as TurnMemoryContext;
    await persistTurn(deps, session, 'turn_b1b2c3d4', 'stop the game', 'Okay, stopped.', memory);
    expect(session.activeConversationId).toBe(parent.id);
    expect((await getConversation(db, owner, parent.id))!.messages).toEqual([]);
  });
});
