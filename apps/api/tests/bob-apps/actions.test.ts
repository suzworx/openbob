import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { actOnBobApp, clearPendingBobAppAsks, pendingBobAppAskCount, type BobAppActScope } from '../../src/bob-apps/actions.ts';
import { actOnBobAppInputSchema, actOnBoundAppInputSchema } from '../../src/bob-apps/action-schemas.ts';
import { createBobApp, getBobApp, mutateBobApp } from '../../src/bob-apps/store.ts';
import { withUser, type Db } from '../../src/platform/db/db.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestAccount, type TestDb } from '../support/test-db.ts';
import { packing } from './fixtures.ts';

let pg: TestDb;
let db: Db;
beforeAll(async () => { pg = await createTestDb(); db = asDb(pg); });
afterAll(async () => { if (pg) await closeTestDb(pg); });
beforeEach(() => clearPendingBobAppAsks());

type Row = { id: string; values: Record<string, string | number | boolean> };
const rowsOf = (table: string, rows: Row[]) => ({ [table]: rows });

async function activatedApp(owner: TestAccount, definition: object, table: string, rows: Row[] = []) {
  const draft = await createBobApp(db, owner.userId, { definition, state: rowsOf(table, rows), mutationId: randomUUID() });
  return mutateBobApp(db, owner.userId, draft.id, { operation: 'activate', expectedRevision: draft.revision, mutationId: randomUUID() });
}

function activeApp(owner: TestAccount, rows: Row[] = []) {
  return activatedApp(owner, packing, 'items', rows);
}

/** A table of a number and a tick: no text field, so no label to name a record by. */
const tally = {
  schemaVersion: 1, title: 'Water tally', lifecycle: 'keep',
  tables: [{ id: 'glasses', fields: [{ id: 'amount', type: 'number' }, { id: 'done', type: 'boolean' }] }],
  actions: [{ id: 'add', table: 'glasses', operation: 'create' }, { id: 'remove', table: 'glasses', operation: 'delete' }],
  metrics: [],
  views: [{ id: 'list', kind: 'table', title: 'Glasses', table: 'glasses', fields: ['amount', 'done'], actions: ['add', 'remove'] }],
};
function scopeFor(owner: TestAccount, overrides: Partial<BobAppActScope> = {}): BobAppActScope {
  return { db, userId: owner.userId, conversationId: `cnv_${randomUUID()}`, turnId: `turn_${randomUUID()}`, surface: 'device', ...overrides };
}

it('requires a personal app, every declared field on add and only declared fields on update', () => {
  const appId = randomUUID();
  expect(actOnBoundAppInputSchema.safeParse({ app: { id: appId }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }).success).toBe(false);
  expect(actOnBoundAppInputSchema.safeParse({ collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }).success).toBe(true);
  expect(actOnBobAppInputSchema.safeParse({ confirm: true }).success).toBe(true);
  expect(actOnBobAppInputSchema.safeParse({ confirm: true, operation: 'add' }).success).toBe(false);
  expect(actOnBobAppInputSchema.safeParse({ app: { name: 'Diaper log' }, collection: 'items', operation: 'delete', record: { latest: true }, values: { label: 'no' } }).success).toBe(false);
});

