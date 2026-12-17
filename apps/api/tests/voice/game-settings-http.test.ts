// game-settings-http.test.ts (I-42.9-e, plan docs/plans/evidence/42.9/games-setting-plan.md).
// Proves GET and PATCH /api/game-settings over the REAL mounted server, booted
// like notifications-http.test.ts: the system-test dev auth path mints tokens
// the real /api guard accepts, so an unmount or misroute fails here. Every
// assertion is on the HTTP response, except listGameEntries (the box's Games
// tiles), which reads the settings the route saved.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPreset, listGameEntries, presetIds } from '@bob/ai';
import { createV2Server } from '../../src/server.ts';
import { closeDb, setSharedDb, type Db } from '../../src/platform/db/db.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

let pg: TestDb;
let db: Db;
let server: Server;
let baseUrl: string;

type Settings = { allowedGames: string[]; maxBand: string; dailyLimitMinutes: number };
type GetBody = { settings: Settings; games: { id: string; title: string; bands: string[] }[] };

async function token(): Promise<string> {
  const { userId } = await addAccount(pg);
  const issued = await fetch(`${baseUrl}/api/test-token`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }),
  });
  expect(issued.status).toBe(200);
  return ((await issued.json()) as { token: string }).token;
}

function send(method: string, tok: string | null, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/game-settings`, {
    method,
    headers: {
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(tok: string): Promise<GetBody> {
  const res = await send('GET', tok);
  expect(res.status).toBe(200);
  return (await res.json()) as GetBody;
}

describe('game settings HTTP API over the mounted server', () => {
  beforeAll(async () => {
    process.env.BOB_SYSTEM_TEST = '1';
    process.env.BOB_V2_HOST = '127.0.0.1';
    pg = await createTestDb();
    db = asDb(pg);
    setSharedDb(Promise.resolve(db));
    const created = await createV2Server();
    server = created.server;
    await new Promise<void>((resolve) => created.server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(created.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeTestDb(pg).catch(() => undefined);
    await closeDb().catch(() => undefined);
    delete process.env.BOB_SYSTEM_TEST;
    delete process.env.BOB_V2_HOST;
  });

  it('allowing pictionary persists and gives the box a Pictionary tile', async () => {
    const tok = await token();
    const before = await read(tok);
    expect(before.games).toContainEqual({ id: 'pictionary', title: 'Pictionary', bands: ['little', 'kid', 'grown'] });
    const allowed = ['animal_riddles', 'pictionary'];
    const res = await send('PATCH', tok, { allowedGames: allowed });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { settings: Settings }).settings.allowedGames).toEqual(allowed);
    const after = await read(tok);
    expect(after.settings.allowedGames).toEqual(allowed);
    const tiles = listGameEntries(after.settings as Parameters<typeof listGameEntries>[0], presetIds().map(getPreset));
    expect(tiles.map((tile) => tile.game)).toContain('pictionary');
  });

  it('an unknown game id is a 400 and leaves the saved list unchanged', async () => {
    const tok = await token();
    expect((await send('PATCH', tok, { allowedGames: ['simon_says'] })).status).toBe(200);
    const res = await send('PATCH', tok, { allowedGames: ['simon_says', 'not_a_game'] });
    expect(res.status).toBe(400);
    expect((await read(tok)).settings.allowedGames).toEqual(['simon_says']);
  });

  it('a bad band or an extra key is a 400', async () => {
    const tok = await token();
    expect((await send('PATCH', tok, { maxBand: 'teen' })).status).toBe(400);
    expect((await send('PATCH', tok, { dailyLimitMinutes: 30, userId: 'someone-else' })).status).toBe(400);
    expect((await read(tok)).settings).toMatchObject({ maxBand: 'kid', dailyLimitMinutes: 45 });
  });

  it('no session is a 401 for both GET and PATCH', async () => {
    expect((await send('GET', null)).status).toBe(401);
    expect((await send('PATCH', null, { dailyLimitMinutes: 30 })).status).toBe(401);
  });
});
