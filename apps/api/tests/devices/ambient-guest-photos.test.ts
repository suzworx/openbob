/**
 * D-40.4-b4 (owner O35): while a guest is at the Bob box, the Gallery and the photo route are the account's chosen
 * slideshow folder alone, enforced by the server from the device's live guest state (D31), never a client parameter.
 * Real HTTP over the real local Postgres under RLS, with the box's session in the real device-session registry. With a
 * folder chosen the guest's list is its photos only and an in-account photo outside it is a 404, even after the owner
 * opted chat uploads in; deleting the folder mid-visit leaves the guest an empty list and 404s rather than every
 * photo; with no folder chosen the D31 rules stand; the owner is never limited; another account's photo is still a
 * 404. A fake clock (Date only) keeps the photo messages in order.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { postAssistantPhoto } from '../../src/conversations/assistant-photo.ts';
import { appendMessage, createConversation } from '../../src/conversations/store.ts';
import { createAmbientRouter } from '../../src/devices/ambient-http.ts';
import { addNewestPhoto, createPhotoFolder, deletePhotoFolder, setSlideshowFolder } from '../../src/devices/photo-folders.ts';
import { patchDeviceSettings } from '../../src/devices/settings-store.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const image = (bytes: number): Record<string, string> =>
  ({ type: 'file', mediaType: 'image/png', filename: 'photo', url: `data:image/png;base64,${randomBytes(bytes).toString('base64')}` });
const jpeg = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(4000)]);
let clock = Date.UTC(2026, 11, 10, 9, 0);
const tick = (): void => {
  clock += 1000;
  vi.setSystemTime(clock);
};

describe('a guest at the box sees only the slideshow folder', () => {
  let pg: TestDb;
  let db: Db;
  let owner = '';
  let stranger = '';
  let deviceId = '';
  let server: Server;
  let base = '';
  const token = `bobd_${randomBytes(32).toString('base64url')}`;
  const ids = { folder: '', selfie: '', outside: '', stranger: '' };
  let folderId = '';
  const stops: Array<() => void> = [];

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);
  const gallery = async (query = ''): Promise<string[]> => {
    const response = await fetch(`${base}/photos${query}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    return ((await response.json()) as { photos: Array<{ id: string }> }).photos.map((photo) => photo.id);
  };
  const photo = async (id: string): Promise<number> =>
    (await fetch(`${base}/photo/${id}`, { headers: { Authorization: `Bearer ${token}` } })).status;

  /** The box's live session in the real registry; guest state lives there (D31), not in a request. */
  function connect(guest: boolean): { session: Record<string, unknown>; stop: () => void } {
    const socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    rememberSocketCaps(socket as unknown as WebSocket, ['os_settings']);
    const session: Record<string, unknown> = { id: `sess-${randomUUID()}`, stage: 'ready', settingsReported: true, deviceState: { guest } };
    getDeviceSessions().register(socket as unknown as WebSocket, session as never, owner, deviceId);
    const stop = (): void => { getDeviceSessions().unregister(session as never); };
    stops.push(stop);
    return { session, stop };
  }

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    pg = await createTestDb();
    db = asDb(pg);
    owner = (await addAccount(pg)).userId;
    stranger = (await addAccount(pg)).userId;
    const [device] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'Bob box', 'android', '1.0.0', $2) returning id`,
      [owner, createHash('sha256').update(token).digest()],
    );
    deviceId = device?.id ?? '';
    // The owner's chat uploads are allowed at all (ambient_photos selfies_and_chat): the guest's limit is then the
    // folder alone, not this setting.
    await patchDeviceSettings(db, owner, deviceId, { ambient_photos: 'selfies_and_chat' }, { osSettingsCap: true });
    const chat = await createConversation(db, owner, 'Family');
    const upload = async (): Promise<string> => {
      tick();
      return (await appendMessage(db, owner, chat.id, { role: 'user', parts: [image(12_000)], origin: 'web_text' }))?.id ?? '';
    };
    const baby = await createPhotoFolder(db, owner, 'Baby');
    folderId = baby.status === 'created' ? baby.folder.id : '';
    ids.folder = await upload();
    expect(await addNewestPhoto(db, owner, 'Baby')).toMatchObject({ status: 'added' });
    tick();
    ids.selfie = await postAssistantPhoto(db, { publish: () => undefined }, { userId: owner, conversationId: chat.id, jpeg: jpeg() });
    tick();
    ids.outside = await upload();
    const theirs = await createConversation(db, stranger, 'Not yours');
    tick();
    ids.stranger = (await appendMessage(db, stranger, theirs.id, { role: 'user', parts: [image(12_000)], origin: 'web_text' }))?.id ?? '';
    expect(await setSlideshowFolder(db, owner, folderId)).toBe(true);
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: getDeviceSessions() }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
  }, 120_000);

  afterAll(async () => {
    for (const stop of stops.splice(0)) stop();
    server?.close();
    vi.useRealTimers();
    await closeTestDb(pg);
  });

  it('with a folder chosen, a guest lists only its photos and gets a 404 for an in-account photo outside it', async () => {
    expect(folderId).not.toBe('');
    const { stop } = connect(true);
    try {
      expect(await gallery()).toEqual([ids.folder]);
      expect(await gallery('?slideshow=1')).toEqual([ids.folder]);
      expect(await photo(ids.folder)).toBe(200);
      // The selfie and the opted-in upload both show to the owner, never to this guest.
      expect(await photo(ids.selfie)).toBe(404);
      expect(await photo(ids.outside)).toBe(404);
    } finally {
      stop();
    }
  });

  it('the owner is never limited, and the same box is unbounded once its session reports the guest gone', async () => {
    const { session, stop } = connect(true);
    try {
      expect(await gallery()).toEqual([ids.folder]);
      session.deviceState = { guest: false };
      expect(await gallery()).toEqual([ids.outside, ids.selfie, ids.folder]);
      expect(await gallery('?slideshow=1')).toEqual([ids.folder]);
      expect(await photo(ids.outside)).toBe(200);
      expect(await photo(ids.selfie)).toBe(200);
    } finally {
      stop();
    }
  });

  it('a folder deleted mid-visit leaves the guest an empty list and 404s, never every photo', async () => {
    const { stop } = connect(true);
    try {
      // The first read makes the visit's rule the folder (O35).
      expect(await gallery()).toEqual([ids.folder]);
      expect(await deletePhotoFolder(db, owner, folderId)).toBe(true);
      expect(await gallery()).toEqual([]);
      expect(await gallery('?slideshow=1')).toEqual([]);
      expect(await photo(ids.folder)).toBe(404);
      expect(await photo(ids.outside)).toBe(404);
    } finally {
      stop();
    }
  });

  it('with no folder chosen, a guest keeps the D31 rules: the ambient_photos source', async () => {
    const { stop } = connect(true);
    try {
      expect(await gallery()).toEqual([ids.outside, ids.selfie, ids.folder]);
      expect(await photo(ids.outside)).toBe(200);
      expect(await photo(ids.selfie)).toBe(200);
    } finally {
      stop();
    }
  });

  it("another account's photo is still a 404, and is never in this account's Gallery", async () => {
    const { stop } = connect(true);
    try {
      expect(await photo(ids.stranger)).toBe(404);
      expect(await gallery()).not.toContain(ids.stranger);
    } finally {
      stop();
    }
  });
});
