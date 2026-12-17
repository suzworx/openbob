/**
 * The Bob OS ambient feed (docs/plans/portal-bob-os-plan.md section 2): what a Bob box's slideshow shows while nobody
 * touches it, read for the device's owner. Only the kinds its ambient settings enable are read (none while the
 * slideshow is off); each reads on its own and a failure costs only that kind (counted in `failed`), so a slow
 * calendar never costs the photos. Times are the account zone's wall time, as the web shows them.
 * Kinds: the private space's open top-level tasks; today's routine results; the next day of Bob's calendars (every
 *   space the owner is in) and connected Google ones (asked only by a cold build, 2 s at most; a failure leaves the
 *   agenda out); no timers (the box has them live over timers_state); and the photos, the
 *   newest messages of the owner's private chats that are not archived and were flagged as photos when written (Bob's
 *   selfies; the owner's uploads once they opt in), listed by message id alone, which the box fetches one by one: the
 *   feed stays small and no URL carries a credential.
 * The routes, their cache and their journal are ambient-http.ts.
 */
import { resolveTimeZone } from '@bob/ai';
import { wallTimeInZone } from '../calendar/recurrence.ts';
import { listAgenda, type AgendaOccurrence } from '../calendar/store.ts';
import { ATTACHMENT_MEDIA_TYPES, parseAttachmentUrl } from '../conversations/schemas.ts';
import { PRIVATE_SCOPE } from '../conversations/space-scope.ts';
import { DECODED_PARTS } from '../conversations/store.ts';
import type { GoogleAgendaProjector } from '../integrations/google-agenda-service.ts';
import { withUser, type Db } from '../platform/db/db.ts';
import { listRoutineTimeline } from '../routines/run-store.ts';
import { ensurePrivateSpace } from '../spaces/store.ts';
import { listTasks, type StoredTask } from '../tasks/store.ts';
import { clipLabel } from '../voice/protocol-base.ts';
import type { AmbientPhotos, AmbientSettings } from './settings.ts';
import { DEFAULT_OS_SETTINGS, getAccountTimeZone, getDeviceSettings } from './settings-store.ts';

const TASKS_MAX = 8;
const ROUTINES_MAX = 3;
const AGENDA_MAX = 3;
const PHOTOS_MAX = 30;
/** The Gallery's grid: the newest this many photos. */
const GALLERY_MAX = 60;
const SUMMARY_MAX = 140;
/** A card's title: one line of at most this many characters (AmbientFeedSchema's CardTitleSchema). */
const AMBIENT_TITLE_MAX = 80;
const AGENDA_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How long a cold build waits for Google Calendar before it leaves the agenda out. */
const GOOGLE_TIMEOUT_MS = 2000;
/** The raster image types the chat stores; nothing else is ever served as a photo. */
const IMAGE_TYPES: ReadonlySet<string> = new Set(ATTACHMENT_MEDIA_TYPES.filter((type) => type.startsWith('image/')));

export interface AmbientTask { id: string; title: string; due: string | null; overdue: boolean }
export interface AmbientRoutine { title: string; summary: string; at: number }
export interface AmbientAgendaItem { title: string; start: string; all_day: boolean }
export interface AmbientPhoto { id: string; at: number }
type RoutineRun = Awaited<ReturnType<typeof listRoutineTimeline>>['runs'][number];
type AmbientKind = AmbientSettings['kinds'][number];

/** Plain code-point order: local dates and wall times sort as written, a bare date before its day's times. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A task's due as the zone's wall time: its date, or its instant as 'YYYY-MM-DDTHH:mm'. */
function localDue(task: Pick<StoredTask, 'dueDate' | 'dueAt'>, zone: string): string | null {
  if (task.dueDate !== null) return task.dueDate;
  return task.dueAt === null ? null : wallTimeInZone(zone, task.dueAt);
}

/** Open tasks for the slideshow: dated ones by due (so overdue, then today, then later), undated last, at most 8. */
export function ambientTasks(tasks: ReadonlyArray<Pick<StoredTask, 'id' | 'title' | 'dueDate' | 'dueAt'>>, now: number, zone: string): AmbientTask[] {
  const today = wallTimeInZone(zone, now).slice(0, 10);
  const shown = tasks.map((task): AmbientTask => {
    const due = localDue(task, zone);
    const overdue = task.dueDate === null && task.dueAt !== null ? task.dueAt < now : due !== null && due < today;
    return { id: task.id, title: oneLine(task.title, AMBIENT_TITLE_MAX), due, overdue };
  });
  const dated = shown.filter((task) => task.due !== null).sort((a, b) => byText(a.due ?? '', b.due ?? ''));
  return [...dated, ...shown.filter((task) => task.due === null)].slice(0, TASKS_MAX);
}