it('adds one record, merges an update over the stored values and deletes one after the person says yes', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [{ id: 'r_one', values: { label: 'Socks', packed: false } }]);
  const added = await actOnBobApp(scopeFor(owner), { app: { name: 'weekend packing' }, collection: 'items', operation: 'add', values: { label: 'Hat', packed: false } }, Symbol());
  expect(added).toMatchObject({ ok: true, untrusted: true, data: { app: { id: app.id, url: `/apps/${app.id}` }, operation: 'add', record: { label: 'Hat' }, revision: app.revision + 1, metrics: { count: 2 }, done: true } });
  let saved = await getBobApp(db, owner.userId, app.id);
  expect(saved.state.items?.map((row) => row.values)).toEqual([{ label: 'Socks', packed: false }, { label: 'Hat', packed: false }]);

  const ticked = await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'items', operation: 'update', record: { label: 'socks' }, values: { packed: true } }, Symbol());
  expect(ticked).toMatchObject({ ok: true, data: { operation: 'update', record: { id: 'r_one', label: 'Socks' }, done: true } });
  saved = await getBobApp(db, owner.userId, app.id);
  expect(saved.state.items?.[0]?.values).toEqual({ label: 'Socks', packed: true });

  const conversationId = `cnv_${randomUUID()}`;
  const asked = await actOnBobApp(scopeFor(owner, { conversationId }), { app: { id: app.id }, collection: 'items', operation: 'delete', record: { label: 'hat' } }, Symbol());
  expect(asked).toMatchObject({ ok: true, data: { operation: 'delete', asked: { expires_in_s: 10 } } });
  expect((await getBobApp(db, owner.userId, app.id)).state.items).toHaveLength(2);
  const confirmed = await actOnBobApp(scopeFor(owner, { conversationId }), { confirm: true }, Symbol());
  expect(confirmed).toMatchObject({ ok: true, data: { operation: 'delete', record: { id: expect.any(String), label: 'Hat' }, done: true } });
  saved = await getBobApp(db, owner.userId, app.id);
  expect(saved.state.items?.map((row) => row.values)).toEqual([{ label: 'Socks', packed: true }]);
});

it('makes one record for a repeated add in one turn and a second record in a later turn', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner);
  const input = { app: { id: app.id }, collection: 'items', operation: 'add' as const, values: { label: 'Wet diaper', packed: false } };
  const turnId = `turn_${randomUUID()}`;
  const first = await actOnBobApp(scopeFor(owner, { turnId }), input, Symbol());
  const retry = await actOnBobApp(scopeFor(owner, { turnId }), input, Symbol());
  expect(first).toMatchObject({ ok: true, data: { done: true } });
  expect(retry).toMatchObject({ ok: true, data: { operation: 'add' } });
  expect((await getBobApp(db, owner.userId, app.id)).state.items).toHaveLength(1);
  const later = await actOnBobApp(scopeFor(owner), input, Symbol());
  expect(later).toMatchObject({ ok: true, data: { record: { id: expect.any(String) } } });
  expect((await getBobApp(db, owner.userId, app.id)).state.items).toHaveLength(2);
});

it('holds one ask per conversation: a second ask replaces the first', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [
    { id: 'r_one', values: { label: 'Socks', packed: false } },
    { id: 'r_two', values: { label: 'Hat', packed: false } },
  ]);
  const conversationId = `cnv_${randomUUID()}`;
  await actOnBobApp(scopeFor(owner, { conversationId }), { app: { id: app.id }, collection: 'items', operation: 'delete', record: { label: 'Socks' } }, Symbol());
  await actOnBobApp(scopeFor(owner, { conversationId }), { app: { id: app.id }, collection: 'items', operation: 'delete', record: { label: 'Hat' } }, Symbol());
  expect(pendingBobAppAskCount()).toBe(1);
  expect(await actOnBobApp(scopeFor(owner, { conversationId }), { confirm: true }, Symbol())).toMatchObject({ ok: true, data: { record: { id: 'r_two', label: 'Hat' } } });
  expect((await getBobApp(db, owner.userId, app.id)).state.items?.map((row) => row.id)).toEqual(['r_one']);
});

