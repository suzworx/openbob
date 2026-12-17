/**
 * D-24.2-d (owner O22): a voice forget happens in two steps. The first call
 * names what would go (a short paraphrase, never raw sensitive content) and
 * deletes nothing; only `confirm: true` from a LATER turn (a new callback
 * bag, so after the person could answer) of the same user's same conversation
 * deletes. A confirm the server never asked for, or one sent in the asking
 * turn's own step loop, is refused, and a turn with no conversation can
 * neither ask nor confirm. This pins the server-side gate; whether the model
 * asks well is the eval's job. Default suite: the store is a fake, no DB.
 */
import { randomUUID } from 'node:crypto';
import { createMemoryTools } from '@bob/ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryCallbacks, FORGET_PENDING_MAX, pendingForgetCount } from '../../src/memory/callbacks.ts';
import type { Db } from '../../src/platform/db/db.ts';

const store = vi.hoisted(() => ({
  deleteMemory: vi.fn(),
  findBestMatch: vi.fn(),
  applyExtractionOps: vi.fn(),
  latestConversationMemoryId: vi.fn(),
  getMemory: vi.fn(),
  nearestCurrentMemories: vi.fn(),
}));
vi.mock('../../src/memory/store.ts', () => store);

const db = {
  tx: async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => fn({ query: async () => ({ rows: [] }) } as unknown as Db),
} as unknown as Db;

type JournalCall = [string, Record<string, string | number | boolean | undefined>];

const MEMORY = { id: 'mem_1', content: 'Prefers chai over coffee in the morning', sensitive: false };
const SECRET_MEMORY = { id: 'mem_2', content: 'Has diabetes and takes insulin daily', sensitive: true };

