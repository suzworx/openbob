// Consent-gated training-data export HTTP and store over a real Postgres test
// database: off by default, owner-only, explicit recorded/revoked consent
// checked at export time, own private conversations only, secret filter,
// deletion honoured, cross-account isolation and rate limiting.
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard, requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { webErrorHandler } from '../../src/platform/http/errors.ts';
import { createTrainingExportRouter } from '../../src/account/training-export-http.ts';
import { getTrainingConsent, readTrainingExport, setTrainingConsent } from '../../src/account/training-export-store.ts';
import { purgeAccountContent } from '../../src/account/store.ts';
import { deleteAccount } from '../../src/workflows/workflow-account-deletion.ts';
import { appendMessage, createConversation, deleteConversation, deleteMessagesFrom } from '../../src/conversations/store.ts';
import { createThread, postMessage } from '../../src/conversations/thread-store.ts';
import { addMember, createSpace } from '../../src/spaces/store.ts';
import { secretReason } from '@bob/ai';
import { journal } from '../../src/platform/logger.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { asDb, addAccount, closeTestDb, createTestDb, withUserRaw, type TestAccount, type TestDb } from '../support/test-db.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import type { Db } from '../../src/platform/db/db.ts';

vi.mock('../../src/platform/logger.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/platform/logger.ts')>()),
  ...(await import('../helpers/journal-mock.ts')).loggerMock(),
}));

const FIXED_NOW = Date.UTC(2026, 11, 22, 12, 0, 0);

let pg: TestDb;
let db: Db;
let server: Server;
let baseUrl: string;
let adminUrl: string;
let flagBefore: string | undefined;

async function tokenFor(account: TestAccount): Promise<string> {
  return signToken({ userId: account.userId, sessionId: account.sessionId });
}

async function call(method: string, path: string, token?: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function jsonLines(response: Response): Promise<Array<{ messages: Array<{ role: string; content: string }> }>> {
  const text = await response.text();
  return text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as { messages: Array<{ role: string; content: string }> });
}

async function seedPrivateConversation(account: TestAccount, exchanges: Array<{ user?: string; assistant?: string; parts?: unknown[] }>): Promise<string[]> {
  const conversation = await createConversation(db, account.userId, `Synthetic ${randomUUID().slice(0, 8)}`);
  const messageIds: string[] = [];
  for (const exchange of exchanges) {
    if (exchange.user !== undefined) {
      const message = await appendMessage(db, account.userId, conversation.id, { role: 'user', parts: [{ type: 'text', text: exchange.user }] });
      if (message) messageIds.push(message.id);
    }
    if (exchange.assistant !== undefined || exchange.parts !== undefined) {
      const message = await appendMessage(db, account.userId, conversation.id, {
        role: 'assistant', parts: exchange.parts ?? [{ type: 'text', text: exchange.assistant ?? '' }],
      });
      if (message) messageIds.push(message.id);
    }
  }
  return [conversation.id, ...messageIds];
}

