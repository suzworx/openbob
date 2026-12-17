/**
 * Acting on a saved Bob app by voice (D-25.1-b, owner decision O27 a): add a record, change one, delete one, and
 * ask before a destructive change (every delete, and any update that rewrites text or a number; a checklist tick
 * writes on its own, like the web's checkbox).
 *
 * Trigger: the `act_on_bob_app` tool, in the account's private turn (bob-apps/tools.ts) or in the app's own
 * conversation (bob-apps/bound-app-tools.ts).
 * Steps: 1. resolve the app (id or title), its declared table/view, the one declared action for the operation, and
 *   the record (key, label or last); never guess. 2. validate values against the app's own declaration. 3. add and a
 *   boolean-only update write at once; a destructive change holds a pending ask for this conversation. 4. a later
 *   turn's `confirm` applies exactly that ask, with its stored mutation id and revision. 5. the one write path is
 *   runBobAppAction, whose revision CAS refuses a change made while Bob was asking.
 * Outcome: a value, not a thrown store error: a success (with the app link, the record label and the collection's
 *   metrics), an ask (nothing written), or a refusal naming bounded candidates so the model asks instead of picking.
 * Journal: v2.bob_app_action (app id, table key, operation, result, reason, ms) - never an app title, record label,
 *   value, question or transcript. The table key is journaled only once it resolved to a declared table, so the
 *   model's own words can never reach the log.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { StoreError, StoreNotFoundError, type Db } from '../platform/db/db.ts';
import { moduleJournal } from '../platform/logger.ts';
import { type BobAppOperation, type ActOnBobAppInput, type ActOnBoundAppInput } from './action-schemas.ts';
import type { BobAppDefinitionSchema } from './schemas.ts';
import { getBobApp, listBobApps, runBobAppAction } from './store.ts';

const journal = moduleJournal('bob-apps');

type App = Awaited<ReturnType<typeof getBobApp>>;
type Definition = z.infer<typeof BobAppDefinitionSchema>;
type Table = Definition['tables'][number];
type Field = Table['fields'][number];
type RecordValues = Record<string, string | number | boolean>;
type Row = { id: string; values: RecordValues };

/** The box's card lives 10 s; a typed web answer gets 2 min, the memory-forget window. */
const DEVICE_ASK_TTL_MS = 10 * 1000;
const WEB_ASK_TTL_MS = 2 * 60 * 1000;
const ASK_MAX = 10_000;
/** Refusal lists are bounded and speakable: names, not a record or a page of candidates. */
const APP_NAMES_MAX = 10;
const LATEST_RECORDS = 5;
const COLLECTIONS_MAX = 8;
const ACTIONS_MAX = 3;
const ISSUES_MAX = 8;
const LABEL_MAX = 60;
const QUESTION_MAX = 240;

type BobAppActError =
  | 'invalid_app_input'
  | 'app_not_found' | 'app_ambiguous' | 'app_not_active' | 'app_read_only'
  | 'collection_not_found' | 'collection_ambiguous' | 'action_not_declared' | 'action_ambiguous'
  | 'record_not_found' | 'record_ambiguous' | 'record_label_unavailable' | 'invalid_values'
  | 'no_change' | 'no_conversation' | 'same_turn' | 'no_pending' | 'confirm_expired' | 'app_changed'
  | 'shared_app_not_supported' | 'tool_disabled' | 'app_unavailable' | 'unavailable';

/** The candidates a refusal may carry, each already bounded and free of record values. */
interface BobAppActExtra {
  retryable?: true;
  apps?: { id: string; title: string }[];
  total?: number;
  collections?: { id: string; title: string }[];
  records?: { id: string; label: string }[];
  operations?: BobAppOperation[];
  /** The declared action ids that share one (table, operation), so the person can be told which one. */
  actions?: string[];
  issues?: { path: string; message: string }[];
}
export interface BobAppActRefusal extends BobAppActExtra { ok: false; error: BobAppActError }
interface BobAppActData {
  app: { id: string; title: string; url: string };
  collection: string;
  operation: BobAppOperation;
  record?: { id: string; label: string };
  revision: number;
  metrics?: Record<string, number>;
  /** Nothing was written: say the question and wait for the person's yes in their next turn. */
  asked?: { question: string; expires_in_s: number };
  /** The write committed. */
  done?: true;
}
export type BobAppActResult = { ok: true; untrusted: true; data: BobAppActData } | BobAppActRefusal;