function callbacks(userId: string, conversationId: string | null, journal: JournalCall[] = []): ReturnType<typeof createMemoryCallbacks> {
  return createMemoryCallbacks(db, userId, {
    isAvailable: async () => true,
    turn: { conversationId, messageId: null, surface: 'device' },
    journal: (event, fields) => journal.push([event, fields]),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  store.deleteMemory.mockResolvedValue(true);
  store.getMemory.mockImplementation(async (_db: Db, _user: string, id: string) =>
    [MEMORY, SECRET_MEMORY].find((m) => m.id === id) ?? null);
  store.latestConversationMemoryId.mockResolvedValue('mem_1');
});

describe('forget asks before it deletes (D-24.2-d)', () => {
  it('the first call deletes nothing and returns a paraphrase', async () => {
    const result = await callbacks(randomUUID(), randomUUID()).forget({ recent: true });
    expect(store.deleteMemory).not.toHaveBeenCalled();
    expect(result).toMatchObject({ deleted: 0, memory_id: null, pending: true });
    expect((result as { would_forget: string }).would_forget).toContain('chai');
  });

  it('an id or a clear query match also only asks', async () => {
    const user = randomUUID();
    const conversation = randomUUID();
    await callbacks(user, conversation).forget({ id: 'mem_1' });
    store.findBestMatch.mockResolvedValue({ match: { ...MEMORY, score: 1 } });
    await callbacks(user, conversation).forget({ query: 'chai' });
    expect(store.deleteMemory).not.toHaveBeenCalled();
  });

  it('a sensitive memory is never paraphrased with its content', async () => {
    const result = await callbacks(randomUUID(), randomUUID()).forget({ id: 'mem_2' });
    const said = (result as { would_forget: string }).would_forget;
    expect(said).not.toMatch(/diabetes|insulin/i);
    expect(store.deleteMemory).not.toHaveBeenCalled();
  });

  it('the confirmed second call deletes the asked memory, once', async () => {
    const user = randomUUID();
    const conversation = randomUUID();
    await callbacks(user, conversation).forget({ recent: true });
    // A fresh callback bag (the next turn) in the same conversation.
    const result = await callbacks(user, conversation).forget({ confirm: true });
    expect(result).toEqual({ deleted: 1, memory_id: 'mem_1' });
    expect(store.deleteMemory).toHaveBeenCalledTimes(1);
    expect(store.deleteMemory.mock.calls[0]![1]).toBe(user);
    expect(store.deleteMemory.mock.calls[0]![2]).toBe('mem_1');
    const again = await callbacks(user, conversation).forget({ confirm: true });
    expect(again).toMatchObject({ deleted: 0, refused: 'no_pending' });
    expect(store.deleteMemory).toHaveBeenCalledTimes(1);
  });

  it('a confirm with no prior ask is refused', async () => {
    const result = await callbacks(randomUUID(), randomUUID()).forget({ confirm: true });
    expect(result).toMatchObject({ deleted: 0, memory_id: null, refused: 'no_pending' });
    expect(store.deleteMemory).not.toHaveBeenCalled();
  });

  it('a confirm from another user or another conversation is refused', async () => {
    const user = randomUUID();
    const conversation = randomUUID();
    await callbacks(user, conversation).forget({ recent: true });
    const otherUser = await callbacks(randomUUID(), conversation).forget({ confirm: true });
    const otherConversation = await callbacks(user, randomUUID()).forget({ confirm: true });
    expect(otherUser).toMatchObject({ refused: 'no_pending' });
    expect(otherConversation).toMatchObject({ refused: 'no_pending' });
    expect(store.deleteMemory).not.toHaveBeenCalled();
  });

  it('an expired ask is refused', async () => {
    vi.useFakeTimers();
    try {
      const user = randomUUID();
      const conversation = randomUUID();
      await callbacks(user, conversation).forget({ recent: true });
      vi.advanceTimersByTime(10 * 60 * 1000);
      const result = await callbacks(user, conversation).forget({ confirm: true });
      expect(result).toMatchObject({ refused: 'no_pending' });
      expect(store.deleteMemory).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the journal carries no memory content on ask, confirm or refusal', async () => {
    const journal: JournalCall[] = [];
    const user = randomUUID();
    const conversation = randomUUID();
    await callbacks(user, conversation, journal).forget({ id: 'mem_2' });
    await callbacks(user, conversation, journal).forget({ confirm: true });
    await callbacks(user, conversation, journal).forget({ confirm: true });
    await callbacks(user, conversation, journal).forget({ recent: true });
    const events = journal.map(([event]) => event);
    expect(events).toEqual(expect.arrayContaining(['v2.memory_forget_asked', 'v2.memory_forgotten', 'v2.memory_forget_refused']));
    const text = JSON.stringify(journal);
    for (const m of [MEMORY, SECRET_MEMORY]) {
      for (const word of m.content.split(' ').filter((w) => w.length > 4)) expect(text).not.toContain(word);
    }
  });

  it('ask then confirm in the same turn (one callback bag) deletes nothing, and the ask survives', async () => {
    const user = randomUUID();
    const conversation = randomUUID();
    const bag = callbacks(user, conversation);
    await bag.forget({ recent: true });
    const result = await bag.forget({ confirm: true });
    expect(result).toMatchObject({ deleted: 0, memory_id: null, refused: 'same_turn' });
    expect(store.deleteMemory).not.toHaveBeenCalled();
    // The person's real yes, from the next turn (a new bag), still deletes.
    expect(await callbacks(user, conversation).forget({ confirm: true })).toEqual({ deleted: 1, memory_id: 'mem_1' });
  });

  it('a turn with no conversation can neither ask nor confirm', async () => {
    const user = randomUUID();
    const asked = await callbacks(user, null).forget({ recent: true });
    const byId = await callbacks(user, null).forget({ id: 'mem_1' });
    const confirmed = await callbacks(user, null).forget({ confirm: true });
    for (const result of [asked, byId, confirmed]) expect(result).toMatchObject({ deleted: 0, memory_id: null, refused: 'no_conversation' });
    expect(store.deleteMemory).not.toHaveBeenCalled();
  });

  it('expired asks are swept and the pending map is capped, oldest out first', async () => {
    vi.useFakeTimers();
    try {
      const user = randomUUID();
      for (let i = 0; i < 5; i += 1) await callbacks(user, randomUUID()).forget({ id: 'mem_1' });
      vi.advanceTimersByTime(10 * 60 * 1000);
      await callbacks(user, randomUUID()).forget({ id: 'mem_1' });
      expect(pendingForgetCount()).toBe(1);

      const first = randomUUID();
      await callbacks(user, first).forget({ id: 'mem_1' });
      let last = first;
      for (let i = 0; i < FORGET_PENDING_MAX; i += 1) {
        last = randomUUID();
        await callbacks(user, last).forget({ id: 'mem_1' });
      }
      expect(pendingForgetCount()).toBe(FORGET_PENDING_MAX);
      expect(await callbacks(user, first).forget({ confirm: true })).toMatchObject({ refused: 'no_pending' });
      expect(await callbacks(user, last).forget({ confirm: true })).toMatchObject({ deleted: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the forget tool tells the model why a confirm was refused', () => {
  async function toolText(user: string, conversation: string | null, bag = callbacks(user, conversation)): Promise<string> {
    const forget = createMemoryTools(bag).forget as unknown as { execute: (input: unknown, options: unknown) => Promise<unknown> };
    return String(await forget.execute({ confirm: true }, { toolCallId: 't', messages: [] }));
  }

  it('same turn: wait for the yes; no conversation: use the Memory page; no ask: name it first', async () => {
    const user = randomUUID();
    const conversation = randomUUID();
    const bag = callbacks(user, conversation);
    await bag.forget({ recent: true });
    expect(await toolText(user, conversation, bag)).toMatch(/wait for the person's yes/);
    expect(await toolText(user, null)).toMatch(/can't forget that here.*Memory page/);
    expect(await toolText(randomUUID(), randomUUID())).toMatch(/no forget is waiting for a yes/);
  });
});
