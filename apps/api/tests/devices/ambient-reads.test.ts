/**
 * What one ambient read costs the database, counted at the Db seam: the real routes and feed over a fake Db that
 * answers the bearer lookup and the private space, and returns no rows for the rest (an account with nothing in it
 * yet), and a stub Google projection. A cold read builds the feed once and asks Google once (2 s at most); a warm read
 * within five minutes and a 304 run only the bearer lookup and never call Google. The photo listing reads flagged
 * message ids, never a message's parts.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAmbient } from '../../src/devices/ambient.ts';
import { forgetAmbientFeed } from '../../src/devices/ambient-cache.ts';
import { createAmbientRouter } from '../../src/devices/ambient-http.ts';
import type { Db } from '../../src/platform/db/db.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const DEVICE = '00000000-0000-4000-8000-0000000000b0';
const TOKEN = `bobd_${'a'.repeat(43)}`;

const statements: string[] = [];
let failRoutines = false;
const db: Db = {
  async query<T>(sql: string): Promise<T[]> {
    statements.push(sql);
    if (failRoutines && sql.includes('bob.routine_runs')) throw new Error('down');
    if (sql.includes('bob_private.device_for_token')) return [{ device_id: DEVICE, user_id: USER, name: 'Kitchen Bob', revoked: false, disabled: false }] as T[];
    if (sql.includes('FROM bob.spaces s') && sql.includes("s.kind = 'private'")) {
      return [{ id: '00000000-0000-4000-8000-0000000000c0', kind: 'private', name: 'Private', ownerUserId: USER, membershipRevision: 1, createdAt: 0, updatedAt: 0, role: 'owner', archivedAt: null }] as T[];
    }
    return [];
  },
  tx: (fn) => fn(db),
};

describe('ambient reads per request', () => {
  let server: Server;
  let base = '';
  /** The Google Calendar projection: one connected calendar with nothing on it. */
  const google = vi.fn(async (_userId: string, _window: unknown, _signal?: AbortSignal) => ({
    remote_items: [], sources: [{ account_id: 'acct', calendar_id: 'cal', last_success_at: 1, state: 'fresh', fetched_at: 1 }],
  }));

  // The clock only moves forward, as a real one does (the rate limit refills by it).
  let clock = Date.UTC(2026, 10, 29, 9, 0);
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined }, projectGoogleAgenda: google as never }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
  });
  afterAll(() => {
    server.close();
    vi.useRealTimers();
  });
  beforeEach(() => {
    forgetAmbientFeed(DEVICE);
    statements.length = 0;
    clock += 10 * 60_000;
    vi.setSystemTime(clock);
  });

  const read = async (headers: Record<string, string> = {}): Promise<{ status: number; etag: string | null; reads: number }> => {
    const before = statements.length;
    const response = await fetch(base, { headers: { authorization: `Bearer ${TOKEN}`, ...headers } });
    await response.arrayBuffer();
    return { status: response.status, etag: response.headers.get('etag'), reads: statements.length - before };
  };

  it('builds the feed once: a warm read and a 304 within five minutes run only the bearer lookup', async () => {
    const cold = await read();
    const warm = await read();
    const unchanged = await read({ 'if-none-match': cold.etag ?? '' });
    expect([cold.status, warm.status, unchanged.status]).toEqual([200, 200, 304]);
    expect(warm.etag).toBe(cold.etag);
    expect([warm.reads, unchanged.reads]).toEqual([1, 1]);
    // The bearer, then seven transactions of two statements (claims, then the read): the device's settings, the
    // account zone, the private space, its tasks, routine runs, calendars (one more per calendar), photos (the
    // slideshow folder read in the same statement). No timers: the box has them live over its socket (timers_state).
    expect(cold.reads).toBe(15);
    expect(statements.some((sql) => sql.includes('bob.reminders'))).toBe(false);
    clock += 5 * 60_000 + 1000;
    vi.setSystemTime(clock);
    expect((await read({ 'if-none-match': cold.etag ?? '' })).reads).toBe(cold.reads);
  });

  it('serves a photo with the bearer and one read of that message', async () => {
    const before = statements.length;
    expect((await fetch(`${base}/photo/msg_0123456789abcdef0123456789abcdef`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
    expect(statements.length - before).toBe(3);
  });

  it('lists the Gallery with or without ?slideshow=1 at one cost: the bearer, the settings and one photo listing', async () => {
    for (const query of ['', '?slideshow=1']) {
      const before = statements.length;
      expect((await fetch(`${base}/photos${query}`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
      expect(statements.length - before).toBe(5);
    }
  });

  it('leaves out a kind whose read fails, so the box keeps its own copy, and reads every other kind', async () => {
    failRoutines = true;
    try {
      const read = await loadAmbient(db, USER, DEVICE, { now: Date.now() });
      expect(read.routines).toBeUndefined();
      expect(read.failed).toBe(1);
      expect([read.tasks, read.agenda, read.photos]).toEqual([[], [], []]);
    } finally {
      failRoutines = false;
    }
  });

  it('calls Google once, only when it builds the feed cold: a warm read and a 304 make no call', async () => {
    google.mockClear();
    const cold = await read();
    await read();
    await read({ 'if-none-match': cold.etag ?? '' });
    expect(google).toHaveBeenCalledTimes(1);
    expect(google.mock.calls[0]?.[2]).toBeInstanceOf(AbortSignal);
  });

  it("leaves the agenda out when Google has not answered in 2 s, and keeps that build: no second call for five minutes", async () => {
    google.mockClear();
    google.mockImplementationOnce(async (_userId: string, _window: unknown, signal?: AbortSignal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason));
    }));
    const started = performance.now();
    const response = await fetch(base, { headers: { authorization: `Bearer ${TOKEN}` } });
    const elapsed = performance.now() - started;
    const body = await response.json();
    expect(body).not.toHaveProperty('agenda');
    expect(body).toHaveProperty('tasks');
    expect(elapsed).toBeGreaterThanOrEqual(1900);
    expect(elapsed).toBeLessThan(5000);
    await read();
    expect(google).toHaveBeenCalledTimes(1);
  });

  it('lists photos by message id under an explicit user_id filter, by the photo flag alone, never reading a version', async () => {
    await read();
    const listing = statements.find((sql) => sql.includes('bob.messages') && !sql.includes('bob.tasks'));
    expect(listing).toMatch(/m\.user_id = \$1/);
    expect(listing).toMatch(/m\.photo/);
    expect(listing).not.toMatch(/message_versions|pg_column_size|jsonb_array_elements/);
  });

  it('serves a photo only for a message flagged as one: no other message is ever decoded', async () => {
    const before = statements.length;
    await fetch(`${base}/photo/msg_0123456789abcdef0123456789abcdef`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const lookup = statements.slice(before).find((sql) => sql.includes('bob.message_versions'));
    expect(lookup).toMatch(/m\.photo/);
  });
});
