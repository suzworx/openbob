/**
 * POST /v2/device/diagnostics: a Bob box uploads the diagnostics bundle collect_diagnostics asked it for, and the
 * owner downloads it from the companion app (GET /api/devices/:id/control/diagnostics, devices/http.ts).
 * Trigger: the box's upload once it has built the bundle: JSON, `Content-Type: application/json`, at most
 *   DIAGNOSTICS_MAX_BYTES, authenticated by its bobd_ bearer (the token its device socket uses).
 * Steps: 1. the bearer names an active paired device (401). 2. application/json only (415). 3. at most 2 MiB
 *   (413). 4. the strict bundle schema (400). 5. its log lines are redacted again, and it replaces the box's last
 *   bundle in the control registry, which keeps it in memory for 24 h.
 * Outcome: 201 {"ok":true}. A rejected upload leaves the box's last bundle as it was. The journal carries the device
 *   id, sizes and statuses only: never the bundle, the token or the URL.
 *
 * A per-IP bucket (DIAGNOSTICS_PER_MINUTE, ahead of the bearer) refuses a flood before the device-token lookup: a
 * burst over it answers 429 `rate_limited` with one `v2.rate_limited` line.
 */
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { Db } from '../platform/db/db.ts';
import { createDeviceRouteRateLimit } from '../platform/http/rate-limit.ts';
import { moduleJournal } from '../platform/logger.ts';
import { DiagnosticsBundleSchema, redactLine } from './control/protocol.ts';
import { controlRegistry } from './control/registry.ts';
import { deviceForBearer } from './device-auth.ts';

const journal = moduleJournal('devices');

export const DIAGNOSTICS_MAX_BYTES = 2 * 1024 * 1024;

/** Bundles one address may upload a minute: one per collect_diagnostics with room for retries and two boxes. */
const DIAGNOSTICS_PER_MINUTE = 20;

type Rejection = 'unauthorized' | 'unsupported_type' | 'too_large' | 'invalid_body' | 'failed';

interface DiagnosticsRouterDeps {
  getDb: () => Promise<Db>;
  /** The per-IP limit (tests set a small one). */
  perMinute?: number;
}

type Device = { userId: string; deviceId: string };

function reject(response: Response, status: number, reason: Rejection): void {
  journal('v2.diagnostics_rejected', { status, reason });
  response.status(status).json({ error: { code: reason } });
}

export function createDiagnosticsRouter({ getDb, perMinute = DIAGNOSTICS_PER_MINUTE }: DiagnosticsRouterDeps): Router {
  const router = Router();
  const ipLimit = createDeviceRouteRateLimit('/v2/device/diagnostics', perMinute);

  const authenticate = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const device = await deviceForBearer(await getDb(), request.get('authorization'));
    if (device === null) return reject(response, 401, 'unauthorized');
    response.locals.device = device;
    next();
  };

  const jsonOnly = (request: Request, response: Response, next: NextFunction): void => {
    if (request.is('application/json') !== 'application/json') return reject(response, 415, 'unsupported_type');
    next();
  };

  const upload = (request: Request, response: Response): void => {
    const device = response.locals.device as Device;
    const parsed = DiagnosticsBundleSchema.safeParse(request.body);
    if (!parsed.success) return reject(response, 400, 'invalid_body');
    const bundle = { ...parsed.data, logs: parsed.data.logs.map(redactLine) };
    const bytes = controlRegistry.putDiagnostics(device, JSON.stringify(bundle));
    journal('v2.diagnostics_received', { device_id: device.deviceId, bytes });
    response.status(201).json({ ok: true });
  };

  router.post('/', ipLimit, authenticate, jsonOnly, express.json({ type: 'application/json', limit: DIAGNOSTICS_MAX_BYTES }), upload);

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction): void => {
    if (response.headersSent) return next(error);
    const type = (error as { type?: unknown }).type;
    if (type === 'entity.too.large') return reject(response, 413, 'too_large');
    if (type === 'entity.parse.failed') return reject(response, 400, 'invalid_body');
    reject(response, 500, 'failed');
  });

  return router;
}
