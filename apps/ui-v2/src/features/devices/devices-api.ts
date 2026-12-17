// Typed client for the device endpoints (/api/devices). v1 keeps this inline in
// its devices page; the shapes and status handling here are copied from it.
// Every call goes through fetchWithAuth, so a 401 refreshes the session once.

import { z } from 'zod';
import { fetchWithAuth } from '@/lib/auth/use-session';

/** How the device listens (#330): push-to-talk, wake word, or never. */
export type ListeningMode = 'ptt' | 'wake' | 'announce_only';

/** The built-in sound a timer or alarm rings with (#389). */
export type RingSound = 'classic' | 'chime' | 'pulse';

/** The phrase the device wakes to: "Hey Bob", the only one. */
type WakeWord = 'bob';

/** A device's stored settings (#327), as the server last acknowledged them.
 *  ring_seconds is how long a timer or alarm rings, 10..120 (#389); wake_word
 *  is the stored one, else the brand default. */
export type DeviceSettings = {
  volume: number;
  muted: boolean;
  mode: ListeningMode;
  dnd: boolean;
  ring_seconds: number;
  ring_sound: RingSound;
  wake_word: WakeWord;
};

/** What an alert on a Bob OS box shows: the message, or only that one came ('auto' waits for recognition). */
export type NotificationPrivacy = 'full' | 'private' | 'auto';

/** The Bob OS settings the web reads (the server sends more; only these are used here). */
export type OsSettings = {
  notification_privacy: NotificationPrivacy;
  personality: Personality;
  /** The box's mic is off: the web may set it (true) but never clear it (D31). Absent on an older server. */
  mic_off?: boolean;
  /** The box answers on screen only. Absent on an older server. */
  silent?: boolean;
  /** The idle slideshow (row 2.2): saved whole, never one field. Absent on an older server. */
  ambient?: AmbientSettings;
  /** Which photos the slideshow shows. Absent on an older server. */
  ambient_photos?: AmbientPhotos;
  /** Extra phrases per voice target and the targets voice may not reach; absent until first set (D-25.2-a). */
  voice_commands?: VoiceCommands;
};

/** The server's VoiceCommandsSchema: saved whole. */
export type VoiceCommands = { aliases: Record<string, string[]>; disabled: string[] };

/** One target on the box's screen that voice can reach, with the phrases the box knows for it. */
export type VoiceTarget = { id: string; label: string; phrases: string[]; risk?: 'confirm' };
/** GET /api/devices/:id/voice-catalog: what the live box sent; `guest` when it sends only its guest targets. */
export type VoiceCatalog = { connected: boolean; guest: boolean; targets: VoiceTarget[] };

/** Throws when it cannot be fetched. An older server without `guest` reads as not in guest mode. */
export async function getVoiceCatalog(deviceId: string): Promise<VoiceCatalog> {
  const response = await fetchWithAuth(`${devicePath(deviceId)}/voice-catalog`);
  if (!response.ok) throw new Error('voice_catalog_failed');
  const body = (await response.json()) as Partial<VoiceCatalog>;
  return { connected: body.connected === true, guest: body.guest === true, targets: body.targets ?? [] };
}

/** What a Bob OS box's slideshow shows, in the server's AMBIENT_KINDS order. */
export const AMBIENT_KINDS = ['photos', 'tasks', 'routines', 'timers', 'calendar'] as const;
export type AmbientKind = (typeof AMBIENT_KINDS)[number];
/** The server's AmbientSettingsSchema: strict, so a PATCH always sends every field. */
export type AmbientSettings = {
  enabled: boolean;
  /** Idle seconds before it starts, 30..3600. */
  start_after_s: number;
  /** Seconds per slide, 5..120. */
  slide_s: number;
  kinds: AmbientKind[];
};
export type AmbientPhotos = 'selfies' | 'selfies_and_chat';

/** How Bob talks on a Bob OS box (the server's PersonalitySchema). */
export type Personality = 'cheerful' | 'calm' | 'playful' | 'gentle';

/** A settings PATCH: any device setting and, for a Bob OS device, its OS settings. */
export type DeviceSettingsPatch = Partial<DeviceSettings> & Partial<OsSettings>;

