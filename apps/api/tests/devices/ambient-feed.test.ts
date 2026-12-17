/**
 * The Bob OS ambient feed on the real local Postgres under RLS: what loadAmbient reads for a box's owner and what
 * loadAmbientPhoto serves, then once over a real HTTP socket with a real device token. Tasks: the private space's
 * open top-level ones. Timers: the pending ones. Agenda: Bob's calendar within a day. Photos: messages flagged as photos
 * when written, Bob's selfies by default and the owner's uploads only after they opt in; never a PDF, a long paste, a
 * tool reply, an archived chat's photo or another account's. The
 * box's ambient settings decide which kinds are read at all. A fake clock (Date only, from a fixed day) keeps every
 * date fixed; Postgres's own timers stay real.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCalendar, createEvent } from '../../src/calendar/store.ts';
import { postAssistantPhoto } from '../../src/conversations/assistant-photo.ts';
import { appendMessage, createConversation, setConversationFlag } from '../../src/conversations/store.ts';
import { loadAmbient, loadAmbientPhoto, parsePhotoId } from '../../src/devices/ambient.ts';
import { createAmbientRouter } from '../../src/devices/ambient-http.ts';
import { DEFAULT_OS_SETTINGS, patchDeviceSettings } from '../../src/devices/settings-store.ts';
import type { AmbientPhotos, AmbientSettings } from '../../src/devices/settings.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { promoteMemoryToTask } from '../../src/spaces/publication-service.ts';
import { ensurePrivateSpace } from '../../src/spaces/store.ts';
import { createTask } from '../../src/tasks/store.ts';
import { createTimer } from '../../src/timers/store.ts';
import { AmbientFeedSchema } from '../../src/web-schemas.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, withUserRaw, type TestDb } from '../support/test-db.ts';

const DAY = 86_400_000;
/** 2026-11-28 10:00 UTC: the test account has no time zone, so its wall time is UTC. */
const NOW = Date.UTC(2026, 10, 28, 10, 0);
const TODAY = '2026-11-28';
const YESTERDAY = '2026-11-27';
const newToken = (): string => `olxd_${randomBytes(32).toString('base64url')}`;
/** An inline image part; random bytes stay as big when stored, as a real photo does. */
const image = (mediaType: string, bytes: number): Record<string, string> =>
  ({ type: 'file', mediaType, filename: 'photo', url: `data:${mediaType};base64,${randomBytes(bytes).toString('base64')}` });
/** The fake clock, moved forward one second at a time so messages keep their order. */
let clock = NOW;
const tick = (): void => {
  clock += 1000;
  vi.setSystemTime(clock);
};