/** A text's first line, as a card shows it: whitespace folded, at most `max` characters (an ellipsis when clipped). */
function oneLine(text: string, max: number): string {
  const line = (text.split('\n').map((part) => part.trim()).find((part) => part !== '') ?? '').replace(/\s+/g, ' ');
  return line.length <= max ? line : `${clipLabel(line, max - 1).trimEnd()}…`;
}

/** Today's completed routine results, newest first, at most 3: the routine's name and one line of its result. */
export function ambientRoutines(runs: readonly RoutineRun[], now: number, zone: string): AmbientRoutine[] {
  const today = wallTimeInZone(zone, now).slice(0, 10);
  return runs.flatMap((run): AmbientRoutine[] => {
    const result = run.result;
    if (run.status !== 'completed' || result === null || wallTimeInZone(zone, result.generatedAt).slice(0, 10) !== today) return [];
    return [{ title: oneLine(run.routineName, AMBIENT_TITLE_MAX), summary: oneLine(result.summary, SUMMARY_MAX), at: Math.round(result.generatedAt) }];
  }).sort((a, b) => b.at - a.at).slice(0, ROUTINES_MAX);
}

type NativeItem = Pick<AgendaOccurrence, 'title' | 'allDay' | 'startAt' | 'startDate' | 'cancelled'>;
type GoogleItem = { title: string; start: { date: string } | { dateTime: string } };

function agendaItem(item: NativeItem, zone: string): AmbientAgendaItem | null {
  const title = oneLine(item.title, AMBIENT_TITLE_MAX);
  if (item.allDay || item.startAt === null) return item.startDate === null ? null : { title, start: item.startDate, all_day: true };
  return { title, start: wallTimeInZone(zone, item.startAt), all_day: false };
}

function googleItem(item: GoogleItem, zone: string): AmbientAgendaItem | null {
  const title = oneLine(item.title, AMBIENT_TITLE_MAX);
  if ('date' in item.start) return { title, start: item.start.date, all_day: true };
  const at = Date.parse(item.start.dateTime);
  return Number.isNaN(at) ? null : { title, start: wallTimeInZone(zone, at), all_day: false };
}

/** Bob's stored items and Google's, cancelled ones dropped, soonest first (an all-day item first in its day), at most 3. */
export function ambientAgenda(native: readonly NativeItem[], google: readonly GoogleItem[], zone: string): AmbientAgendaItem[] {
  return [...native.filter((item) => !item.cancelled).map((item) => agendaItem(item, zone)), ...google.map((item) => googleItem(item, zone))]
    .filter((item): item is AmbientAgendaItem => item !== null)
    .sort((a, b) => byText(a.start, b.start)).slice(0, AGENDA_MAX);
}

/** A photo id is the id of the message that holds it (messages.id's own form), else null. */
export function parsePhotoId(id: string): string | null {
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}

/** A message of the owner's private chats that is not in an archived chat (`m` is bob.messages). */
const SHOWN_MESSAGE = `${PRIVATE_SCOPE} AND m.conversation_id IN (SELECT c.id FROM bob.conversations c WHERE c.archived_at IS NULL)`;
/** Bob's own device message: his selfie, when it holds a photo. */
const SELFIE = `(m.role = 'assistant' AND m.origin = 'device')`;
/** A selfie or an upload of the owner's shown chats that still holds a photo (`m` is bob.messages). */
export const SHOWN_PHOTO = `m.photo AND ${SHOWN_MESSAGE} AND (${SELFIE} OR m.role = 'user')`;

/** The newest photo messages of the owner's shown chats, by id and the photo flag, which follows each one's selected
 *  version (messages_photo_created_idx): $1 the owner, $2 the most photos, $3 whether the owner's own uploads count
 *  (ambient_photos selfies_and_chat), $4 whether the owner's slideshow folder decides: when $4 and a folder is chosen,
 *  only its messages, the owner's uploads included (putting a photo in a folder is the opt-in, O39); otherwise the $3
 *  rule. $5 makes the folder the only source (a guest at the box, D-40.4-b4): no folder, no rows, never the $3 rule.
 *  The folder is read in the same statement. The LIMIT counts photo messages only; no message version is read. */
