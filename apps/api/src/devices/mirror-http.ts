/**
 * POST /v2/device/mirror/frame: a Bob box uploads the newest frame of its live mirror (row 15.2), as raw
 * `image/jpeg` bytes of at most MIRROR_FRAME_MAX_BYTES, authenticated by its `bobd_` bearer (the token its device
 * socket uses). The picture is kept in memory only, one per box, newest wins (devices/mirror-store.ts), and the
 * owner's GET /api/devices/:id/mirror/frame serves it to the web and phone; the box's own camera preview is blacked
 * out on the box, never here. A frame is never journaled, stored on disk or logged: only a refused upload leaves a
 * line, with its status and reason.
 * Steps: 1. the bearer names an active paired device (401). 2. image/jpeg only (415), at most 1 MiB (413). 3. the
 *   bytes start like a JPEG (400). 4. the box's mirror must be on: the server wrote its mirror_start and has not seen
 *   a refused ack, a stop or the quiet timeout (else 409 not_mirroring). 5. they replace the box's last frame;
 *   201 {"ok":true}, and the remote session's quiet clock is refreshed while the box mirrors, so the box keeps its
 *   "controlling Bob remotely" notice.
 * A per-IP bucket (MIRROR_FRAMES_PER_MINUTE, ahead of the bearer) refuses a flood before the device-token lookup: a
 * burst over it answers 429 `rate_limited` with one `v2.rate_limited` line, and the normal 1-5 frames a second pass.
 */
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { Db } from '../platform/db/db.ts';
import { moduleJournal } from '../platform/logger.ts';
import { createDeviceRouteRateLimit } from '../platform/http/rate-limit.ts';
import { controlRegistry } from './control/registry.ts';
import { deviceForBearer } from './device-auth.ts';
import { putMirrorFrame } from './mirror-store.ts';

const journal = moduleJournal('devices');

/** The largest frame a box may post: a 1280x800 JPEG at this size is several times any frame the mirror sends. */
export const MIRROR_FRAME_MAX_BYTES = 1024 * 1024;

/** Frames one address may post a minute: two boxes at the contract's 5 fps, with room for a retry. */
const MIRROR_FRAMES_PER_MINUTE = 600;

type Rejection = 'unauthorized' | 'unsupported_type' | 'too_large' | 'not_mirroring' | 'not_jpeg' | 'failed';

type Device = { userId: string; deviceId: string };

export interface MirrorRouterDeps {
  getDb: () => Promise<Db>;
  /** The per-IP limit (tests set a small one). */
  perMinute?: number;
}

function reject(response: Response, status: number, reason: Rejection): void {
  journal('v2.mirror_rejected', { status, reason });
  response.status(status).json({ error: { code: reason } });
}

/** A JPEG starts with its SOI marker and the next marker's 0xFF. */
const isJpeg = (bytes: Buffer): boolean => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

export function createMirrorRouter({ getDb, perMinute = MIRROR_FRAMES_PER_MINUTE }: MirrorRouterDeps): Router {
  const router = Router();
  const ipLimit = createDeviceRouteRateLimit('/v2/device/mirror/frame', perMinute);

  const authenticate = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const device = await deviceForBearer(await getDb(), request.get('authorization'));
    if (device === null) return reject(response, 401, 'unauthorized');
    response.locals.device = device;
    next();
  };

  const jpegOnly = (request: Request, response: Response, next: NextFunction): void => {
    if (request.is('image/jpeg') !== 'image/jpeg') return reject(response, 415, 'unsupported_type');
    next();
  };

  const upload = (request: Request, response: Response): void => {
    const device = response.locals.device as Device;
    // The frame is carried only while the box's mirror is on (its mirror_start was written and not refused, stopped
    // or timed out): a stop or a quiet end makes the box's next frames refused rather than kept.
    if (!controlRegistry.mirrorState(device.userId, device.deviceId).active) return reject(response, 409, 'not_mirroring');
    const jpeg = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (!isJpeg(jpeg)) return reject(response, 400, 'not_jpeg');
    putMirrorFrame(device, jpeg);
    controlRegistry.refreshRemote(device.userId, device.deviceId);
    response.status(201).json({ ok: true });
  };

  router.post('/frame', ipLimit, authenticate, jpegOnly, express.raw({ type: 'image/jpeg', limit: MIRROR_FRAME_MAX_BYTES }), upload);

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction): void => {
    if (response.headersSent) return next(error);
    if ((error as { type?: unknown }).type === 'entity.too.large') return reject(response, 413, 'too_large');
    reject(response, 500, 'failed');
  });

  return router;
}