/** What the connected device last reported; the extras are null when unknown. */
type DeviceLive = {
  connected: boolean;
  battery_pct: number | null;
  charging: boolean | null;
  fw_version: string | null;
};

export type Device = {
  id: string;
  name: string;
  model: string;
  paired_at: number;
  last_seen_at: number | null;
  connected?: boolean;
  settings: DeviceSettings;
  /** A web change the device has not confirmed yet (#327). */
  pending: boolean;
  /** The device's firmware takes settings from the web: it has reported them. */
  settings_supported: boolean;
  /** The firmware takes the ring settings: it has reported them (#389). */
  ring_settings_supported: boolean;
  /** The firmware takes the wake word: it reported one or its hello has cap wake_word. */
  wake_word_supported: boolean;
  live: DeviceLive;
  /** Present only for a Bob OS device (stored OS settings or a live hello with cap os_settings). */
  os_settings?: OsSettings;
  /** This device's own pointer (#900); null when it has none of its own, so
   *  it follows the account pointer. Absent on an older server response. */
  active_conversation_id?: string | null;
  active_space_id?: string | null;
};

/**
 * The one "is it online" rule every surface uses (row dot, header status,
 * offline notes, the pending-applied check): the server's live socket, as
 * GET /api/devices reports it in either field.
 */
export function isDeviceOnline(device: Pick<Device, 'connected' | 'live'>): boolean {
  return device.connected === true || device.live.connected;
}

/** The product name a person knows the device by, and the hardware behind it
 *  (shown once, under About). The server lists a Bob board as "Bob (Waveshare
 *  1.85C)"; anything else keeps its paired model and has no separate hardware. */
export function deviceProduct(model: string): { name: string; hardware: string | null } {
  const match = /^(.+?)\s*\((.+)\)$/.exec(model.trim());
  return match ? { name: match[1], hardware: match[2] } : { name: model, hardware: null };
}

/** "82%, charging", or "Unknown": the one battery wording (About, Remote control). */
export function batteryLevel({ percent, charging }: { percent: number | null; charging: boolean | null }): string {
  if (percent === null) return 'Unknown';
  return `${percent}%${charging === true ? ', charging' : ''}`;
}

type UpdateSettingsResult =
  | { ok: true; settings: DeviceSettings; os_settings?: OsSettings; delivered: boolean; pending: boolean }
  | { ok: false };

/**
 * PATCH /api/devices/:id/settings with only the changed fields. `delivered` is
 * false when the device is offline and gets them when it reconnects; `pending`
 * stays true until the device reports them back. Any refusal or network
 * failure is `ok: false`.
 */
export async function updateDeviceSettings(id: string, patch: DeviceSettingsPatch): Promise<UpdateSettingsResult> {
  try {
    const response = await fetchWithAuth(`${devicePath(id)}/settings`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify(patch),
    });
    if (!response.ok) return { ok: false };
    const body = (await response.json()) as { settings: DeviceSettings; os_settings?: OsSettings; delivered: boolean; pending: boolean };
    return { ok: true, settings: body.settings, os_settings: body.os_settings, delivered: body.delivered, pending: body.pending };
  } catch {
    return { ok: false };
  }
}

export type ActiveConversation = { id: string; title: string };

/** The Space a device's new conversations start in, as last acknowledged by the server. */
export type ActiveSpace = { id: string; name: string };

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function devicePath(id: string): string {
  return `/api/devices/${encodeURIComponent(id)}`;
}

/** Throws when the list cannot be fetched (non-2xx or network failure). */
export async function listDevices(): Promise<{
  devices: Device[];
  activeConversation: ActiveConversation | null;
  activeSpace: ActiveSpace | null;
}> {
  const response = await fetchWithAuth('/api/devices');
  if (!response.ok) throw new Error('list_failed');
  const body = (await response.json()) as {
    devices: Device[];
    active_conversation?: ActiveConversation | null;
    active_space?: ActiveSpace | null;
  };
  return {
    devices: body.devices,
    activeConversation: body.active_conversation ?? null,
    activeSpace: body.active_space ?? null,
  };
}

type SetActiveSpaceResult =
  | { ok: true; activeSpace: ActiveSpace | null }
  | { ok: false; reason: 'not_found' | 'failed' };

