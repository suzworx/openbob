/**
 * Google Calendar in the Bob box's ambient agenda when a calendar cannot be read. One that waits on its owner (reconnect
 * Google, grant access) drops only its own items, so Bob's stored events still show, with any calendar that did answer;
 * that lasts until the owner acts, so leaving the whole agenda out would freeze the box's copy. One that may answer next
 * time (Google down, no answer in 2 s) leaves the agenda out for this build, so the box keeps its copy rather than show
 * a day with events missing. The calendar store is mocked (its SQL runs on Postgres in tests/calendar); the feed's other
 * reads find nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/calendar/store.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/calendar/store.ts')>()),
  listAgenda: vi.fn(),
}));

import { listAgenda } from '../../src/calendar/store.ts';
import { loadAmbient } from '../../src/devices/ambient.ts';
import type { Db } from '../../src/platform/db/db.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const DEVICE = '00000000-0000-4000-8000-0000000000b0';
const NOW = Date.UTC(2026, 10, 28, 9, 0);

/** The owner's private space; every other read finds nothing. */
const db: Db = {
  async query<T>(sql: string): Promise<T[]> {
    if (sql.includes('FROM bob.spaces s') && sql.includes("s.kind = 'private'")) {
      return [{ id: '00000000-0000-4000-8000-0000000000c0', kind: 'private', name: 'Private', ownerUserId: USER, membershipRevision: 1, createdAt: 0, updatedAt: 0, role: 'owner', archivedAt: null }] as T[];
    }
    return [];
  },
  tx: (fn) => fn(db),
};

type SourceState = 'fresh' | 'partial' | 'unavailable' | 'reconnect_required' | 'permission_required';
const source = (calendar: string, state: SourceState): Record<string, unknown> => ({ account_id: 'acct', calendar_id: calendar, last_success_at: 1, state });
/** Google's projection: how each calendar read went, and the items of the ones that answered. */
const google = (sources: Array<Record<string, unknown>>, items: Array<Record<string, unknown>> = []): never =>
  (async () => ({ remote_items: items, sources })) as never;
const titles = async (projectGoogleAgenda: never): Promise<string[] | undefined> =>
  (await loadAmbient(db, USER, DEVICE, { now: NOW, projectGoogleAgenda })).agenda?.map((item) => item.title);

beforeEach(() => {
  vi.mocked(listAgenda).mockResolvedValue([{ title: 'Dentist', allDay: false, startAt: NOW + 6 * 3_600_000, startDate: null, cancelled: false }] as never);
});

describe('the ambient agenda when a Google calendar cannot be read', () => {
  it.each(['reconnect_required', 'permission_required'] as const)("keeps Bob's own events when the calendar is %s", async (state) => {
    expect(await titles(google([source('work', state)]))).toEqual(['Dentist']);
  });

  it('keeps a calendar that answered beside one that waits on its owner', async () => {
    const standup = { title: 'Standup', start: { dateTime: '2026-11-28T11:30:00Z' } };
    expect(await titles(google([source('home', 'fresh'), source('work', 'reconnect_required')], [standup]))).toEqual(['Standup', 'Dentist']);
  });

  it('leaves the agenda out when Google may answer next time, so the box keeps its copy', async () => {
    const read = await loadAmbient(db, USER, DEVICE, { now: NOW, projectGoogleAgenda: google([source('work', 'unavailable')]) });
    expect(read).not.toHaveProperty('agenda');
    expect(read.failed).toBe(1);
  });
});
