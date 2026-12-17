// The Bob box's ambient feed fixture, apps/android/app/src/test/resources/net/ambient_feed.json, read by its JVM test
// (TasksFeedTest). The server is the authority: it builds GET /v2/device/ambient, so the box's fixture must parse with
// the server's AmbientFeedSchema, and a schema change on either side fails here instead of drifting.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AmbientFeedSchema } from '../../src/devices/schemas.ts';

const BOX_AMBIENT_FEED_FILE = fileURLToPath(new URL('../../../android/app/src/test/resources/net/ambient_feed.json', import.meta.url));

describe("the Bob box's ambient_feed fixture", () => {
  it("parses with the server's AmbientFeedSchema", () => {
    const parsed = AmbientFeedSchema.safeParse(JSON.parse(readFileSync(BOX_AMBIENT_FEED_FILE, 'utf8')));
    expect(parsed.success ? 'ok' : parsed.error.issues).toBe('ok');
    expect(parsed.data?.tasks?.map((task) => task.id)).toEqual(['task_overdue_1', 'task_today_2', 'task_undated_3']);
  });
});