/** Where the turn acts from: the conversation holds one ask, the turn scopes the write's idempotency. */
export interface BobAppActScope {
  db: Db;
  userId: string;
  conversationId: string | null;
  turnId: string | null;
  surface: 'device' | 'web';
}

interface ActTarget {
  /** The bound app, fixed by an authorized installation; null when the turn may name any personal app. */
  appId: string | null;
  /** The bound app's audience space, already authorized; null for a personal app read under RLS. */
  appSpaceId: string | null;
  app?: { id: string } | { name: string };
}

interface PendingAsk {
  appId: string;
  collection: string;
  actionId: string;
  operation: 'update' | 'delete';
  recordId: string;
  values: RecordValues | null;
  expectedRevision: number;
  mutationId: string;
  question: string;
  expiresAt: number;
  bag: symbol;
}

/** One ask per (user, conversation), in memory only: a restart drops it and Bob asks again. */
const pendingAsks = new Map<string, PendingAsk>();

/** A write's revision for its mutation id, kept briefly so a model retry in the same turn replays the store's receipt
 *  instead of colliding on a revision the first call already used. */
const MUTATION_MEMO_TTL_MS = 60 * 1000;
const MUTATION_MEMO_MAX = 10_000;
const recentMutations = new Map<string, { expectedRevision: number; expiresAt: number }>();

function expectedRevisionFor(mutationId: string, current: number): number {
  const held = recentMutations.get(mutationId);
  return held !== undefined && held.expiresAt >= Date.now() ? held.expectedRevision : current;
}

function rememberMutation(mutationId: string, expectedRevision: number): void {
  const now = Date.now();
  recentMutations.delete(mutationId);
  for (const [key, entry] of recentMutations) {
    if (entry.expiresAt >= now) break;
    recentMutations.delete(key);
  }
  for (const key of recentMutations.keys()) {
    if (recentMutations.size < MUTATION_MEMO_MAX) break;
    recentMutations.delete(key);
  }
  recentMutations.set(mutationId, { expectedRevision, expiresAt: now + MUTATION_MEMO_TTL_MS });
}

/** Test seam: how many asks are waiting. */
export function pendingBobAppAskCount(): number {
  return pendingAsks.size;
}

/** Test seam: drop every ask and every write memo (each test file shares this module's maps). */
export function clearPendingBobAppAsks(): void {
  pendingAsks.clear();
  recentMutations.clear();
}

/** A refusal raised inside a resolution: mapped, journaled and returned by the tool, never thrown at the model. */
class Refusal extends Error {
  constructor(readonly code: BobAppActError, readonly extra: BobAppActExtra = {}) {
    super(code);
    this.name = 'Refusal';
  }
}

function pendingKey(userId: string, conversationId: string): string {
  return JSON.stringify([userId, conversationId]);
}

/** Sweeps expired asks on every ask, then caps the map (oldest out first; a Map iterates in insertion order). */
function holdAsk(key: string, ask: PendingAsk): void {
  const now = Date.now();
  pendingAsks.delete(key);
  for (const [entryKey, entry] of pendingAsks) {
    if (entry.expiresAt >= now) break;
    pendingAsks.delete(entryKey);
  }
  for (const entryKey of pendingAsks.keys()) {
    if (pendingAsks.size < ASK_MAX) break;
    pendingAsks.delete(entryKey);
  }
  pendingAsks.set(key, ask);
}

function askTtl(surface: 'device' | 'web'): number {
  return surface === 'web' ? WEB_ASK_TTL_MS : DEVICE_ASK_TTL_MS;
}

function normalise(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '');
}

function refusal(code: BobAppActError, extra: BobAppActExtra = {}): BobAppActRefusal {
  return {
    ok: false, error: code,
    ...(extra.retryable === true ? { retryable: true } : {}),
    ...(extra.apps !== undefined ? { apps: extra.apps } : {}),
    ...(extra.total !== undefined ? { total: extra.total } : {}),
    ...(extra.collections !== undefined ? { collections: extra.collections } : {}),
    ...(extra.records !== undefined ? { records: extra.records } : {}),
    ...(extra.operations !== undefined ? { operations: extra.operations } : {}),
    ...(extra.actions !== undefined ? { actions: extra.actions } : {}),
    ...(extra.issues !== undefined ? { issues: extra.issues } : {}),
  };
}

