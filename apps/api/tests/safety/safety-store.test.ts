import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StoreNotFoundError, withUser, type Db } from '../../src/platform/db/db.ts';
import { getSpaceSafetyRails, SafetyForbiddenError, SafetyValidationError, setSpaceSafetyRails } from '../../src/safety/store.ts';
import { addMember, createSpace, ensurePrivateSpace } from '../../src/spaces/store.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

let pg: TestDb;
let db: Db;

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
});

afterAll(async () => {
  await closeTestDb(pg).catch(() => undefined);
});

async function setup() {
  const owner = await addAccount(pg);
  const admin = await addAccount(pg);
  const member = await addAccount(pg);
  const outsider = await addAccount(pg);
  const group = await createSpace(db, owner.userId, { kind: 'group', name: 'Safety' });
  await addMember(db, owner.userId, group.id, admin.userId, 'admin');
  await addMember(db, owner.userId, group.id, member.userId, 'member');
  return { owner, admin, member, outsider, group };
}

describe('space safety rails store', () => {
  it('defaults to off for members and owner/admin, and hides the space from outsiders', async () => {
    const { owner, member, outsider, group } = await setup();
    expect(await getSpaceSafetyRails(db, owner.userId, group.id)).toEqual({
      space_id: group.id, mode: 'off', custom_terms: [], can_edit: true,
    });
    expect(await getSpaceSafetyRails(db, member.userId, group.id)).toEqual({
      space_id: group.id, mode: 'off', custom_terms: [], can_edit: false,
    });
    await expect(getSpaceSafetyRails(db, outsider.userId, group.id)).rejects.toBeInstanceOf(StoreNotFoundError);
  });

  it('lets the owner and an admin save a mode, trimming and deduplicating custom terms', async () => {
    const { owner, admin, member, group } = await setup();
    expect(await setSpaceSafetyRails(db, owner.userId, group.id, { mode: 'family' })).toEqual({
      space_id: group.id, mode: 'family', custom_terms: [], can_edit: true,
    });
    expect(await setSpaceSafetyRails(db, admin.userId, group.id, {
      mode: 'custom', custom_terms: [' spoiler ', 'spoiler', 'homework', 'homework'],
    })).toEqual({
      space_id: group.id, mode: 'custom', custom_terms: ['spoiler', 'homework'], can_edit: true,
    });
    expect(await getSpaceSafetyRails(db, member.userId, group.id)).toEqual({
      space_id: group.id, mode: 'custom', custom_terms: ['spoiler', 'homework'], can_edit: false,
    });
    // Family and off keep no custom terms.
    expect(await setSpaceSafetyRails(db, owner.userId, group.id, { mode: 'family', custom_terms: ['spoiler'] })).toEqual({
      space_id: group.id, mode: 'family', custom_terms: [], can_edit: true,
    });
    expect(await setSpaceSafetyRails(db, owner.userId, group.id, { mode: 'off', custom_terms: ['spoiler'] })).toEqual({
      space_id: group.id, mode: 'off', custom_terms: [], can_edit: true,
    });
  });

  it('refuses a plain member with SafetyForbiddenError and an outsider with StoreNotFoundError', async () => {
    const { owner, member, outsider, group } = await setup();
    await expect(setSpaceSafetyRails(db, member.userId, group.id, { mode: 'family' })).rejects.toBeInstanceOf(SafetyForbiddenError);
    await expect(setSpaceSafetyRails(db, outsider.userId, group.id, { mode: 'family' })).rejects.toBeInstanceOf(StoreNotFoundError);
    expect((await getSpaceSafetyRails(db, owner.userId, group.id)).mode).toBe('off');
  });

  it('validates the body strictly: mode, term length/count, one plain line, no extra keys', async () => {
    const { owner, group } = await setup();
    for (const body of [
      {},
      { mode: 'strict' },
      { mode: 'family', extra: true },
      { mode: 'custom', custom_terms: ['   '] },
      { mode: 'custom', custom_terms: ['x'.repeat(41)] },
      { mode: 'custom', custom_terms: ['line\nbreak'] },
      { mode: 'custom', custom_terms: Array.from({ length: 21 }, (_, index) => `term${index}`) },
      { mode: 'custom', custom_terms: [123] },
    ]) {
      await expect(setSpaceSafetyRails(db, owner.userId, group.id, body)).rejects.toBeInstanceOf(SafetyValidationError);
    }
    expect((await getSpaceSafetyRails(db, owner.userId, group.id)).mode).toBe('off');
  });

  it('enforces the read and write policies directly in RLS', async () => {
    const { owner, member, outsider, group } = await setup();
    await setSpaceSafetyRails(db, owner.userId, group.id, { mode: 'custom', custom_terms: ['spoiler'] });
    const memberRows = await withUser(db, member.userId, (tx) => tx.query<{ mode: string }>(
      'select mode from bob.space_safety_rails where space_id = $1', [group.id],
    ));
    expect(memberRows.map((row) => row.mode)).toEqual(['custom']);
    const outsiderRows = await withUser(db, outsider.userId, (tx) => tx.query<{ mode: string }>(
      'select mode from bob.space_safety_rails where space_id = $1', [group.id],
    ));
    expect(outsiderRows).toEqual([]);
    await expect(withUser(db, member.userId, (tx) => tx.query(
      `insert into bob.space_safety_rails (space_id, mode) values ($1, 'family')`, [group.id],
    ))).rejects.toThrow();
    await expect(withUser(db, member.userId, (tx) => tx.query(
      `update bob.space_safety_rails set mode = 'off' where space_id = $1`, [group.id],
    ))).resolves.toBeDefined();
    expect((await getSpaceSafetyRails(db, owner.userId, group.id)).mode).toBe('custom');
  });

  it('works on a private space too (per-space setting, off by default)', async () => {
    const user = await addAccount(pg);
    const space = await ensurePrivateSpace(db, user.userId);
    expect((await getSpaceSafetyRails(db, user.userId, space.id)).mode).toBe('off');
    expect((await setSpaceSafetyRails(db, user.userId, space.id, { mode: 'family' })).can_edit).toBe(true);
    expect((await getSpaceSafetyRails(db, user.userId, space.id)).mode).toBe('family');
  });
});
