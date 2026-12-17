/**
 * The Bob OS ambient feed without a database: how its tasks, routine results and agenda are chosen and ordered,
 * photo ids, and the device routes (GET /v2/device/ambient, GET /v2/device/ambient/photo/:id) over mocked reads:
 * device bearer, ETag / If-None-Match, a light rate limit, the photo's bytes and headers, one journal line per
 * request with counts and ms only. The SQL half is tests/devices/ambient-feed.test.ts (the local Postgres).
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/devices/device-auth.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/devices/device-auth.ts')>()),
  deviceForBearer: vi.fn(async (_db: unknown, header: string | undefined) => (header === 'Bearer bobd_box' ? { userId: 'user-1', deviceId: 'box-1' }
    : header === 'Bearer bobd_neighbour' ? { userId: 'user-2', deviceId: 'box-2' } : null)),
}));
vi.mock('../../src/devices/pictures/store.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/devices/pictures/store.ts')>()),
  getPicture: vi.fn(),
}));
vi.mock('../../src/devices/ambient.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/devices/ambient.ts')>()),
  loadAmbient: vi.fn(),
  loadAmbientPhoto: vi.fn(),
}));

import { ambientAgenda, ambientRoutines, ambientTasks, loadAmbient, loadAmbientPhoto, parsePhotoId } from '../../src/devices/ambient.ts';
import { forgetAmbientFeed } from '../../src/devices/ambient-cache.ts';
import { createAmbientRouter } from '../../src/devices/ambient-http.ts';
import { getPicture } from '../../src/devices/pictures/store.ts';
import { AmbientFeedSchema } from '../../src/web-schemas.ts';
import { DEFAULT_OS_SETTINGS } from '../../src/devices/settings-store.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { Db } from '../../src/platform/db/db.ts';

const ZONE = 'Europe/London';
// 2026-11-28 10:00 in London (UTC in winter).
const NOW = Date.UTC(2026, 10, 28, 10, 0);
const DAY = 86_400_000;

type TaskRow = Parameters<typeof ambientTasks>[0][number];
const task = (id: string, due: Partial<Pick<TaskRow, 'dueDate' | 'dueAt'>>): TaskRow =>
  ({ id, title: `Task ${id}`, dueDate: null, dueAt: null, dueZone: due.dueAt === undefined ? null : ZONE, ...due }) as TaskRow;

describe('ambient tasks', () => {
  it('puts overdue and due-today tasks first, then the rest by due date, then undated, at most 8', () => {
    const tasks = [
      task('undated', {}),
      task('next-week', { dueDate: '2026-12-05' }),
      task('today-date', { dueDate: '2026-11-28' }),
      task('yesterday', { dueDate: '2026-11-27' }),
      task('later-today', { dueAt: NOW + 3 * 3_600_000 }),
      task('earlier-today', { dueAt: NOW - 3_600_000 }),
      task('tomorrow', { dueAt: NOW + DAY }),
      ...Array.from({ length: 4 }, (_, i) => task(`extra-${i}`, {})),
    ];
    const ordered = ambientTasks(tasks, NOW, ZONE);
    expect(ordered.map((entry) => entry.id)).toEqual([
      'yesterday', 'today-date', 'earlier-today', 'later-today', 'tomorrow', 'next-week', 'undated', 'extra-0',
    ]);
    expect(ordered.find((entry) => entry.id === 'yesterday')).toEqual({ id: 'yesterday', title: 'Task yesterday', due: '2026-11-27', overdue: true });
    expect(ordered.find((entry) => entry.id === 'earlier-today')).toMatchObject({ due: '2026-11-28T09:00', overdue: true });
    expect(ordered.find((entry) => entry.id === 'today-date')).toMatchObject({ overdue: false });
    expect(ordered.find((entry) => entry.id === 'later-today')).toMatchObject({ due: '2026-11-28T13:00', overdue: false });
    expect(ordered.find((entry) => entry.id === 'undated')).toMatchObject({ due: null, overdue: false });
  });
});

describe('feed titles', () => {
  it('are one line of at most 80 characters, on every card, and the schema holds them to it', () => {
    const long = `Plan the ${'very '.repeat(40)}long trip\nwith notes`;
    const [shown] = ambientTasks([{ ...task('long', {}), title: long }], NOW, ZONE);
    expect(shown?.title.length).toBeLessThanOrEqual(80);
    expect(shown?.title.endsWith('…')).toBe(true);
    expect(shown?.title).not.toContain('\n');
    const [item] = ambientAgenda([{ title: long, allDay: true, startAt: null, startDate: '2026-11-28', cancelled: false }], [], ZONE);
    expect(item?.title.length).toBeLessThanOrEqual(80);
    const [remote] = ambientAgenda([], [{ title: long, start: { date: '2026-11-28' } }], ZONE);
    expect(remote?.title.length).toBeLessThanOrEqual(80);
    const feed = { settings: DEFAULT_OS_SETTINGS.ambient, tasks: [{ id: 'task_1', title: 'x'.repeat(81), due: null, overdue: false }] };
    expect(AmbientFeedSchema.safeParse(feed).success).toBe(false);
  });
});

describe('ambient routines', () => {
  type Run = Parameters<typeof ambientRoutines>[0][number];
  const run = (name: string, status: Run['status'], generatedAt: number | null, summary = 'Rain at 3 pm, take a coat.'): Run => ({
    id: `00000000-0000-4000-8000-${name.padEnd(12, '0').slice(0, 12)}`, routineId: '00000000-0000-4000-8000-000000000001',
    scheduledAt: generatedAt ?? NOW, startedAt: null, completedAt: generatedAt, status, failureCode: null, emailOutcome: null,
    insightId: null, routineName: name,
    result: generatedAt === null ? null : {
      id: '00000000-0000-4000-8000-000000000002', title: 'Result', summary, sources: [], periodStart: NOW - DAY, periodEnd: NOW,
      generatedAt, partial: false, messageCount: 1,
    },
  }) as unknown as Run;

  it("keeps today's completed results, newest first, at most 3, as one line each", () => {
    const runs = [
      run('Morning', 'completed', NOW - 3_600_000, 'Rain at 3 pm, take a coat.\nAlso: bins go out tonight.'),
      run('Failed', 'failed', null),
      run('Noon', 'completed', NOW - 2 * 3_600_000, `${'word '.repeat(60)}end`),
      run('Yesterday', 'completed', NOW - DAY),
      run('Early', 'completed', NOW - 4 * 3_600_000),
      run('Earliest', 'completed', NOW - 5 * 3_600_000),
    ];
    const results = ambientRoutines(runs, NOW, ZONE);
    expect(results.map((entry) => entry.title)).toEqual(['Morning', 'Noon', 'Early']);
    expect(results[0]).toEqual({ title: 'Morning', summary: 'Rain at 3 pm, take a coat.', at: NOW - 3_600_000 });
    expect(results[1]?.summary.length).toBeLessThanOrEqual(140);
    expect(results[1]?.summary.endsWith('…')).toBe(true);
  });
});

describe('ambient agenda', () => {
  it("merges Bob's stored items and Google's, next first, three at most, in local wall time", () => {
    const native = [
      { title: 'Dentist', allDay: false, startAt: NOW + 6 * 3_600_000, startDate: null, cancelled: false },
      { title: 'Cancelled', allDay: false, startAt: NOW + 3_600_000, startDate: null, cancelled: true },
      { title: 'Bin day', allDay: true, startAt: null, startDate: '2026-11-28', cancelled: false },
    ];
    const google = [
      { title: 'Standup', start: { dateTime: '2026-11-28T11:30:00+00:00' } },
      { title: 'Dinner', start: { dateTime: '2026-11-28T19:00:00Z' } },
    ];
    expect(ambientAgenda(native, google, ZONE)).toEqual([
      { title: 'Bin day', start: '2026-11-28', all_day: true },
      { title: 'Standup', start: '2026-11-28T11:30', all_day: false },
      { title: 'Dentist', start: '2026-11-28T16:00', all_day: false },
    ]);
  });
});

describe('photo ids', () => {
  it('are the id of the message that holds the photo, in messages.id form', () => {
    expect(parsePhotoId('msg_0123456789abcdef0123456789abcdef')).toBe('msg_0123456789abcdef0123456789abcdef');
    expect(parsePhotoId('msg_x')).toBeNull();
    expect(parsePhotoId('../etc/passwd')).toBeNull();
    expect(parsePhotoId('msg_0123456789abcdef.1')).toBeNull();
  });
});

describe('the device routes', () => {
  let server: Server;
  let base = '';
  let lines: Array<Record<string, unknown>>;
  const feed = {
    settings: DEFAULT_OS_SETTINGS.ambient,
    tasks: [{ id: 'task_1', title: 'Buy milk', due: '2026-11-28', overdue: false }],
    routines: [{ title: 'Morning', summary: 'Rain at 3 pm.', at: NOW - 3_600_000 }],
    agenda: [{ title: 'Dentist', start: '2026-11-28T16:00', all_day: false }],
    photos: [{ id: 'msg_0123456789abcdef0123456789abcdef', at: NOW - DAY }],
    failed: 0,
  };

  // A fake clock that only moves forward, as a real one does: the rate limit refills by it, the cache ages by it.
  let clock = NOW;
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => ({}) as Db, deviceSessions: { forDevice: () => undefined }, feedPerMinute: 12, photosPerMinute: 5 }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    vi.useRealTimers();
  });
  beforeEach(() => {
    lines = [];
    setJournalSink((line) => lines.push(JSON.parse(line)));
    clock += 10 * 60_000;
    vi.setSystemTime(clock);
    forgetAmbientFeed('box-1');
    vi.mocked(loadAmbient).mockReset().mockResolvedValue(feed as never);
    vi.mocked(loadAmbientPhoto).mockReset();
  });
  afterEach(() => setJournalSink(null));

  /** One read; every feed body it gets is held to AmbientFeedSchema (one off the contract fails the test that read it). */
  const get = async (path: string, headers: Record<string, string> = { authorization: 'Bearer bobd_box' }): Promise<Response> => {
    const response = await fetch(`${base}/v2/device/ambient${path}`, { headers });
    if (path === '' && response.status === 200) AmbientFeedSchema.parse(await response.clone().json());
    return response;
  };

  it('answers 401 without a valid device bearer, and reads nothing', async () => {
    expect((await get('', {})).status).toBe(401);
    expect((await get('', { authorization: 'Bearer bobd_other' })).status).toBe(401);
    expect(loadAmbient).not.toHaveBeenCalled();
    expect(lines.filter((line) => line.event === 'v2.ambient_feed').map((line) => line.status)).toEqual([401, 401]);
  });

  it('returns the feed with no timers (the box has them live over its socket, timers_state), an ETag, and 304 for the same ETag', async () => {
    const first = await get('');
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body).toEqual({ settings: feed.settings, tasks: feed.tasks, routines: feed.routines, agenda: feed.agenda, photos: feed.photos });
    expect(AmbientFeedSchema.safeParse({ settings: feed.settings, timers: [] }).success).toBe(false);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const again = await get('', { authorization: 'Bearer bobd_box', 'if-none-match': etag ?? '' });
    expect(again.status).toBe(304);
    expect(again.headers.get('etag')).toBe(etag);
    const line = lines.find((entry) => entry.event === 'v2.ambient_feed' && entry.status === 200);
    expect(line).toMatchObject({ device_id: 'box-1', tasks: 1, routines: 1, agenda: 1, photos: 1, failed: 0 });
    expect(line).not.toHaveProperty('timers');
    expect(typeof line?.ms).toBe('number');
    expect(JSON.stringify(lines)).not.toContain('Buy milk');
  });

  it('answers a warm read and a 304 from the built feed for five minutes, then builds it afresh', async () => {
    const first = await get('');
    const etag = first.headers.get('etag') ?? '';
    expect((await get('')).status).toBe(200);
    expect((await get('', { authorization: 'Bearer bobd_box', 'if-none-match': etag })).status).toBe(304);
    expect(loadAmbient).toHaveBeenCalledTimes(1);
    clock += 5 * 60_000;
    vi.setSystemTime(clock);
    expect((await get('', { authorization: 'Bearer bobd_box', 'if-none-match': etag })).status).toBe(304);
    expect(loadAmbient).toHaveBeenCalledTimes(2);
    forgetAmbientFeed('box-1');
    await get('', { authorization: 'Bearer bobd_box', 'if-none-match': etag });
    expect(loadAmbient).toHaveBeenCalledTimes(3);
    expect(lines.filter((line) => line.event === 'v2.ambient_feed').map((line) => line.cached)).toEqual([false, true, true, false, false]);
  });

  it('gives a weak ETag that changes when what the feed shows changes', async () => {
    const first = (await get('')).headers.get('etag');
    expect(first).toMatch(/^W\/"[0-9a-f]{32}"$/);
    vi.mocked(loadAmbient).mockResolvedValue({ ...feed, tasks: [...feed.tasks, { id: 'task_2', title: 'Call Mum', due: null, overdue: false }] } as never);
    forgetAmbientFeed('box-1');
    const second = await get('', { authorization: 'Bearer bobd_box', 'if-none-match': first ?? '' });
    expect(second.status).toBe(200);
    expect(second.headers.get('etag')).toMatch(/^W\/"[0-9a-f]{32}"$/);
    expect(second.headers.get('etag')).not.toBe(first);
  });

  it('leaves out a kind that failed to build (the box keeps its own) and keeps that build: nothing is read again for five minutes', async () => {
    vi.mocked(loadAmbient).mockResolvedValue({ ...feed, agenda: undefined, failed: 1 } as never);
    const body = await (await get('')).json();
    expect(body).not.toHaveProperty('agenda');
    expect(body).toMatchObject({ tasks: feed.tasks, routines: feed.routines, photos: feed.photos });
    await get('');
    expect(loadAmbient).toHaveBeenCalledTimes(1);
    expect(lines.filter((line) => line.event === 'v2.ambient_feed').map((line) => [line.failed, line.cached])).toEqual([[1, false], [1, true]]);
  });

  it('answers 429 past the light per-device rate limit', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 13; i += 1) statuses.push((await get('')).status);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
  });

  it("serves an owner's image with its type and a day's private cache, and 404s anything else", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    vi.mocked(loadAmbientPhoto).mockImplementation(async (_db, _userId, deviceId, messageId) => (deviceId === 'box-1' && messageId === 'msg_0123456789abcdef0123456789abcdef'
      ? { mediaType: 'image/jpeg', bytes: jpeg } : null));
    const ok = await get('/photo/msg_0123456789abcdef0123456789abcdef');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/jpeg');
    expect(ok.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(jpeg);
    expect((await get('/photo/msg_1123456789abcdef0123456789abcdef')).status).toBe(404);
    expect((await get('/photo/not.an.id')).status).toBe(404);
    expect(vi.mocked(loadAmbientPhoto)).toHaveBeenCalledTimes(2);
    expect(lines.filter((line) => line.event === 'v2.ambient_photo').map((line) => line.status)).toEqual([200, 404, 404]);
    expect(lines.find((line) => line.event === 'v2.ambient_photo')).toMatchObject({ bytes: jpeg.length });
    expect(JSON.stringify(lines)).not.toContain('msg_0123456789abcdef');
  });

  describe('a cleared picture (row 42.5)', () => {
    const PICTURE_ID = '0b7c2e7a-3f1d-4c6e-9a1b-2d3e4f5a6b7c';
    const EXPIRED_ID = '1b7c2e7a-3f1d-4c6e-9a1b-2d3e4f5a6b7c';
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);
    const caption = 'A red panda in a tree';
    const source = 'Pixabay';
    beforeEach(() => {
      // The store's contract: the owner's live row, null for another account's, an expired or a malformed id.
      vi.mocked(getPicture).mockReset().mockImplementation(async (_db, userId, id) => (userId === 'user-1' && id === PICTURE_ID
        ? { id, image: new Uint8Array(png), contentType: 'image/png', caption, source, createdAt: new Date() } : null));
    });

    it("gives the owner's box the bytes and stored type, privately cached, with no URL, caption or source anywhere", async () => {
      const ok = await get(`/picture/${PICTURE_ID}`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toBe('image/png');
      expect(ok.headers.get('cache-control')).toBe('private, max-age=3600');
      const body = Buffer.from(await ok.arrayBuffer());
      expect(body).toEqual(png);
      const headers = JSON.stringify([...ok.headers.entries()]);
      expect(headers).not.toMatch(/https?:|caption|pixabay/i);
      expect(body.toString('latin1')).not.toMatch(/https?:/);
      expect(vi.mocked(getPicture)).toHaveBeenCalledWith(expect.anything(), 'user-1', PICTURE_ID);
      expect(lines.filter((line) => line.event === 'v2.ambient_picture')).toEqual([
        expect.objectContaining({ status: 200, device_id: 'box-1', bytes: png.length }),
      ]);
      const journal = JSON.stringify(lines);
      for (const secret of [PICTURE_ID, caption, source]) expect(journal).not.toContain(secret);
    });

    it("404s another account's box, an expired id and a malformed id, with the photo route's body", async () => {
      const photo404 = await (await get('/photo/not.an.id')).json();
      const other = await get(`/picture/${PICTURE_ID}`, { authorization: 'Bearer bobd_neighbour' });
      const expired = await get(`/picture/${EXPIRED_ID}`);
      const malformed = await get('/picture/not-a-uuid');
      for (const response of [other, expired, malformed]) {
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual(photo404);
      }
      expect(lines.filter((line) => line.event === 'v2.ambient_picture').map((line) => line.status)).toEqual([404, 404, 404]);
      expect(JSON.stringify(lines)).not.toContain(PICTURE_ID);
      expect(JSON.stringify(lines)).not.toContain(EXPIRED_ID);
    });

    it('answers 401 without a valid device bearer, and reads nothing', async () => {
      expect((await get(`/picture/${PICTURE_ID}`, {})).status).toBe(401);
      expect((await get(`/picture/${PICTURE_ID}`, { authorization: 'Bearer bobd_nope' })).status).toBe(401);
      expect(vi.mocked(getPicture)).not.toHaveBeenCalled();
    });
  });
});