/** Store errors become the fixed vocabulary; a raw database message never reaches the model. */
function storeErrorCode(error: unknown): BobAppActError {
  if (error instanceof StoreNotFoundError) {
    return error.message === 'app_not_found' ? 'app_not_found' : 'unavailable';
  }
  if (error instanceof StoreError) {
    const known: Record<string, BobAppActError> = {
      app_not_found: 'app_not_found',
      app_revision_conflict: 'app_changed',
      app_not_active: 'app_not_active',
      app_table_automatically_updated: 'app_read_only',
      app_record_change_invalid: 'invalid_values',
    };
    return known[error.message] ?? 'unavailable';
  }
  return 'unavailable';
}

type Outcome = 'added' | 'updated' | 'deleted' | 'asked' | 'refused' | 'expired' | 'changed';

interface Report {
  operation?: BobAppOperation | 'confirm';
  appId?: string;
  collection?: string;
}

function logAction(report: Report, result: Outcome, startedAt: number, reason?: BobAppActError): void {
  journal('v2.bob_app_action', {
    ...(report.appId !== undefined ? { app_id: report.appId } : {}),
    ...(report.collection !== undefined ? { collection: report.collection } : {}),
    ...(report.operation !== undefined ? { operation: report.operation } : {}),
    result,
    ...(reason !== undefined ? { reason } : {}),
    ms: Date.now() - startedAt,
  });
}

/** A refusal's outcome: an expired ask and a changed app read differently in the journal. */
function refused(report: Report, code: BobAppActError, startedAt: number, extra: BobAppActExtra = {}): BobAppActRefusal {
  const result: Outcome = code === 'confirm_expired' ? 'expired' : code === 'app_changed' ? 'changed' : 'refused';
  logAction(report, result, startedAt, code);
  return refusal(code, extra);
}

function failed(report: Report, error: unknown, startedAt: number): BobAppActRefusal {
  const code = error instanceof Refusal ? error.code : storeErrorCode(error);
  return refused(report, code, startedAt, error instanceof Refusal ? error.extra : {});
}

function appCandidate(app: { id: string; title: string }): { id: string; title: string } {
  return { id: app.id, title: app.title.slice(0, 120) };
}

async function readApp(scope: BobAppActScope, appId: string): Promise<App> {
  try {
    return await getBobApp(scope.db, scope.userId, appId);
  } catch (error) {
    if (error instanceof StoreNotFoundError) throw new Refusal('app_not_found');
    throw error;
  }
}

/** The personal app the turn acts on: a bound app, a supplied id, or a title matched case-insensitively. */
async function resolveApp(scope: BobAppActScope, target: ActTarget): Promise<App> {
  if (target.appId !== null) {
    const app = await readApp(scope, target.appId);
    if (target.appSpaceId !== null || app.spaceId !== null) throw new Refusal('shared_app_not_supported');
    return app;
  }
  const ref = target.app;
  if (ref === undefined) throw new Refusal('app_not_found');
  if ('id' in ref) {
    const app = await readApp(scope, ref.id);
    // A shared app is reachable but its records have their own audience: voice writes stay personal in v1.
    if (app.spaceId !== null) throw new Refusal('shared_app_not_supported');
    return app;
  }
  const apps = await listBobApps(scope.db, scope.userId, { limit: 30 });
  const wanted = normalise(ref.name);
  const matches = apps.filter((app) => normalise(app.title) === wanted);
  const only = matches.length === 1 ? matches[0] : undefined;
  if (only) return readApp(scope, only.id);
  if (matches.length === 0) {
    throw new Refusal('app_not_found', { apps: apps.slice(0, APP_NAMES_MAX).map(appCandidate), total: apps.length });
  }
  throw new Refusal('app_ambiguous', { apps: matches.slice(0, APP_NAMES_MAX).map(appCandidate), total: matches.length });
}

function firstViewTitle(app: App, tableId: string): string {
  const view = app.definition.views.find((candidate) => 'table' in candidate && candidate.table === tableId);
  return view === undefined ? tableId : view.title;
}

function collectionCandidate(app: App, tableId: string): { id: string; title: string } {
  return { id: tableId, title: firstViewTitle(app, tableId).slice(0, 120) };
}

