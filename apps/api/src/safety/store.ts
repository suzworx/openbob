import { StoreNotFoundError, withUser, type Db } from '../platform/db/db.ts';
import { SetSpaceSafetyRailsSchema, type SpaceSafetyRailsView } from './schemas.ts';
import type { SafetyMode } from './rails.ts';

export class SafetyForbiddenError extends Error {
  readonly code = 'forbidden';
  constructor() {
    super('forbidden');
    this.name = 'SafetyForbiddenError';
  }
}

export class SafetyValidationError extends Error {
  readonly code = 'invalid_request';
  constructor() {
    super('invalid_request');
    this.name = 'SafetyValidationError';
  }
}

type RailRow = { mode: SafetyMode; custom_terms: string[] };

/** The caller's access to an active space, from the same RLS-scoped read every space route uses. */
async function activeSpace(tx: Db, spaceId: string): Promise<{ can_edit: boolean }> {
  const rows = await tx.query<{ can_edit: boolean }>(
    `select bob_private.is_space_owner_or_admin(s.id) as can_edit
     from bob.spaces s
     where s.id = $1 and s.archived_at is null and bob_private.is_space_member(s.id)`,
    [spaceId],
  );
  const space = rows[0];
  if (!space) throw new StoreNotFoundError('space_not_found');
  return space;
}

/** The space's rails setting, defaulting to off. Members can read; RLS hides other spaces. */
export async function getSpaceSafetyRails(db: Db, userId: string, spaceId: string): Promise<SpaceSafetyRailsView> {
  return withUser(db, userId, async (tx) => {
    const space = await activeSpace(tx, spaceId);
    const rows = await tx.query<RailRow>('select mode, custom_terms from bob.space_safety_rails where space_id = $1', [spaceId]);
    const row = rows[0];
    return {
      space_id: spaceId,
      mode: row?.mode ?? 'off',
      custom_terms: row?.custom_terms ?? [],
      can_edit: space.can_edit === true,
    };
  });
}

/** Owners and admins edit; the database policy enforces the same rule. */
export async function setSpaceSafetyRails(db: Db, userId: string, spaceId: string, raw: unknown): Promise<SpaceSafetyRailsView> {
  const parsed = SetSpaceSafetyRailsSchema.safeParse(raw);
  if (!parsed.success) throw new SafetyValidationError();
  const input = parsed.data;
  return withUser(db, userId, async (tx) => {
    const space = await activeSpace(tx, spaceId);
    if (space.can_edit !== true) throw new SafetyForbiddenError();
    const terms = input.mode === 'custom'
      ? [...new Set(input.custom_terms.map((term) => term.trim()).filter((term) => term.length > 0))].slice(0, 20)
      : [];
    await tx.query(
      `insert into bob.space_safety_rails (space_id, mode, custom_terms, updated_at)
       values ($1, $2, $3, now())
       on conflict (space_id) do update set mode = excluded.mode, custom_terms = excluded.custom_terms, updated_at = now()`,
      [spaceId, input.mode, terms],
    );
    return { space_id: spaceId, mode: input.mode, custom_terms: terms, can_edit: true };
  });
}