const PHOTOS_SQL = `
  SELECT m.id AS "messageId", floor(extract(epoch from m.created_at) * 1000)::bigint AS "at"
    FROM bob.messages m
    LEFT JOIN LATERAL (SELECT f.message_ids FROM bob.photo_folders f
                        WHERE $4::boolean AND f.user_id = $1 AND f.slideshow LIMIT 1) f ON true
   WHERE m.user_id = $1 AND m.photo AND ${SHOWN_MESSAGE}
     AND (NOT $5::boolean OR f.message_ids IS NOT NULL)
     AND (CASE WHEN f.message_ids IS NULL THEN (${SELFIE} OR ($3::boolean AND m.role = 'user'))
               ELSE m.id = ANY(f.message_ids) AND (${SELFIE} OR m.role = 'user') END)
   ORDER BY m.created_at DESC, m.id DESC
   LIMIT $2`;

/** One flagged selfie or upload of the owner's shown chats, with its selected version's parts and whether it is in the
 *  owner's slideshow folder: $1 the message, $2 the owner. Only a message flagged as a photo is ever decoded. */
const PHOTO_SQL = `
  SELECT m.role, m.origin, v.parts,
         EXISTS (SELECT 1 FROM bob.photo_folders f WHERE f.user_id = $2 AND f.slideshow AND m.id = ANY(f.message_ids)) AS "inSlideshow"
    FROM bob.messages m
    CROSS JOIN LATERAL (SELECT ${DECODED_PARTS} AS parts FROM bob.message_versions
           WHERE message_id = m.id ORDER BY is_selected DESC, version_index ASC LIMIT 1) v
   WHERE m.id = $1 AND m.user_id = $2 AND ${SHOWN_PHOTO}`;

/** The newest photos of the source; with `slideshow`, the owner's slideshow folder's photos when one is chosen (a
 *  deleted message is simply gone); with `folderOnly`, that folder alone and an empty list when the visit's folder is
 *  gone (a guest at the box, D-40.4-b4). */
export async function recentPhotos(
  db: Db, userId: string, photos: AmbientPhotos, max = PHOTOS_MAX,
  options: { slideshow?: boolean; folderOnly?: boolean } = {},
): Promise<AmbientPhoto[]> {
  const rows = await withUser(db, userId, (tx) => tx.query<{ messageId: unknown; at: unknown }>(
    PHOTOS_SQL, [userId, max, photos === 'selfies_and_chat', options.slideshow === true, options.folderOnly === true],
  ));
  return rows.map((row) => ({ id: String(row.messageId), at: Number(row.at) }));
}

/** The box's Gallery: the same photos the slideshow may show (its ambient_photos source), newest first, whether or not
 *  the slideshow is on; with `slideshow`, the slideshow folder's photos when one is chosen. `folderOnly` is the guest
 *  view once its visit is limited to the folder (D-40.4-b4): the folder alone, an empty list when the visit's folder is
 *  gone, with or without `?slideshow=1`. Each is fetched by id from the photo route, which checks the source again. */
export async function loadGalleryPhotos(
  db: Db, userId: string, deviceId: string, options: { slideshow?: boolean; folderOnly?: boolean } = {},
): Promise<AmbientPhoto[]> {
  if (options.folderOnly === true) return recentPhotos(db, userId, 'selfies_and_chat', GALLERY_MAX, { slideshow: true, folderOnly: true });
  const source = (await deviceAmbient(db, userId, deviceId)).photos;
  return recentPhotos(db, userId, source, GALLERY_MAX, { slideshow: options.slideshow === true });
}

/** The device's slideshow settings and photo source: its stored Bob OS settings, else the defaults. */
async function deviceAmbient(db: Db, userId: string, deviceId: string): Promise<{ ambient: AmbientSettings; photos: AmbientPhotos }> {
  const os = (await getDeviceSettings(db, userId, deviceId))?.os;
  return { ambient: os?.ambient ?? DEFAULT_OS_SETTINGS.ambient, photos: os?.ambient_photos ?? DEFAULT_OS_SETTINGS.ambient_photos };
}

