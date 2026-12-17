/**
 * The Bob OS migrations on real Postgres: messages an older server wrote are seeded, then the schema file
 * (20261128120000_bob_os.sql) adds the photo flag and flags nothing, and the backfill file
 * (20261129120000_bob_os_photo_backfill.sql), in its own transaction, flags exactly those whose selected version holds
 * an image part, by the stored parts and never by size: an upload, a selfie, parts a driver once bound as a jsonb
 * string. Never a text however long, a PDF, or a message whose image is only in an older version (a regenerated
 * selfie). A re-run of both changes nothing, the owner may update the flag (a new selected version does), and the
 * slideshow's partial index holds flagged messages only.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedDb, type TestDb, type TestTx } from '../support/pg-template.ts';

const dir = new URL('../../../../supabase/migrations/', import.meta.url);
const BOB_OS = '20261128120000_bob_os.sql';
const BACKFILL = '20261129120000_bob_os_photo_backfill.sql';
const [A, B] = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1'];
const CHAT = 'conv_bob_os_photos';
const image = (mediaType: string): string => `{"type":"file","mediaType":"${mediaType}","url":"data:${mediaType};base64,AAAA"}`;
const VERSIONS: Array<[id: string, parts: string, index: number, selected: boolean]> = [
  ['msg_upload', `'[${image('image/png')}]'::jsonb`, 0, true],
  ['msg_text', `'[{"type":"text","text":"${'a long message '.repeat(2_000)}"}]'::jsonb`, 0, true],
  ['msg_pdf_file', `'[${image('application/pdf')}]'::jsonb`, 0, true],
  ['msg_bound', `to_jsonb('[${image('image/webp')}]'::text)`, 0, true],
  ['msg_selfie', `'[{"type":"text","text":"Say cheese!"},${image('IMAGE/JPEG')}]'::jsonb`, 0, true],
  ['msg_regenerated', `'[${image('image/jpeg')}]'::jsonb`, 0, false],
  ['msg_regenerated', `'[{"type":"text","text":"No picture this time."}]'::jsonb`, 1, true],
];
const ROLES: Record<string, string> = { msg_selfie: 'assistant', msg_regenerated: 'assistant' };
const IDS = [...new Set(VERSIONS.map(([id]) => id))];

const SEED = `
insert into auth.users (id) values ('${A}'), ('${B}');
insert into bob.conversations (id, user_id, title) values ('${CHAT}', '${A}', 'Photos');
insert into bob.messages (id, conversation_id, user_id, role, origin, position) values
  ${IDS.map((id, n) => `('${id}', '${CHAT}', '${A}', '${ROLES[id] ?? 'user'}', '${ROLES[id] ? 'device' : 'web_text'}', ${n})`).join(',\n  ')};
${VERSIONS.map(([id, parts, index, selected]) => `insert into bob.message_versions (message_id, user_id, space_id, parts, version_index, is_selected)
  select m.id, m.user_id, m.space_id, ${parts}, ${index}, ${selected} from bob.messages m where m.id = '${id}';`).join('\n')}`;

describe('Bob OS migrations: the photo flag and its backfill', () => {
  let db: TestDb;
  let afterSchema: Record<string, boolean>;
  const flags = async (): Promise<Record<string, boolean>> => Object.fromEntries(
    (await db.query<{ id: string; photo: boolean }>(`select id, photo from bob.messages where conversation_id = '${CHAT}'`)).rows
      .map((row) => [row.id, row.photo]),
  );
  const as = <T,>(uid: string, fn: (tx: TestTx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`, [uid]);
      await tx.query(`set local role authenticated`);
      return fn(tx);
    });
  /** One migration file in one transaction, as each is applied. */
  const run = (file: string): Promise<void> => db.transaction(async (tx) => void (await tx.exec(readFileSync(new URL(file, dir), 'utf8'))));

  beforeAll(async () => {
    db = await createMigratedDb({ before: BOB_OS });
    await db.exec(SEED);
    await run(BOB_OS);
    afterSchema = await flags();
    await run(BACKFILL);
  }, 120_000);

  afterAll(async () => {
    await db?.close();
  });

  it('adds the flag in the schema file and flags nothing there', () => {
    expect(afterSchema).toEqual(Object.fromEntries(IDS.map((id) => [id, false])));
  });

  it('flags in the backfill file a message whose selected version holds an image, and no other', async () => {
    expect(await flags()).toEqual({
      msg_upload: true, msg_text: false, msg_pdf_file: false, msg_bound: true, msg_selfie: true, msg_regenerated: false,
    });
  });

  it('is re-runnable: a second run of both files changes nothing', async () => {
    const before = await flags();
    await run(BOB_OS);
    await run(BACKFILL);
    expect(await flags()).toEqual(before);
  });

  it('lets the owner update the flag of their own message only, as a new selected version does', async () => {
    const own = await as(A, (tx) => tx.query(`update bob.messages set photo = false where id = 'msg_upload' returning id`));
    expect(own.rows).toHaveLength(1);
    const foreign = await as(B, (tx) => tx.query(`update bob.messages set photo = true where id = 'msg_text' returning id`));
    expect(foreign.rows).toHaveLength(0);
    expect(await flags()).toMatchObject({ msg_upload: false, msg_text: false });
    await db.exec(`update bob.messages set photo = true where id = 'msg_upload'`);
  });

  it('indexes the owner\'s newest flagged messages only', async () => {
    const [index] = (await db.query<{ indexdef: string }>(`select indexdef from pg_indexes where indexname = 'messages_photo_created_idx'`)).rows;
    expect(index?.indexdef).toMatch(/\(user_id, created_at DESC\) WHERE photo$/);
  });
});
