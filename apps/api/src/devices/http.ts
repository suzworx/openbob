/**
 * REST routes for the account's devices, mounted under /api/devices; DELETE
 * additionally runs under requireActiveSession. Revoke closes the live voice and
 * control sockets with WS code 4003, publishes device.changed, and journals the opaque device
 * id only, so the revoke path carries no account uuid beyond the device's own id.
 */
import { randomUUID } from 'node:crypto';
import { decodeJwt } from 'jose';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { moduleJournal } from '../platform/logger.ts';
import { route, sendError } from '../platform/http/route.ts';
import { type DeviceSessions } from '../voice/device-sessions.ts';
import { socketHasCap } from '../voice/device-caps.ts';
import { guestAtBox } from '../turn/guest.ts';
import type { AccountEvent } from '../account/events-bus.ts';
import { notifySecurityEvent } from '../notifications/notify.ts';
import { PairingNotFoundError, revokeDevice } from './pairing-store.ts';
import { DeviceNotFoundError, listDevices, renameDevice } from './store.ts';
import { DEFAULT_WAKE_WORD, deviceModelLabel, type WakeWord } from './settings.ts';
import { listDeviceActivity } from './activity.ts';
import { z } from 'zod';
import { threadRef } from './conversation-ref.ts';
import { getActive, type ActiveConversation } from '../conversations/active.ts';
import { getConversationSummary } from '../conversations/store.ts';
import { getActiveSpace } from '../spaces/active.ts';
import {
  DEFAULT_DEVICE_SETTINGS, DEFAULT_OS_SETTINGS, getDeviceSettings, patchDeviceSettings, pendingOnly, pickSettings, type DeviceSettings,
} from './settings-store.ts';
import type { OsSettings } from './settings.ts';
import { forgetAmbientFeed } from './ambient-cache.ts';
import { controlRegistry, type ControlOutcome } from './control/registry.ts';
import { CONTROL_COMMAND_NAMES } from './control/protocol.ts';
import { forgetSelfie, pendSelfie } from './selfie-store.ts';
import { forgetMirrorFrame, latestMirrorFrame } from './mirror-store.ts';
import { createPhotoFolder, deletePhotoFolder, listPhotoFolders, setSlideshowFolder } from './photo-folders.ts';
import { StoreError, StoreNotFoundError, type Db } from '../platform/db/db.ts';
import {
  ThreadSpaceMismatchError, publishCleared, setWebActiveConversation, setWebActiveSpace, type ClearedPointer,
} from '../workflows/workflow-active-context-change.ts';
import {
  ActiveConversationRequestSchema,
  ActiveSpaceRequestSchema,
  ConversationIdSchema,
  type ActiveConversationRequest,
  type ActiveSpaceRequest,
  DeviceActivityQuerySchema,
  DeviceActivityResponseSchema,
  DeviceAnnounceRequestSchema,
  DeviceAnnounceResponseSchema,
  DeviceControlCommandRequestSchema,
  DeviceControlCommandResponseSchema,
  DeviceControlLogsQuerySchema,
  DeviceControlLogsResponseSchema,
  DeviceControlStateResponseSchema,
  type DeviceControlCommandRequest,
  ActiveSpaceResponseSchema,
  DeviceRenameRequestSchema,
  DeviceRenameResponseSchema,
  DeviceSettingsPatchSchema,
  DeviceSettingsResponseSchema,
  DevicesResponseSchema,
  MIC_ON_BY_TOUCH,
  type DeviceSummary,
  type DevicesResponse,
} from '../web-schemas.ts';

const journal = moduleJournal('devices');
const webJournal = moduleJournal('devices', 'web');

/** How long a web announcement held by a busy or DND device stays deliverable. */
const WEB_ANNOUNCE_TTL_MS = 15 * 60 * 1000;

/** Its success body: the acknowledged pointers. */
export const DeviceConversationResponseSchema = z
  .object({
    active_conversation: z.object({ id: ConversationIdSchema, title: z.string() }).strict().nullable(),
    active_space: z.object({ id: z.string().uuid(), name: z.string().min(1).max(60) }).strict().nullable(),
  })
  .strict();

/** GET /:id/voice-catalog: the box's last ui_catalog targets, only what the web shows and edits (no `value`). The
 *  catalog lives on the live session only, so an offline box is `connected: false`, `guest: false`, with no targets. */