describe('the ambient feed on Postgres', () => {
  let pg: TestDb;
  let db: Db;
  let owner = '';
  let other = '';
  let deviceId = '';
  const token = newToken();
  const ids = { upload: '', selfie: '', thumbnail: '', pdf: '', paste: '', toolReply: '', archived: '', foreign: '' };
  let selfieJpeg = Buffer.alloc(0);

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);
  const setAmbient = async (ambient: AmbientSettings): Promise<void> => {
    expect(await patchDeviceSettings(db, owner, deviceId, { ambient }, { osSettingsCap: true })).toMatchObject({ os: { ambient } });
  };
  const setPhotos = async (source: AmbientPhotos): Promise<void> => {
    expect(await patchDeviceSettings(db, owner, deviceId, { ambient_photos: source }, { osSettingsCap: true })).toMatchObject({ os: { ambient_photos: source } });
  };
  const read = (): ReturnType<typeof loadAmbient> => loadAmbient(db, owner, deviceId, { now: Date.now() });

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    pg = await createTestDb();
    db = asDb(pg);
    owner = (await addAccount(pg)).userId;
    other = (await addAccount(pg)).userId;
    const [device] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'Bob box', 'android', '1.0.0', $2) returning id`,
      [owner, createHash('sha256').update(token).digest()],
    );
    deviceId = device?.id ?? '';

    const space = await ensurePrivateSpace(db, owner);
    const plants = await createTask(db, owner, space.id, { title: 'Water the plants', due: { kind: 'date', date: TODAY } });
    await createTask(db, owner, space.id, { title: 'Pay the bills', due: { kind: 'date', date: YESTERDAY } });
    await createTask(db, owner, space.id, { title: 'Someday' });
    await createTask(db, owner, space.id, { title: 'A checklist step', parentTaskId: plants.id });
    await createTimer(db, owner, { durationMs: 10 * 60_000, label: 'pasta', now: NOW });
    const calendar = await createCalendar(db, owner, space.id, { name: 'Home', zone: 'UTC' });
    await createEvent(db, owner, calendar.id, { title: 'Dentist', allDay: false, startAt: NOW + 2 * 3_600_000, endAt: NOW + 3 * 3_600_000, zone: 'UTC' });
    await createEvent(db, owner, calendar.id, { title: 'Next week', allDay: false, startAt: NOW + 7 * DAY, endAt: NOW + 7 * DAY + 3_600_000, zone: 'UTC' });

    const chat = await createConversation(db, owner, 'Garden');
    ids.upload = (await appendMessage(db, owner, chat.id, { role: 'user', parts: [{ type: 'text', text: 'Look at the roses' }, image('image/png', 12_000)], origin: 'web_text' }))?.id ?? '';
    tick();
    ids.thumbnail = (await appendMessage(db, owner, chat.id, { role: 'user', parts: [image('image/png', 400)], origin: 'web_text' }))?.id ?? '';
    tick();
    // Big, but never a photo: a PDF upload, a long paste, and one of Bob's tool replies (assistant, device).
    ids.pdf = (await appendMessage(db, owner, chat.id, { role: 'user', parts: [image('application/pdf', 12_000)], origin: 'web_text' }))?.id ?? '';
    ids.paste = (await appendMessage(db, owner, chat.id, { role: 'user', parts: [{ type: 'text', text: 'notes '.repeat(4000) }], origin: 'web_text' }))?.id ?? '';
    ids.toolReply = (await appendMessage(db, owner, chat.id, {
      role: 'assistant', origin: 'device',
      parts: [{ type: 'tool-web_search', toolCallId: 'call_1', state: 'output-available', input: {}, output: { text: 'result '.repeat(3000) } }, { type: 'text', text: 'Here is what I found.' }],
    }))?.id ?? '';
    tick();
    selfieJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(12_000)]);
    ids.selfie = await postAssistantPhoto(db, { publish: () => undefined }, { userId: owner, conversationId: chat.id, jpeg: selfieJpeg });
    tick();
    // More of Bob's text replies than the old 200-message scan window: the LIMIT counts photo messages only.
    for (let i = 0; i < 205; i += 1) {
      await appendMessage(db, owner, chat.id, { role: 'assistant', parts: [{ type: 'text', text: `Reply ${i}` }], origin: 'device' });
    }
    const archived = await createConversation(db, owner, 'Old trip');
    ids.archived = (await appendMessage(db, owner, archived.id, { role: 'user', parts: [image('image/jpeg', 12_000)], origin: 'web_text' }))?.id ?? '';
    await setConversationFlag(db, owner, archived.id, 'archived', true);
    const foreign = await createConversation(db, other, 'Not yours');
    ids.foreign = (await appendMessage(db, other, foreign.id, { role: 'user', parts: [image('image/jpeg', 12_000)], origin: 'web_text' }))?.id ?? '';
  }, 120_000);

  afterAll(async () => {
    vi.useRealTimers();
    await closeTestDb(pg);
  });

  it("reads every kind with the default settings: open top-level tasks, the next day's agenda, the shown photos, and no timers", async () => {
    const feed = await read();
    expect(feed.failed).toBe(0);
    // A timer is running, but the box has it live over its socket (timers_state): the feed carries none.
    expect(feed).not.toHaveProperty('pendingTimers');
    expect(feed.settings).toEqual(DEFAULT_OS_SETTINGS.ambient);
    expect(feed.tasks?.map((task) => [task.title, task.overdue])).toEqual([['Pay the bills', true], ['Water the plants', false], ['Someday', false]]);
    expect(feed.agenda).toEqual([{ title: 'Dentist', start: '2026-11-28T12:00', all_day: false }]);
    expect(feed.routines).toEqual([]);
    // ambient_photos defaults to selfies: the owner's upload stays out until they opt in.
    expect(feed.photos?.map((photo) => photo.id)).toEqual([ids.selfie]);
  });

  it('flags a message as a photo when it is written, by its parts: never a PDF, a long paste or a tool reply', async () => {
    const rows = await admin('select id, photo from bob.messages where id = any($1::text[])', [Object.values(ids)]);
    const photo = Object.fromEntries(rows.map((row) => [row.id, row.photo]));
    expect([ids.upload, ids.thumbnail, ids.selfie, ids.archived, ids.foreign].map((id) => photo[id])).toEqual([true, true, true, true, true]);
    expect([ids.pdf, ids.paste, ids.toolReply].map((id) => photo[id])).toEqual([false, false, false]);
  });

  it("lists and serves the owner's uploads too once they opt in from the web, and refuses them before", async () => {
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.upload)).toBeNull();
    await setPhotos('selfies_and_chat');
    const feed = await read();
    // Every flagged photo, small ones too; never the PDF, the paste or the tool reply.
    expect(feed.photos?.map((photo) => photo.id)).toEqual([ids.selfie, ids.thumbnail, ids.upload]);
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.pdf)).toBeNull();
    expect(feed.photos?.[0]?.at ?? 0).toBeGreaterThanOrEqual(feed.photos?.[1]?.at ?? 0);
    expect((await loadAmbientPhoto(db, owner, deviceId, ids.upload))?.mediaType).toBe('image/png');
    await setPhotos('selfies');
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.upload)).toBeNull();
  });

  it("serves a selfie's image, and nothing for an archived chat or another account", async () => {
    const selfie = await loadAmbientPhoto(db, owner, deviceId, parsePhotoId(ids.selfie)!);
    expect(selfie?.mediaType).toBe('image/jpeg');
    expect(selfie?.bytes.equals(selfieJpeg)).toBe(true);
    await setPhotos('selfies_and_chat');
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.archived)).toBeNull();
    expect(await loadAmbientPhoto(db, owner, deviceId, ids.foreign)).toBeNull();
    await setPhotos('selfies');
  });

  it("reads only the kinds the box's ambient settings enable, and nothing while the slideshow is off", async () => {
    await setAmbient({ enabled: true, start_after_s: 300, slide_s: 15, kinds: ['photos', 'timers'] });
    const some = await read();
    expect(some.settings).toEqual({ enabled: true, start_after_s: 300, slide_s: 15, kinds: ['photos', 'timers'] });
    expect([some.tasks, some.routines, some.agenda]).toEqual([[], [], []]);
    expect(some.photos?.length).toBe(1);
    await setAmbient({ ...DEFAULT_OS_SETTINGS.ambient, enabled: false });
    const off = await read();
    expect([off.tasks, off.routines, off.agenda, off.photos]).toEqual([[], [], [], []]);
    await setAmbient(DEFAULT_OS_SETTINGS.ambient);
  });

  it("lists the Gallery's photos over HTTP whatever the slideshow says: the shown selfies, uploads once opted in, never another account's", async () => {
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined } }));
    const server: Server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient/photos`;
      const auth = { Authorization: `Bearer ${token}` };
      expect((await fetch(base)).status).toBe(401);
      expect((await fetch(base, { headers: { Authorization: `Bearer ${newToken()}` } })).status).toBe(401);
      // The slideshow off empties the feed's photos, never the Gallery's.
      await setAmbient({ ...DEFAULT_OS_SETTINGS.ambient, enabled: false });
      const off = await fetch(base, { headers: auth });
      expect([off.status, off.headers.get('cache-control')]).toEqual([200, 'private, no-cache']);
      expect(((await off.json()) as { photos: Array<{ id: string }> }).photos.map((photo) => photo.id)).toEqual([ids.selfie]);
      await setPhotos('selfies_and_chat');
      const all = (await (await fetch(base, { headers: auth })).json()) as { photos: Array<{ id: string; at: number }> };
      expect(all.photos.map((photo) => photo.id)).toEqual([ids.selfie, ids.thumbnail, ids.upload]);
      expect(all.photos.every((photo) => Number.isInteger(photo.at))).toBe(true);
    } finally {
      await setPhotos('selfies');
      await setAmbient(DEFAULT_OS_SETTINGS.ambient);
      server.close();
    }
  });

  it('answers the box over HTTP with its own token: the feed, a 304 for its ETag, and the photo bytes', async () => {
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined } }));
    const server: Server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
      const auth = { Authorization: `Bearer ${token}` };
      const first = await fetch(base, { headers: auth });
      expect(first.status).toBe(200);
      const body = AmbientFeedSchema.parse(await first.json());
      expect(body).not.toHaveProperty('timers');
      expect(body.photos?.map((photo) => photo.id)).toEqual([ids.selfie]);
      const again = await fetch(base, { headers: { ...auth, 'If-None-Match': first.headers.get('etag') ?? '' } });
      expect(again.status).toBe(304);
      const photo = await fetch(`${base}/photo/${body.photos?.[0]?.id ?? ''}`, { headers: auth });
      expect([photo.status, photo.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
      expect(Buffer.from(await photo.arrayBuffer()).equals(selfieJpeg)).toBe(true);
      expect((await fetch(`${base}/photo/${ids.foreign}`, { headers: auth })).status).toBe(404);
      // A chat upload named by id is refused while the setting is selfies.
      expect((await fetch(`${base}/photo/${ids.upload}`, { headers: auth })).status).toBe(404);
    } finally {
      server.close();
    }
  });

  it('a task created after the feed was built shows on the next read', async () => {
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined } }));
    const server: Server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
      const auth = { Authorization: `Bearer ${token}` };
      const first = await fetch(base, { headers: auth });
      expect(first.status).toBe(200);
      const etag = first.headers.get('etag') ?? '';
      const space = await ensurePrivateSpace(db, owner);
      await createTask(db, owner, space.id, { title: 'Feed the cat' });
      tick();
      const next = await fetch(base, { headers: { ...auth, 'If-None-Match': etag } });
      expect(next.status).toBe(200);
      expect(next.headers.get('etag')).not.toBe(etag);
      const body = AmbientFeedSchema.parse(await next.json());
      expect(JSON.stringify(body.tasks)).toContain('Feed the cat');
    } finally {
      server.close();
    }
  });

  it("a memory promoted to a task shows on the next read even when the box read the feed before the promotion committed", async () => {
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined } }));
    const server: Server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
      const auth = { Authorization: `Bearer ${token}` };
      const first = await fetch(base, { headers: auth });
      expect(first.status).toBe(200);
      const etag = first.headers.get('etag') ?? '';
      // A remembered action, inserted under the owner (insertMemory needs the vector extension).
      const memoryId = `mem_${randomUUID()}`;
      await withUserRaw(pg, owner, (tx) =>
        tx.query(
          `INSERT INTO bob.memories (id, user_id, kind, content, confidence, surface) VALUES ($1, $2, 'action_item', $3, 0.9, 'device')`,
          [memoryId, owner, 'remember to call grandma on Sunday'],
        ),
      );
      // The box reads its feed in the gap: after createTask's own forget, before the promotion commits. That read
      // sees only committed rows, so it caches a feed without the task; only a forget after the commit clears it.
      let gapRead: number | undefined;
      const readInGap = async (sql: string): Promise<void> => {
        if (gapRead !== undefined || !sql.includes('INSERT INTO bob.publications')) return;
        const stale = await fetch(base, { headers: auth });
        gapRead = stale.status;
        expect(JSON.stringify(AmbientFeedSchema.parse(await stale.json()).tasks)).not.toContain('Call grandma');
      };
      const wrapTx = <T>(fn: (txDb: Db) => Promise<T>, target: Db): Promise<T> =>
        target.tx((tx) =>
          fn({
            query: async <T2>(sql: string, params?: unknown[]) => {
              await readInGap(sql);
              return tx.query<T2>(sql, params);
            },
            tx: <T3>(innerFn: (txDb: Db) => Promise<T3>): Promise<T3> => wrapTx(innerFn, tx),
          }),
        );
      const gapDb: Db = { query: (sql, params) => db.query(sql, params), tx: (fn) => wrapTx(fn, db) };
      const space = await ensurePrivateSpace(db, owner);
      await promoteMemoryToTask({ db: gapDb, userId: owner, memoryId, spaceId: space.id, title: 'Call grandma' });
      expect(gapRead).toBe(200);
      tick();
      const next = await fetch(base, { headers: { ...auth, 'If-None-Match': etag } });
      expect(next.status).toBe(200);
      expect(next.headers.get('etag')).not.toBe(etag);
      const body = AmbientFeedSchema.parse(await next.json());
      expect(JSON.stringify(body.tasks)).toContain('Call grandma');
    } finally {
      server.close();
    }
  });
});
