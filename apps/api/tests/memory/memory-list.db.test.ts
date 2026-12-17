// test:db suite for D-13.3-a list_memories: user-scoped under withUser / RLS,
// newest first, superseded rows excluded. Local Supabase stack only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyExtractionOps, insertMemory, recentCurrentMemories } from '../../src/memory/store.ts';
import { setupMemoryTestDb, type MemoryTestDb } from '../db-harness.ts';

describe('recentCurrentMemories (test:db)', () => {
  let env: MemoryTestDb;

  beforeAll(async () => {
    env = await setupMemoryTestDb();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('counts and lists only this user\'s current memories, newest first', async () => {
    const a = env.a.userId;
    const b = env.b.userId;
    await insertMemory(env.db, b, { kind: 'fact', content: 'list test: b owns a boat', confidence: 0.9 });
    const old = await insertMemory(env.db, a, { kind: 'fact', content: 'list test: a drives a blue car', confidence: 0.9 });
    await applyExtractionOps(env.db, a, [{ op: 'supersede', id: old.id, content: 'list test: a drives a red car', confidence: 0.9 }], {
      source: { conversationId: null, messageId: null, surface: 'web_text' },
    });
    const newest = await insertMemory(env.db, a, { kind: 'preference', content: 'list test: a prefers chai', confidence: 0.9 });

    const { count, memories } = await recentCurrentMemories(env.db, a, 5);
    const contents = memories.map((m) => m.content);
    expect(contents[0]).toBe(newest.content);
    expect(contents).toContain('list test: a drives a red car');
    expect(contents).not.toContain('list test: a drives a blue car');
    expect(contents.some((c) => c.includes('boat'))).toBe(false);
    expect(count).toBe(memories.length);
  });
});