export const DeviceVoiceCatalogResponseSchema = z
  .object({
    id: z.string(),
    connected: z.boolean(),
    /** True while the live box is in guest mode: it then sends only its guest targets, so the list is that subset. */
    guest: z.boolean(),
    targets: z.array(z.object({
      id: z.string(),
      label: z.string(),
      phrases: z.array(z.string()),
      risk: z.literal('confirm').optional(),
      value_risk: z.record(z.string(), z.enum(['none', 'confirm', 'touch_only'])).optional(),
    }).strict()),
  })
  .strict();

/** The owner's photo folders (row 40.4): GET /photo-folders. At most one is the Bob box slideshow folder. */
export const PhotoFoldersResponseSchema = z
  .object({
    folders: z.array(z.object({
      id: z.string().uuid(), name: z.string(), photos: z.number().int().min(0), slideshow: z.boolean(),
    }).strict()),
  })
  .strict();

/** POST /photo-folders: the name is trimmed by the store (1-40 characters); off the schema is a 400. */
const PhotoFolderCreateRequestSchema = z.object({ name: z.string().max(200) }).strict();

/** Its 201 (created) and 200 (the owner already has that name) body. */
export const PhotoFolderCreateResponseSchema = z
  .object({ folder: z.object({ id: z.string().uuid(), name: z.string() }).strict() })
  .strict();

/** PUT /photo-folders/slideshow: the folder that feeds the slideshow, or null for none. Request and 200 body. */
export const PhotoFolderSlideshowSchema = z.object({ folder_id: z.string().uuid().nullable() }).strict();

/** Its 202 body: stored, applied when a paired device next connects. */
export const DeviceConversationPendingSchema = z.object({ status: z.literal('pending') }).strict();

interface DevicesRouterDeps {
  getDb: () => Promise<Db>;
  requireActiveSession: (request: Request, response: Response, next: NextFunction) => Promise<void>;
  /** The per-account bus device.changed is published on (getAccountEvents()). */
  events: { publish: (userId: string, event: AccountEvent) => void };
  /** The device-session registry: closeDevice closes the live socket, forDevice
   *  reads the live state, sendDeviceControl pushes a settings change,
   *  announceToDevice sends a notice card to one device, and rememberDb lets
   *  the registry read device rows when it publishes. */
  deviceSessions: Pick<DeviceSessions, 'announceToDevice' | 'closeDevice' | 'forDevice' | 'sendDeviceControl'>
    & Partial<Pick<DeviceSessions, 'hasCap'>> & { rememberDb?: (getDb: () => Promise<Db>) => void };
}

/** The live half of a device row: connected, plus what the device last reported. */
function liveState(deviceSessions: DevicesRouterDeps['deviceSessions'], deviceId: string): {
  connected: boolean; battery_pct: number | null; charging: boolean | null; fw_version: string | null;
} {
  const entry = deviceSessions.forDevice(deviceId);
  const state = entry?.session.deviceState;
  return {
    connected: entry !== undefined,
    battery_pct: state?.battery_pct ?? null,
    charging: state?.charging ?? null,
    fw_version: state?.fw_version ?? null,
  };
}

type WireSettings = DeviceSettings & { wake_word: WakeWord };

/** The settings with the wake word filled in for display: "Hey Bob" is the only one. */
function withWakeWord(settings: DeviceSettings): WireSettings {
  return { ...settings, wake_word: settings.wake_word ?? DEFAULT_WAKE_WORD };
}

/** Whether the device's live socket advertised cap 'wake_word'. */
function liveWakeWordCap(deviceSessions: DevicesRouterDeps['deviceSessions'], userId: string, deviceId: string): boolean {
  return deviceSessions.hasCap?.(userId, deviceId, 'wake_word') === true;
}

/** Whether the device's live socket advertised cap 'os_settings' (a Bob OS box). */
function liveOsSettingsCap(deviceSessions: DevicesRouterDeps['deviceSessions'], userId: string, deviceId: string): boolean {
  return deviceSessions.hasCap?.(userId, deviceId, 'os_settings') === true;
}

