/**
 * GET /v2/device/ambient, GET /v2/device/ambient/photos, GET /v2/device/ambient/photo/:id and
 * GET /v2/device/ambient/picture/:id and GET /v2/device/ambient/games: a Bob box's ambient slideshow, its Gallery's list of photos (the same source,
 * whether or not the slideshow is on), each photo, and each cleared picture Bob showed (row 42.5, by id, never a URL).
 * Trigger: the box when it goes ambient and while it stays there, and once for each photo it has not cached yet;
 *   authenticated by its olxd_ bearer (the token its device socket uses).
 * Steps: 1. the bearer names an active paired device (401). 2. a light per-device rate limit (429). 3. the feed: the
 *   box's built feed while it is under FEED_TTL_MS old (devices/ambient-cache.ts), else built afresh
 *   (devices/ambient.ts); its ETag answers If-None-Match with a 304 straight from that cache. A photo is the first
 *   image of one of Bob's selfies or, once the owner opted in (ambient_photos selfies_and_chat), of one of their
 *   uploads (404 for any other id). While a guest is at the box (its live session says so, never a client parameter),
 *   the Gallery and the photo route are the account's slideshow folder alone (D-40.4-b4, O35): a folder deleted or
 *   emptied mid-visit leaves the guest an empty list and 404s rather than every photo; with no folder chosen the D31
 *   rules stand, and the owner is never limited. A picture is the owner's live bob.pictures row (devices/pictures/store.ts; 404
 *   for a missing, expired, another account's or malformed id). The games are list_games's list for the account
 *   (listGameEntries: allowed games and reducer-less presets), so a new preset gets a Games tile with no box code.
 * Outcome: the feed (AmbientFeedSchema) with a weak ETag over what it shows and `Cache-Control: private, no-cache`,
 *   or a 304; a photo's bytes and type, cached privately for a day. A warm read or a 304 reads only the bearer. A
 *   settings change drops the box's built feed (forgetAmbientFeed), a task write its owner's (forgetAmbientFeedsOf).
 *   The journal (v2.ambient_feed, v2.ambient_photo, v2.ambient_picture, v2.device_games) carries the device id, counts, sizes, statuses and ms only:
 *   never a title, a photo, a picture or their ids, captions or sources, the token or the URL.
 */
import { createHash } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { getPreset, listGameEntries, presetIds } from '@bob/ai';
import type { GoogleAgendaProjector } from '../integrations/google-agenda-service.ts';
import type { Db } from '../platform/db/db.ts';
import { createTokenBucket } from '../platform/http/rate-limit.ts';
import { moduleJournal, type JournalFields } from '../platform/logger.ts';
import { guestAtBox } from '../turn/guest.ts';
import { socketHasCap } from '../voice/device-caps.ts';
import type { DeviceSessions } from '../voice/device-sessions.ts';
import { loadAmbient, loadAmbientPhoto, loadGalleryPhotos, parsePhotoId, type AmbientRead } from './ambient.ts';
import { freshFeed, keepFeed } from './ambient-cache.ts';
import { deviceForBearer } from './device-auth.ts';
import { getPicture } from './pictures/store.ts';
import { getSlideshowFolder } from './photo-folders.ts';
import { getGameSettings } from '../voice/games-store.ts';

const journal = moduleJournal('devices');

/** Feed reads a device may make per minute: going ambient, a refresh while it stays, a retry. */
const FEED_PER_MINUTE = 10;
/** Photo reads per minute: a cold cache asks for all of the feed's 30 photos at once. */
const PHOTOS_PER_MINUTE = 60;
const PHOTO_CACHE_CONTROL = 'private, max-age=86400';
/** A picture lives 24 h on the server (PICTURE_TTL_HOURS); the box keeps it an hour at most. */
const PICTURE_CACHE_CONTROL = 'private, max-age=3600';

export interface AmbientRouterDeps {
  getDb: () => Promise<Db>;
  /** The live device sessions, which hold the guest state (D31): a guest at the box reads the slideshow folder alone
   *  (D-40.4-b4). Guest state is live session state, never a stored setting or a client parameter. */
  deviceSessions: Pick<DeviceSessions, 'forDevice'>;
  /** The Google Calendar agenda (deps.googleAgenda.project), asked only when a feed is built cold; without it the
   *  agenda is Bob's calendars only. */
  projectGoogleAgenda?: GoogleAgendaProjector;
  /** The per-device limits (tests set small ones). */
  feedPerMinute?: number;
  photosPerMinute?: number;
}