/**
 * PUT /api/devices/active-space. `not_found` is the server's one 404 for an
 * unknown, archived or no-longer-shared Space; any other refusal or a network
 * failure is `failed`. #900: an optional deviceId moves only that device's
 * own pointer; omitted, it moves the account pointer and every device follows.
 */
export async function setActiveSpace(spaceId: string | null, deviceId?: string): Promise<SetActiveSpaceResult> {
  try {
    const response = await fetchWithAuth('/api/devices/active-space', {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ space_id: spaceId, device_id: deviceId }),
    });
    if (response.status === 404) return { ok: false, reason: 'not_found' };
    if (!response.ok) return { ok: false, reason: 'failed' };
    const body = (await response.json()) as { active_space: ActiveSpace | null };
    return { ok: true, activeSpace: body.active_space };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

/**
 * Resolves true only for a 2xx response, false for any other status. A network
 * failure rejects, which the page treats differently from a refusal (v1 keeps
 * the rename box open on a thrown error but closes it on a non-2xx).
 */
export async function renameDevice(id: string, name: string): Promise<boolean> {
  const response = await fetchWithAuth(devicePath(id), {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name }),
  });
  return response.ok;
}

/** Resolves true only for the server's 204; anything else is a refusal. */
export async function revokeDevice(id: string): Promise<boolean> {
  const response = await fetchWithAuth(devicePath(id), { method: 'DELETE' });
  return response.status === 204;
}

// Bob box control channel v1 + v1.1 (the Portal's control service): its latest
// status, update, crashes, logs and diagnostics, and the commands it takes,
// through /api/devices/:id/control.

/** The box's latest `status` payload, as the control service reported it. */
export type ControlStatus = {
  app_version: string;
  version_code: number;
  bob_in_front: boolean;
  screen_on: boolean;
  /** Bob's playback volume, 0..10. */
  volume: number;
  battery: { percent: number | null; charging: boolean | null };
  permissions: { mic: 'granted' | 'denied'; camera: 'granted' | 'denied' };
  /** Both null when the box is not on Wi-Fi; level is 0..4. */
  wifi: { rssi_dbm: number | null; level: number | null };
};

/** The box's over-the-air update (v1.1): `ready` is verified and waits for a tap on the Portal's prompt.
 *  `unavailable` is a check that could not run (the server's release source is not set up yet, or the answer never
 *  came): never "up to date". */
export type UpdateState = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing' | 'installed' | 'failed' | 'unavailable';

/** The post-install health of the new build (row 27.1): still checking, well, or failed with one bounded reason. */
export type ControlHealth = { state: 'checking' | 'ok' | 'failed'; reason: 'welcome_timeout' | 'crash' | null };

/** The box's latest `update` payload; progress is 0..100 or null, the error message at most 120 chars. */
export type ControlUpdate = {
  state: UpdateState;
  current_version_code: number;
  target_version_code: number | null;
  target_version_name: string | null;
  progress: number | null;
  error: { code: string; message: string } | null;
  /** Row 27.1: the new build's health since it started; null when no install window runs (an older box sends none). */
  health: ControlHealth | null;
};

/** One crash record: the throwable's class name and its first frame in Bob's code ("" when none). */
export type ControlCrash = { at: string; process: 'ui' | 'control'; exception: string; frame: string };

/** Why a log stream ended, as the box reports it. */
export type LogStopReason = 'stopped' | 'time' | 'bytes' | 'error';

/**
 * `status` is the last one seen (null if none since the server started), even
 * while offline; crashes are newest first; diagnostics is the latest bundle the
 * server holds (24 h).
 */
export type DeviceControl = {
  online: boolean;
  last_seen: string | null;
  status: ControlStatus | null;
  crashes: ControlCrash[];
  update: ControlUpdate | null;
  diagnostics: { received_at: string; bytes: number } | null;
  logs: { streaming: boolean };
  /** Row 15.4: whether a remote session is open, and when the person at the box last tapped Stop. */
  remote: { active: boolean; stopped_at_box: string | null };
  /** Row 15.2: whether the box is mirroring, and at what fps (null when it is not). */
  mirror: { active: boolean; fps: number | null };
};