/** `{ os_settings }` for a Bob OS device: its stored OS settings, else the defaults while it is live with the cap. */
function osSettingsField(os: OsSettings | undefined, liveCap: boolean): { os_settings?: OsSettings } {
  const shown = os ?? (liveCap ? DEFAULT_OS_SETTINGS : undefined);
  return shown === undefined ? {} : { os_settings: shown };
}

/** Stored settings win (a device that never reported shows the firmware
 *  defaults and the brand's wake word), plus whether a web change is
 *  unconfirmed, whether the firmware takes device_control (it has reported
 *  device_state, stored or live), whether it takes the ring keys (it has
 *  reported ring_seconds) and whether it takes the wake word (it has reported
 *  one, or its live hello has cap 'wake_word'). A Bob OS device adds its OS settings. */
async function settingsFor(
  db: Db, userId: string, deviceId: string, live: { fw: string | null; wakeWordCap: boolean; osSettingsCap: boolean },
): Promise<{
  settings: WireSettings; pending: boolean; settings_supported: boolean; ring_settings_supported: boolean; wake_word_supported: boolean;
  os_settings?: OsSettings;
}> {
  const stored = await getDeviceSettings(db, userId, deviceId);
  return {
    settings: withWakeWord(stored === null ? { ...DEFAULT_DEVICE_SETTINGS } : pickSettings(stored)),
    pending: stored?.pendingPush ?? false,
    settings_supported: stored?.deviceReported === true || live.fw !== null,
    ring_settings_supported: stored?.ringReported === true,
    wake_word_supported: stored?.wakeWordReported === true || live.wakeWordCap,
    ...osSettingsField(stored?.os, live.osSettingsCap),
  };
}

/** One GET /api/devices row, including this device's own pointer --
 *  null when it has none, so it follows the account pointer alongside. */
async function deviceRow(
  db: Db, userId: string, deviceSessions: DevicesRouterDeps['deviceSessions'],
  device: { id: string; name: string; model: string; board: string | null; pairedAt: number; lastSeenAt: number | null },
): Promise<DeviceSummary> {
  const live = liveState(deviceSessions, device.id);
  const devicePointer = await getActive(db, userId, { deviceId: device.id });
  const deviceSpace = await getActiveSpace(db, userId, device.id);
  return {
    id: device.id,
    name: device.name,
    model: deviceModelLabel(device),
    paired_at: device.pairedAt,
    last_seen_at: device.lastSeenAt,
    connected: live.connected,
    ...(await settingsFor(
      db, userId, device.id,
      { fw: live.fw_version, wakeWordCap: liveWakeWordCap(deviceSessions, userId, device.id), osSettingsCap: liveOsSettingsCap(deviceSessions, userId, device.id) },
    )),
    live,
    active_conversation_id: devicePointer?.conversationId ?? null,
    active_space_id: deviceSpace?.spaceId ?? null,
  };
}

/** device_id, when given, must be the caller's own paired device
 *  (true when absent -- nothing to check -- or when it belongs to them). */
async function deviceBelongsToCaller(db: Db, userId: string, deviceId: string | undefined): Promise<boolean> {
  return deviceId === undefined || (await listDevices(db, userId)).some((device) => device.id === deviceId);
}

/** device_id must be the caller's own paired device (404) or, absent,
 *  the account needs at least one paired device (409 no_device); either way
 *  returns whether a live device is reachable (the 202/200 decision). Sends
 *  the error body and returns null when the request must stop here. */
async function resolveConversationDeviceScope(
  response: Response, db: Db, userId: string, deviceId: string | undefined, deviceSessions: DevicesRouterDeps['deviceSessions'],
): Promise<{ connected: boolean } | null> {
  const devices = await listDevices(db, userId);
  if (deviceId !== undefined) {
    if (!devices.some((device) => device.id === deviceId)) {
      sendError(response, 404, 'not_found');
      return null;
    }
    return { connected: deviceSessions.forDevice(deviceId) !== undefined };
  }
  if (devices.length === 0) {
    sendError(response, 409, 'no_device');
    return null;
  }
  return { connected: devices.some((device) => deviceSessions.forDevice(device.id) !== undefined) };
}

/** The conversation_id's title; null with none given. Sends the shared 404
 *  and returns undefined for an id that does not resolve. */
async function resolveConversationTitle(
  response: Response, db: Db, userId: string, conversationId: string | null,
): Promise<string | null | undefined> {
  if (conversationId === null) return null;
  const conversation = await getConversationSummary(db, userId, conversationId);
  if (conversation === null) {
    sendError(response, 404, 'not_found');
    return undefined;
  }
  return conversation.title;
}

