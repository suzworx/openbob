// D-40.4-b3: the web routes over the photo folder store (devices/photo-folders.ts): list, create, delete, and choose
// the Bob box slideshow folder. Real HTTP over the real local Postgres, behind the real JWT guard.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { createPhotoFolder } from '../../src/devices/photo-folders.ts';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

describe('/api/devices/photo-folders', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let baseUrl = '';
  const journal: string[] = [];

  beforeAll(async () => {
    setJournalSink((line) => { journal.push(line); });
    pg = await createTestDb();
    db = asDb(pg);
    const app = express();
    app.use(express.json());
    app.use(createJwtWebAuthGuard(createLocalVerifier({ jwks: testJwks, issuer: testIssuer })));
    app.use('/api/devices', createDevicesRouter({
      getDb: () => Promise.resolve(db),
      requireActiveSession: requireActiveSession(() => Promise.resolve(db)),
      events: getAccountEvents(),
      deviceSessions: getDeviceSessions(),
    }));
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    setJournalSink(null);
    server.close();
    await closeTestDb(pg);
  });

  async function owner(): Promise<{ userId: string; token: string }> {
    const account = await addAccount(pg);
    return { userId: account.userId, token: await signToken({ userId: account.userId, sessionId: account.sessionId }) };
  }

  function call(token: string | null, method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${baseUrl}/api/devices/photo-folders${path}`, {
      method,
      headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  it('lists nothing, creates a folder (201), then lists it with its photo count and slideshow flag', async () => {
    const { token } = await owner();
    const empty = await call(token, 'GET', '');
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ folders: [] });

    const made = await call(token, 'POST', '', { name: '  Beach days ' });
    expect(made.status).toBe(201);
    const { folder } = await made.json() as { folder: { id: string; name: string } };
    expect(folder).toEqual({ id: expect.any(String), name: 'Beach days' });

    const listed = await call(token, 'GET', '');
    expect(await listed.json()).toEqual({ folders: [{ id: folder.id, name: 'Beach days', photos: 0, slideshow: false }] });
    expect(journal.join('\n')).not.toContain('Beach days');
  });

  it('answers a name the owner already has (any case) with 200 and that folder', async () => {
    const { token } = await owner();
    const first = await (await call(token, 'POST', '', { name: 'Garden' })).json() as { folder: { id: string } };
    const again = await call(token, 'POST', '', { name: 'garden' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ folder: { id: first.folder.id, name: 'Garden' } });
  });

  it('refuses an empty or too long name (400)', async () => {
    const { token } = await owner();
    expect((await call(token, 'POST', '', { name: '   ' })).status).toBe(400);
    expect((await call(token, 'POST', '', { name: 'x'.repeat(41) })).status).toBe(400);
    expect((await call(token, 'POST', '', {})).status).toBe(400);
  });

  it('refuses a 21st folder (409 limit)', async () => {
    const { userId, token } = await owner();
    for (let i = 0; i < 20; i += 1) await createPhotoFolder(db, userId, `Folder ${i}`);
    const res = await call(token, 'POST', '', { name: 'One more' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: 'limit' } });
  });

  it('deletes a folder (204), then the same id is the standard 404', async () => {
    const { token } = await owner();
    const { folder } = await (await call(token, 'POST', '', { name: 'Old' })).json() as { folder: { id: string } };
    expect((await call(token, 'DELETE', `/${folder.id}`)).status).toBe(204);
    const gone = await call(token, 'DELETE', `/${folder.id}`);
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ error: { code: 'not_found' } });
    expect((await call(token, 'DELETE', '/not-a-uuid')).status).toBe(404);
  });

  it('sets the slideshow folder, moves it, then clears it', async () => {
    const { token } = await owner();
    const a = (await (await call(token, 'POST', '', { name: 'A' })).json() as { folder: { id: string } }).folder.id;
    const b = (await (await call(token, 'POST', '', { name: 'B' })).json() as { folder: { id: string } }).folder.id;

    const set = await call(token, 'PUT', '/slideshow', { folder_id: a });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ folder_id: a });
    await call(token, 'PUT', '/slideshow', { folder_id: b });
    const listed = await (await call(token, 'GET', '')).json() as { folders: Array<{ id: string; slideshow: boolean }> };
    expect(listed.folders.map((f) => [f.id, f.slideshow])).toEqual([[a, false], [b, true]]);

    const cleared = await call(token, 'PUT', '/slideshow', { folder_id: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ folder_id: null });
    const after = await (await call(token, 'GET', '')).json() as { folders: Array<{ slideshow: boolean }> };
    expect(after.folders.every((f) => !f.slideshow)).toBe(true);
  });

  it('refuses a slideshow body off the schema (400) and an unknown folder (404)', async () => {
    const { token } = await owner();
    expect((await call(token, 'PUT', '/slideshow', { folder_id: 'nope' })).status).toBe(400);
    expect((await call(token, 'PUT', '/slideshow', {})).status).toBe(400);
    expect((await call(token, 'PUT', '/slideshow', { folder_id: randomUUID() })).status).toBe(404);
  });

  it("answers another account's folder with the standard 404 on delete and slideshow, and leaves it alone", async () => {
    const stranger = await owner();
    const theirs = await createPhotoFolder(db, stranger.userId, 'Private');
    if (theirs.status !== 'created') throw new Error('setup');
    const { token } = await owner();
    expect((await call(token, 'DELETE', `/${theirs.folder.id}`)).status).toBe(404);
    expect((await call(token, 'PUT', '/slideshow', { folder_id: theirs.folder.id })).status).toBe(404);
    expect(await (await call(token, 'GET', '')).json()).toEqual({ folders: [] });
    const still = await (await call(stranger.token, 'GET', '')).json() as { folders: Array<{ id: string; slideshow: boolean }> };
    expect(still.folders).toEqual([{ id: theirs.folder.id, name: 'Private', photos: 0, slideshow: false }]);
  });

  it('answers every route with 401 when signed out', async () => {
    const id = randomUUID();
    expect((await call(null, 'GET', '')).status).toBe(401);
    expect((await call(null, 'POST', '', { name: 'X' })).status).toBe(401);
    expect((await call(null, 'DELETE', `/${id}`)).status).toBe(401);
    expect((await call(null, 'PUT', '/slideshow', { folder_id: null })).status).toBe(401);
  });
});
