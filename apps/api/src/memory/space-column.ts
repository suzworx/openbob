/** Whether new memory rows can carry their space and their origin (a hosted
 *  store can lag the migration: production applies migrations only from CI
 *  after merge). Kept out of available.ts so tests that mock the availability
 *  guard wholesale do not also have to fake this probe. */
import type { Db } from '../platform/db/db.ts';

type MemoryColumn = 'space_id' | 'origin';

/** to_regclass never errors, so the probe is safe inside the caller's
 *  transaction (an error there would abort it). */
const columnSql = (column: MemoryColumn): string => `
  select exists (
    select 1 from pg_attribute
    where attrelid = to_regclass('bob.memories') and attname = '${column}' and not attisdropped
  ) as has_${column}
`;

/** A cached `false` is re-probed after this long, so a migration applied while
 *  the server runs is picked up without a restart; a `true` is kept. */
export const MEMORY_COLUMN_RECHECK_MS = 5 * 60_000;

/** Process-wide: inserts run on per-transaction Db handles, so a per-Db cache
 *  would probe every insert. One database per process. */
const columnCache = new Map<MemoryColumn, { probe: Promise<boolean>; at: number }>();
let now: () => number = Date.now;

/** Probed once per column, again after MEMORY_COLUMN_RECHECK_MS while false;
 *  never throws (an error is false, not cached). */
async function memoryColumn(db: Db, column: MemoryColumn): Promise<boolean> {
  const cached = columnCache.get(column);
  if (cached && (now() - cached.at < MEMORY_COLUMN_RECHECK_MS || (await cached.probe))) return cached.probe;
  const entry: { probe: Promise<boolean>; at: number } = { at: now(), probe: Promise.resolve(false) };
  entry.probe = Promise.resolve().then(() => db.query<Record<string, unknown>>(columnSql(column))).then(
    (rows) => rows[0]?.[`has_${column}`] === true,
    () => {
      if (columnCache.get(column) === entry) columnCache.delete(column);
      return false;
    },
  );
  columnCache.set(column, entry);
  return entry.probe;
}

export function memorySpaceColumn(db: Db): Promise<boolean> {
  return memoryColumn(db, 'space_id');
}

/** bob.memories.origin (D-13.3-b3): which write path made the row. */
export function memoryOriginColumn(db: Db): Promise<boolean> {
  return memoryColumn(db, 'origin');
}

/** Clears the cache; tests inject a clock for the recheck window. */
export function resetMemorySpaceColumn(clock: () => number = Date.now): void {
  columnCache.clear();
  now = clock;
}
