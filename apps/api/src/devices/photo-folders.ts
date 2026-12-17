/**
 * Photo folders (row 40.4, docs/plans/portal-unit-queue.md D-40.4-b): a user's named folders of their chat photos
 * (bob.photo_folders), at most one of which feeds the Bob box slideshow.
 * Trigger: the web routes, the photo_folder tool and the Bob box's guest photo rule (D-40.4-b4) call these for the owner.
 * Steps: every read and write runs as the owner (withUser): the table's RLS is forced and bob_server does not bypass
 *   it, so the server role alone sees no rows. Names are trimmed with inner spaces collapsed (folderName), 1-40
 *   characters, unique per owner ignoring case, so "Beach  trip" and "Beach trip" are one folder.
 *   Creating a folder and choosing the slideshow folder take a per-owner transaction lock first, so overlapping calls
 *   queue instead of beating the 20-folder cap or tripping the one-slideshow index.
 *   A folder holds message ids, newest first, de-duplicated, at most 500; ids that are no longer a shown photo of the
 *   owner (message gone, photo removed, chat archived) are dropped whenever a photo is added. Every update sets updated_at (the table has no trigger).
 * Outcome: plain results ('exists', 'limit', 'not_found' ...) instead of throws for the cases a person can cause.
 * Journal: none; folder names and ids are the owner's content and never logged.
 */
import { z } from 'zod';
import { withUser, type Db } from '../platform/db/db.ts';
import { recentPhotos, SHOWN_PHOTO } from './ambient.ts';

/** The most folders one account may keep. */
const PHOTO_FOLDERS_MAX = 20;
/** The most photos one folder holds (the table's check is the backstop). */
const PHOTO_FOLDER_PHOTOS_MAX = 500;

/** A folder name as stored and looked up: trimmed, inner whitespace collapsed to one space. */
export const folderName = (raw: string): string => raw.trim().replace(/\s+/g, ' ');

const PhotoFolderNameSchema = z.string().transform(folderName).pipe(z.string().min(1).max(40));
const FolderIdSchema = z.string().uuid();

export interface PhotoFolderSummary { id: string; name: string; photos: number; slideshow: boolean }
export interface SlideshowFolder { id: string; name: string; messageIds: string[] }
export type CreateFolderResult =
  | { status: 'created' | 'exists'; folder: { id: string; name: string } }
  | { status: 'invalid' | 'limit' };
export type AddPhotoResult = { status: 'added'; photos: number } | { status: 'not_found' | 'no_photo' };

/** The owner's folders, oldest first, with how many photos each holds. */
export async function listPhotoFolders(db: Db, userId: string): Promise<PhotoFolderSummary[]> {
  const rows = await withUser(db, userId, (tx) => tx.query<PhotoFolderSummary>(
    `SELECT id::text AS id, name, cardinality(message_ids)::int AS photos, slideshow
       FROM bob.photo_folders WHERE user_id = $1 ORDER BY created_at, lower(name)`,
    [userId],
  ));
  return rows.map((row) => ({ id: row.id, name: row.name, photos: Number(row.photos), slideshow: row.slideshow }));
}

