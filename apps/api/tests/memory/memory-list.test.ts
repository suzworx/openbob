/**
 * D-13.3-a (owner O24): "what do you know about me" is the read-only
 * list_memories tool. It returns the count of current memories plus the five
 * newest, each a short trimmed snippet; a sensitive memory is named by kind
 * only, never its content; the rest is pointed to on the Memory page. The
 * journal carries the count only. Default suite: the store is a fake, no DB
 * (user scoping and superseded rows are pinned in memory-list.db.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryTools } from '@bob/ai';
import { listMemoriesOutputSchema } from '@bob/ai/testing';
import { createMemoryCallbacks } from '../../src/memory/callbacks.ts';
import type { Db } from '../../src/platform/db/db.ts';

const store = vi.hoisted(() => ({ recentCurrentMemories: vi.fn() }));
vi.mock('../../src/memory/store.ts', () => store);

const db = {} as unknown as Db;
type JournalCall = [string, Record<string, string | number | boolean | undefined>];

function memory(content: string, sensitive = false): { id: string; content: string; sensitive: boolean } {
  return { id: randomUUID(), content, sensitive };
}

function callbacks(journal: JournalCall[] = [], available = true): ReturnType<typeof createMemoryCallbacks> {
  return createMemoryCallbacks(db, randomUUID(), {
    isAvailable: async () => available,
    turn: { conversationId: randomUUID(), messageId: null, surface: 'device' },
    journal: (event, fields) => journal.push([event, fields]),
  });
}

const LONG = 'User loves long walks along the beach at sunset with their two golden retrievers';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('list_memories (D-13.3-a, O24)', () => {
  it('returns the count and the five newest, each a short snippet', async () => {
    const rows = [LONG, 'User prefers chai', 'User lives in Pune', 'User has a cat', 'User plays chess'].map((c) => memory(c));
    store.recentCurrentMemories.mockResolvedValue({ count: 12, memories: rows });
    const result = await callbacks().listMemories();
    expect(store.recentCurrentMemories).toHaveBeenCalledWith(db, expect.any(String), 5);
    expect(result).toMatchObject({ count: 12 });
    const recent = (result as { recent: string[] }).recent;
    expect(recent).toHaveLength(5);
    expect(recent[1]).toBe('User prefers chai');
    expect(recent[0]!.length).toBeLessThanOrEqual(60);
    expect(recent[0]!.endsWith('…')).toBe(true);
  });

  it('a sensitive memory is given by kind only', async () => {
    store.recentCurrentMemories.mockResolvedValue({
      count: 3,
      memories: [
        memory('User has diabetes and takes insulin'),
        memory('User secretly collects stamps', true),
        memory('User salary is high'),
      ],
    });
    const recent = ((await callbacks().listMemories()) as { recent: string[] }).recent;
    expect(recent).toEqual(['a health detail', 'a private detail', 'a money detail']);
  });

  it('no memories gives a kind empty result', async () => {
    store.recentCurrentMemories.mockResolvedValue({ count: 0, memories: [] });
    const tools = createMemoryTools(callbacks());
    const out = await tools.list_memories.execute!({}, { toolCallId: 't', messages: [], context: {} });
    expect(out).toMatchObject({ count: 0, recent: [] });
    expect(JSON.stringify(out)).toMatch(/nothing/i);
  });

  it('the tool points to the Memory page for the rest', async () => {
    store.recentCurrentMemories.mockResolvedValue({ count: 9, memories: [memory('User prefers chai')] });
    const out = await createMemoryTools(callbacks()).list_memories.execute!({}, { toolCallId: 't', messages: [], context: {} });
    expect(JSON.stringify(out)).toContain('Memory page');
  });

  it('memory off returns the disabled result without touching the store', async () => {
    expect(await callbacks([], false).listMemories()).toEqual({ disabled: true });
    expect(store.recentCurrentMemories).not.toHaveBeenCalled();
  });

  it('the journal carries the count only, never memory content', async () => {
    store.recentCurrentMemories.mockResolvedValue({ count: 2, memories: [memory('User prefers chai'), memory('User has asthma')] });
    const journal: JournalCall[] = [];
    await callbacks(journal).listMemories();
    expect(journal).toEqual([['v2.memory_tool_listed', { count: 2 }]]);
    expect(JSON.stringify(journal)).not.toMatch(/chai|asthma|health/i);
  });

  it('listMemoriesOutputSchema parses the listed, empty and disabled forms', () => {
    expect(listMemoriesOutputSchema.parse({ count: 7, recent: ['User prefers chai'], note: 'The rest are on the Memory page.' })).toMatchObject({ count: 7 });
    expect(listMemoriesOutputSchema.parse({ count: 0, recent: [], disabled: true })).toMatchObject({ disabled: true });
    expect(() => listMemoriesOutputSchema.parse({ count: -1, recent: [] })).toThrow();
    expect(() => listMemoriesOutputSchema.parse({ count: 1, recent: [], content: 'raw' })).toThrow();
  });
});
