/**
 * The photo folders migration (D-40.4-b0, *_photo_folders.sql) on real
 * Postgres: owner-only RLS, a case-insensitive unique name per account, at
 * most one slideshow folder per account, and the auth.users cascade.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminDatabaseUrl, withAdmin, type PgTestDb } from './support/pg-template.ts';
import { addAccount, closeTestDb, createTestDb, withUserRaw, type TestDb } from './support/test-db.ts';

describe('bob.photo_folders (D-40.4-b0)', () => {
  let db: TestDb;
  let A: string;
  let B: string;
  const insert = (uid: string, name: string, slideshow = false): Promise<unknown> =>
    withUserRaw(db, uid, (tx) => tx.query(
      `insert into bob.photo_folders (user_id, name, slideshow) values ($1, $2, $3)`,
      [uid, name, slideshow],
    ));
  const names = (uid: string): Promise<string[]> =>
    withUserRaw(db, uid, async (tx) =>
      (await tx.query<{ name: string }>(`select name from bob.photo_folders order by name`)).rows.map((r) => r.name));

  beforeAll(async () => {
    db = await createTestDb();
    A = (await addAccount(db)).userId;
    B = (await addAccount(db)).userId;
  }, 120_000);

  afterAll(async () => {
    if (db) await closeTestDb(db);
  });

  it('the owner sees their folder with the defaults; another account sees nothing and cannot write as the owner', async () => {
    await insert(A, 'Holidays');
    const row = await withUserRaw(db, A, async (tx) =>
      (await tx.query<{ message_ids: string[]; slideshow: boolean }>(
        `select message_ids, slideshow from bob.photo_folders where name = 'Holidays'`,
      )).rows[0]);
    expect(row).toEqual({ message_ids: [], slideshow: false });
    expect(await names(B)).toEqual([]);
    await expect(withUserRaw(db, B, (tx) => tx.query(
      `insert into bob.photo_folders (user_id, name) values ($1, 'Stolen')`, [A],
    ))).rejects.toThrow(/row-level security/);
  });

  it('refuses a duplicate name in a different case for the same account, but allows it for another account', async () => {
    await insert(A, 'Garden');
    await expect(insert(A, 'gARDEN')).rejects.toThrow(/duplicate key/);
    await insert(B, 'garden');
    expect(await names(B)).toEqual(['garden']);
  });

  it('refuses a second slideshow folder for the same account', async () => {
    await insert(A, 'Show one', true);
    await expect(insert(A, 'Show two', true)).rejects.toThrow(/duplicate key/);
    await insert(B, 'Show B', true);
  });

  it('refuses a blank or over-long name and more than 500 message ids', async () => {
    await expect(insert(A, '   ')).rejects.toThrow(/check constraint/);
    await expect(insert(A, 'x'.repeat(41))).rejects.toThrow(/check constraint/);
    await expect(withUserRaw(db, A, (tx) => tx.query(
      `insert into bob.photo_folders (user_id, name, message_ids) values ($1, 'Big', array_fill('m'::text, array[501]))`, [A],
    ))).rejects.toThrow(/check constraint/);
  });

  it("deleting the auth user cascades to their folders", async () => {
    await withAdmin(await adminDatabaseUrl((db as PgTestDb).databaseName), (sql) => sql`delete from auth.users where id = ${A}`);
    const left = await withAdmin(await adminDatabaseUrl((db as PgTestDb).databaseName), (sql) =>
      sql<{ n: number }[]>`select count(*)::int as n from bob.photo_folders where user_id = ${A}`);
    expect(left[0]?.n).toBe(0);
  });
});
