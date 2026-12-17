/**
 * Cleared pictures (row 42.5, docs/plans/portal-bob-os-plan.md): images that passed the vision check, cached in
 * bob.pictures so the server re-serves them to the owner's Bob box by id.
 * Trigger: the show-picture tool stores one; the box's picture route reads it back (later units).
 * Steps: insert and get run as the owner (withUser), so the table's forced RLS scopes them; another account's id reads
 *   as nothing. Every insert first purges rows older than PICTURE_TTL_HOURS across accounts through the
 *   bob_private.purge_expired_pictures definer (asServer, at most 500 rows a call), and get ignores older rows,
 *   so an unpurged row is never served. A purge failure never fails the insert: it is journaled and skipped.
 *   findCleared (I-42.1-lat-b) reads the owner's newest live row for a vet key, so a repeat ask skips search and vet.
 * Outcome: the new id, the picture or null, the cleared row or null, the purged count.
 * Journal: v2.picture_purge { outcome: 'failed' } when a purge throws; never ids, captions or sources.
 */
import { asServer, withUser, type Db } from '../../platform/db/db.ts';
import { moduleJournal } from '../../platform/logger.ts';

const journal = moduleJournal('devices');

/** How long a picture is kept: the one place the TTL lives (the purge definer takes it as a parameter). */
const PICTURE_TTL_HOURS = 24;

type PictureContentType = 'image/jpeg' | 'image/png' | 'image/webp';

export interface NewPicture {
  image: Uint8Array;
  contentType: PictureContentType;
  /** At most 60 characters (the table's check). */
  caption: string;
  /** Short attribution, at most 40 characters. */
  source: string;
  /** sha256 hex of purpose + normalized query (service.ts vetKey); only on a searched picture that vetted 'show'. */
  vetKey?: string;
}

/** A reused picture must still have this long to live, so the box can fetch it before the purge. */
const REUSE_MARGIN_MINUTES = 5;

export interface Picture extends NewPicture { id: string; createdAt: Date }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deletes up to 500 of every account's pictures older than PICTURE_TTL_HOURS; returns how many went. */
export async function purgeExpiredPictures(db: Db): Promise<number> {
  const rows = await asServer(db, (s) =>
    s.query<{ n: number }>('select bob_private.purge_expired_pictures($1) as n', [PICTURE_TTL_HOURS]));
  return Number(rows[0]?.n ?? 0);
}

/** Stores a cleared picture for the owner after purging expired ones; returns its id. */
export async function insertPicture(db: Db, userId: string, picture: NewPicture): Promise<string> {
  try {
    await purgeExpiredPictures(db);
  } catch {
    journal('v2.picture_purge', { outcome: 'failed' });
  }
  const rows = await withUser(db, userId, (tx) => tx.query<{ id: string }>(
    `insert into bob.pictures (user_id, image, content_type, caption, source, vet_key)
     values ($1, $2, $3, $4, $5, $6) returning id::text as id`,
    [userId, Buffer.from(picture.image), picture.contentType, picture.caption, picture.source, picture.vetKey ?? null],
  ));
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('insertPicture: no row');
  return id;
}

/** The owner's newest live picture already cleared for `vetKey` (with REUSE_MARGIN_MINUTES of life left), or null. */
export async function findCleared(db: Db, userId: string, vetKey: string): Promise<{ id: string; caption: string; source: string } | null> {
  const rows = await withUser(db, userId, (tx) => tx.query<{ id: string; caption: string; source: string }>(
    `select id::text as id, caption, source
       from bob.pictures
      where user_id = $1 and vet_key = $2
        and created_at > now() - make_interval(hours => $3) + make_interval(mins => $4)
      order by created_at desc
      limit 1`,
    [userId, vetKey, PICTURE_TTL_HOURS, REUSE_MARGIN_MINUTES],
  ));
  return rows[0] ?? null;
}

/** The owner's live picture by id; null for a malformed, unknown, expired or another account's id. */
export async function getPicture(db: Db, userId: string, pictureId: string): Promise<Picture | null> {
  if (!UUID_RE.test(pictureId)) return null;
  const rows = await withUser(db, userId, (tx) => tx.query<{
    id: string; image: Uint8Array; content_type: PictureContentType; caption: string; source: string; created_at: Date;
  }>(
    `select id::text as id, image, content_type, caption, source, created_at
       from bob.pictures
      where id = $1 and created_at >= now() - make_interval(hours => $2)`,
    [pictureId, PICTURE_TTL_HOURS],
  ));
  const row = rows[0];
  if (row === undefined) return null;
  return {
    id: row.id, image: new Uint8Array(row.image), contentType: row.content_type,
    caption: row.caption, source: row.source, createdAt: new Date(row.created_at),
  };
}