it('refuses a confirmed change once the app moved on, writing nothing', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [{ id: 'r_one', values: { label: 'Socks', packed: false } }]);
  const conversationId = `cnv_${randomUUID()}`;
  const asked = await actOnBobApp(scopeFor(owner, { conversationId }), { app: { id: app.id }, collection: 'items', operation: 'delete', record: { latest: true } }, Symbol());
  expect(asked).toMatchObject({ ok: true, data: { asked: { question: expect.stringContaining('Socks') } } });
  const moved = await mutateBobApp(db, owner.userId, app.id, { operation: 'revise', definition: { ...packing, title: 'Weekend packing v2' }, expectedRevision: app.revision, mutationId: randomUUID() });
  expect(await actOnBobApp(scopeFor(owner, { conversationId }), { confirm: true }, Symbol())).toMatchObject({ ok: false, error: 'app_changed' });
  const saved = await getBobApp(db, owner.userId, app.id);
  expect(saved.revision).toBe(moved.revision);
  expect(saved.state.items).toEqual(app.state.items);
});

it('accepts a yes within the box window and expires it a millisecond later', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [{ id: 'r_one', values: { label: 'Socks', packed: false } }]);
  const inWindow = `cnv_${randomUUID()}`;
  const expired = `cnv_${randomUUID()}`;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));
    const deleteInput = { app: { id: app.id }, collection: 'items', operation: 'delete' as const, record: { latest: true as const } };
    await actOnBobApp(scopeFor(owner, { conversationId: inWindow }), deleteInput, Symbol());
    await actOnBobApp(scopeFor(owner, { conversationId: expired }), deleteInput, Symbol());
    vi.setSystemTime(new Date('2026-12-04T10:00:10.000Z'));
    expect(await actOnBobApp(scopeFor(owner, { conversationId: inWindow }), { confirm: true }, Symbol())).toMatchObject({ ok: true, data: { done: true } });
    // The first delete committed, so re-add for the expiry half.
    await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'items', operation: 'add', values: { label: 'Socks', packed: false } }, Symbol());
    await actOnBobApp(scopeFor(owner, { conversationId: expired }), deleteInput, Symbol());
    vi.setSystemTime(new Date('2026-12-04T10:00:20.001Z'));
    expect(await actOnBobApp(scopeFor(owner, { conversationId: expired }), { confirm: true }, Symbol())).toMatchObject({ ok: false, error: 'confirm_expired' });
    expect((await getBobApp(db, owner.userId, app.id)).state.items).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it('refuses an app that is not active and a table that keeps itself up to date', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner);
  const input = { app: { id: app.id }, collection: 'items', operation: 'add' as const, values: { label: 'Wet', packed: false } };
  await withUser(db, owner.userId, (tx) => tx.query(`insert into bob.bob_app_refresh_settings(app_id,user_id,target_table,enabled,config,next_run_at) values($1,$2,'items',true,'{}',now())`, [app.id, owner.userId]));
  expect(await actOnBobApp(scopeFor(owner), input, Symbol())).toMatchObject({ ok: false, error: 'app_read_only' });
  const paused = await mutateBobApp(db, owner.userId, app.id, { operation: 'pause', expectedRevision: app.revision, mutationId: randomUUID() });
  expect(paused.lifecycle).toBe('paused');
  expect(await actOnBobApp(scopeFor(owner), input, Symbol())).toMatchObject({ ok: false, error: 'app_not_active' });
});

it('reads a forged or another account’s app as not found, with no oracle', async () => {
  const owner = await addAccount(pg);
  const stranger = await addAccount(pg);
  const app = await activeApp(owner);
  const input = { app: { id: app.id }, collection: 'items', operation: 'add' as const, values: { label: 'Wet', packed: false } };
  expect(await actOnBobApp(scopeFor(stranger), input, Symbol())).toEqual({ ok: false, error: 'app_not_found' });
  expect(await actOnBobApp(scopeFor(owner), { ...input, app: { id: randomUUID() } }, Symbol())).toEqual({ ok: false, error: 'app_not_found' });
});

