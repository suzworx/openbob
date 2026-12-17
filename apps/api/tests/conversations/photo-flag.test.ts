/**
 * The photo flag on a private chat message (bob.messages.photo): set from the parts of the message's current version,
 * by an exact check, never by size. A message holds a photo when one of its parts is a file whose media type is an
 * image (Bob's selfie, an owner's upload); a long text, a PDF or a tool reply never does. It is set when the message is
 * written and again whenever a new version is selected (a regenerated or cut reply), so a regenerated selfie without
 * an image leaves the Bob box's slideshow, which lists and serves flagged messages only (devices/ambient.ts). The
 * backfill of older rows, on Postgres, is tests/platform/bob-os-migration.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { holdsPhoto } from '../../src/conversations/schemas.ts';
import { addReplyVersion } from '../../src/conversations/store.ts';
import type { Db } from '../../src/platform/db/db.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const file = (mediaType: string): Record<string, string> => ({ type: 'file', mediaType, url: `data:${mediaType};base64,AAAA` });

describe('holdsPhoto', () => {
  it('is true for a message with an image part, whatever else it holds', () => {
    expect(holdsPhoto([{ type: 'text', text: "Here's our selfie!" }, file('image/jpeg')])).toBe(true);
    expect(holdsPhoto([file('image/png')])).toBe(true);
    expect(holdsPhoto([file('IMAGE/WEBP')])).toBe(true);
  });

  it('is false for text however long, a PDF, a pasted document or a tool part', () => {
    expect(holdsPhoto([{ type: 'text', text: 'x'.repeat(20_000) }])).toBe(false);
    expect(holdsPhoto([file('application/pdf')])).toBe(false);
    expect(holdsPhoto([file('text/plain')])).toBe(false);
    expect(holdsPhoto([{ type: 'tool-web_search', state: 'output-available', output: { text: 'y'.repeat(20_000) } }])).toBe(false);
    expect(holdsPhoto([])).toBe(false);
  });
});

/** A Db that records every statement with its params and answers the regenerate path: the conversation lock, then its
 *  latest message, Bob's selfie (an assistant message), then the next version index. */
function regenerateDb(): { db: Db; writes: () => Array<{ sql: string; params: readonly unknown[] }> } {
  const calls: Array<{ sql: string; params: readonly unknown[] }> = [];
  const db: Db = {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      calls.push({ sql, params });
      if (sql.includes('FROM bob.conversations') && sql.includes('FOR UPDATE')) return [{ id: 'conv_selfie' }] as T[];
      if (sql.includes('ORDER BY position DESC LIMIT 1')) return [{ id: 'msg_selfie', role: 'assistant' }] as T[];
      if (sql.includes('MAX(version_index) + 1')) return [{ next: 1 }] as T[];
      return [];
    },
    tx: (fn) => fn(db),
  };
  return { db, writes: () => calls.filter((call) => /^\s*UPDATE bob\.messages\b/.test(call.sql)) };
}

describe('a regenerated reply', () => {
  it.each([
    { holds: 'only text', parts: [{ type: 'text', text: 'A new answer, no picture this time.' }], photo: false },
    { holds: 'an image', parts: [{ type: 'text', text: 'Say cheese!' }, file('image/jpeg')], photo: true },
  ])('sets the photo flag from its new version, which holds $holds', async ({ parts, photo }) => {
    const { db, writes } = regenerateDb();
    await addReplyVersion(db, USER, 'conv_selfie', parts);
    const flag = writes().find((call) => /\bSET photo = \$2\b/.test(call.sql));
    expect(flag?.params).toEqual(['msg_selfie', photo]);
  });
});
