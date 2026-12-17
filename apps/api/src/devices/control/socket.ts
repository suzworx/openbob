/**
 * GET /v2/device/control (WebSocket): the Bob box's one outbound control connection, beside its voice socket.
 * Trigger: the box's control service connects with `Authorization: Bearer <bobd_ device token>`, the token its
 *   voice socket uses.
 * Steps: 1. the bearer must name an active paired device (deviceForBearer), checked BEFORE the upgrade completes:
 *   anything else is refused with HTTP 401 `invalid_token`, a store outage with 503 `auth_unavailable`. A burst of
 *   upgrades from one address is refused with 429 `rate_limited` before that lookup runs.
 *   2. accept, and attach the socket to the control registry (replacing the box's older socket, closed 4001).
 *   3. forward every message, ping and pong to it, and its close.
 * Outcome: the companion API (devices/http.ts) can read the box's status and send it commands. The journal
 *   carries the device id and close code only: never the token, a frame's text or the URL.
 */
import type { Request } from 'express';
import type { WSResponse } from 'websocket-express';
import type { ApiModule } from '../../api-module.ts';
import type { Db } from '../../platform/db/db.ts';
import { moduleJournal } from '../../platform/logger.ts';
import { clientIp, createTokenBucket, hashIp } from '../../platform/http/rate-limit.ts';
import { capWebSocketFrames } from '../../platform/http/ws-frame-limit.ts';
import { deviceForBearer } from '../device-auth.ts';
import { recordAndroidHealth } from '../../firmware/android-health.ts';
import { controlRegistry } from './registry.ts';

const journal = moduleJournal('devices');

export const CONTROL_PATH = '/v2/device/control';

/** Upgrade attempts one address may make a minute: a box connects once and reconnects with backoff, so this is a flood guard. */
export const CONTROL_UPGRADES_PER_MINUTE = 30;

type Device = NonNullable<Awaited<ReturnType<typeof deviceForBearer>>>;

/** The active paired device behind the upgrade, or null once the upgrade has been refused. */
async function authenticate(getDb: () => Promise<Db>, request: Request, response: WSResponse): Promise<Device | null> {
  let device: Device | null;
  try {
    device = await deviceForBearer(await getDb(), request.get('authorization'));
  } catch {
    // Undecidable, not unauthorized: the box retries rather than treating its token as bad.
    journal('v2.control_refused', { reason: 'store_unavailable' });
    response.reject(503, 'auth_unavailable');
    return null;
  }
  if (device === null) {
    journal('v2.control_refused', { reason: 'invalid_token' });
    response.reject(401, 'invalid_token');
  }
  return device;
}

/** The upgrade handler for CONTROL_PATH. */
function createControlUpgradeHandler(
  getDb: () => Promise<Db>,
  bucket: ReturnType<typeof createTokenBucket>,
): (request: Request, response: WSResponse) => Promise<void> {
  return async (request, response) => {
    // Before the bearer read: an address cannot make the server run a device-token lookup in a loop.
    const ip = clientIp(request);
    if (!bucket.take(ip)) {
      journal('v2.rate_limited', { route: CONTROL_PATH, ip_hash: hashIp(ip) });
      response.reject(429, 'rate_limited');
      return;
    }
    const device = await authenticate(getDb, request, response);
    if (device === null) return;
    let socket: Awaited<ReturnType<WSResponse['accept']>>;
    try {
      socket = await response.accept();
    } catch (error) {
      journal('v2.accept_failed', { error_name: error instanceof Error ? error.name : 'Unknown' });
      return;
    }
    // Accepted on a connection that is already closing: its close may have fired before any listener below.
    if (socket.readyState !== socket.OPEN) return;
    const link = controlRegistry.connect(device, socket, {
      // Row 27.1: a failed post-install health report marks the installed build bad on the box's channel. The store's
      // own function journals and never throws to the socket.
      update: (deviceId, payload) => { void recordAndroidHealth(getDb, deviceId, payload); },
    });
    journal('v2.control_connected', { device_id: device.deviceId });
    socket.on('message', (raw, isBinary) => link.receive(raw, isBinary));
    socket.on('ping', () => link.touch());
    socket.on('pong', () => link.touch());
    // A protocol error (bad UTF-8, an oversized frame) closes the socket; its close is journaled below.
    socket.on('error', () => undefined);
    socket.on('close', (code: number) => {
      link.closed();
      journal('v2.control_closed', { device_id: device.deviceId, code });
    });
  };
}

/** Mounted by the composition root after the HTTP routes, beside the /v2/cardputer device socket. */
export const controlSocketModule: ApiModule = {
  name: 'device-control-socket',
  mount(app, deps) {
    // Both device sockets share websocket-express's one ws server; the voice module sets this too, so a mount that
    // reorders them still runs capped (the second write is the same value).
    capWebSocketFrames(app);
    app.ws(CONTROL_PATH, createControlUpgradeHandler(deps.getDb, createTokenBucket(CONTROL_UPGRADES_PER_MINUTE)));
  },
};
