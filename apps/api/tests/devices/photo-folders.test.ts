/**
 * The photo folders store (D-40.4-b) on the real local Postgres under RLS: a user's named folders of chat photos, at
 * most one of which feeds the Bob box slideshow. Every read and write runs as the owner (withUser), so another account
 * sees nothing. A fake clock (Date only) keeps the photo messages in order.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { postAssistantPhoto } from '../../src/conversations/assistant-photo.ts';
import { appendMessage, createConversation } from '../../src/conversations/store.ts';
import {
  addNewestPhoto, createPhotoFolder, deletePhotoFolder, getSlideshowFolder, listPhotoFolders, setSlideshowFolder,
} from '../../src/devices/photo-folders.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const image = (bytes: number): Record<string, string> =>
  ({ type: 'file', mediaType: 'image/png', filename: 'photo', url: `data:image/png;base64,${randomBytes(bytes).toString('base64')}` });
let clock = Date.UTC(2026, 11, 1, 10, 0);
const tick = (): void => {
  clock += 1000;
  vi.setSystemTime(clock);
};

describe('the photo folders store', () => {
  let pg: TestDb;
  let db: Db;
  let owner = '';
  let other = '';
  let chatId = '';

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, unknown>>>(sql, params as never[])),
    ]);
  /** The owner's one folder's ids, read as the admin (the store has no reader of raw ids). */
  const storedIds = async (): Promise<string[]> =>
    ((await admin(`select message_ids from bob.photo_folders where user_id = $1 and lower(name) = 'baby'`, [owner]))[0]?.message_ids ?? []) as string[];
  const upload = async (conversationId = chatId): Promise<string> => {
    tick();
    return (await appendMessage(db, owner, conversationId, { role: 'user', parts: [image(12_000)], origin: 'web_text' }))?.id ?? '';
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    pg = await createTestDb();
    db = asDb(pg);
    owner = (await addAccount(pg)).userId;
    other = (await addAccount(pg)).userId;
    chatId = (await createConversation(db, owner, 'Baby')).id;
  }, 120_000);

  afterAll(async () => {
    vi.useRealTimers();
    await closeTestDb(pg);
  });

  it('creates a folder with a trimmed name and lists it with no photos', async () => {
    const made = await createPhotoFolder(db, owner, '  Baby  ');
    expect(made).toMatchObject({ status: 'created', folder: { name: 'Baby' } });
    const id = 'folder' in made ? made.folder.id : '';
    expect(await listPhotoFolders(db, owner)).toEqual([{ id, name: 'Baby', photos: 0, slideshow: false }]);
  });

  it('refuses a duplicate name in another case and spacing, and a blank or over-long name', async () => {
    const again = await createPhotoFolder(db, owner, ' bABY ');
    expect(again.status).toBe('exists');
    expect((await listPhotoFolders(db, owner)).map((f) => f.name)).toEqual(['Baby']);
    expect((await createPhotoFolder(db, owner, '   ')).status).toBe('invalid');
    expect((await createPhotoFolder(db, owner, 'x'.repeat(41))).status).toBe('invalid');
  });

  it('stores a name with inner spaces collapsed, so "Beach  trip" and "beach trip" are one folder', async () => {
    const made = await createPhotoFolder(db, owner, ' Beach 	 trip ');
    expect(made).toMatchObject({ status: 'created', folder: { name: 'Beach trip' } });
    expect((await createPhotoFolder(db, owner, 'beach trip')).status).toBe('exists');
    expect((await listPhotoFolders(db, owner)).map((f) => f.name)).toEqual(['Baby', 'Beach trip']);
    if ('folder' in made) expect(await deletePhotoFolder(db, owner, made.folder.id)).toBe(true);
  });

  it('adds the newest photo once, however often it is asked', async () => {
    const first = await upload();
    expect(await addNewestPhoto(db, owner, 'baby')).toMatchObject({ status: 'added', photos: 1 });
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 1 });
    tick();
    const selfie = await postAssistantPhoto(db, { publish: () => undefined }, { userId: owner, conversationId: chatId, jpeg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(12_000)]) });
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 2 });
    expect(await storedIds()).toEqual([selfie, first]);
    expect(await addNewestPhoto(db, owner, 'Nope')).toEqual({ status: 'not_found' });
  });

  it('drops a photo whose message is gone', async () => {
    const [newest, oldest] = await storedIds();
    await admin(`delete from bob.messages where id = $1`, [newest]);
    const fresh = await upload();
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 2 });
    expect(await storedIds()).toEqual([fresh, oldest]);
  });

  it('drops a photo whose message lost its photo or whose chat was archived', async () => {
    const [fresh, oldest] = await storedIds();
    const oldChat = (await createConversation(db, owner, 'Old')).id;
    await upload(oldChat);
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 3 });
    await admin(`update bob.messages set photo = false where id = $1`, [fresh]);
    await admin(`update bob.conversations set archived_at = now() where id = $1`, [oldChat]);
    const latest = await upload();
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 2 });
    expect(await storedIds()).toEqual([latest, oldest]);
  });

  it('keeps the newest 500 photos', async () => {
    const [seed] = await storedIds();
    await admin(
      `insert into bob.messages
         select (jsonb_populate_record(m, jsonb_build_object('id', 'capphoto' || lpad(g::text, 4, '0'), 'position', m.position + 10000 + g, 'sequence', m.sequence + 10000 + g,
                 'created_at', timestamptz '2020-01-01' + g * interval '1 second'))).*
           from bob.messages m, generate_series(1, 500) g where m.id = $1`,
      [seed],
    );
    const cap = Array.from({ length: 500 }, (_, i) => `capphoto${String(500 - i).padStart(4, '0')}`);
    await admin(`update bob.photo_folders set message_ids = $2 where user_id = $1 and lower(name) = 'baby'`, [owner, cap]);
    const latest = await upload();
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 500 });
    expect(await storedIds()).toEqual([latest, ...cap.slice(0, 499)]);
  });

  it('refuses a malformed folder id for delete and slideshow', async () => {
    expect(await deletePhotoFolder(db, owner, 'not-a-uuid')).toBe(false);
    expect(await setSlideshowFolder(db, owner, 'not-a-uuid')).toBe(false);
    expect(await setSlideshowFolder(db, owner, "1' or '1'='1")).toBe(false);
  });

  it('keeps exactly one slideshow folder when two choices overlap', async () => {
    const a = await createPhotoFolder(db, owner, 'Race A');
    const b = await createPhotoFolder(db, owner, 'Race B');
    const ids = ['folder' in a ? a.folder.id : '', 'folder' in b ? b.folder.id : ''];
    for (let round = 0; round < 10; round += 1) {
      await setSlideshowFolder(db, owner, null);
      await expect(Promise.all([setSlideshowFolder(db, owner, ids[0]!), setSlideshowFolder(db, owner, ids[1]!)])).resolves.toEqual([true, true]);
      expect((await listPhotoFolders(db, owner)).filter((f) => f.slideshow)).toHaveLength(1);
    }
    await setSlideshowFolder(db, owner, null);
    for (const id of ids) expect(await deletePhotoFolder(db, owner, id)).toBe(true);
  });

  it('keeps one slideshow folder at a time, and deleting it leaves none', async () => {
    const baby = (await listPhotoFolders(db, owner))[0]?.id ?? '';
    const made = await createPhotoFolder(db, owner, 'Trip');
    const trip = 'folder' in made ? made.folder.id : '';
    expect(await setSlideshowFolder(db, owner, baby)).toBe(true);
    expect((await getSlideshowFolder(db, owner))?.id).toBe(baby);
    expect(await setSlideshowFolder(db, owner, trip)).toBe(true);
    expect((await getSlideshowFolder(db, owner))?.id).toBe(trip);
    expect((await listPhotoFolders(db, owner)).filter((f) => f.slideshow).map((f) => f.name)).toEqual(['Trip']);
    expect(await deletePhotoFolder(db, owner, trip)).toBe(true);
    expect(await getSlideshowFolder(db, owner)).toBeNull();
    expect(await setSlideshowFolder(db, owner, baby)).toBe(true);
    expect(await setSlideshowFolder(db, owner, null)).toBe(true);
    expect(await getSlideshowFolder(db, owner)).toBeNull();
  });

  it('shows another account nothing and lets it change nothing', async () => {
    const baby = (await listPhotoFolders(db, owner))[0]?.id ?? '';
    expect(await listPhotoFolders(db, other)).toEqual([]);
    expect(await getSlideshowFolder(db, other)).toBeNull();
    expect(await setSlideshowFolder(db, other, baby)).toBe(false);
    expect(await deletePhotoFolder(db, other, baby)).toBe(false);
    expect(await addNewestPhoto(db, other, 'Baby')).toEqual({ status: 'not_found' });
    expect((await listPhotoFolders(db, owner)).map((f) => f.name)).toEqual(['Baby']);
  });

  it('stops at 20 folders, even when creates overlap', async () => {
    const have = (await listPhotoFolders(db, owner)).length;
    for (let i = have; i < 19; i += 1) expect((await createPhotoFolder(db, owner, `F${i}`)).status).toBe('created');
    const raced = await Promise.all(Array.from({ length: 6 }, (_, i) => createPhotoFolder(db, owner, `Race ${i}`)));
    expect(raced.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(raced.filter((r) => r.status === 'limit')).toHaveLength(5);
    expect(await listPhotoFolders(db, owner)).toHaveLength(20);
    expect((await createPhotoFolder(db, owner, 'One more')).status).toBe('limit');
  });
});
