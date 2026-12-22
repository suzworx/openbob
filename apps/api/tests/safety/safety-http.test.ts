import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createV2Server } from '../../src/server.ts';
import { closeDb, setSharedDb, type Db } from '../../src/platform/db/db.ts';
import { addMember, createSpace } from '../../src/spaces/store.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

let pg: TestDb;
let db: Db;
let server: Server;
let baseUrl: string;

async function tokenFor(userId: string): Promise<string> {
  const issued = await fetch(`${baseUrl}/api/test-token`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }),
  });
  expect(issued.status).toBe(200);
  return ((await issued.json()) as { token: string }).token;
}

function send(method: string, spaceId: string, tok: string | null, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/spaces/${spaceId}/safety-rails`, {
    method,
    headers: {
      ...(tok ? { authorization: `Bearer ${tok}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function setup() {
  const owner = await addAccount(pg);
  const member = await addAccount(pg);
  const outsider = await addAccount(pg);
  const group = await createSpace(db, owner.userId, { kind: 'group', name: 'Rails' });
  await addMember(db, owner.userId, group.id, member.userId, 'member');
  return {
    group,
    ownerToken: await tokenFor(owner.userId),
    memberToken: await tokenFor(member.userId),
    outsiderToken: await tokenFor(outsider.userId),
  };
}

describe('space safety rails HTTP API over the mounted server', () => {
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

  it('defaults to off, lets an owner save and a member read, and reports can_edit by role', async () => {
    const { group, ownerToken, memberToken } = await setup();
    const initial = await send('GET', group.id, ownerToken);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ space_id: group.id, mode: 'off', custom_terms: [], can_edit: true });

    const saved = await send('PUT', group.id, ownerToken, {
      mode: 'custom', custom_terms: [' spoiler ', 'homework', 'spoiler'],
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      space_id: group.id, mode: 'custom', custom_terms: ['spoiler', 'homework'], can_edit: true,
    });

    const memberRead = await send('GET', group.id, memberToken);
    expect(memberRead.status).toBe(200);
    expect(await memberRead.json()).toEqual({
      space_id: group.id, mode: 'custom', custom_terms: ['spoiler', 'homework'], can_edit: false,
    });
  });

  it('rejects a member edit with 403 and hides the space from an outsider with 404', async () => {
    const { group, ownerToken, memberToken, outsiderToken } = await setup();
    expect((await send('PUT', group.id, ownerToken, { mode: 'family' })).status).toBe(200);
    const refused = await send('PUT', group.id, memberToken, { mode: 'off' });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: 'forbidden' } });
    const read = await send('GET', group.id, ownerToken);
    expect(((await read.json()) as { mode: string }).mode).toBe('family');

    expect((await send('GET', group.id, outsiderToken)).status).toBe(404);
    expect((await send('PUT', group.id, outsiderToken, { mode: 'off' })).status).toBe(404);
    expect((await send('GET', randomUUID(), ownerToken)).status).toBe(404);
  });

  it('rejects invalid bodies with 400 and leaves the saved setting unchanged', async () => {
    const { group, ownerToken } = await setup();
    expect((await send('PUT', group.id, ownerToken, { mode: 'family' })).status).toBe(200);
    for (const body of [
      {},
      { mode: 'strict' },
      { mode: 'custom', custom_terms: ['line\nbreak'] },
      { mode: 'custom', custom_terms: Array.from({ length: 21 }, (_, index) => `t${index}`) },
      { mode: 'family', extra: true },
    ]) {
      const response = await send('PUT', group.id, ownerToken, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: { code: 'invalid_request' } });
    }
    expect(((await (await send('GET', group.id, ownerToken)).json()) as { mode: string }).mode).toBe('family');
  });

  it('returns 401 without a session for both GET and PUT', async () => {
    const { group } = await setup();
    expect((await send('GET', group.id, null)).status).toBe(401);
    expect((await send('PUT', group.id, null, { mode: 'off' })).status).toBe(401);
  });
});