/** A table id, or a table/checklist view's id or title that names a table. Never a dashboard or slides view. */
function resolveTable(app: App, collection: string): Table {
  const direct = app.definition.tables.find((table) => table.id === collection);
  if (direct) return direct;
  const wanted = normalise(collection);
  const named = new Set(app.definition.views.flatMap((view) => ('table' in view && (view.id === collection || normalise(view.title) === wanted) ? [view.table] : [])));
  const found = app.definition.tables.filter((table) => named.has(table.id));
  const only = found.length === 1 ? found[0] : undefined;
  if (only) return only;
  const candidates = app.definition.tables.slice(0, COLLECTIONS_MAX).map((table) => collectionCandidate(app, table.id));
  if (found.length === 0) throw new Refusal('collection_not_found', { collections: candidates });
  throw new Refusal('collection_ambiguous', { collections: found.slice(0, COLLECTIONS_MAX).map((table) => collectionCandidate(app, table.id)) });
}

const STORE_OPERATION = { add: 'create', update: 'update', delete: 'delete' } as const;
const APP_OPERATION = { create: 'add', update: 'update', delete: 'delete' } as const;

/** The one action the app declares for this table and operation: 0 and more than 1 are refusals, never a pick. */
function resolveAction(app: App, tableId: string, operation: BobAppOperation): string {
  const matches = app.definition.actions.filter((action) => action.table === tableId && action.operation === STORE_OPERATION[operation]);
  const only = matches.length === 1 ? matches[0] : undefined;
  if (only) return only.id;
  if (matches.length === 0) {
    const operations = [...new Set(app.definition.actions.filter((action) => action.table === tableId).map((action) => APP_OPERATION[action.operation]))];
    throw new Refusal('action_not_declared', { operations: operations.slice(0, 3) });
  }
  throw new Refusal('action_ambiguous', { actions: matches.slice(0, ACTIONS_MAX).map((action) => action.id) });
}

function labelField(table: Table): Field | undefined {
  return table.fields.find((field) => field.type === 'text');
}

/** The record's full label: matching uses it, so a label longer than the display cap is still nameable. */
function rawLabel(row: Row, field: Field | undefined): string {
  if (field === undefined) return '';
  const value = row.values[field.id];
  return typeof value === 'string' ? value : '';
}

/** The label as the model and the person see it: bounded, never a whole stored value. */
function labelOf(row: Row, field: Field | undefined): string {
  return rawLabel(row, field).slice(0, LABEL_MAX);
}

function labelled(rows: Row[], field: Field | undefined): { id: string; label: string }[] {
  return rows.map((row) => ({ id: row.id, label: labelOf(row, field) }));
}

/** A record key, a label on the table's first text field, or the last record in append order. */
function resolveRecord(table: Table, rows: Row[], ref: NonNullable<ActOnBobAppInput['record']>): Row {
  if ('id' in ref) {
    const row = rows.find((candidate) => candidate.id === ref.id);
    if (row) return row;
    throw new Refusal('record_not_found', { records: labelled(rows.slice(-LATEST_RECORDS), labelField(table)) });
  }
  if ('latest' in ref) {
    const row = rows[rows.length - 1];
    if (row) return row;
    throw new Refusal('record_not_found', { records: [] });
  }
  const field = labelField(table);
  // A label needs a text field to name; a table of numbers and ticks is addressed by id or latest.
  if (field === undefined) throw new Refusal('record_label_unavailable');
  const wanted = normalise(ref.label);
  // The full stored label matches, even past the display cap; only what is shown is truncated.
  const exact = rows.filter((row) => normalise(rawLabel(row, field)) === wanted);
  const onlyExact = exact.length === 1 ? exact[0] : undefined;
  if (onlyExact) return onlyExact;
  if (exact.length > 1) throw new Refusal('record_ambiguous', { records: labelled(exact.slice(0, LATEST_RECORDS), field) });
  const near = rows.filter((row) => normalise(rawLabel(row, field)).includes(wanted));
  const onlyNear = near.length === 1 ? near[0] : undefined;
  if (onlyNear) return onlyNear;
  if (near.length > 1) throw new Refusal('record_ambiguous', { records: labelled(near.slice(0, LATEST_RECORDS), field) });
  throw new Refusal('record_not_found', { records: labelled(rows.slice(-LATEST_RECORDS), field) });
}

