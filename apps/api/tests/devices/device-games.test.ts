/**
 * GET /v2/device/ambient/games: the Bob box's Games tiles are list_games's list for the account (plan 42.9), so a new
 * preset shows a tile with no box code. Real router over a fake Db: the bearer lookup answers a paired device and the
 * account has no saved game settings (the defaults). No bearer is a 401.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAmbientRouter } from '../../src/devices/ambient-http.ts';
import type { Db } from '../../src/platform/db/db.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const DEVICE = '00000000-0000-4000-8000-0000000000b1';
const TOKEN = `olxd_${'g'.repeat(43)}`;

/** The account's saved game settings row; null means it never saved any (the defaults). */
let saved: { enabled: boolean; allowedGames: string[] } | null = null;

const db: Db = {
  async query<T>(sql: string): Promise<T[]> {
    if (sql.includes('bob_private.device_for_token')) return [{ device_id: DEVICE, user_id: USER, name: 'Kitchen Bob', revoked: false, disabled: false }] as T[];
    if (sql.includes('FROM bob.user_state') && saved !== null) {
      return [{ ...saved, kidsMode: true, maxBand: 'kid', dailyLimitMinutes: 45, quietStart: null, quietEnd: null }] as T[];
    }
    return [];
  },
  tx: (fn) => fn(db),
};

describe('GET /v2/device/ambient/games', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
    const app = express();
    app.use('/v2/device/ambient', createAmbientRouter({ getDb: async () => db, deviceSessions: { forDevice: () => undefined } }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v2/device/ambient`;
  });
  afterAll(() => {
    server.close();
  });
  afterEach(() => {
    saved = null;
  });

  const games = async (): Promise<string[]> => {
    const response = await fetch(`${base}/games`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    return ((await response.json()) as { games: { game: string }[] }).games.map((entry) => entry.game);
  };

  it('games switched off gives no tiles', async () => {
    saved = { enabled: false, allowedGames: ['animal_riddles', 'stories'] };
    expect(await games()).toEqual([]);
  });

  it('a narrowed allow list narrows the tiles to it', async () => {
    saved = { enabled: true, allowedGames: ['stories'] };
    expect(await games()).toEqual(['stories']);
  });

  it('lists the allowed games and reducer-less presets with titles and bands', async () => {
    const response = await fetch(`${base}/games`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    const body = await response.json() as { games: { game: string; title: string; bands: string[] }[] };
    const ids = body.games.map((entry) => entry.game);
    expect(ids).toContain('animal_riddles');
    expect(ids).toContain('stories');
    for (const entry of body.games) {
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.bands.length).toBeGreaterThan(0);
    }
  });

  it('refuses a request without a device bearer', async () => {
    const response = await fetch(`${base}/games`);
    expect(response.status).toBe(401);
  });
});