/** Makes a folder; a name the owner already has (ignoring case and spaces) returns that folder as 'exists'. */
export async function createPhotoFolder(db: Db, userId: string, rawName: string): Promise<CreateFolderResult> {
  const parsed = PhotoFolderNameSchema.safeParse(rawName);
  if (!parsed.success) return { status: 'invalid' };
  const name = parsed.data;
  return withUser(db, userId, async (tx) => {
    await lockOwnerFolders(tx, userId);
    const existing = await findByName(tx, userId, name);
    if (existing) return { status: 'exists', folder: existing };
    const [count] = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM bob.photo_folders WHERE user_id = $1`, [userId]);
    if (Number(count?.n ?? 0) >= PHOTO_FOLDERS_MAX) return { status: 'limit' };
    // DO UPDATE (a no-op on the name) always returns a row: the new folder, or the one that won a race for the name,
    // even when that row was deleted between the conflict and the read (Postgres retries the insert then).
    const [made] = await tx.query<{ id: string; name: string; inserted: boolean }>(
      `INSERT INTO bob.photo_folders AS f (user_id, name) VALUES ($1, $2)
       ON CONFLICT (user_id, lower(name)) DO UPDATE SET name = f.name
       RETURNING f.id::text AS id, f.name, (f.xmax = 0) AS inserted`,
      [userId, name],
    );
    if (!made) return { status: 'invalid' };
    return { status: made.inserted ? 'created' : 'exists', folder: { id: made.id, name: made.name } };
  });
}

/** Deletes one of the owner's folders; false when it is not theirs or not there. */
export async function deletePhotoFolder(db: Db, userId: string, folderId: string): Promise<boolean> {
  if (!FolderIdSchema.safeParse(folderId).success) return false;
  const rows = await withUser(db, userId, (tx) => tx.query(
    `DELETE FROM bob.photo_folders WHERE id = $1 AND user_id = $2 RETURNING id`, [folderId, userId],
  ));
  return rows.length > 0;
}

/** Queues this transaction behind any other folder write of the same owner until it ends. */
async function lockOwnerFolders(tx: Db, userId: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('bob.photo_folders:' || $1, 0))`, [userId]);
}

/** Adds the owner's newest photo (a selfie or an upload of their shown chats) to the folder named, once; drops ids
 *  that are no longer a shown photo and keeps the newest 500. */
export async function addNewestPhoto(db: Db, userId: string, name: string): Promise<AddPhotoResult> {
  const parsed = PhotoFolderNameSchema.safeParse(name);
  if (!parsed.success) return { status: 'not_found' };
  return withUser(db, userId, async (tx) => {
    const folder = await findByName(tx, userId, parsed.data);
    if (!folder) return { status: 'not_found' };
    const [newest] = await recentPhotos(tx, userId, 'selfies_and_chat', 1);
    if (!newest) return { status: 'no_photo' };
    const [row] = await tx.query<{ photos: number }>(
      `UPDATE bob.photo_folders f
          SET message_ids = (
                SELECT coalesce(array_agg(k.id ORDER BY k.ord), '{}')
                  FROM (SELECT u.id, min(u.ord) AS ord
                          FROM unnest(array_prepend($3::text, f.message_ids)) WITH ORDINALITY AS u(id, ord)
                         WHERE EXISTS (SELECT 1 FROM bob.messages m WHERE m.id = u.id AND m.user_id = $2 AND ${SHOWN_PHOTO})
                         GROUP BY u.id ORDER BY min(u.ord) LIMIT $4) k),
              updated_at = now()
        WHERE f.id = $1 AND f.user_id = $2
        RETURNING cardinality(f.message_ids)::int AS photos`,
      [folder.id, userId, newest.id, PHOTO_FOLDER_PHOTOS_MAX],
    );
    return row ? { status: 'added', photos: Number(row.photos) } : { status: 'not_found' };
  });
}

/** Makes one folder the slideshow folder (clearing any other in the same transaction), or none with null; false when
 *  the folder is not the owner's. */
export async function setSlideshowFolder(db: Db, userId: string, folderId: string | null): Promise<boolean> {
  if (folderId !== null && !FolderIdSchema.safeParse(folderId).success) return false;
  return withUser(db, userId, async (tx) => {
    await lockOwnerFolders(tx, userId);
    if (folderId !== null) {
      const found = await tx.query(`SELECT 1 FROM bob.photo_folders WHERE id = $1 AND user_id = $2`, [folderId, userId]);
      if (found.length === 0) return false;
    }
    await tx.query(
      `UPDATE bob.photo_folders SET slideshow = false, updated_at = now()
        WHERE user_id = $1 AND slideshow AND id IS DISTINCT FROM $2::uuid`,
      [userId, folderId],
    );
    if (folderId !== null) {
      await tx.query(
        `UPDATE bob.photo_folders SET slideshow = true, updated_at = now() WHERE id = $1 AND user_id = $2 AND NOT slideshow`,
        [folderId, userId],
      );
    }
    return true;
  });
}

/** The owner's slideshow folder with its message ids (newest first), or null when none is chosen. */
export async function getSlideshowFolder(db: Db, userId: string): Promise<SlideshowFolder | null> {
  const [row] = await withUser(db, userId, (tx) => tx.query<{ id: string; name: string; message_ids: string[] }>(
    `SELECT id::text AS id, name, message_ids FROM bob.photo_folders WHERE user_id = $1 AND slideshow`, [userId],
  ));
  return row ? { id: row.id, name: row.name, messageIds: row.message_ids } : null;
}

async function findByName(tx: Db, userId: string, name: string): Promise<{ id: string; name: string } | null> {
  const [row] = await tx.query<{ id: string; name: string }>(
    `SELECT id::text AS id, name FROM bob.photo_folders WHERE user_id = $1 AND lower(name) = lower($2)`, [userId, name],
  );
  return row ?? null;
}