it('resolves latest, exact and normalised labels, and asks when two records match', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [
    { id: 'r_one', values: { label: '3 pm feed', packed: false } },
    { id: 'r_two', values: { label: '5 pm nap', packed: false } },
  ]);
  const conversationId = `cnv_${randomUUID()}`;
  const asked = await actOnBobApp(scopeFor(owner, { conversationId }), { app: { id: app.id }, collection: 'items', operation: 'delete', record: { latest: true } }, Symbol());
  expect(asked).toMatchObject({ ok: true, data: { record: { id: 'r_two', label: '5 pm nap' } } });
  // Exact after normalisation: "5PM NAP" names the same record the person just declined to delete; use another app for matching.
  const other = await activeApp(owner, [
    { id: 'r_one', values: { label: '3pm feed', packed: false } },
    { id: 'r_two', values: { label: '3 pm nap', packed: false } },
  ]);
  const noteInput = { app: { id: other.id }, collection: 'items', operation: 'update' as const, values: { packed: true } };
  expect(await actOnBobApp(scopeFor(owner), { ...noteInput, record: { label: '3 PM FEED' } }, Symbol())).toMatchObject({ ok: true, data: { record: { id: 'r_one' } } });
  expect(await actOnBobApp(scopeFor(owner), { ...noteInput, record: { label: 'nap' } }, Symbol())).toMatchObject({ ok: true, data: { record: { id: 'r_two' } } });
  expect(await actOnBobApp(scopeFor(owner), { ...noteInput, record: { label: 'pm' } }, Symbol())).toMatchObject({ ok: false, error: 'record_ambiguous' });
  expect(await actOnBobApp(scopeFor(owner), { ...noteInput, record: { label: 'missing' } }, Symbol())).toMatchObject({ ok: false, error: 'record_not_found', records: [{ id: 'r_one' }, { id: 'r_two' }] });
});

it('refuses latest on an empty table and a change that changes nothing', async () => {
  const owner = await addAccount(pg);
  const empty = await activeApp(owner);
  expect(await actOnBobApp(scopeFor(owner), { app: { id: empty.id }, collection: 'items', operation: 'delete', record: { latest: true } }, Symbol()))
    .toMatchObject({ ok: false, error: 'record_not_found', records: [] });
  const app = await activeApp(owner, [{ id: 'r_one', values: { label: 'Socks', packed: true } }]);
  expect(await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'items', operation: 'update', record: { id: 'r_one' }, values: { packed: true } }, Symbol()))
    .toMatchObject({ ok: false, error: 'no_change' });
  expect(await getBobApp(db, owner.userId, app.id)).toMatchObject({ revision: app.revision });
});

it('names the tables when a collection or a declared action is missing', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner);
  expect(await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'expenses', operation: 'add', values: { label: 'Wet', packed: false } }, Symbol()))
    .toMatchObject({ ok: false, error: 'collection_not_found', collections: [{ id: 'items', title: 'Pack a little joy' }] });
  // The view's title names its table.
  expect(await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'pack a little joy', operation: 'add', values: { label: 'Wet', packed: false } }, Symbol()))
    .toMatchObject({ ok: true, data: { collection: 'items' } });
  const readOnly = { ...packing, actions: [{ id: 'add', table: 'items', operation: 'create' }], views: [{ id: 'list', kind: 'checklist', title: 'List', table: 'items', fields: ['label', 'packed'], actions: ['add'] }] };
  const draft = await createBobApp(db, owner.userId, { definition: readOnly, mutationId: randomUUID() });
  const readOnlyActive = await mutateBobApp(db, owner.userId, draft.id, { operation: 'activate', expectedRevision: draft.revision, mutationId: randomUUID() });
  expect(await actOnBobApp(scopeFor(owner), { app: { id: readOnlyActive.id }, collection: 'items', operation: 'delete', record: { latest: true } }, Symbol()))
    .toMatchObject({ ok: false, error: 'action_not_declared', operations: ['add'] });
});