/** What the companion asks the box to do; take_selfie's id is minted by the server. */
export type ControlCommand =
  | { name: 'ping' | 'bring_to_front' | 'restart_bob' | 'take_selfie' | 'logs_stop' | 'collect_diagnostics' | 'check_update' | 'mirror_stop'; args: Record<string, never> }
  | { name: 'set_volume'; args: { volume: number } }
  | { name: 'screen'; args: { on: boolean } }
  | { name: 'logs_start'; args: { max_seconds: number; max_bytes: number } }
  | { name: 'mirror_start'; args: { fps: number } }
  /** Home, Back or Quick settings on the box: a ui_catalog target id. */
  | { name: 'go'; args: { target: string; value?: string } };

export type ControlErrorCode =
  | 'offline' | 'timeout' | 'no_private_chat' | 'stopped_at_box' | 'unknown_command' | 'invalid_args' | 'busy' | 'unsupported' | 'failed';

export type ControlReply =
  | { ok: true; result: { uptime_s?: number; volume?: number; screen_on?: boolean }; ms: number }
  | { ok: false; error: { code: ControlErrorCode; message?: string } };

/**
 * GET /api/devices/:id/control. Throws when it cannot be fetched (non-2xx or
 * network failure). A server from before v1.1 has no crashes, update,
 * diagnostics or logs: they read as none.
 */
export async function getControl(deviceId: string): Promise<DeviceControl> {
  const response = await fetchWithAuth(`${devicePath(deviceId)}/control`);
  if (!response.ok) throw new Error('control_failed');
  const body = (await response.json()) as Partial<DeviceControl> & Pick<DeviceControl, 'online' | 'last_seen' | 'status'>;
  return {
    ...body,
    crashes: body.crashes ?? [],
    update: body.update === null || body.update === undefined ? null : { ...body.update, health: body.update.health ?? null },
    diagnostics: body.diagnostics ?? null,
    logs: body.logs ?? { streaming: false },
    remote: body.remote ?? { active: false, stopped_at_box: null },
    mirror: body.mirror ?? { active: false, fps: null },
  };
}

/**
 * The lines after `after` (the server's own seq; pass `next` back), and whether
 * the stream still runs. `reason` is why the last stream ended (the box's own
 * enum), null before one has and for a box that reports none; an older server
 * does not send it at all.
 */
export type ControlLogs = {
  lines: Array<{ seq: number; text: string }>;
  streaming: boolean;
  next: number;
  reason?: LogStopReason | null;
};

/** GET /api/devices/:id/control/logs?after=<seq>. Throws when it cannot be fetched. */
export async function getControlLogs(deviceId: string, after: number): Promise<ControlLogs> {
  const response = await fetchWithAuth(`${devicePath(deviceId)}/control/logs?after=${after}`);
  if (!response.ok) throw new Error('logs_failed');
  return (await response.json()) as ControlLogs;
}

/**
 * GET /api/devices/:id/control/diagnostics, saved as its JSON file. The bearer
 * token rules out a plain link, so the file is saved from a blob (as the
 * account export does). False on any refusal or network failure.
 */
