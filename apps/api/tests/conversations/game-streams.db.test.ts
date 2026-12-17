/**
 * The game streams migration (I-42.8-a, *_game_streams.sql) on real Postgres,
 * as bob_server under FORCE RLS: a child conversation stores its parent and
 * preset, a game session stores its preset, another account cannot name my
 * conversation as its parent, and deleting the parent keeps the child.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/platform/db/db.ts';
import {
  createConversation,
  deleteConversation,
  getConversationStream,
} from '../../src/conversations/store.ts';
import { createGameSession, getGameSession } from '../../src/voice/games-store.ts';
import { addAccount, asDb, closeTestDb, createTestDb, withUserRaw, type TestDb } from '../support/test-db.ts';

describe('bob.conversations stream columns (I-42.8-a)', () => {
  let pg: TestDb;
  let db: Db;
  let A: string;
  let B: string;

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    A = (await addAccount(pg)).userId;
    B = (await addAccount(pg)).userId;
  }, 120_000);

  afterAll(async () => {
    if (pg) await closeTestDb(pg);
  });

  it('creates a parent, then a child with its parent and preset, and reads both back', async () => {
    const parent = await createConversation(db, A, 'Family chat');
    const child = await createConversation(db, A, 'Pictionary', { parentConversationId: parent.id, presetId: 'pictionary' });
    expect(await getConversationStream(db, A, parent.id)).toEqual({ parentConversationId: null, presetId: null });
    expect(await getConversationStream(db, A, child.id)).toEqual({ parentConversationId: parent.id, presetId: 'pictionary' });
    expect(await getConversationStream(db, B, child.id)).toBeNull();
  });

  it("refuses another account's conversation as a parent", async () => {
    const mine = await createConversation(db, A, 'Mine');
    await expect(createConversation(db, B, 'Theirs', { parentConversationId: mine.id, presetId: 'pictionary' }))
      .rejects.toThrow(/conversations_parent_same_owner_fkey/);
  });

  it('refuses a malformed preset id and a conversation as its own parent', async () => {
    const parent = await createConversation(db, A, 'Parent');
    await expect(createConversation(db, A, 'Bad', { parentConversationId: parent.id, presetId: 'Not A Preset' }))
      .rejects.toThrow(/conversations_preset_id_check/);
    const self = await createConversation(db, A, 'Self');
    await expect(withUserRaw(pg, A, (tx) => tx.query(
      `update bob.conversations set parent_conversation_id = id where id = $1`, [self.id],
    ))).rejects.toThrow(/conversations_parent_not_self_check/);
  });

  it('deleting the parent clears the pointer and keeps the child', async () => {
    const parent = await createConversation(db, A, 'Gone soon');
    const child = await createConversation(db, A, 'Stays', { parentConversationId: parent.id, presetId: 'stories' });
    await deleteConversation(db, A, parent.id);
    expect(await getConversationStream(db, A, child.id)).toEqual({ parentConversationId: null, presetId: 'stories' });
  });

  it('a game session stores its preset; a classic game has none', async () => {
    const parent = await createConversation(db, A, 'Home');
    const child = await createConversation(db, A, 'Game', { parentConversationId: parent.id, presetId: 'pictionary' });
    const players = [{ name: 'Maya', band: 'kid' as const }];
    const preset = await createGameSession(db, A, { conversationId: child.id, game: 'animal_riddles', players, state: {}, presetId: 'pictionary' });
    const classic = await createGameSession(db, A, { conversationId: parent.id, game: 'simon_says', players, state: {} });
    expect((await getGameSession(db, A, preset.id))?.presetId).toBe('pictionary');
    expect((await getGameSession(db, A, classic.id))?.presetId).toBeNull();
  });
});