/** The shared error mapping for both PUT routes below. */
function mapPointerError(response: Response, error: unknown): void {
  if (error instanceof ThreadSpaceMismatchError) {
    sendError(response, 400, 'invalid_request');
    return;
  }
  if (error instanceof StoreNotFoundError) {
    sendError(response, 404, 'not_found');
    return;
  }
  mapError(response, error);
}

/** A store outage must be loud, never a fake empty device list. */
function mapError(response: Response, error: unknown): void {
  if (error instanceof StoreError) {
    sendError(response, 500, 'store_error');
    return;
  }
  throw error;
}

function mapRenameError(response: Response, error: unknown): void {
  if (error instanceof DeviceNotFoundError) {
    // One generic body for unknown and other-account devices.
    sendError(response, 404, 'not_found');
    return;
  }
  mapError(response, error);
}

/** A UTC time for a file name: 2026-11-26T22:31:43.316Z is 20261126T223143Z. */
const fileStamp = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');

const NO_PRIVATE_CHAT = {
  ok: false, error: { code: 'no_private_chat', message: 'Selfies only go to your own chat with Bob.' },
} as const;

/** The body as a command, else its 400 code: an unknown name, or anything else off the strict schema. */
function parseControlCommand(body: unknown): { ok: true; command: DeviceControlCommandRequest } | { ok: false; code: 'unknown_command' | 'invalid_args' } {
  const parsed = DeviceControlCommandRequestSchema.safeParse(body);
  if (parsed.success) return { ok: true, command: parsed.data };
  const name = typeof body === 'object' && body !== null ? (body as { name?: unknown }).name : undefined;
  return { ok: false, code: CONTROL_COMMAND_NAMES.some((known) => known === name) ? 'invalid_args' : 'unknown_command' };
}

/** The caller's display name (`user_metadata.name` in the bearer the JWT guard already verified) for the box's
 *  remote notice; undefined when absent. The registry turns an email or nothing into "Someone". Never logged. */