it('names the declared action ids when two actions share one table and operation', async () => {
  const owner = await addAccount(pg);
  const ambiguous = {
    ...packing,
    actions: [...packing.actions, { id: 'add_again', table: 'items', operation: 'create' }],
    views: [{ id: 'list', kind: 'checklist', title: 'List', table: 'items', fields: ['label', 'packed'], actions: ['add', 'add_again'] }],
  };
  const app = await activatedApp(owner, ambiguous, 'items');
  expect(await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'items', operation: 'add', values: { label: 'Wet', packed: false } }, Symbol()))
    .toMatchObject({ ok: false, error: 'action_ambiguous', actions: ['add', 'add_again'] });
  expect((await getBobApp(db, owner.userId, app.id)).state.items).toEqual([]);
});

it('refuses an update naming a field the table does not declare', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [{ id: 'r_one', values: { label: 'Socks', packed: false } }]);
  expect(await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'items', operation: 'update', record: { id: 'r_one' }, values: { color: 'red' } }, Symbol()))
    .toMatchObject({ ok: false, error: 'invalid_values', issues: [{ path: 'color' }] });
  expect((await getBobApp(db, owner.userId, app.id)).state.items).toEqual(app.state.items);
});

it('matches a label longer than the display cap by its full stored text', async () => {
  const owner = await addAccount(pg);
  const longLabel = 'Wet diaper at the park with grandma and the blue blanket before lunch today';
  expect(longLabel.length).toBeGreaterThan(60);
  const app = await activeApp(owner, [{ id: 'r_long', values: { label: longLabel, packed: false } }]);
  const ticked = await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'items', operation: 'update', record: { label: longLabel }, values: { packed: true } }, Symbol());
  // The full text matched; what comes back is the display label, capped at 60.
  expect(ticked).toMatchObject({ ok: true, data: { record: { id: 'r_long', label: longLabel.slice(0, 60) }, done: true } });
  expect((await getBobApp(db, owner.userId, app.id)).state.items?.[0]?.values).toEqual({ label: longLabel, packed: true });
});

it('names the record instead of an empty label when a table has no text field', async () => {
  const owner = await addAccount(pg);
  const app = await activatedApp(owner, tally, 'glasses', [{ id: 'r_glass', values: { amount: 1, done: false } }]);
  const asked = await actOnBobApp(scopeFor(owner), { app: { id: app.id }, collection: 'glasses', operation: 'delete', record: { latest: true } }, Symbol());
  expect(asked).toMatchObject({ ok: true, data: { asked: { question: 'Delete entry r_glass from Water tally? Say yes.' } } });
});

it('gives a web ask two minutes: 120 s still accepts and 120,001 ms expires', async () => {
  const owner = await addAccount(pg);
  const app = await activeApp(owner, [{ id: 'r_one', values: { label: 'Socks', packed: false } }]);
  const inWindow = `cnv_${randomUUID()}`;
  const expired = `cnv_${randomUUID()}`;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-04T11:00:00.000Z'));
    const web = scopeFor(owner, { surface: 'web' });
    const deleteInput = { app: { id: app.id }, collection: 'items', operation: 'delete' as const, record: { latest: true as const } };
    expect(await actOnBobApp({ ...web, conversationId: inWindow }, deleteInput, Symbol()))
      .toMatchObject({ ok: true, data: { asked: { expires_in_s: 120 } } });
    await actOnBobApp({ ...web, conversationId: expired }, deleteInput, Symbol());
    vi.setSystemTime(new Date('2026-12-04T11:02:00.000Z'));
    expect(await actOnBobApp({ ...web, conversationId: inWindow }, { confirm: true }, Symbol())).toMatchObject({ ok: true, data: { done: true } });
    vi.setSystemTime(new Date('2026-12-04T11:02:00.001Z'));
    expect(await actOnBobApp({ ...web, conversationId: expired }, { confirm: true }, Symbol())).toMatchObject({ ok: false, error: 'confirm_expired' });
    expect((await getBobApp(db, owner.userId, app.id)).state.items).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
