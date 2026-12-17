/**
 * D-13.3-b4: the memory column probe caches `true` for the process but
 * re-probes a cached `false` after MEMORY_COLUMN_RECHECK_MS, so a migration
 * applied while the server runs is picked up without a restart.
 * Default suite: a fake Db and an injected clock.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_COLUMN_RECHECK_MS, memoryOriginColumn, resetMemorySpaceColumn } from '../../src/memory/space-column.ts';
import type { Db } from '../../src/platform/db/db.ts';

function fakeDb(answers: boolean[]): { db: Db; query: ReturnType<typeof vi.fn> } {
  const query = vi.fn(async () => [{ has_origin: answers.shift() ?? false }]);
  return { db: { query } as unknown as Db, query };
}

describe('memory column probe', () => {
  afterEach(() => resetMemorySpaceColumn());

  it('re-probes a cached false once the recheck window has passed', async () => {
    let now = 1_000;
    resetMemorySpaceColumn(() => now);
    const { db, query } = fakeDb([false, true]);
    expect(await memoryOriginColumn(db)).toBe(false);
    now += MEMORY_COLUMN_RECHECK_MS - 1;
    expect(await memoryOriginColumn(db)).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
    now += 1;
    expect(await memoryOriginColumn(db)).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('keeps a cached true forever', async () => {
    let now = 0;
    resetMemorySpaceColumn(() => now);
    const { db, query } = fakeDb([true, false]);
    expect(await memoryOriginColumn(db)).toBe(true);
    now += MEMORY_COLUMN_RECHECK_MS * 10;
    expect(await memoryOriginColumn(db)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