function valueMatches(field: Field, value: unknown): boolean {
  if (field.type === 'text') return typeof value === 'string';
  if (field.type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === 'boolean';
}

/** Add names every declared field; an update names only the fields it changes. Undeclared or mistyped: invalid_values. */
function checkValues(table: Table, values: RecordValues, mode: 'full' | 'partial'): void {
  const declared = new Map(table.fields.map((field) => [field.id, field]));
  const issues: { path: string; message: string }[] = [];
  for (const name of Object.keys(values)) {
    if (!declared.has(name)) issues.push({ path: name.slice(0, 40), message: 'This field is not in the app.' });
  }
  for (const field of table.fields) {
    if (!Object.hasOwn(values, field.id)) {
      if (mode === 'full') issues.push({ path: field.id, message: 'This field is required.' });
      continue;
    }
    if (!valueMatches(field, values[field.id])) issues.push({ path: field.id, message: `Expected ${field.type}.` });
  }
  if (issues.length > 0) throw new Refusal('invalid_values', { retryable: true, issues: issues.slice(0, ISSUES_MAX) });
}

function sameValues(current: RecordValues, next: RecordValues): boolean {
  const keys = new Set([...Object.keys(current), ...Object.keys(next)]);
  return [...keys].every((key) => current[key] === next[key]);
}

/** Every delete, and an update that rewrites text or a number: the web's edit dialog, not its checkbox. */
function destructive(table: Table, current: RecordValues, changes: RecordValues): boolean {
  return table.fields.some((field) => Object.hasOwn(changes, field.id)
    && changes[field.id] !== current[field.id] && field.type !== 'boolean');
}

function changedHint(table: Table, changes: RecordValues): string {
  const changed = table.fields.filter((field) => Object.hasOwn(changes, field.id));
  const [field] = changed;
  if (changed.length !== 1 || field === undefined) return '';
  const value = changes[field.id];
  return typeof value === 'string' ? ` to "${value.slice(0, 40)}"` : ` to ${String(value)}`;
}

function questionFor(app: App, table: Table, operation: 'update' | 'delete', row: Row, changes: RecordValues | null): string {
  const title = app.definition.title.slice(0, LABEL_MAX);
  const label = labelOf(row, labelField(table));
  // A table with no text field has no label to say: name the record by its id so the question is never `Delete ""`.
  const name = label === '' ? `entry ${row.id}` : `"${label}"`;
  const question = operation === 'delete'
    ? `Delete ${name} from ${title}? Say yes.`
    : `Change ${name}${changes === null ? '' : changedHint(table, changes)} in ${title}? Say yes.`;
  return question.slice(0, QUESTION_MAX);
}

/** The idempotency key: one logical action in one turn, not one model call (a retry reuses the receipt). */
function turnKey(scope: BobAppActScope): string {
  return scope.turnId ?? scope.conversationId ?? randomUUID();
}

function uuidFrom(parts: unknown[]): string {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function sortedEntries(values: RecordValues): [string, string | number | boolean][] {
  return Object.entries(values).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

/** A new record's key is the model's action made stable: the same add in the same turn is one record. */
function addedRecordId(scope: BobAppActScope, appId: string, actionId: string, values: RecordValues): string {
  const seed = createHash('sha256').update(JSON.stringify([scope.userId, turnKey(scope), appId, actionId, 'add', sortedEntries(values)])).digest('hex');
  return `r_${seed.slice(0, 32)}`;
}

function mutationFor(scope: BobAppActScope, appId: string, actionId: string, recordId: string, operation: BobAppOperation, values: RecordValues | null): string {
  return uuidFrom([scope.userId, turnKey(scope), appId, actionId, recordId, operation, values === null ? null : sortedEntries(values)]);
}

function collectionMetrics(app: App, collection: string): Record<string, number> | undefined {
  const ids = new Set(app.definition.metrics.filter((metric) => metric.table === collection).map((metric) => metric.id));
  const metrics = Object.fromEntries(Object.entries(app.metrics).filter(([id]) => ids.has(id)));
  return Object.keys(metrics).length === 0 ? undefined : metrics;
}

function summaryOf(app: App): BobAppActData['app'] {
  return { id: app.id, title: app.definition.title, url: `/apps/${app.id}` };
}

function actData(app: App, collection: string, operation: BobAppOperation, record: { id: string; label: string }, revision: number): BobAppActData {
  const metrics = collectionMetrics(app, collection);
  return { app: summaryOf(app), collection, operation, record, revision, ...(metrics === undefined ? {} : { metrics }) };
}

function success(app: App, collection: string, operation: BobAppOperation, record: { id: string; label: string }): BobAppActResult {
  return { ok: true, untrusted: true, data: { ...actData(app, collection, operation, record, app.revision), done: true } };
}

interface WriteInput {
  scope: BobAppActScope;
  report: Report;
  app: App;
  table: Table;
  actionId: string;
  operation: BobAppOperation;
  row: { id: string; values: RecordValues };
  values: RecordValues | null;
  expectedRevision: number;
  mutationId: string;
  startedAt: number;
}

/** The one write path. The store's revision CAS refuses a change made while Bob was asking. */
async function write(input: WriteInput): Promise<BobAppActResult> {
  const { scope, report, app, table, actionId, operation, row, values } = input;
  const expectedRevision = expectedRevisionFor(input.mutationId, input.expectedRevision);
  const saved = await runBobAppAction(scope.db, scope.userId, app.id, {
    expectedRevision,
    mutationId: input.mutationId,
    command: values === null
      ? { operation: 'delete', action: actionId, id: row.id }
      : { operation: 'write', action: actionId, id: row.id, values },
  });
  rememberMutation(input.mutationId, expectedRevision);
  const outcome: Outcome = operation === 'add' ? 'added' : operation === 'update' ? 'updated' : 'deleted';
  logAction(report, outcome, input.startedAt);
  const merged = values ?? row.values;
  return success(saved, table.id, operation, { id: row.id, label: labelOf({ id: row.id, values: merged }, labelField(table)) });
}

interface RequestInput {
  scope: BobAppActScope;
  target: ActTarget;
  input: ActOnBobAppInput | ActOnBoundAppInput;
  report: Report;
  bag: symbol;
  startedAt: number;
}

/** Holds the destructive ask, with the full values and the revision it was built against. */
function ask(scope: BobAppActScope, report: Report, app: App, table: Table, actionId: string, operation: 'update' | 'delete', row: Row, values: RecordValues | null, mutationId: string, question: string, bag: symbol, startedAt: number): BobAppActResult {
  const conversationId = scope.conversationId;
  if (conversationId === null) throw new Refusal('no_conversation');
  const ttl = askTtl(scope.surface);
  holdAsk(pendingKey(scope.userId, conversationId), {
    appId: app.id, collection: table.id, actionId, operation, recordId: row.id, values,
    expectedRevision: app.revision, mutationId, question, expiresAt: Date.now() + ttl, bag,
  });
  logAction(report, 'asked', startedAt);
  const data = actData(app, table.id, operation, { id: row.id, label: labelOf(row, labelField(table)) }, app.revision);
  return { ok: true, untrusted: true, data: { ...data, asked: { question, expires_in_s: Math.round(ttl / 1000) } } };
}

async function addRecord(input: RequestInput, app: App, table: Table, actionId: string): Promise<BobAppActResult> {
  const values = input.input.values;
  if (values === undefined) throw new Refusal('invalid_values', { retryable: true, issues: [{ path: 'values', message: 'Give every field for the new record.' }] });
  checkValues(table, values, 'full');
  const recordId = addedRecordId(input.scope, app.id, actionId, values);
  return write({
    scope: input.scope, report: input.report, app, table, actionId, operation: 'add',
    row: { id: recordId, values }, values, expectedRevision: app.revision,
    mutationId: mutationFor(input.scope, app.id, actionId, recordId, 'add', values), startedAt: input.startedAt,
  });
}

async function changeRecord(input: RequestInput, app: App, table: Table, actionId: string, rows: Row[]): Promise<BobAppActResult> {
  const ref = input.input.record;
  if (ref === undefined) throw new Refusal('invalid_values', { retryable: true, issues: [{ path: 'record', message: 'Name the record.' }] });
  const row = resolveRecord(table, rows, ref);
  if (input.input.operation === 'delete') {
    const mutationId = mutationFor(input.scope, app.id, actionId, row.id, 'delete', null);
    return ask(input.scope, input.report, app, table, actionId, 'delete', row, null, mutationId, questionFor(app, table, 'delete', row, null), input.bag, input.startedAt);
  }
  const changes = input.input.values;
  if (changes === undefined) throw new Refusal('invalid_values', { retryable: true, issues: [{ path: 'values', message: 'Give the fields to change.' }] });
  checkValues(table, changes, 'partial');
  const next = { ...row.values, ...changes };
  if (sameValues(row.values, next)) throw new Refusal('no_change');
  const mutationId = mutationFor(input.scope, app.id, actionId, row.id, 'update', next);
  if (destructive(table, row.values, changes)) {
    return ask(input.scope, input.report, app, table, actionId, 'update', row, next, mutationId, questionFor(app, table, 'update', row, changes), input.bag, input.startedAt);
  }
  return write({
    scope: input.scope, report: input.report, app, table, actionId, operation: 'update',
    row, values: next, expectedRevision: app.revision, mutationId, startedAt: input.startedAt,
  });
}

async function request(input: RequestInput): Promise<BobAppActResult> {
  const { operation, collection } = input.input;
  if (operation === undefined || collection === undefined) {
    throw new Refusal('invalid_values', { retryable: true, issues: [{ path: 'operation', message: 'Choose add, update or delete.' }] });
  }
  input.report.operation = operation;
  const app = await resolveApp(input.scope, input.target);
  input.report.appId = app.id;
  // The store refuses a write on a non-active app; refusing here saves the question and says how to fix it.
  if (app.lifecycle !== 'active') throw new Refusal('app_not_active');
  const table = resolveTable(app, collection);
  input.report.collection = table.id;
  const actionId = resolveAction(app, table.id, operation);
  if (operation === 'add') return addRecord(input, app, table, actionId);
  return changeRecord(input, app, table, actionId, app.state[table.id] ?? []);
}

async function confirm(input: RequestInput): Promise<BobAppActResult> {
  const conversationId = input.scope.conversationId;
  if (conversationId === null) throw new Refusal('no_pending');
  const key = pendingKey(input.scope.userId, conversationId);
  const held = pendingAsks.get(key);
  if (held === undefined) throw new Refusal('no_pending');
  if (held.expiresAt < Date.now()) {
    pendingAsks.delete(key);
    throw new Refusal('confirm_expired');
  }
  // The asking turn's own bag can never confirm: the person has had their real next turn to answer.
  if (held.bag === input.bag) throw new Refusal('same_turn');
  pendingAsks.delete(key);
  input.report.appId = held.appId;
  input.report.collection = held.collection;
  const target = input.target;
  if (target.appId !== null && target.appId !== held.appId) throw new Refusal('no_pending');
  const app = await readApp(input.scope, held.appId);
  if (app.spaceId !== null) throw new Refusal('shared_app_not_supported');
  if (app.revision !== held.expectedRevision) throw new Refusal('app_changed');
  if (app.lifecycle !== 'active') throw new Refusal('app_not_active');
  const table = app.definition.tables.find((candidate) => candidate.id === held.collection);
  if (table === undefined) throw new Refusal('collection_not_found');
  const row = (app.state[table.id] ?? []).find((candidate) => candidate.id === held.recordId);
  if (row === undefined) throw new Refusal('record_not_found');
  const values = held.operation === 'update' ? held.values ?? row.values : null;
  return write({
    scope: input.scope, report: input.report, app, table, actionId: held.actionId, operation: held.operation,
    row, values, expectedRevision: held.expectedRevision, mutationId: held.mutationId, startedAt: input.startedAt,
  });
}

async function act(input: RequestInput): Promise<BobAppActResult> {
  try {
    return input.input.confirm === true ? await confirm(input) : await request(input);
  } catch (error) {
    return failed(input.report, error, input.startedAt);
  }
}

function scopeOf(scope: BobAppActScope, target: ActTarget, input: ActOnBobAppInput | ActOnBoundAppInput, bag: symbol): RequestInput {
  const report: Report = {};
  if (input.confirm === true) report.operation = 'confirm';
  return { scope, target, input, report, bag, startedAt: Date.now() };
}

/** The account tool: any personal app of this account, named by id or title. */
export function actOnBobApp(scope: BobAppActScope, input: ActOnBobAppInput, bag: symbol): Promise<BobAppActResult> {
  return act(scopeOf(scope, { appId: null, appSpaceId: null, ...(input.app === undefined ? {} : { app: input.app }) }, input, bag));
}

/** The app's own conversation: only the authorized app, never another. */
export function actOnBoundBobApp(scope: BobAppActScope, app: { appId: string; appSpaceId: string | null }, input: ActOnBoundAppInput, bag: symbol): Promise<BobAppActResult> {
  return act(scopeOf(scope, { appId: app.appId, appSpaceId: app.appSpaceId }, input, bag));
}
