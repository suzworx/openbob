/**
 * The pictures store (I-42.5-a, *_pictures.sql) on real Postgres: insert and get round-trip the bytes, another
 * account's id reads as nothing, the purge drops rows over 24 h while keeping fresh ones, only the server may call it,
 * a failing purge never blocks an insert, and the table refuses an oversized image or caption.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findCleared, getPicture, insertPicture, purgeExpiredPictures, type NewPicture } from '../../src/devices/pictures/store.ts';
import { adminDatabaseUrl, withAdmin, type PgTestDb } from '../support/pg-template.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { addAccount, asDb, closeTestDb, createTestDb, withUserRaw, type TestDb } from '../support/test-db.ts';

const PIC: NewPicture = {
  image: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
  contentType: 'image/jpeg',
  caption: 'A red panda',
  source: 'Pixabay',
};

describe('bob.pictures store (I-42.5-a)', () => {
  let db: TestDb;
  let A: string;
  let B: string;
  const admin = async <T>(fn: Parameters<typeof withAdmin<T>>[1]): Promise<T> =>
    withAdmin(await adminDatabaseUrl((db as PgTestDb).databaseName), fn);

  beforeAll(async () => {
    db = await createTestDb();
    A = (await addAccount(db)).userId;
    B = (await addAccount(db)).userId;
  }, 120_000);

  afterAll(async () => {
    if (db) await closeTestDb(db);
  });

  it('stores a picture and gets it back for its owner', async () => {
    const id = await insertPicture(asDb(db), A, PIC);
    const got = await getPicture(asDb(db), A, id);
    expect(got).toMatchObject({ id, contentType: 'image/jpeg', caption: 'A red panda', source: 'Pixabay' });
    expect(Array.from(got?.image ?? [])).toEqual(Array.from(PIC.image));
  });

  it("returns nothing for another account's picture and for a malformed id", async () => {
    const id = await insertPicture(asDb(db), A, PIC);
    expect(await getPicture(asDb(db), B, id)).toBeNull();
    expect(await getPicture(asDb(db), A, 'pic_not-a-uuid')).toBeNull();
  });

  it('purges rows over 24 h across accounts and keeps fresh ones', async () => {
    const old = await insertPicture(asDb(db), A, PIC);
    const oldB = await insertPicture(asDb(db), B, PIC);
    const fresh = await insertPicture(asDb(db), A, PIC);
    await admin((sql) => sql`update bob.pictures set created_at = now() - interval '25 hours'
      where id in (${old}, ${oldB})`);
    expect(await getPicture(asDb(db), A, old)).toBeNull();
    expect(await purgeExpiredPictures(asDb(db))).toBeGreaterThanOrEqual(2);
    const left = await admin((sql) => sql<{ id: string }[]>`select id::text as id from bob.pictures
      where id in (${old}, ${oldB}, ${fresh})`);
    expect(left.map((r) => r.id)).toEqual([fresh]);
  });

  it("findCleared reuses the owner's live row for the same key only (I-42.1-lat-b)", async () => {
    const key = 'a'.repeat(64);
    const id = await insertPicture(asDb(db), A, { ...PIC, vetKey: key });
    expect(await findCleared(asDb(db), A, key)).toEqual({ id, caption: 'A red panda', source: 'Pixabay' });
    expect(await findCleared(asDb(db), A, 'b'.repeat(64))).toBeNull();
  });

  it("findCleared never reuses another account's picture", async () => {
    const key = 'c'.repeat(64);
    await insertPicture(asDb(db), A, { ...PIC, vetKey: key });
    expect(await findCleared(asDb(db), B, key)).toBeNull();
  });

  it('findCleared misses an expired row and one too close to expiry', async () => {
    const key = 'd'.repeat(64);
    const old = await insertPicture(asDb(db), A, { ...PIC, vetKey: key });
    await admin((sql) => sql`update bob.pictures set created_at = now() - interval '23 hours 58 minutes' where id = ${old}`);
    expect(await findCleared(asDb(db), A, key)).toBeNull();
    await admin((sql) => sql`update bob.pictures set created_at = now() - interval '25 hours' where id = ${old}`);
    expect(await findCleared(asDb(db), A, key)).toBeNull();
  });

  it('refuses a vet key that is not a sha256 hex', async () => {
    await expect(insertPicture(asDb(db), A, { ...PIC, vetKey: 'red panda' })).rejects.toThrow(/check constraint/);
  });

  it('refuses the purge definer to an account role', async () => {
    await expect(withUserRaw(db, A, (tx) => tx.query('select bob_private.purge_expired_pictures(24)')))
      .rejects.toThrow(/permission denied/);
  });

  it('refuses an image over 2 MiB and a caption over 60 characters', async () => {
    await expect(insertPicture(asDb(db), A, { ...PIC, image: new Uint8Array(2 * 1024 * 1024 + 1) }))
      .rejects.toThrow(/check constraint/);
    await expect(insertPicture(asDb(db), A, { ...PIC, caption: 'x'.repeat(61) }))
      .rejects.toThrow(/check constraint/);
  });

  it('still stores the picture when the purge fails', async () => {
    const real = asDb(db);
    const failingPurge: Db = {
      query: <T>(sql: string, params?: unknown[]): Promise<T[]> =>
        sql.includes('purge_expired_pictures') ? Promise.reject(new Error('purge down')) : real.query<T>(sql, params),
      tx: real.tx,
    };
    const id = await insertPicture(failingPurge, A, PIC);
    expect((await getPicture(real, A, id))?.caption).toBe('A red panda');
  });
});