/** A stored part's image: an inline raster image whose data URL matches its declared type, else null. */
function imageOf(part: unknown): { mediaType: string; bytes: Buffer } | null {
  if (part === null || typeof part !== 'object') return null;
  const { type, mediaType, url } = part as { type?: unknown; mediaType?: unknown; url?: unknown };
  if (type !== 'file' || typeof mediaType !== 'string' || typeof url !== 'string') return null;
  const parsed = parseAttachmentUrl(url);
  if (parsed === null || !IMAGE_TYPES.has(parsed.mediaType) || parsed.mediaType !== mediaType.toLowerCase()) return null;
  return { mediaType: parsed.mediaType, bytes: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') };
}

/** The first photo of one photo message of the owner's shown private chats, or null for any id that is not one. The
 *  device's photo source is checked here too: an upload is served only once its owner opted in (selfies_and_chat) or
 *  put it in the slideshow folder (O39). `folderOnly` is the guest view once its visit is limited to the folder
 *  (D-40.4-b4): only a photo in the slideshow folder, and nothing when the visit's folder is gone. */
export async function loadAmbientPhoto(
  db: Db, userId: string, deviceId: string, messageId: string, options: { folderOnly?: boolean } = {},
): Promise<{ mediaType: string; bytes: Buffer } | null> {
  const rows = await withUser(db, userId, (tx) => tx.query<{ role: unknown; origin: unknown; parts: unknown; inSlideshow: unknown }>(PHOTO_SQL, [messageId, userId]));
  const row = rows[0];
  if (row === undefined || !Array.isArray(row.parts)) return null;
  // A guest sees the slideshow folder alone: a photo outside it, or any photo when none is chosen, is a 404.
  if (options.folderOnly === true) {
    if (row.inSlideshow !== true) return null;
  } else {
    const selfie = row.role === 'assistant' && row.origin === 'device';
    // A selfie needs no setting; an upload waits for the opt-in, read only then.
    if (!selfie && row.inSlideshow !== true && (await deviceAmbient(db, userId, deviceId)).photos !== 'selfies_and_chat') return null;
  }
  for (const part of row.parts) {
    const image = imageOf(part);
    if (image !== null) return image;
  }
  return null;
}

async function openTasks(db: Db, userId: string): Promise<StoredTask[]> {
  const space = await ensurePrivateSpace(db, userId);
  return listTasks(db, userId, space.id, { status: 'open', parentTaskId: null });
}

/** Google's next items, at most GOOGLE_TIMEOUT_MS. A calendar that may answer next time (unavailable: Google down, or no
 *  answer in time) fails them all, so the agenda is left out and the box keeps its own copy rather than show a day with
 *  events missing. One that waits on its owner (reconnect_required, permission_required) gave no items and stays so
 *  until they act: only its items are left out, and Bob's own events still show. */
async function googleAgenda(project: GoogleAgendaProjector, userId: string, window: { from: number; to: number }): Promise<GoogleItem[]> {
  const projection = await project(userId, window, AbortSignal.timeout(GOOGLE_TIMEOUT_MS));
  if (projection.sources.some((source) => source.state === 'unavailable')) throw new Error('google_agenda_unavailable');
  return projection.remote_items;
}

async function nextAgenda(db: Db, userId: string, now: number, zone: string, project: GoogleAgendaProjector | undefined): Promise<AmbientAgendaItem[]> {
  const window = { from: now, to: now + AGENDA_WINDOW_MS };
  const [native, google] = await Promise.all([listAgenda(db, userId, window), project === undefined ? [] : googleAgenda(project, userId, window)]);
  return ambientAgenda(native, google, zone);
}

/** What one feed request read: the device's ambient settings and each kind (empty when the settings turn it off,
 *  absent when its read failed), and how many kinds failed. No timers: the box has them live over its socket
 *  (timers_state, sent after welcome and on every change), so its slideshow counts down from those. */
export interface AmbientRead {
  settings: AmbientSettings;
  tasks?: AmbientTask[];
  routines?: AmbientRoutine[];
  agenda?: AmbientAgendaItem[];
  photos?: AmbientPhoto[];
  failed: number;
}

/** The feed for the device's owner. A store failure reading the device's settings throws; any one kind's failure
 *  leaves only that kind out, so the box keeps the copy it has. */
export async function loadAmbient(
  db: Db, userId: string, deviceId: string, options: { now: number; projectGoogleAgenda?: GoogleAgendaProjector },
): Promise<AmbientRead> {
  const { ambient: settings, photos: photoSource } = await deviceAmbient(db, userId, deviceId);
  const zone = resolveTimeZone(await getAccountTimeZone(db, userId).catch(() => null));
  const { now } = options;
  let failed = 0;
  const read = async <T>(kind: AmbientKind, load: () => Promise<T[]>): Promise<T[] | undefined> => {
    if (!settings.enabled || !settings.kinds.includes(kind)) return [];
    return load().catch((): undefined => {
      failed += 1;
      return undefined;
    });
  };
  const [tasks, routines, agenda, photos] = await Promise.all([
    read('tasks', async () => ambientTasks(await openTasks(db, userId), now, zone)),
    read('routines', async () => ambientRoutines((await listRoutineTimeline(db, userId, { limit: 30 })).runs, now, zone)),
    read('calendar', () => nextAgenda(db, userId, now, zone, options.projectGoogleAgenda)),
    read('photos', () => recentPhotos(db, userId, photoSource, PHOTOS_MAX, { slideshow: true })),
  ]);
  const kinds = { tasks, routines, agenda, photos };
  return { settings, ...Object.fromEntries(Object.entries(kinds).filter(([, value]) => value !== undefined)), failed };
}
