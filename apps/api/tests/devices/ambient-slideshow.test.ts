/**
 * The Bob box slideshow's photo folder (D-40.4-b2) on the real local Postgres under RLS: once the owner chooses a
 * folder for the slideshow, the after-idle feed and the Gallery's `?slideshow=1` list show only its photos, and a chat
 * upload in it is served even while ambient_photos is 'selfies' (owner decision O39: putting it in a folder is the
 * opt-in). An empty folder shows nothing; a deleted message drops out; a deleted folder falls back to the ambient_photos
 * source. Without `?slideshow` the Gallery is unchanged. A fake clock (Date only) keeps the photo messages in order.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { postAssistantPhoto } from '../../src/conversations/assistant-photo.ts';
import { appendMessage, createConversation, setConversationFlag } from '../../src/conversations/store.ts';
import { loadAmbient, loadAmbientPhoto } from '../../src/devices/ambient.ts';
import { createAmbientRouter } from '../../src/devices/ambient-http.ts';
import { addNewestPhoto, createPhotoFolder, deletePhotoFolder, setSlideshowFolder } from '../../src/devices/photo-folders.ts';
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

describe('the slideshow folder feeds the Bob box', () => {
  let pg: TestDb;
  let db: Db;
  let owner = '';
  let deviceId = '';
  let server: Server;
  let base = '';
  const token = `bobd_${randomBytes(32).toString('base64url')}`;
  const ids = { a: '', b: '', selfie: '', c: '', archived: '' };
  const folders = { baby: '', empty: '' };

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);
  const feedIds = async (): Promise<string[] | undefined> =>
    (await loadAmbient(db, owner, deviceId, { now: Date.now() })).photos?.map((photo) => photo.id);
  const galleryIds = async (query = ''): Promise<string[]> => {
    const response = await fetch(`${base}/photos${query}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    return ((await response.json()) as { photos: Array<{ id: string }> }).photos.map((photo) => photo.id);
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    pg = await createTestDb();
    db = asDb(pg);
    owner = (await addAccount(pg)).userId;
    const [device] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'Bob box', 'android', '1.0.0', $2) returning id`,
      [owner, createHash('sha256').update(token).digest()],
    );
    deviceId = device?.id ?? '';
    const chat = await createConversation(db, owner, 'Baby');
    const upload = async (): Promise<string> => {
      tick();
      return (await appendMessage(db, owner, chat.id, { role: 'user', parts: [image(12_000)], origin: 'web_text' }))?.id ?? '';
    };
    const baby = await createPhotoFolder(db, owner, 'Baby');
    folders.baby = baby.status === 'created' ? baby.folder.id : '';
    ids.a = await upload();
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added' });
    ids.b = await upload();
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 2 });
    tick();
    ids.selfie = await postAssistantPhoto(db, { publish: () => undefined }, {
      userId: owner, conversationId: chat.id, jpeg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(4000)]),
    });
    ids.c = await upload();
    // An upload put in the folder, then its chat archived: never shown, folder or not.
    const trip = await createConversation(db, owner, 'Trip');
    tick();
    ids.archived = (await appendMessage(db, owner, trip.id, { role: 'user', parts: [image(12_000)], origin: 'web_text' }))?.id ?? '';
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added', photos: 3 });
    await setConversationFlag(db, owner, trip.id, 'archived', true);
    const empty = await createPhotoFolder(db, owner, 'Empty');
    folders.empty = empty.status === 'created' ? empty.folder.id : '';
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined } }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
  }, 120_000);

  afterAll(async () => {
    server?.close();
    vi.useRealTimers();
    await closeTestDb(pg);
  });

  it('with no folder chosen, the feed and ?slideshow=1 show the ambient_photos source, as today', async () => {
    expect(folders.baby).not.toBe('');
    expect(await feedIds()).toEqual([ids.selfie]);
    expect(await galleryIds('?slideshow=1')).toEqual([ids.selfie]);
    expect(await galleryIds()).toEqual([ids.selfie]);
  });

  it("a folder chosen: the feed and ?slideshow=1 have only its photos, the grid stays all photos, and its uploads are served while 'selfies'", async () => {
    expect(await setSlideshowFolder(db, owner, folders.baby)).toBe(true);
    expect(await feedIds()).toEqual([ids.b, ids.a]);
    expect(await galleryIds('?slideshow=1')).toEqual([ids.b, ids.a]);
    expect(await galleryIds()).toEqual([ids.selfie]);
    expect((await loadAmbientPhoto(db, owner, deviceId, ids.a))?.mediaType).toBe('image/png');
    // An upload outside the folder still waits for the opt-in; one in it from an archived chat is never served.
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.c)).toBeNull();
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.archived)).toBeNull();
  });

  it('a deleted message drops out of the folder', async () => {
    await admin('delete from bob.messages where id = $1', [ids.a]);
    expect(await feedIds()).toEqual([ids.b]);
    expect(await galleryIds('?slideshow=1')).toEqual([ids.b]);
  });

  it('an empty folder chosen shows an empty list', async () => {
    expect(await setSlideshowFolder(db, owner, folders.empty)).toBe(true);
    expect(await feedIds()).toEqual([]);
    expect(await galleryIds('?slideshow=1')).toEqual([]);
    expect(await galleryIds()).toEqual([ids.selfie]);
  });

  it('the folder deleted falls back to all photos of the ambient_photos source, and its uploads are refused again', async () => {
    expect(await setSlideshowFolder(db, owner, folders.baby)).toBe(true);
    expect(await deletePhotoFolder(db, owner, folders.baby)).toBe(true);
    expect(await feedIds()).toEqual([ids.selfie]);
    expect(await galleryIds('?slideshow=1')).toEqual([ids.selfie]);
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.b)).toBeNull();
  });
});