function callerDisplayName(request: Request): string | undefined {
  const header = request.headers?.authorization ?? '';
  if (!header.startsWith('Bearer ')) return undefined;
  try {
    const name = (decodeJwt(header.slice('Bearer '.length)).user_metadata as { name?: unknown } | undefined)?.name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Sends one command to the box. take_selfie first mints the pending selfie for the box's active conversation,
 *  under the take_selfie tool's private-chat rule, and forgets it when the box surely never got it. A mirror start
 *  starts a fresh picture and a mirror stop takes the last one with it, so a stopped mirror leaves nothing to read. */
async function runControlCommand(
  db: Db, userId: string, deviceId: string, command: DeviceControlCommandRequest, by: string | undefined,
): Promise<ControlOutcome | typeof NO_PRIVATE_CHAT> {
  if (command.name !== 'take_selfie') {
    const outcome = await controlRegistry.send(userId, deviceId, command.name, command.args, by);
    if (outcome.ok && (command.name === 'mirror_start' || command.name === 'mirror_stop')) forgetMirrorFrame(deviceId);
    return outcome;
  }
  const active = await getActive(db, userId, { deviceId });
  const pended = pendSelfie({ userId, deviceId }, active?.conversationId);
  if ('refused' in pended) return NO_PRIVATE_CHAT;
  const outcome = await controlRegistry.send(userId, deviceId, 'take_selfie', { selfie_id: pended.selfieId }, by);
  // A timed-out box may still upload; the pending selfie expires on its own.
  if (!outcome.ok && outcome.error.code !== 'timeout') forgetSelfie(pended.selfieId);
  return outcome;
}

/** The settings PATCH 400 body: the offending fields, and why for mic_off false. */
function invalidSettings(issues: z.ZodError['issues']): { error: { code: 'invalid_request'; message?: string; fields: string[] } } {
  const fields = issues
    .flatMap((issue) => (issue.code === 'unrecognized_keys' ? issue.keys : [issue.path.join('.')]))
    .filter((field) => field !== '');
  const micOn = issues.some((issue) => issue.message === MIC_ON_BY_TOUCH);
  return { error: { code: 'invalid_request', ...(micOn ? { message: MIC_ON_BY_TOUCH } : {}), fields } };
}

function mapRevokeError(response: Response, error: unknown): void {
  if (error instanceof PairingNotFoundError) {
    // Already revoked, unknown, or another account's device.
    sendError(response, 404, 'not_found');
    return;
  }
  mapError(response, error);
}

export function createDevicesRouter({
  getDb,
  requireActiveSession,
  events,
  deviceSessions,
}: DevicesRouterDeps): Router {
  const router = Router();
  deviceSessions.rememberDb?.(getDb);

  /** The cleared pointer a getActive read reports, if it nulled a stale thread. */
  function readCleared(active: ActiveConversation | null): ClearedPointer | null {
    return active !== null && active.cleared ? { changedAt: active.changedAt, surface: active.surface } : null;
  }

  router.get('/', route({ mapError }, async ({ userId }, request, response) => {
    const db = await getDb();
    const devices = await listDevices(db, userId);
    const active = await getActive(db, userId);
    const space = await getActiveSpace(db, userId);
    // A stale id (archived, deleted, revoked) was nulled by this read: tell the
    // account's other surfaces, so a connected Cardputer drops it too.
    if (space !== null && space.cleared) {
      events.publish(userId, {
        type: 'active_space.changed', space_id: null, name: null, surface: 'web', changed_at: space.changedAt,
      });
      journal('v2.active_space_changed', { surface: 'web' });
    }
    publishCleared(events, userId, readCleared(active), undefined);
    const rows: DeviceSummary[] = [];
    for (const device of devices) rows.push(await deviceRow(db, userId, deviceSessions, device));
    const payload: DevicesResponse = {
      devices: rows,
      active_conversation:
        active && active.conversationId !== null && active.title !== null
          ? { id: active.conversationId, title: active.title }
          : null,
      active_space:
        space !== null && space.spaceId !== null && space.name !== null
          ? { id: space.spaceId, name: space.name }
          : null,
    };
    response.status(200).json(DevicesResponseSchema.parse(payload));
  }));

  // The owner's photo folders (row 40.4), registered before the /:id routes so "photo-folders" is never read as a device
  // id. Names and ids are the owner's content: returned, never journaled. Another account's folder is the one 404 body.
  router.get('/photo-folders', route({ mapError }, async ({ userId }, _request, response) => {
    response.json(PhotoFoldersResponseSchema.parse({ folders: await listPhotoFolders(await getDb(), userId) }));
  }));

  router.post('/photo-folders', route({ body: PhotoFolderCreateRequestSchema, mapError },
    async ({ body, userId }, _request, response) => {
      const result = await createPhotoFolder(await getDb(), userId, body.name);
      switch (result.status) {
        case 'created':
        case 'exists':
          response.status(result.status === 'created' ? 201 : 200).json(PhotoFolderCreateResponseSchema.parse({ folder: result.folder }));
          return;
        case 'limit':
          sendError(response, 409, 'limit');
          return;
        case 'invalid':
          sendError(response, 400, 'invalid_request');
          return;
        default: {
          const unhandled: never = result;
          throw new Error(`unhandled photo folder status: ${String((unhandled as { status: unknown }).status)}`);
        }
      }
    }));

  router.put('/photo-folders/slideshow', route({ body: PhotoFolderSlideshowSchema, mapError },
    async ({ body, userId }, _request, response) => {
      if (!(await setSlideshowFolder(await getDb(), userId, body.folder_id))) {
        sendError(response, 404, 'not_found');
        return;
      }
      response.json(PhotoFolderSlideshowSchema.parse({ folder_id: body.folder_id }));
    }));

  router.delete('/photo-folders/:folderId', route({ mapError }, async ({ userId }, request, response) => {
    if (!(await deletePhotoFolder(await getDb(), userId, String(request.params.folderId)))) {
      sendError(response, 404, 'not_found');
      return;
    }
    response.status(204).end();
  }));

  // Point the Cardputer context at a Space (or clear it). Only the JWT guard
  // applies, as for conversation activate. The store authorizes membership;
  // unknown, another account's and archived are one 404 body.
  router.put('/active-space', route({ body: ActiveSpaceRequestSchema, mapError: mapPointerError },
    async ({ body, userId }, _request, response) => {
      const { space_id: spaceId, device_id: deviceId }: ActiveSpaceRequest = body;
      const db = await getDb();
      if (!(await deviceBelongsToCaller(db, userId, deviceId))) {
        sendError(response, 404, 'not_found');
        return;
      }
      const { name } = await setWebActiveSpace(db, events, userId, spaceId, deviceId);
      response.status(200).json(
        ActiveSpaceResponseSchema.parse({
          active_space: spaceId !== null && name !== null ? { id: spaceId, name } : null,
        }),
      );
    }));

  // What the Cardputer talks in. A conversation id is "Use on Cardputer"; null
  // is "New conversation on Cardputer" (the next device turn creates one).
  // space_id is the space it works in (null: the main space). Both pointers move
  // in one transaction (docs/design/device-conversation.md). No paired device
  // is a 409 and writes nothing. A paired device that is offline gets the same
  // write and a 202 pending: its next welcome carries the stored pointers
  // (voice hello). Another account's ids are the one 404 body.
  router.put('/active-conversation', route({ body: ActiveConversationRequestSchema, mapError: mapPointerError },
    async ({ body, userId }, _request, response) => {
      const {
        conversation_id: conversationId, space_id: spaceId, thread_id: threadId, device_id: deviceId,
      }: ActiveConversationRequest = body;
      // A thread is pointed at by its device ref, conversation_id stays null.
      const ref = threadId === undefined ? conversationId : threadRef(threadId);
      const db = await getDb();
      const scope = await resolveConversationDeviceScope(response, db, userId, deviceId, deviceSessions);
      if (scope === null) return;
      const foundTitle = await resolveConversationTitle(response, db, userId, conversationId);
      if (foundTitle === undefined) return;
      const { title, name } = await setWebActiveConversation(db, events, userId, { ref, foundTitle, threadId, spaceId, deviceId });
      if (!scope.connected) {
        response.status(202).json(DeviceConversationPendingSchema.parse({ status: 'pending' }));
        return;
      }
      response.status(200).json(
        DeviceConversationResponseSchema.parse({
          active_conversation: ref !== null && title !== null ? { id: ref, title } : null,
          active_space: spaceId !== null && name !== null ? { id: spaceId, name } : null,
        }),
      );
    }));

  // Change a device's settings from the web. Merged and stored pending in one
  // locked transaction first, then pushed as device_control when the device is
  // connected; an offline device gets them after its next welcome. Pending
  // clears only when the device reports them back. Unknown, revoked and
  // other-account ids share one 404. A ring change for firmware that has never
  // reported the ring keys is refused (409): it could never apply; so is a
  // wake word for firmware that never reported one nor advertised cap 'wake_word'.
  // Hand-written: its 400 body lists the offending fields, and says why for
  // mic_off false (only a touch on the box turns the mic back on).
  router.patch('/:id/settings', async (request: Request, response: Response): Promise<void> => {
    const parsed = DeviceSettingsPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json(invalidSettings(parsed.error.issues));
      return;
    }
    const userId = request.account?.userId;
    if (!userId) {
      sendError(response, 401, 'invalid_token');
      return;
    }
    const deviceId = String(request.params.id);
    const patch = parsed.data;
    try {
      const db = await getDb();
      const stored = await patchDeviceSettings(db, userId, deviceId, patch, {
        wakeWordCap: liveWakeWordCap(deviceSessions, userId, deviceId),
        osSettingsCap: liveOsSettingsCap(deviceSessions, userId, deviceId),
      });
      if (stored === null) {
        sendError(response, 404, 'not_found');
        return;
      }
      if (typeof stored === 'string') {
        sendError(response, 409, stored);
        return;
      }
      const { os, ...settings } = stored;
      // The box's slideshow rebuilds on its next read, so a changed ambient setting shows at once.
      forgetAmbientFeed(deviceId);
      // The stored values for the keys this PATCH touched, not the raw body: a Silent under Mic off was stored false.
      const delivered = deviceSessions.sendDeviceControl(userId, deviceId, pendingOnly({ ...settings, ...os }, Object.keys(patch))) > 0;
      events.publish(userId, { type: 'device.changed', device_id: deviceId });
      webJournal('v2.device_settings_changed', { fields: Object.keys(patch).sort().join(','), delivered });
      response.status(200).json(DeviceSettingsResponseSchema.parse({
        id: deviceId, settings: withWakeWord(settings), ...osSettingsField(os, false), delivered, pending: true,
      }));
    } catch (error) {
      mapError(response, error);
    }
  });

  // "Recent": the turns this device spoke and the account's timers that fired
  // alongside them, newest first. Unknown, revoked and other-account ids share
  // one 404. The excerpts are the owner's own words: returned, never journaled
  // (the event carries the count only).
  router.get('/:id/activity', route({ query: DeviceActivityQuerySchema, mapError },
    async ({ query, userId }, request, response) => {
      const deviceId = String(request.params.id);
      const db = await getDb();
      const device = (await listDevices(db, userId)).find((candidate) => candidate.id === deviceId);
      if (device === undefined) {
        sendError(response, 404, 'not_found');
        return;
      }
      const items = await listDeviceActivity(db, userId, device, query.limit);
      journal('v2.device_activity_listed', { count: items.length });
      response.json(DeviceActivityResponseSchema.parse({ items }));
    }));

  // A notice card on one device (Announce and Test speaker on the Devices
  // page), through the same outbox as reminders and timers: sent now, or held
  // while the device is busy or in DND. Not connected is a 409 that queues
  // nothing; unknown, revoked and other-account ids share one 404. The title
  // and body are user text: sent, never journaled.
  router.post('/:id/announce', route({ body: DeviceAnnounceRequestSchema, mapError },
    async ({ body, userId }, request, response) => {
      const deviceId = String(request.params.id);
      const devices = await listDevices(await getDb(), userId);
      if (!devices.some((device) => device.id === deviceId)) {
        sendError(response, 404, 'not_found');
        return;
      }
      const { title, body: text, ring } = body;
      const outcome = deviceSessions.announceToDevice(userId, deviceId, {
        announce_id: `an_${randomUUID().replaceAll('-', '').slice(0, 20)}`,
        kind: 'notice',
        title,
        body: text ?? '',
        ring,
        expires_at: Date.now() + WEB_ANNOUNCE_TTL_MS,
      });
      journal('v2.device_announce', { outcome, ring });
      if (outcome === 'no_device') {
        sendError(response, 409, 'no_device');
        return;
      }
      response.status(202).json(DeviceAnnounceResponseSchema.parse({ status: outcome }));
    }));

  /** Whether the box is the caller's own paired device; else answers the one 404 body (unknown, revoked or
   *  another account's). */
  const callerOwns = async (response: Response, userId: string, deviceId: string): Promise<boolean> => {
    if (await deviceBelongsToCaller(await getDb(), userId, deviceId)) return true;
    sendError(response, 404, 'not_found');
    return false;
  };

  // The box's voice targets and phrases (its last ui_catalog), for the owner to see and later edit. Returned, never
  // journaled: labels and phrases may be the household's own words.
  router.get('/:id/voice-catalog', route({ mapError }, async ({ userId }, request, response) => {
    const deviceId = String(request.params.id);
    if (!(await callerOwns(response, userId, deviceId))) return;
    const entry = deviceSessions.forDevice(deviceId);
    const live = entry !== undefined && entry.userId === userId ? entry : undefined;
    const targets = (live?.session.uiCatalog ?? []).map(({ id, label, phrases, risk, value_risk: valueRisk }) => ({
      id, label, phrases, ...(risk === undefined ? {} : { risk }), ...(valueRisk === undefined ? {} : { value_risk: valueRisk }),
    }));
    const guest = live !== undefined && guestAtBox(live.session, socketHasCap(live.socket, 'os_settings'));
    response.json(DeviceVoiceCatalogResponseSchema.parse({ id: deviceId, connected: live !== undefined, guest, targets }));
  }));

  // The Bob box control channel (devices/control/): what the box last reported over its control socket, and
  // its latest diagnostics bundle.
  router.get('/:id/control', route({ mapError }, async ({ userId }, request, response) => {
    const deviceId = String(request.params.id);
    if (!(await callerOwns(response, userId, deviceId))) return;
    response.json(DeviceControlStateResponseSchema.parse(controlRegistry.snapshot(userId, deviceId)));
  }));

  // The box's log ring after a seq (logs_start streams into it). The lines are returned, never journaled.
  router.get('/:id/control/logs', route({ query: DeviceControlLogsQuerySchema, mapError }, async ({ query, userId }, request, response) => {
    const deviceId = String(request.params.id);
    if (!(await callerOwns(response, userId, deviceId))) return;
    response.json(DeviceControlLogsResponseSchema.parse(controlRegistry.logs(userId, deviceId, query.after)));
  }));

  // The latest diagnostics bundle (collect_diagnostics, kept 24 h) as a JSON download; 404 when there is none.
  router.get('/:id/control/diagnostics', route({ mapError }, async ({ userId }, request, response) => {
    const deviceId = String(request.params.id);
    if (!(await callerOwns(response, userId, deviceId))) return;
    const bundle = controlRegistry.diagnostics(userId, deviceId);
    if (bundle === null) {
      sendError(response, 404, 'not_found');
      return;
    }
    response.attachment(`bob-diagnostics-${deviceId}-${fileStamp(bundle.receivedAt)}.json`).send(bundle.json);
  }));

  // The box's latest mirrored frame (row 15.2): one picture per box, in memory, at most 5 s old, and only while the
  // box is mirroring. 204 before the first frame, after a stop or a quiet end and once the last one expires; a poll
  // that finds the same frame answers 304. Never journaled.
  router.get('/:id/mirror/frame', route({ mapError }, async ({ userId }, request, response) => {
    const deviceId = String(request.params.id);
    if (!(await callerOwns(response, userId, deviceId))) return;
    if (!controlRegistry.mirrorState(userId, deviceId).active) {
      response.status(204).end();
      return;
    }
    const frame = latestMirrorFrame(userId, deviceId);
    if (frame === null) {
      response.status(204).end();
      return;
    }
    const etag = `"${frame.seq}"`;
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ETag: etag });
    if (request.get('if-none-match') === etag) {
      response.status(304).end();
      return;
    }
    response.type('image/jpeg').send(frame.bytes);
  }));

  // One command to the box, answered with its ack within 10 s (else timeout; no control socket: offline). Always
  // 200 once the body parses and the box is the caller's; the journal has the name and outcome, never the args.
  router.post('/:id/control/commands', route({ mapError }, async ({ userId }, request, response) => {
    const parsed = parseControlCommand(request.body);
    if (!parsed.ok) {
      sendError(response, 400, parsed.code);
      return;
    }
    const deviceId = String(request.params.id);
    const db = await getDb();
    if (!(await deviceBelongsToCaller(db, userId, deviceId))) {
      sendError(response, 404, 'not_found');
      return;
    }
    const started = Date.now();
    const outcome = await runControlCommand(db, userId, deviceId, parsed.command, callerDisplayName(request));
    const ms = Date.now() - started;
    journal('v2.control_command', {
      device_id: deviceId, name: parsed.command.name, ok: outcome.ok, ...(outcome.ok ? {} : { code: outcome.error.code }), ms,
    });
    response.json(DeviceControlCommandResponseSchema.parse(outcome.ok ? { ...outcome, ms } : outcome));
  }));

  router.patch('/:id', route({ body: DeviceRenameRequestSchema, mapError: mapRenameError },
    async ({ body, userId }, request, response) => {
      const updated = await renameDevice(await getDb(), userId, String(request.params.id), body.name);
      events.publish(userId, { type: 'device.changed', device_id: updated.id });
      response.status(200).json(DeviceRenameResponseSchema.parse(updated));
    }));

  router.delete('/:id', requireActiveSession, route({ mapError: mapRevokeError },
    async ({ userId }, request, response) => {
      const deviceId = String(request.params.id);
      const db = await getDb();
      await revokeDevice(db, userId, deviceId);
      // The contract's revoke close: the device reconnects with its stored
      // token and is answered pairing_required {reason:'revoked'}. A Bob box's
      // control socket closes too, so it reconnects with its new token once re-paired.
      deviceSessions.closeDevice(deviceId, 4003, 'revoked');
      controlRegistry.closeDevice(deviceId, 4003, 'revoked');
      // A revoked box's last mirrored frame is nobody's to read again.
      forgetMirrorFrame(deviceId);
      events.publish(userId, { type: 'device.changed', device_id: deviceId });
      journal('v2.device_revoked', { device_id: deviceId });
      await notifySecurityEvent(db, userId, 'device_removed', deviceId, 1);
      response.status(204).end();
    }));

  return router;
}
