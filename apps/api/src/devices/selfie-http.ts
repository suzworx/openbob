/**
 * POST /v2/device/selfie/:selfieId: a Bob box uploads the selfie take_selfie asked it for, and it is posted into the
 * owner's private chat as Bob's message. POST /v2/device/selfie (no id): the box's own Camera app mints one for its
 * active private chat under the same private-chat rule (pendSelfie), 201 {"selfie_id"}, or 409 no_private_chat; the
 * box checks its Camera switch, privacy and guest mode before it asks. Journal: v2.selfie_minted (device id, ok, reason).
 * Trigger: the box's upload after its countdown: the JPEG bytes as the body, `Content-Type: image/jpeg`, at most
 *   SELFIE_MAX_BYTES, authenticated by its bobd_ bearer (the token its device socket uses).
 * Steps: 1. the bearer names an active paired device (401). 2. image/jpeg only (415), at most 1 MiB (413). 3. the
 *   pending selfie is taken: live, unused and sent to this device (404). 4. the bytes start like a JPEG (400).
 *   5. postAssistantPhoto appends it to the turn's conversation (gone: 404).
 * Outcome: 201 {"ok":true}. A 201, or a 400/404 once the selfie was taken, uses it up; a 401, 413, 415 or a store
 *   failure (500) leaves it for a retry until it expires. The journal carries ids, sizes and statuses only: never
 *   the image, the token, the URL or any text.
 *
 * Both routes sit behind one per-IP bucket (SELFIE_PER_MINUTE), checked before the bearer so a flood never reaches
 * the device-token lookup: a burst over it answers 429 `rate_limited` with one `v2.rate_limited` line.
 */
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { AccountEvents } from '../account/events-bus.ts';
import { getActive } from '../conversations/active.ts';
import { InvalidPhotoError, postAssistantPhoto } from '../conversations/assistant-photo.ts';
import { StoreNotFoundError, type Db } from '../platform/db/db.ts';
import { moduleJournal } from '../platform/logger.ts';
import { createDeviceRouteRateLimit } from '../platform/http/rate-limit.ts';
import { deviceForBearer } from './device-auth.ts';
import { pendSelfie, rememberSelfie, takeSelfie } from './selfie-store.ts';

const journal = moduleJournal('devices');

export const SELFIE_MAX_BYTES = 1024 * 1024;

/** Selfie requests (a mint or an upload) one address may make a minute: an ask plus its shot, retries, two boxes. */
const SELFIE_PER_MINUTE = 60;

type Rejection = 'unauthorized' | 'unsupported_type' | 'too_large' | 'not_found' | 'not_jpeg' | 'conversation_gone' | 'invalid_photo' | 'failed';

export interface SelfieRouterDeps {
  getDb: () => Promise<Db>;
  /** Pass getAccountEvents(): `message.appended` makes an open chat reload. */
  events: Pick<AccountEvents, 'publish'>;
  /** The per-IP limit (tests set a small one). */
  perMinute?: number;
}

type Device = { userId: string; deviceId: string };

function reject(response: Response, status: number, reason: Rejection): void {
  journal('v2.selfie_rejected', { status, reason });
  response.status(status).json({ error: { code: reason } });
}

/** A JPEG starts with its SOI marker and the next marker's 0xFF. */
const isJpeg = (bytes: Buffer): boolean => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

export function createSelfieRouter({ getDb, events, perMinute = SELFIE_PER_MINUTE }: SelfieRouterDeps): Router {
  const router = Router();
  const ipLimit = createDeviceRouteRateLimit('/v2/device/selfie', perMinute);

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

  const upload = async (request: Request<{ selfieId: string }>, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const { selfieId } = request.params;
    const selfie = takeSelfie(selfieId, device);
    if (selfie === null) return reject(response, 404, 'not_found');
    const jpeg = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (!isJpeg(jpeg)) return reject(response, 400, 'not_jpeg');
    try {
      await postAssistantPhoto(await getDb(), events, { userId: selfie.userId, conversationId: selfie.conversationId, jpeg });
    } catch (error) {
      if (error instanceof StoreNotFoundError) return reject(response, 404, 'conversation_gone');
      if (error instanceof InvalidPhotoError) return reject(response, 400, 'invalid_photo');
      // Not the box's fault: it may retry while the selfie is live.
      rememberSelfie(selfieId, selfie);
      throw error;
    }
    journal('v2.selfie_posted', { device_id: device.deviceId, bytes: jpeg.length, wait_ms: Date.now() - selfie.requestedAt });
    response.status(201).json({ ok: true });
  };

  const mint = async (_request: Request, response: Response): Promise<void> => {
    const device = response.locals.device as Device;
    const active = await getActive(await getDb(), device.userId, { deviceId: device.deviceId });
    const pended = pendSelfie(device, active?.conversationId);
    if ('refused' in pended) {
      journal('v2.selfie_minted', { device_id: device.deviceId, ok: false, reason: pended.refused });
      response.status(409).json({ error: { code: 'no_private_chat' } });
      return;
    }
    journal('v2.selfie_minted', { device_id: device.deviceId, ok: true });
    response.status(201).json({ selfie_id: pended.selfieId });
  };

  router.post('/', ipLimit, authenticate, mint);
  router.post('/:selfieId', ipLimit, authenticate, jpegOnly, express.raw({ type: 'image/jpeg', limit: SELFIE_MAX_BYTES }), upload);

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction): void => {
    if (response.headersSent) return next(error);
    if ((error as { type?: unknown }).type === 'entity.too.large') return reject(response, 413, 'too_large');
    reject(response, 500, 'failed');
  });

  return router;
}