describe('consent-gated training-data export', () => {
  beforeAll(async () => {
    flagBefore = process.env.BOB_TRAINING_EXPORT;
    process.env.BOB_TRAINING_EXPORT = '1';
    pg = await createTestDb();
    db = asDb(pg);
    adminUrl = await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName);
    const app = express();
    app.use(express.json());
    app.use(createJwtWebAuthGuard(createLocalVerifier({ jwks: testJwks, issuer: testIssuer })));
    const deps = {
      getDb: () => Promise.resolve(db),
      requireActiveSession: requireActiveSession(() => Promise.resolve(db)),
      now: () => FIXED_NOW,
    };
    app.use('/api/account', createTrainingExportRouter({ ...deps, limiter: { take: () => true } }));
    app.use('/limited/account', createTrainingExportRouter(deps));
    app.use('/api', webErrorHandler);
    server = await new Promise<Server>((resolve) => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (flagBefore === undefined) delete process.env.BOB_TRAINING_EXPORT;
    else process.env.BOB_TRAINING_EXPORT = flagBefore;
    server?.close();
    await closeTestDb(pg).catch(() => undefined);
  });

  beforeEach(() => {
    vi.mocked(journal).mockClear();
  });

  it('answers 404 to every route while the feature flag is off', async () => {
    delete process.env.BOB_TRAINING_EXPORT;
    try {
      const account = await addAccount(pg);
      const token = await tokenFor(account);
      expect((await call('GET', '/api/account/training-export/consent', token)).status).toBe(404);
      expect((await call('PUT', '/api/account/training-export/consent', token, { granted: true })).status).toBe(404);
      expect((await call('GET', '/api/account/training-export', token)).status).toBe(404);
    } finally {
      process.env.BOB_TRAINING_EXPORT = '1';
    }
  });

  it('requires an active session and rejects a revoked session token', async () => {
    const account = await addAccount(pg);
    expect((await call('GET', '/api/account/training-export/consent')).status).toBe(401);
    expect((await call('PUT', '/api/account/training-export/consent', undefined, { granted: true })).status).toBe(401);
    expect((await call('GET', '/api/account/training-export')).status).toBe(401);
    const stale = await signToken({ userId: account.userId, sessionId: randomUUID() });
    expect((await call('GET', '/api/account/training-export/consent', stale)).status).toBe(401);
    expect((await call('GET', '/api/account/training-export', stale)).status).toBe(401);
  });

  it('is off by default: no recorded consent refuses export with 403 and default state', async () => {
    const account = await addAccount(pg);
    const token = await tokenFor(account);
    const consent = await call('GET', '/api/account/training-export/consent', token);
    expect(consent.status).toBe(200);
    expect(await consent.json()).toEqual({ consent: { granted: false, version: null, granted_at: null, revoked_at: null, updated_at: null } });
    const refused = await call('GET', '/api/account/training-export', token);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: 'training_consent_required' } });
    expect(vi.mocked(journal)).toHaveBeenCalledWith('v2.training_export_refused', { reason: 'consent_required' });
    expect(vi.mocked(journal).mock.calls.some(([event]) => event === 'v2.training_exported')).toBe(false);
  });

  it('records explicit consent, rejects malformed bodies and revokes/regrants with the version and timestamps', async () => {
    const account = await addAccount(pg);
    const token = await tokenFor(account);
    for (const body of [{}, { granted: 'yes' }, { granted: true, extra: 1 }]) {
      expect((await call('PUT', '/api/account/training-export/consent', token, body)).status).toBe(400);
    }
    expect((await call('PUT', '/api/account/training-export/consent', token, { granted: true })).status).toBe(200);
    const granted = await (await call('GET', '/api/account/training-export/consent', token)).json() as { consent: Record<string, unknown> };
    expect(granted).toEqual({ consent: {
      granted: true, version: '2026-12-22', granted_at: new Date(FIXED_NOW).toISOString(), revoked_at: null,
      updated_at: new Date(FIXED_NOW).toISOString(),
    } });
    const revoked = await call('PUT', '/api/account/training-export/consent', token, { granted: false });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ consent: {
      granted: false, version: '2026-12-22', granted_at: new Date(FIXED_NOW).toISOString(),
      revoked_at: new Date(FIXED_NOW).toISOString(), updated_at: new Date(FIXED_NOW).toISOString(),
    } });
    expect((await call('GET', '/api/account/training-export', token)).status).toBe(403);
    expect(vi.mocked(journal)).toHaveBeenCalledWith('v2.training_consent_updated', { granted: true });
    expect(vi.mocked(journal)).toHaveBeenCalledWith('v2.training_consent_updated', { granted: false });
  });

  it('exports only own private conversations as TRL chat JSONL, never shared threads or another account', async () => {
    const me = await addAccount(pg);
    const other = await addAccount(pg);
    const [cleanId, cleanUser, cleanAssistant] = await seedPrivateConversation(me, [{
      user: 'Plan the synthetic trip',
      parts: [
        { type: 'text', text: 'Bring a map and a compass.' },
        { type: 'tool-call', toolName: 'create_task', input: { title: 'tool payload never exported' } },
      ],
    }]);
    const otherConversation = await createConversation(db, other.userId, 'Other private');
    await appendMessage(db, other.userId, otherConversation.id, { role: 'user', parts: [{ type: 'text', text: 'Other private message never exported' }] });
    await appendMessage(db, other.userId, otherConversation.id, { role: 'assistant', parts: [{ type: 'text', text: 'Other private reply never exported' }] });
    const shared = await createSpace(db, me.userId, { kind: 'group', name: 'Synthetic family' });
    await addMember(db, me.userId, shared.id, other.userId, 'member');
    const thread = await createThread(db, me.userId, { spaceId: shared.id, title: 'Shared thread' });
    await postMessage(db, me.userId, { threadId: thread.id, body: 'My shared thread message never exported', clientMessageId: randomUUID() });
    await postMessage(db, other.userId, { threadId: thread.id, body: 'Their shared thread message never exported', clientMessageId: randomUUID() });
    const token = await tokenFor(me);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    const response = await call('GET', '/api/account/training-export', token);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="bob-training-2026-12-22\.jsonl"$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const lines = await jsonLines(response);
    expect(lines).toEqual([{ messages: [
      { role: 'user', content: 'Plan the synthetic trip' },
      { role: 'assistant', content: 'Bring a map and a compass.' },
    ] }]);
    const text = JSON.stringify(lines);
    for (const forbidden of [
      cleanId ?? '', cleanUser ?? '', cleanAssistant ?? '', 'tool payload never exported', shared.id, thread.id,
      'My shared thread message', 'Their shared thread message', 'Other private', otherConversation.id, 'Synthetic ',
    ]) {
      if (forbidden !== '') expect(text).not.toContain(forbidden);
    }
    expect(vi.mocked(journal)).toHaveBeenCalledWith('v2.training_exported', {
      conversations: 1, messages: 2, excluded_secret: 0, excluded_empty: 0, duration_ms: 0,
    });
  });

  it('applies the memory-safety secret filter and skips empty conversations', async () => {
    const account = await addAccount(pg);
    expect(secretReason('my password is hunter2')).not.toBeNull();
    await seedPrivateConversation(account, [{ user: 'Safe question', assistant: 'Safe answer.' }]);
    await seedPrivateConversation(account, [{ user: 'Keep this safe preamble', assistant: 'my password is hunter2' }]);
    await seedPrivateConversation(account, [{ parts: [{ type: 'tool-call', toolName: 'create_task', input: { title: 'no text' } }] }]);
    const token = await tokenFor(account);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    const lines = await jsonLines(await call('GET', '/api/account/training-export', token));
    expect(lines).toEqual([{ messages: [
      { role: 'user', content: 'Safe question' },
      { role: 'assistant', content: 'Safe answer.' },
    ] }]);
    expect(JSON.stringify(lines)).not.toContain('password');
    expect(JSON.stringify(lines)).not.toContain('Keep this safe preamble');
    expect(vi.mocked(journal)).toHaveBeenCalledWith('v2.training_exported', expect.objectContaining({
      conversations: 1, messages: 2, excluded_secret: 1, excluded_empty: 1,
    }));
  });

  it('honours deletions: deleted conversations, deleted message tails and tombstones are absent', async () => {
    const account = await addAccount(pg);
    const [convId, , , secondUserId] = await seedPrivateConversation(account, [
      { user: 'First question', assistant: 'First answer.' },
      { user: 'Second question', assistant: 'Second answer.' },
    ]);
    const [tombstoneId] = await seedPrivateConversation(account, [{ user: 'Tombstoned question', assistant: 'Tombstoned answer.' }]);
    if (convId === undefined || secondUserId === undefined || tombstoneId === undefined) throw new Error('missing fixture ids');
    const token = await tokenFor(account);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    expect(await jsonLines(await call('GET', '/api/account/training-export', token))).toHaveLength(2);
    // Tombstone every message of the second conversation through the owner admin seam.
    await withAdmin(adminUrl, (admin) => admin.unsafe(
      'update bob.messages set tombstoned_at = now() where conversation_id = $1', [tombstoneId],
    ));
    let lines = await jsonLines(await call('GET', '/api/account/training-export', token));
    expect(lines).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toContain('Tombstoned');
    const deleted = await deleteMessagesFrom(db, account.userId, convId, secondUserId);
    expect(deleted.kind).toBe('deleted');
    lines = await jsonLines(await call('GET', '/api/account/training-export', token));
    expect(lines).toEqual([{ messages: [
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer.' },
    ] }]);
    await deleteConversation(db, account.userId, convId);
    lines = await jsonLines(await call('GET', '/api/account/training-export', token));
    expect(lines).toEqual([]);
  });

  it('checks consent at export time: revoking blocks the next export and regranting allows it', async () => {
    const account = await addAccount(pg);
    await seedPrivateConversation(account, [{ user: 'Question', assistant: 'Answer.' }]);
    const token = await tokenFor(account);
    expect((await call('GET', '/api/account/training-export', token)).status).toBe(403);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    expect((await call('GET', '/api/account/training-export', token)).status).toBe(200);
    await call('PUT', '/api/account/training-export/consent', token, { granted: false });
    expect((await call('GET', '/api/account/training-export', token)).status).toBe(403);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    const response = await call('GET', '/api/account/training-export', token);
    expect(response.status).toBe(200);
    expect(await jsonLines(response)).toHaveLength(1);
  });

  it('isolates accounts: one account\'s consent and rows never appear for or leak to another', async () => {
    const a = await addAccount(pg);
    const b = await addAccount(pg);
    await seedPrivateConversation(a, [{ user: 'A private question', assistant: 'A private answer.' }]);
    await seedPrivateConversation(b, [{ user: 'B private question', assistant: 'B private answer.' }]);
    const tokenA = await tokenFor(a);
    const tokenB = await tokenFor(b);
    await call('PUT', '/api/account/training-export/consent', tokenA, { granted: true });
    expect((await call('GET', '/api/account/training-export', tokenB)).status).toBe(403);
    const linesA = await jsonLines(await call('GET', '/api/account/training-export', tokenA));
    expect(linesA).toEqual([{ messages: [{ role: 'user', content: 'A private question' }, { role: 'assistant', content: 'A private answer.' }] }]);
    await call('PUT', '/api/account/training-export/consent', tokenB, { granted: true });
    const linesB = await jsonLines(await call('GET', '/api/account/training-export?user_id=' + a.userId, tokenB));
    expect(linesB).toEqual([{ messages: [{ role: 'user', content: 'B private question' }, { role: 'assistant', content: 'B private answer.' }] }]);
    expect(JSON.stringify(linesB)).not.toContain('A private');
    const consent = await getTrainingConsent(db, a.userId);
    expect(consent.granted).toBe(true);
    expect((await getTrainingConsent(db, b.userId)).granted).toBe(true);
    // RLS: B sees only its own consent row, never A's.
    const rows = await withUserRaw(pg, b.userId, (tx) => tx.query<{ user_id: string }>('select user_id::text as user_id from bob.training_export_consents'));
    expect(rows.rows).toEqual([{ user_id: b.userId }]);
  });

  it('rate limits the export per account and journals the refusal counts only', async () => {
    const account = await addAccount(pg);
    await seedPrivateConversation(account, [{ user: 'Question', assistant: 'Answer.' }]);
    const token = await tokenFor(account);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    const first = await call('GET', '/limited/account/training-export', token);
    expect(first.status).toBe(200);
    await jsonLines(first);
    const second = await call('GET', '/limited/account/training-export', token);
    expect(second.status).toBe(429);
    expect(await second.json()).toEqual({ error: { code: 'rate_limited', message: 'Too many requests.' } });
    expect(vi.mocked(journal)).toHaveBeenCalledWith('v2.rate_limited', { route: '/api/account/training-export' });
  });

  it('store refuses without consent and clears consent when the account content is purged', async () => {
    const account = await addAccount(pg);
    await seedPrivateConversation(account, [{ user: 'Question', assistant: 'Answer.' }]);
    expect(await readTrainingExport(db, account.userId)).toEqual({ ok: false, reason: 'consent_required' });
    const granted = await setTrainingConsent(db, account.userId, true, FIXED_NOW);
    expect(granted.granted).toBe(true);
    expect(await readTrainingExport(db, account.userId)).toMatchObject({ ok: true, stats: { conversations: 1, messages: 2 } });
    await purgeAccountContent(db, account.userId, { googleAccounts: false, memories: false });
    expect(await getTrainingConsent(db, account.userId)).toEqual({ granted: false, version: null, granted_at: null, revoked_at: null, updated_at: null });
    const rows = await withUserRaw(pg, account.userId, (tx) => tx.query('select 1 from bob.training_export_consents'));
    expect(rows.rows).toEqual([]);
  });

  it('removes the consent row on account deletion and when auth.users cascades', async () => {
    const account = await addAccount(pg);
    const token = await tokenFor(account);
    await call('PUT', '/api/account/training-export/consent', token, { granted: true });
    const before = await withUserRaw(pg, account.userId, (tx) => tx.query('select 1 from bob.training_export_consents'));
    expect(before.rows).toHaveLength(1);
    const result = await deleteAccount(
      { db, deviceSessions: { closeDevice: vi.fn() }, now: () => FIXED_NOW },
      { userId: account.userId },
    );
    expect(result).toEqual({ outcome: 'deleted' });
    expect(await getTrainingConsent(db, account.userId)).toEqual({ granted: false, version: null, granted_at: null, revoked_at: null, updated_at: null });
    const after = await withUserRaw(pg, account.userId, (tx) => tx.query('select 1 from bob.training_export_consents'));
    expect(after.rows).toEqual([]);

    const cascade = await addAccount(pg);
    const cascadeToken = await tokenFor(cascade);
    await call('PUT', '/api/account/training-export/consent', cascadeToken, { granted: true });
    const cascadeBefore = await withUserRaw(pg, cascade.userId, (tx) => tx.query('select 1 from bob.training_export_consents'));
    expect(cascadeBefore.rows).toHaveLength(1);
    await withAdmin(adminUrl, (admin) => admin.unsafe('delete from auth.users where id = $1::uuid', [cascade.userId]));
    const cascadeAfter = await withUserRaw(pg, cascade.userId, (tx) => tx.query('select 1 from bob.training_export_consents'));
    expect(cascadeAfter.rows).toEqual([]);
  });
});
