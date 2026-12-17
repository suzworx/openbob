/** POST /v2/device/selfie/:selfieId on the real local Postgres, over a real HTTP socket. */
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSelfieRouter, SELFIE_MAX_BYTES } from '../../src/devices/selfie-http.ts';
import { rememberSelfie, resetSelfies, SELFIE_TTL_MS } from '../../src/devices/selfie-store.ts';
import { threadRef } from '../../src/devices/conversation-ref.ts';
import { createConversation, deleteConversation, getConversation } from '../../src/conversations/store.ts';
import { setActive } from '../../src/conversations/active.ts';
import { createThread, listMessages } from '../../src/conversations/thread-store.ts';
import { createSpace } from '../../src/spaces/store.ts';
import { withUser, type Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const newToken = (): string => `bobd_${randomBytes(32).toString('base64url')}`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2_000), Buffer.from([0xff, 0xd9])]);

describe('selfie upload route', () => {
  let pg: TestDb;
  let db: Db;
  let server: Server;
  let base = '';
  let userId = '';
  let conversationId = '';
  const devices: Record<'box' | 'other', { id: string; token: string }> = { box: { id: '', token: newToken() }, other: { id: '', token: newToken() } };
  const publish = vi.fn();
  let journal: Array<Record<string, unknown>> = [];
  let seq = 0;

  const admin = async (sql: string, params: unknown[] = []): Promise<Array<Record<string, string>>> =>
    withAdmin(await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName), async (s) => [
      ...(await s.unsafe<Array<Record<string, string>>>(sql, params as never[])),
    ]);
  const addDevice = async (owner: string, token: string): Promise<string> => {
    const [row] = await admin(
      `insert into bob.devices (user_id, name, model, fw_version, token_hash) values ($1::uuid, 'Bob box', 'android', '1.0.0', $2) returning id`,
      [owner, createHash('sha256').update(token).digest()],
    );
    return row?.id ?? '';
  };
  /** A fresh pending selfie for the Bob box, in the private conversation unless told otherwise. */
  const pending = (overrides: { requestedAt?: number; conversationId?: string } = {}): string => {
    const selfieId = `selfie_${(seq += 1).toString(16).padStart(20, '0')}`;
    rememberSelfie(selfieId, { userId, deviceId: devices.box.id, conversationId: overrides.conversationId ?? conversationId, requestedAt: overrides.requestedAt ?? Date.now() });
    return selfieId;
  };
  const post = (selfieId: string, body: Uint8Array = JPEG, opts: { token?: string | null; type?: string } = {}): Promise<Response> => {
    const token = opts.token === undefined ? devices.box.token : opts.token;
    return fetch(`${base}/v2/device/selfie/${selfieId}`, {
      method: 'POST',
      headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), 'Content-Type': opts.type ?? 'image/jpeg' },
      body: body as BodyInit,
    });
  };
  const mint = (token: string | null = devices.box.token): Promise<Response> =>
    fetch(`${base}/v2/device/selfie`, { method: 'POST', headers: token === null ? {} : { Authorization: `Bearer ${token}` } });
  const rejected = (): Array<Record<string, unknown>> => journal.filter((line) => line.event === 'v2.selfie_rejected');

  beforeAll(async () => {
    pg = await createTestDb();
    db = asDb(pg);
    userId = (await addAccount(pg)).userId;
    devices.box.id = await addDevice(userId, devices.box.token);
    devices.other.id = await addDevice(userId, devices.other.token);
    conversationId = (await createConversation(db, userId, 'Kitchen')).id;
    const app = express();
    app.use('/v2/device/selfie', createSelfieRouter({ getDb: async () => db, events: { publish } }));
    // The same route under a one-request limit, for the per-IP burst test.
    app.use('/limited/selfie', createSelfieRouter({ getDb: async () => db, events: { publish }, perMinute: 1 }));
    // The same route whose store fails after authentication (the second getDb).
    let calls = 0;
    app.use('/broken/selfie', createSelfieRouter({ getDb: async () => { calls += 1; if (calls % 2 === 0) throw new Error('down'); return db; }, events: { publish } }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    server.close();
    await closeTestDb(pg);
  });

  beforeEach(() => {
    journal = [];
    publish.mockClear();
    resetSelfies();
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
  });
  afterEach(() => setJournalSink(null));

  it("posts the photo into the owner's chat as Bob, answers 201, and takes the selfie once", async () => {
    const selfieId = pending({ requestedAt: Date.now() - 4_000 });
    const response = await post(selfieId);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });

    const stored = await getConversation(db, userId, conversationId);
    const parts = stored?.messages.at(-1)?.versions.at(-1)?.parts as Array<{ type: string; text?: string; mediaType?: string; url?: string }>;
    expect(stored?.messages.at(-1)?.role).toBe('assistant');
    expect(parts[0]).toEqual({ type: 'text', text: "Here's our selfie!" });
    expect(parts[1]).toMatchObject({ type: 'file', mediaType: 'image/jpeg', url: `data:image/jpeg;base64,${JPEG.toString('base64')}` });
    expect(publish).toHaveBeenCalledWith(userId, expect.objectContaining({ type: 'message.appended', conversation_id: conversationId }));

    const posted = journal.filter((line) => line.event === 'v2.selfie_posted');
    expect(posted).toEqual([expect.objectContaining({ device_id: devices.box.id, bytes: JPEG.length })]);
    expect(posted[0]?.wait_ms).toBeGreaterThanOrEqual(4_000);
    expect(JSON.stringify(journal)).not.toContain(selfieId);
    expect(JSON.stringify(journal)).not.toContain(devices.box.token);

    expect((await post(selfieId)).status).toBe(404);
  });

  it("mints a selfie for the box's own Camera shot in its private chat, which the same upload then posts", async () => {
    expect((await mint(null)).status).toBe(401);
    expect((await mint(newToken())).status).toBe(401);
    // No chat for this box yet: refused, nothing pending.
    await withUser(db, userId, (tx) => setActive(tx, userId, null, 'device', { deviceId: devices.box.id }));
    const none = await mint();
    expect([none.status, ((await none.json()) as { error: { code: string } }).error.code]).toEqual([409, 'no_private_chat']);
    await withUser(db, userId, (tx) => setActive(tx, userId, conversationId, 'device', { deviceId: devices.box.id }));
    const minted = await mint();
    expect(minted.status).toBe(201);
    const { selfie_id: selfieId } = (await minted.json()) as { selfie_id: string };
    expect(selfieId).toMatch(/^selfie_/);
    // Another box of the account cannot use it; the box itself posts it once.
    expect((await post(selfieId, JPEG, { token: devices.other.token })).status).toBe(404);
    expect((await post(selfieId)).status).toBe(201);
    expect((await post(selfieId)).status).toBe(404);
    expect(journal.filter((line) => line.event === 'v2.selfie_minted')).toEqual([
      expect.objectContaining({ device_id: devices.box.id, ok: false, reason: 'no_conversation' }),
      expect.objectContaining({ device_id: devices.box.id, ok: true }),
    ]);
    expect(JSON.stringify(journal)).not.toContain(selfieId);
  });

  it("refuses a selfie while the box's chat is a thread in a shared family Space, and never posts into it", async () => {
    const family = await createSpace(db, userId, { kind: 'group', name: 'Family' });
    const thread = await createThread(db, userId, { spaceId: family.id, title: 'Dinner' });
    // The box follows the thread: its own pointer stores the thread's conversation id and reads back as `thr_<uuid>`.
    await withUser(db, userId, (tx) => setActive(tx, userId, threadRef(thread.id), 'device', { deviceId: devices.box.id }));
    // Minting a selfie is refused: no selfie id exists, so no countdown can start on the box.
    const refused = await mint();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: { code: 'no_private_chat' } });
    expect(journal.filter((line) => line.event === 'v2.selfie_minted')).toEqual([
      expect.objectContaining({ device_id: devices.box.id, ok: false, reason: 'shared_thread' }),
    ]);
    // Even a pending selfie that named the thread's conversation is hidden from the private chat store: nothing lands in the thread.
    const stray = pending({ conversationId: thread.id });
    const posted = await post(stray);
    expect(posted.status).toBe(404);
    expect(((await posted.json()) as { error: { code: string } }).error.code).toBe('conversation_gone');
    expect((await listMessages(db, userId, thread.id)).messages).toEqual([]);
    // Back to its own chat for the rest of the file.
    await withUser(db, userId, (tx) => setActive(tx, userId, conversationId, 'device', { deviceId: devices.box.id }));
  });

  it('answers 401 for a missing, malformed, unknown or revoked device token, and keeps the selfie', async () => {
    const selfieId = pending();
    expect((await post(selfieId, JPEG, { token: null })).status).toBe(401);
    expect((await post(selfieId, JPEG, { token: 'bobd_short' })).status).toBe(401);
    expect((await post(selfieId, JPEG, { token: newToken() })).status).toBe(401);
    await admin('update bob.devices set revoked_at = now() where id = $1::uuid', [devices.box.id]);
    try {
      expect((await post(selfieId)).status).toBe(401);
    } finally {
      await admin('update bob.devices set revoked_at = null where id = $1::uuid', [devices.box.id]);
    }
    expect(rejected().map((line) => line.reason)).toEqual(['unauthorized', 'unauthorized', 'unauthorized', 'unauthorized']);
    expect(rejected()[0]).toMatchObject({ status: 401 });
    expect((await post(selfieId)).status).toBe(201);
  });

  it('answers 415 for another content type and 413 past 1 MiB, and keeps the selfie', async () => {
    const selfieId = pending();
    expect((await post(selfieId, JPEG, { type: 'image/png' })).status).toBe(415);
    expect(SELFIE_MAX_BYTES).toBe(1024 * 1024);
    const big = Buffer.concat([JPEG.subarray(0, 4), Buffer.alloc(SELFIE_MAX_BYTES - 3)]);
    expect((await post(selfieId, big)).status).toBe(413);
    expect(rejected()).toEqual([
      expect.objectContaining({ status: 415, reason: 'unsupported_type' }),
      expect.objectContaining({ status: 413, reason: 'too_large' }),
    ]);
    expect((await post(selfieId)).status).toBe(201);
  });

  it('answers 400 for bytes that are not a JPEG, and the selfie is used up', async () => {
    const selfieId = pending();
    expect((await post(selfieId, Buffer.from('not a jpeg at all'))).status).toBe(400);
    expect((await post(selfieId)).status).toBe(404);
    const empty = pending();
    expect((await post(empty, new Uint8Array(0))).status).toBe(400);
    expect(rejected().map((line) => [line.status, line.reason])).toEqual([[400, 'not_jpeg'], [404, 'not_found'], [400, 'not_jpeg']]);
  });

  it("answers 404 for an unknown or expired id and for another device's, which stays the owner's", async () => {
    expect((await post('selfie_00000000000000000000')).status).toBe(404);
    expect((await post(pending({ requestedAt: Date.now() - SELFIE_TTL_MS - 1 }))).status).toBe(404);
    const selfieId = pending();
    expect((await post(selfieId, JPEG, { token: devices.other.token })).status).toBe(404);
    expect((await post(selfieId)).status).toBe(201);
  });

  it('answers 500 when the store fails, and keeps the selfie for a retry', async () => {
    const selfieId = pending();
    const failed = await fetch(`${base}/broken/selfie/${selfieId}`, {
      method: 'POST', headers: { Authorization: `Bearer ${devices.box.token}`, 'Content-Type': 'image/jpeg' }, body: JPEG as BodyInit,
    });
    expect(failed.status).toBe(500);
    expect(rejected()).toEqual([expect.objectContaining({ status: 500, reason: 'failed' })]);
    expect((await post(selfieId)).status).toBe(201);
  });

  it('answers 404 when the conversation is gone, and the selfie is used up', async () => {
    const gone = (await createConversation(db, userId, 'Gone')).id;
    await deleteConversation(db, userId, gone);
    const selfieId = pending({ conversationId: gone });
    expect((await post(selfieId)).status).toBe(404);
    expect(rejected()).toEqual([expect.objectContaining({ status: 404, reason: 'conversation_gone' })]);
    expect(publish).not.toHaveBeenCalled();
  });

  it('lets a normal mint through and refuses a burst from the same address with 429, one line', async () => {
    await withUser(db, userId, (tx) => setActive(tx, userId, conversationId, 'device', { deviceId: devices.box.id }));
    const limitedMint = (): Promise<Response> =>
      fetch(`${base}/limited/selfie`, { method: 'POST', headers: { Authorization: `Bearer ${devices.box.token}` } });
    expect((await limitedMint()).status).toBe(201);
    const refused = await limitedMint();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: { code: 'rate_limited' } });
    expect(journal.filter((line) => line.event === 'v2.rate_limited')).toEqual([
      expect.objectContaining({ route: '/v2/device/selfie', module: 'platform' }),
    ]);
    expect(JSON.stringify(journal)).not.toContain(devices.box.token);
  });
});