export async function downloadDiagnostics(deviceId: string): Promise<boolean> {
  try {
    const response = await fetchWithAuth(`${devicePath(deviceId)}/control/diagnostics`);
    if (!response.ok) return false;
    const blob = await response.blob();
    const fileName = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'bob-diagnostics.json';
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * POST /api/devices/:id/control/commands. The server's 200 is the box's answer
 * (or offline / timeout / no_private_chat); its 400 carries unknown_command or
 * invalid_args. Any other refusal or a network failure is `failed`.
 */
export async function sendControlCommand(deviceId: string, command: ControlCommand): Promise<ControlReply> {
  try {
    const response = await fetchWithAuth(`${devicePath(deviceId)}/control/commands`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(command),
    });
    if (response.ok || response.status === 400) {
      const body = (await response.json()) as ControlReply | { error: { code: ControlErrorCode } };
      return 'ok' in body ? body : { ok: false, error: body.error };
    }
  } catch {
    // Network failure: the same as any other refusal.
  }
  return { ok: false, error: { code: 'failed' } };
}

/**
 * GET /api/devices/:id/mirror/frame (row 15.2): the newest frame of the box's
 * live mirror, as a JPEG blob. `same` is the server's 304 for the ETag passed,
 * `none` its 204 (no frame yet, the mirror stopped, or the last one expired),
 * `failed` any refusal or network failure.
 */
export type MirrorRead =
  | { kind: 'frame'; blob: Blob; etag: string | null }
  | { kind: 'same' }
  | { kind: 'none' }
  | { kind: 'failed' };

export async function getMirrorFrame(deviceId: string, etag: string | null): Promise<MirrorRead> {
  try {
    const response = await fetchWithAuth(`${devicePath(deviceId)}/mirror/frame`, {
      cache: 'no-store',
      headers: etag === null ? undefined : { 'If-None-Match': etag },
    });
    if (response.status === 304) return { kind: 'same' };
    if (response.status === 204) return { kind: 'none' };
    if (!response.ok) return { kind: 'failed' };
    return { kind: 'frame', blob: await response.blob(), etag: response.headers.get('etag') };
  } catch {
    return { kind: 'failed' };
  }
}

/** One of the owner's photo folders (row 40.4); `slideshow` marks the one that feeds the Bob box slideshow. */
export type PhotoFolder = { id: string; name: string; photos: number; slideshow: boolean };

// The server's PhotoFoldersResponseSchema and PhotoFolderSlideshowSchema (apps/api/src/devices/http.ts),
// mirrored: the web cannot import the api package, so a reply off this shape counts as a failure.
const PhotoFoldersResponseSchema = z.object({
  folders: z.array(z.object({
    id: z.string().uuid(), name: z.string(), photos: z.number().int().min(0), slideshow: z.boolean(),
  }).strict()),
}).strict();
const PhotoFolderSlideshowSchema = z.object({ folder_id: z.string().uuid().nullable() }).strict();

/** GET /api/devices/photo-folders. Throws when it cannot be fetched or the reply is off the schema. */
export async function listPhotoFolders(): Promise<PhotoFolder[]> {
  const response = await fetchWithAuth('/api/devices/photo-folders');
  if (!response.ok) throw new Error('photo_folders_failed');
  return PhotoFoldersResponseSchema.parse(await response.json()).folders;
}

// The server's PhotoFolderCreateResponseSchema (apps/api/src/devices/http.ts), mirrored.
const PhotoFolderCreateResponseSchema = z.object({ folder: z.object({ id: z.string().uuid(), name: z.string() }).strict() }).strict();

/** How a POST /photo-folders ended: 201 created, 200 the owner already has that name, 409 full, 400 a bad name. */
export type CreatePhotoFolderResult = 'created' | 'exists' | 'limit' | 'invalid' | 'failed';

/** POST /api/devices/photo-folders. Never throws: a network failure or a reply off the schema is 'failed'. */
export async function createPhotoFolder(name: string): Promise<CreatePhotoFolderResult> {
  try {
    const response = await fetchWithAuth('/api/devices/photo-folders', {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name }),
    });
    if (response.status === 409) return 'limit';
    if (response.status === 400) return 'invalid';
    if (response.status !== 201 && response.status !== 200) return 'failed';
    PhotoFolderCreateResponseSchema.parse(await response.json());
    return response.status === 201 ? 'created' : 'exists';
  } catch {
    return 'failed';
  }
}

/** DELETE /api/devices/photo-folders/:id (204). The photos stay in the library. False on any failure. */
export async function deletePhotoFolder(folderId: string): Promise<boolean> {
  try {
    const response = await fetchWithAuth(`/api/devices/photo-folders/${encodeURIComponent(folderId)}`, { method: 'DELETE' });
    return response.status === 204;
  } catch {
    return false;
  }
}

/** PUT /api/devices/photo-folders/slideshow: null means all photos. False on any failure. */
export async function setSlideshowFolder(folderId: string | null): Promise<boolean> {
  try {
    const response = await fetchWithAuth('/api/devices/photo-folders/slideshow', {
      method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ folder_id: folderId }),
    });
    if (!response.ok) return false;
    PhotoFolderSlideshowSchema.parse(await response.json());
    return true;
  } catch {
    return false;
  }
}
