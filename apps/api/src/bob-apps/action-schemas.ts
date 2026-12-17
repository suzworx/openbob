/**
 * The voice action contract for a saved Bob app (D-25.1-b, owner decision O27 a): one declared record change
 * at a time, named by a table/view and an optional record, with `confirm: true` alone answering the question
 * the server asked in the same conversation.
 *
 * Two variants: the account tool may name any personal app, so it takes `app`; the bound app's own conversation
 * is fixed to the app it was opened on, so its schema is strict without `app` (an `app` key is a schema error).
 * The definition, not the model, says what may be written: the service resolves the table, the declared action,
 * the record and every field against the app's own declaration.
 */
import { z } from 'zod';

const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores.');

/** One personal app: its id, or its title matched case-insensitively. */
const appRef = z.union([
  z.strictObject({ id: z.uuid() }),
  z.strictObject({ name: z.string().trim().min(1).max(120) }),
]);

/** One record: its key, its label (the table's first text field), or the last record in append order. */
const recordRef = z.union([
  z.strictObject({ id: key }),
  z.strictObject({ label: z.string().trim().min(1).max(120) }),
  z.strictObject({ latest: z.literal(true) }),
]);

const fieldValue = z.union([z.string().max(200), z.number().min(-1e9).max(1e9), z.boolean()]);
const valuesBase = z.record(z.string(), fieldValue);
/** The model may supply at most a table's 32 fields; the app's own wider limits still bound stored records. */
const values = valuesBase
  .refine((value) => Object.keys(value).length <= 32, { message: 'Use at most 32 fields.' })
  .refine((value) => Object.keys(value).every((name) => key.safeParse(name).success), { message: 'Field ids use lowercase letters, digits and underscores.' });

const bobAppOperations = ['add', 'update', 'delete'] as const;
export type BobAppOperation = (typeof bobAppOperations)[number];
const operation = z.enum(bobAppOperations);

/** Every field optional at the object level: `confirm` alone is legal, and the refinement requires the rest. */
const fields = {
  collection: z.string().trim().min(1).max(120).optional(),
  operation: operation.optional(),
  record: recordRef.optional(),
  values: valuesBase.optional(),
  confirm: z.literal(true).optional(),
};

/** Advertised shape: permissive (the parse below is the guard) and free of refinements a JSON Schema cannot carry. */
export const actOnBobAppAdvertised = z.strictObject({ app: appRef.optional(), ...fields });
export const actOnBoundAppAdvertised = z.strictObject(fields);

interface ActInput {
  app?: z.infer<typeof appRef>;
  collection?: string;
  operation?: BobAppOperation;
  record?: z.infer<typeof recordRef>;
  values?: z.infer<typeof values>;
  confirm?: true;
}

/** Exactly one of `confirm` or a normal request. A confirm carries nothing else, so a yes cannot name another app,
 *  record or value; the server applies the ask it is holding for this conversation. */
function carriedWithConfirm(input: ActInput): boolean {
  return [input.app, input.collection, input.operation, input.record, input.values].some((value) => value !== undefined);
}

function issue(ctx: z.RefinementCtx, path: string, message: string): void {
  ctx.addIssue({ code: 'custom', path: [path], message });
}

/** True for a confirm (which carries nothing else), so the normal request's requirements are skipped. */
function refineConfirm(input: ActInput, ctx: z.RefinementCtx): boolean {
  if (input.confirm !== true) return false;
  if (carriedWithConfirm(input)) issue(ctx, 'confirm', 'confirm answers the question; it carries nothing else.');
  return true;
}

function refineRequired(input: ActInput, ctx: z.RefinementCtx, needsApp: boolean): void {
  if (needsApp && input.app === undefined) issue(ctx, 'app', 'Name the app.');
  if (input.operation === undefined) issue(ctx, 'operation', 'Choose add, update or delete.');
  if (input.collection === undefined) issue(ctx, 'collection', 'Name the table or view.');
}

function refineAdd(input: ActInput, ctx: z.RefinementCtx): void {
  if (input.operation !== 'add') return;
  if (input.values === undefined) issue(ctx, 'values', 'Give every field for the new record.');
  if (input.record !== undefined) issue(ctx, 'record', 'A new record has no record reference.');
}

function refineUpdate(input: ActInput, ctx: z.RefinementCtx): void {
  if (input.operation !== 'update') return;
  if (input.record === undefined) issue(ctx, 'record', 'Name the record to change.');
  if (input.values === undefined || Object.keys(input.values).length === 0) issue(ctx, 'values', 'Give the fields to change.');
}

function refineDelete(input: ActInput, ctx: z.RefinementCtx): void {
  if (input.operation !== 'delete') return;
  if (input.record === undefined) issue(ctx, 'record', 'Name the record to delete.');
  if (input.values !== undefined) issue(ctx, 'values', 'A delete carries no values.');
}

function refineAct(needsApp: boolean) {
  return (input: ActInput, ctx: z.RefinementCtx): void => {
    if (refineConfirm(input, ctx)) return;
    refineRequired(input, ctx, needsApp);
    refineAdd(input, ctx);
    refineUpdate(input, ctx);
    refineDelete(input, ctx);
  };
}

export const actOnBobAppInputSchema = z.strictObject({ app: appRef.optional(), ...fields, values: values.optional() }).superRefine(refineAct(true));
export const actOnBoundAppInputSchema = z.strictObject({ ...fields, values: values.optional() }).superRefine(refineAct(false));
export type ActOnBobAppInput = z.infer<typeof actOnBobAppInputSchema>;
export type ActOnBoundAppInput = z.infer<typeof actOnBoundAppInputSchema>;
