/**
 * The photo_folder tool's store side (row 40.4, D-40.4-c): create, add the newest photo, or play a folder in the
 * Bob box slideshow, for the turn's account.
 * Trigger: the photo_folder device tool (apps/ai device-tools.ts), bound in voice/device-tools.ts.
 * Steps: create goes straight to the store. add and play resolve the spoken name against the account's folders with
 *   pickUnambiguous over an exact match (case and spacing ignored): no guessing, an unknown name lists the names.
 *   play refuses an empty folder, else makes it the slideshow folder.
 * Outcome: a PhotoFolderOutcome the tool turns into a spoken line.
 *   A household tool on purpose: unlike take_selfie (the box's own camera) it is usable from any thread on the box,
 *   since the folders belong to the account and every member may add to or play them.
 * Journal: `v2.photo_folder {action, result}`; never a folder name. A failed call (a throw, or an invalid create that
 *   the tool's schema should have stopped) journals `failed`.
 */
import type { DeviceCallbacks } from '@bob/ai';
import { moduleJournal } from '../platform/logger.ts';
import { pickUnambiguous } from '../platform/unambiguous-match.ts';
import type { Db } from '../platform/db/db.ts';
import { addNewestPhoto, createPhotoFolder, folderName, listPhotoFolders, setSlideshowFolder, type PhotoFolderSummary } from './photo-folders.ts';

type PhotoFolderCall = NonNullable<DeviceCallbacks['photoFolder']>;
type PhotoFolderInput = Parameters<PhotoFolderCall>[0];
type PhotoFolderOutcome = Awaited<ReturnType<PhotoFolderCall>>;

const journal = moduleJournal('devices');

const normalized = (name: string): string => folderName(name).toLowerCase();

/** The folder named exactly (case and spacing ignored), or null: never the closest guess. */
function folderNamed(folders: readonly PhotoFolderSummary[], name: string): PhotoFolderSummary | null {
  const wanted = normalized(name);
  const hits = folders.filter((folder) => normalized(folder.name) === wanted).map((folder) => ({ folder, score: 1 }));
  const picked = pickUnambiguous(hits, 0, 1);
  return 'match' in picked ? picked.match.folder : null;
}

function notFound(folders: readonly PhotoFolderSummary[]): PhotoFolderOutcome {
  return { status: 'not_found', names: folders.map((folder) => folder.name) };
}

async function outcomeOf(db: Db, userId: string, input: PhotoFolderInput): Promise<PhotoFolderOutcome> {
  if (input.action === 'create') {
    const made = await createPhotoFolder(db, userId, input.name);
    if (made.status === 'created' || made.status === 'exists') return { status: made.status, name: made.folder.name };
    if (made.status === 'limit') return { status: 'limit' };
    // An invalid name cannot pass the tool's own schema: reaching here is a bug, so it fails loudly (journals failed).
    throw new Error('photo_folder: invalid folder name');
  }
  const folders = await listPhotoFolders(db, userId);
  const folder = folderNamed(folders, input.name);
  if (folder === null) return notFound(folders);
  if (input.action === 'add') {
    const added = await addNewestPhoto(db, userId, folder.name);
    if (added.status === 'added') return { status: 'added', name: folder.name };
    return added.status === 'no_photo' ? { status: 'no_photo' } : notFound(folders);
  }
  if (folder.photos === 0) return { status: 'empty', name: folder.name };
  return await setSlideshowFolder(db, userId, folder.id) ? { status: 'playing', name: folder.name } : notFound(folders);
}

/** photo_folder's callback for one account. */
export function photoFolderCallback(db: Db, userId: string): PhotoFolderCall {
  return async (input) => {
    try {
      const outcome = await outcomeOf(db, userId, input);
      journal('v2.photo_folder', { action: input.action, result: outcome.status });
      return outcome;
    } catch (error) {
      journal('v2.photo_folder', { action: input.action, result: 'failed' });
      throw error;
    }
  };
}
