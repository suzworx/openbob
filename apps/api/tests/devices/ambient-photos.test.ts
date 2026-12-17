/**
 * Which photos a Bob box may show (ambient_photos): Bob's own selfies by default, the owner's chat uploads only once
 * they opt in from the web. The photo route checks the setting itself, so a chat photo is refused under the default
 * even when the box names its id. A fake Db at the seam answers the device's stored settings and one message; the
 * listing's SQL half is tests/devices/ambient-feed.test.ts (the local Postgres).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { loadAmbientPhoto } from '../../src/devices/ambient.ts';
import type { Db } from '../../src/platform/db/db.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const DEVICE = '00000000-0000-4000-8000-0000000000b0';
const MESSAGE = 'msg_0123456789abcdef0123456789abcdef';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7]);
const photoPart = { type: 'file', mediaType: 'image/jpeg', filename: 'photo.jpg', url: `data:image/jpeg;base64,${JPEG.toString('base64')}` };

let storedOs: Record<string, unknown> = {};
let message: { role: string; origin: string; parts: unknown[] } | null = null;
const db: Db = {
  async query<T>(sql: string): Promise<T[]> {
    if (sql.includes('FROM bob.devices')) {
      return [{
        volume: 6, muted: false, mode: 'wake', dnd: false, ring_seconds: 30, ring_sound: 'classic', wake_word: null, pending_push: false,
        device_reported: true, ring_reported: false, wake_word_reported: false, wake_word_pending: false, os_settings: storedOs, updatedAt: 1,
      }] as T[];
    }
    if (sql.includes('bob.message_versions') && sql.includes('m.id = $1')) return (message === null ? [] : [message]) as T[];
    return [];
  },
  tx: (fn) => fn(db),
};

describe('the ambient photo source', () => {
  beforeEach(() => {
    storedOs = {};
    message = null;
  });

  it("serves Bob's own selfie under the default", async () => {
    message = { role: 'assistant', origin: 'device', parts: [{ type: 'text', text: "Here's our selfie!" }, photoPart] };
    expect((await loadAmbientPhoto(db, USER, DEVICE, MESSAGE))?.bytes.equals(JPEG)).toBe(true);
  });

  it('refuses a chat upload while the setting is selfies (the default)', async () => {
    message = { role: 'user', origin: 'web_text', parts: [{ type: 'text', text: 'our garden' }, photoPart] };
    expect(await loadAmbientPhoto(db, USER, DEVICE, MESSAGE)).toBeNull();
    storedOs = { ambient_photos: 'selfies' };
    expect(await loadAmbientPhoto(db, USER, DEVICE, MESSAGE)).toBeNull();
  });

  it('serves a chat upload once the owner opts in from the web', async () => {
    message = { role: 'user', origin: 'web_text', parts: [{ type: 'text', text: 'our garden' }, photoPart] };
    storedOs = { ambient_photos: 'selfies_and_chat' };
    expect((await loadAmbientPhoto(db, USER, DEVICE, MESSAGE))?.mediaType).toBe('image/jpeg');
  });
});