type Device = { userId: string; deviceId: string };
type Event = 'v2.ambient_feed' | 'v2.ambient_photo' | 'v2.ambient_picture' | 'v2.gallery_photos' | 'v2.device_games';
type Image = { bytes: Buffer; contentType: string };
type Built = { at: number; userId: string; etag: string; read: AmbientRead };

function fail(response: Response, status: number, code: string): void {
  response.status(status).json({ error: { code } });
}

/** If-None-Match names this ETag (weak comparison, RFC 9110 13.1.2). Not Express's req.fresh: that answers a request
 *  with Cache-Control: no-cache in full, and fetch clients add it to every conditional request. */
function unchanged(ifNoneMatch: string | undefined, etag: string): boolean {
  const opaque = (tag: string): string => tag.trim().replace(/^W\//, '');
  return ifNoneMatch !== undefined && ifNoneMatch.split(',').some((tag) => tag.trim() === '*' || opaque(tag) === opaque(etag));
}

/** The feed body: the settings and each kind read; a kind that failed to build is left out. */
function bodyOf(read: AmbientRead): Record<string, unknown> {
  const body = { settings: read.settings, tasks: read.tasks, routines: read.routines, agenda: read.agenda, photos: read.photos };
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

/** The weak ETag of what a built feed shows: two equal tags mean the same slides, not the same bytes. */
function etagOf(read: AmbientRead): string {
  return `W/"${createHash('sha256').update(JSON.stringify(bodyOf(read))).digest('hex').slice(0, 32)}"`;
}

/** How many items each kind holds, for the journal (a left-out kind is absent). */
function counts(body: Record<string, unknown>): Record<string, number> {
  const kinds = ['tasks', 'routines', 'agenda', 'photos'] as const;
  return Object.fromEntries(kinds.filter((kind) => Array.isArray(body[kind])).map((kind) => [kind, (body[kind] as unknown[]).length]));
}

export function createAmbientRouter(deps: AmbientRouterDeps): Router {
  const { getDb, deviceSessions } = deps;
  const router = Router();
  const feedLimit = createTokenBucket(deps.feedPerMinute ?? FEED_PER_MINUTE);
  const photoLimit = createTokenBucket(deps.photosPerMinute ?? PHOTOS_PER_MINUTE);

  /** Guest visits (by live session) whose Photos were limited to the slideshow folder. The first guest read that finds
   *  a folder freezes the rule on the session, so a folder deleted or emptied mid-visit leaves the guest with nothing
   *  rather than every photo (D-40.4-b4). A box that reconnects is a new visit, and a report of no guest ends it. */
  const limitedVisits = new WeakMap<object, true>();

  /** Whether this request reads only the account's slideshow folder: a guest is at the box (the live session says so,
   *  or it is a Bob OS box that has not reported yet) and a folder is, or was, chosen for its visit. The owner is never
   *  limited, and with no folder chosen a guest keeps the D31 rules. */
  const guestFolderOnly = async (db: Db, device: Device): Promise<boolean> => {
    const live = deviceSessions.forDevice(device.deviceId);
    if (live === undefined || live.userId !== device.userId) return false;
    if (!guestAtBox(live.session, socketHasCap(live.socket, 'os_settings'))) {
      limitedVisits.delete(live.session);
      return false;
    }
    if (limitedVisits.has(live.session)) return true;
    if ((await getSlideshowFolder(db, device.userId)) === null) return false;
    limitedVisits.set(live.session, true);
    return true;
  };

  const authenticate = (event: Event, bucket: ReturnType<typeof createTokenBucket>) =>
    async (request: Request, response: Response, next: NextFunction): Promise<void> => {
      response.locals.startedAt = Date.now();
      response.locals.event = event;
      const device = await deviceForBearer(await getDb(), request.get('authorization'));
      if (device === null) {
        journal(event, { status: 401 });
        return fail(response, 401, 'unauthorized');
      }
      if (!bucket.take(device.deviceId)) {
        journal(event, { status: 429, device_id: device.deviceId });
        return fail(response, 429, 'rate_limited');
      }
      response.locals.device = device;
      next();
    };

  const feed = async (request: Request, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const now = Date.now();
    const cached = freshFeed<Built>(device.deviceId, now);
    const current = cached ?? { at: now, userId: device.userId, ...(await buildFeed(device, now)) };
    // Every build is kept, one missing a kind too (the box keeps its own copy of that kind): a box's feed is built,
    // and Google asked, at most once every FEED_TTL_MS.
    if (cached === undefined) keepFeed(device.deviceId, current);
    response.set({ ETag: current.etag, 'Cache-Control': 'private, no-cache' });
    const ms = Date.now() - (response.locals.startedAt as number);
    const fields = { device_id: device.deviceId, cached: cached !== undefined, ms };
    if (unchanged(request.get('if-none-match'), current.etag)) {
      journal('v2.ambient_feed', { status: 304, ...fields });
      response.status(304).end();
      return;
    }
    const body = bodyOf(current.read);
    journal('v2.ambient_feed', { status: 200, ...fields, ...counts(body), failed: current.read.failed });
    response.json(body);
  };

  const buildFeed = async (device: Device, now: number): Promise<{ etag: string; read: AmbientRead }> => {
    const read = await loadAmbient(await getDb(), device.userId, device.deviceId, {
      now, ...(deps.projectGoogleAgenda !== undefined ? { projectGoogleAgenda: deps.projectGoogleAgenda } : {}),
    });
    return { etag: etagOf(read), read };
  };

  /** Sends one image read, or the photo route's 404, and returns its journal fields: the status, size and ms only. */
  const sendImage = (response: Response, found: Image | null, cacheControl: string): JournalFields => {
    const device = response.locals.device as Device;
    const ms = Date.now() - (response.locals.startedAt as number);
    if (found === null) {
      fail(response, 404, 'not_found');
      return { status: 404, device_id: device.deviceId, ms };
    }
    response.set({ 'Content-Type': found.contentType, 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' });
    response.send(found.bytes);
    return { status: 200, device_id: device.deviceId, bytes: found.bytes.length, ms };
  };

  const photo = async (request: Request<{ id: string }>, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const messageId = parsePhotoId(request.params.id);
    if (messageId === null) {
      journal('v2.ambient_photo', sendImage(response, null, PHOTO_CACHE_CONTROL));
      return;
    }
    const db = await getDb();
    const folderOnly = await guestFolderOnly(db, device);
    const found = await loadAmbientPhoto(db, device.userId, device.deviceId, messageId, { folderOnly });
    journal('v2.ambient_photo', sendImage(response, found === null ? null : { bytes: found.bytes, contentType: found.mediaType }, PHOTO_CACHE_CONTROL));
  };

  const picture = async (request: Request<{ id: string }>, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const found = await getPicture(await getDb(), device.userId, request.params.id);
    journal('v2.ambient_picture', sendImage(response, found === null ? null : { bytes: Buffer.from(found.image), contentType: found.contentType }, PICTURE_CACHE_CONTROL));
  };

  const gallery = async (request: Request, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const db = await getDb();
    const folderOnly = await guestFolderOnly(db, device);
    // ?slideshow=1: the slideshow folder's photos (the same list as without it when no folder is chosen). Once a guest's
    // visit is folder-only, its list is the folder alone, ?slideshow or not; with no folder chosen the D31 rules stand
    // (D-40.4-b4).
    const photos = await loadGalleryPhotos(db, device.userId, device.deviceId,
      folderOnly ? { folderOnly: true } : { slideshow: request.query.slideshow === '1' });
    journal('v2.gallery_photos', { status: 200, device_id: device.deviceId, photos: photos.length, ms: Date.now() - (response.locals.startedAt as number) });
    response.set('Cache-Control', 'private, no-cache');
    response.json({ photos });
  };

  /** The Games app's tiles: what list_games offers this account, with the same allow list (games off: none). */
  const games = async (_request: Request, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const settings = await getGameSettings(await getDb(), device.userId);
    const list = listGameEntries({ allowedGames: settings.enabled ? settings.allowedGames : [], maxBand: settings.maxBand }, presetIds().map(getPreset));
    journal('v2.device_games', { status: 200, device_id: device.deviceId, games: list.length, ms: Date.now() - (response.locals.startedAt as number) });
    response.set('Cache-Control', 'private, no-cache');
    response.json({ games: list });
  };

  router.get('/', authenticate('v2.ambient_feed', feedLimit), feed);
  router.get('/games', authenticate('v2.device_games', feedLimit), games);
  // The photo reads' bucket: opening the Gallery is one list, then the photos it has not cached.
  router.get('/photos', authenticate('v2.gallery_photos', photoLimit), gallery);
  router.get('/photo/:id', authenticate('v2.ambient_photo', photoLimit), photo);
  router.get('/picture/:id', authenticate('v2.ambient_picture', photoLimit), picture);

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction): void => {
    if (response.headersSent) return next(error);
    const event = (response.locals.event as Event | undefined) ?? 'v2.ambient_feed';
    const device = response.locals.device as Device | undefined;
    journal(event, { status: 500, ...(device ? { device_id: device.deviceId } : {}), error: error instanceof Error ? error.name : 'unknown' });
    fail(response, 500, 'failed');
  });

  return router;
}
