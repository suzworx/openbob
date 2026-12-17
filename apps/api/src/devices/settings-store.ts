/**
 * Per-device settings in columns of bob.devices, plus the caller's account
 * time zone. RLS limits rows to the caller's devices, so a foreign id reads as
 * null and a write to one is refused (no oracle). Writes also require
 * revoked_at IS NULL, which the devices update policy does not check. Each
 * write locks the row for its read-then-write, so concurrent writes never
 * lose a field.
 */
import { StoreError, withUser, type Db } from '../platform/db/db.ts';
import { jsonbParam } from '../platform/db/jsonb.ts';
import {
  AMBIENT_KINDS, modelForBoard, OS_SETTING_KEYS, OsSettingsSchema, type DeviceMode, type OsSettings, type RingSound, type WakeWord,
} from './settings.ts';

export type DeviceSettings = {
  volume: number;
  muted: boolean;
  mode: DeviceMode;
  dnd: boolean;
  ring_seconds: number;
  ring_sound: RingSound;
  /** Absent until the device reports one or the web picks one: the display default applies. */
  wake_word?: WakeWord;
};

/** The Bob OS keys a box reports in device_state; the rest are set from the web only. The one list: the device_state
 *  handler (voice/session-handlers.ts) reads a report's OS keys by it too. */
export const REPORTED_OS_KEYS = ['mic_off', 'silent', 'dnd_until', 'personality'] as const;
type ReportedOs = Partial<Pick<OsSettings, (typeof REPORTED_OS_KEYS)[number]>>;

/** Older firmware reports no ring keys and no wake word; only a Bob OS box reports the OS keys. */
type DeviceReport = Omit<DeviceSettings, 'ring_seconds' | 'ring_sound'>
  & Partial<Pick<DeviceSettings, 'ring_seconds' | 'ring_sound'>> & ReportedOs;

/** Settings plus, for a Bob OS device, its OS settings with the defaults filled in. */
type DeviceSettingsWithOs = DeviceSettings & { os?: OsSettings };

type StoredDeviceSettings = DeviceSettingsWithOs & {
  pendingPush: boolean; deviceReported: boolean; ringReported: boolean; wakeWordReported: boolean;
  /** The stored wake word is a web pick the device has not confirmed: the only wake word ever pushed. */
  wakeWordPending: boolean; updatedAt: number;
  /** The keys a web change left for the device to take: a resend sends these only (pendingOnly). */
  pendingKeys: string[];
};

type DeviceReportResult = {
  settings: DeviceSettings;
  pendingPush: boolean;
  /** The keys still pending after the report (kept_pending re-pushes only these). */
  pendingKeys: string[];
  ringReported: boolean;
  wakeWordPending: boolean;
  outcome: 'stored' | 'synced' | 'kept_pending' | 'device_override';
  changed: Array<keyof DeviceSettings | keyof OsSettings>;
  /** A Bob OS device's OS settings after the report (absent for every other device). */
  os?: OsSettings;
};

/** Firmware defaults. */
export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  volume: 6, muted: false, mode: 'ptt', dnd: false, ring_seconds: 30, ring_sound: 'classic',
};

/** Bob OS defaults: shown, and pushed with any stored change, until the web or the box sets a key. */
export const DEFAULT_OS_SETTINGS: OsSettings = {
  mic_off: false, silent: false, dnd_until: null, personality: 'cheerful',
  night: { schedule_on: true, from: '22:00', until: '07:00' },
  notification_privacy: 'full',
  ambient: { enabled: true, start_after_s: 120, slide_s: 10, kinds: [...AMBIENT_KINDS] },
  // Chat uploads stay private until the owner opts in from the web: the slideshow shows Bob's selfies only.
  ambient_photos: 'selfies',
};

const FIELDS = ['dnd', 'mode', 'muted', 'ring_seconds', 'ring_sound', 'volume', 'wake_word'] as const;
const PUSHED_FIELDS = FIELDS.filter((field) => field !== 'wake_word');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stored os_settings keys that still parse; a stray value never costs the others. A driver may hand jsonb back
 *  as text, so a string is decoded first. */
export function parseStoredOs(raw: unknown): Partial<OsSettings> {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const stored: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(OsSettingsSchema.shape)) {
    const parsed = schema.safeParse((value as Record<string, unknown>)[key]);
    // An optional key (voice_commands) parses as undefined when unset: it is not stored.
    if (parsed.success && parsed.data !== undefined) stored[key] = parsed.data;
  }
  return stored as Partial<OsSettings>;
}

/** The Bob OS keys of a settings patch or report, split from the rest. */
function splitOs<T extends Partial<OsSettings>>(input: T): { os: Partial<OsSettings>; rest: Omit<T, keyof OsSettings> } {
  const os: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (key in OsSettingsSchema.shape) os[key] = value;
    else rest[key] = value;
  }
  return { os: os as Partial<OsSettings>, rest: rest as Omit<T, keyof OsSettings> };
}

/** `{ os }` with the defaults filled in for a device with stored OS settings (or a live Bob OS box), else `{}`. */
function osField(stored: Partial<OsSettings>, osDevice = false): { os?: OsSettings } {
  return Object.keys(stored).length > 0 || osDevice ? { os: { ...DEFAULT_OS_SETTINGS, ...stored } } : {};
}

/** The OS keys whose shown value (stored, else the default) differs between two stored sets. */
function osChanged(before: Partial<OsSettings>, after: Partial<OsSettings>): Array<keyof OsSettings> {
  const shown = (os: Partial<OsSettings>): OsSettings => ({ ...DEFAULT_OS_SETTINGS, ...os });
  const [from, to] = [shown(before), shown(after)];
  return OS_SETTING_KEYS.filter((key) => JSON.stringify(from[key]) !== JSON.stringify(to[key]));
}

export function pickSettings(source: DeviceSettings): DeviceSettings {
  return {
    volume: source.volume, muted: source.muted, mode: source.mode, dnd: source.dnd,
    ring_seconds: source.ring_seconds, ring_sound: source.ring_sound,
    ...(source.wake_word !== undefined ? { wake_word: source.wake_word } : {}),
  };
}

/** The ring keys only once the firmware has reported them. The wake word only
 *  while it is an unconfirmed web pick (`wakeWordPending`): a reported or default
 *  wake word is never pushed. A Bob OS device's `os` settings go last, every key;
 *  pushDeviceControl drops the wake word for a socket without cap 'wake_word'
 *  and the OS keys for one without cap 'os_settings'. */
export function forFirmware(settings: DeviceSettings, ringReported: boolean, wakeWordPending = false, os?: OsSettings): DeviceReport & Partial<OsSettings> {
  const { ring_seconds, ring_sound, wake_word, ...rest } = pickSettings(settings);
  const wake = wakeWordPending && wake_word !== undefined ? { wake_word } : {};
  const ring = ringReported ? { ring_seconds, ring_sound } : {};
  return { ...rest, ...ring, ...wake, ...os };
}

/** The part of a firmware push a web change left pending: only its keys, never the whole stored set, so a resend
 *  never undoes what the device changed on its own (a Bob box muted while offline stays muted). A row pending from
 *  before its keys were kept (no keys) resends its whole set, as it did. */
export function pendingOnly<T extends Record<string, unknown>>(settings: T, keys: readonly string[]): Partial<T> {
  if (keys.length === 0) return settings;
  return Object.fromEntries(Object.entries(settings).filter(([key]) => keys.includes(key))) as Partial<T>;
}

type SettingsRow = {
  volume: unknown; muted: boolean; mode: DeviceMode; dnd: boolean; ring_seconds: unknown; ring_sound: RingSound;
  wake_word: WakeWord | null; pending_push: boolean; device_reported: boolean; ring_reported: boolean;
  wake_word_reported: boolean; wake_word_pending: boolean; os_settings: unknown; pending_keys: string[] | null; updatedAt: unknown;
};

/** settings_updated_at is null while none are stored (the columns hold their defaults). */
const SELECT_SETTINGS = `SELECT volume, muted, mode, dnd, ring_seconds, ring_sound, wake_word, pending_push, device_reported,
              ring_reported, wake_word_reported, wake_word_pending, os_settings, pending_keys,
              floor(extract(epoch from settings_updated_at) * 1000)::bigint AS "updatedAt"
         FROM bob.devices WHERE id = $1`;

function fromRow(row: SettingsRow): StoredDeviceSettings {
  return {
    volume: Number(row.volume), muted: row.muted, mode: row.mode, dnd: row.dnd,
    ring_seconds: Number(row.ring_seconds), ring_sound: row.ring_sound,
    ...(row.wake_word !== null ? { wake_word: row.wake_word } : {}),
    ...osField(parseStoredOs(row.os_settings)),
    pendingPush: row.pending_push, deviceReported: row.device_reported, ringReported: row.ring_reported,
    wakeWordReported: row.wake_word_reported, wakeWordPending: row.wake_word_pending, updatedAt: Number(row.updatedAt),
    pendingKeys: row.pending_push ? row.pending_keys ?? [] : [],
  };
}

type PatchRefusal = 'ring_unsupported' | 'wake_word_unsupported' | 'os_settings_unsupported';

/** Why a web change could never apply to this device's firmware, or null: ring keys before it reported them, a wake
 *  word before it reported one or advertised cap 'wake_word', Bob OS keys before it stored any or advertised cap
 *  'os_settings'. */
function patchRefusal(
  current: SettingsRow, patch: Partial<DeviceSettings>, osPatch: Partial<OsSettings>, options: { wakeWordCap?: boolean; osSettingsCap?: boolean },
): PatchRefusal | null {
  if ((patch.ring_seconds !== undefined || patch.ring_sound !== undefined) && current.ring_reported !== true) return 'ring_unsupported';
  if (patch.wake_word !== undefined && current.wake_word_reported !== true && options.wakeWordCap !== true) return 'wake_word_unsupported';
  const osDevice = Object.keys(parseStoredOs(current.os_settings)).length > 0 || options.osSettingsCap === true;
  return Object.keys(osPatch).length > 0 && !osDevice ? 'os_settings_unsupported' : null;
}

/** A Bob OS report against the stored OS settings: the stored and reported keys, and whether the report matches. */
function readOsReport(current: SettingsRow | undefined, report: DeviceReport): { stored: Partial<OsSettings>; reported: Partial<OsSettings>; matches: boolean } {
  const stored = current === undefined ? {} : parseStoredOs(current.os_settings);
  const reported = splitOs(report).os;
  const shown: OsSettings = { ...DEFAULT_OS_SETTINGS, ...stored };
  const matches = Object.entries(reported).every(([key, value]) => shown[key as keyof OsSettings] === value);
  return { stored, reported, matches };
}

function refused(name: string): (error: unknown) => never {
  return (error) => {
    throw new StoreError(`${name}: ${error instanceof Error ? error.name : 'refused'}`);
  };
}

/** The device's stored settings, or null when none are stored or it is not the caller's. */
export async function getDeviceSettings(db: Db, userId: string, deviceId: string): Promise<StoredDeviceSettings | null> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<SettingsRow>(SELECT_SETTINGS, [deviceId]);
    const row = rows[0];
    return row && row.updatedAt !== null ? fromRow(row) : null;
  });
}

/**
 * A web change, stored pending until the device's matching device_state
 * clears it. Null for an unknown, revoked or other account's device (one
 * 404); 'ring_unsupported' for a ring change the firmware cannot take;
 * 'wake_word_unsupported' for a wake word change when the firmware has never
 * reported one and its live hello (`wakeWordCap`) did not advertise one;
 * 'os_settings_unsupported' for a Bob OS key when the device has none stored
 * and its live hello (`osSettingsCap`) did not advertise cap 'os_settings'.
 * A Bob OS device's result carries `os`, its OS settings with the defaults filled in.
 */
export async function patchDeviceSettings(
  db: Db, userId: string, deviceId: string, patch: Partial<DeviceSettings & OsSettings>,
  options: { wakeWordCap?: boolean; osSettingsCap?: boolean } = {},
): Promise<DeviceSettingsWithOs | PatchRefusal | null> {
  if (!UUID_RE.test(deviceId)) return null;
  return withUser(db, userId, async (tx) => {
    const fail = refused('patchDeviceSettings');
    const current = (await tx.query<SettingsRow>(
      `${SELECT_SETTINGS} AND revoked_at IS NULL FOR UPDATE`, [deviceId],
    ).catch(fail))[0];
    if (!current) return null;
    const { os: osPatch, rest: legacyPatch } = splitOs(patch);
    const refusal = patchRefusal(current, legacyPatch, osPatch, options);
    if (refusal !== null) return refusal;
    const next = { ...pickSettings(fromRow(current)), ...legacyPatch };
    const nextOs = { ...parseStoredOs(current.os_settings), ...osPatch };
    // Both sides encode one rule: Silent is off while Mic off is on. The box (OsController) clears Silent on Mic off and
    // ignores Silent while the mic is off, so a stored Silent under Mic off would never sync. The web never sets mic_off=false (D31).
    if (nextOs.mic_off === true) nextOs.silent = false;
    // This change's keys join any still waiting from an earlier one: a resend sends them all, and only them.
    const pendingKeys = [...new Set([...fromRow(current).pendingKeys, ...Object.keys(legacyPatch), ...Object.keys(osPatch)])];
    const updated = await tx.query(
      `UPDATE bob.devices
          SET volume = $3, muted = $4, mode = $5, dnd = $6, ring_seconds = $7, ring_sound = $8, wake_word = $9,
              wake_word_pending = wake_word_pending OR $10, os_settings = ${jsonbParam('$11')}, pending_push = true,
              pending_keys = $12::text[], settings_updated_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
        RETURNING id`,
      [
        deviceId, userId, next.volume, next.muted, next.mode, next.dnd, next.ring_seconds, next.ring_sound, next.wake_word ?? null,
        legacyPatch.wake_word !== undefined, JSON.stringify(nextOs), pendingKeys,
      ],
    ).catch(fail);
    if (updated.length === 0) throw new StoreError('patchDeviceSettings: refused');
    return { ...next, ...osField(nextOs, options.osSettingsCap === true) };
  });
}

/**
 * A device report. With nothing pending it is the truth. With a web change
 * pending, an exact match clears it; a differing report keeps the pending
 * values when `keepPending` (the session still owes its one re-push) and
 * otherwise wins. A report without ring keys keeps the stored ring settings,
 * and one without a wake word keeps the stored wake word. A reported wake word
 * is the truth unless a web pick is pending (`wake_word_pending`); only then
 * does it take part in the match. A Bob OS box's reported OS keys (mic_off,
 * silent, dnd_until, personality) take part in the match and are stored like
 * the rest; its web-only OS keys keep their stored values.
 */
export async function setDeviceSettings(
  db: Db, userId: string, deviceId: string, report: DeviceReport, options: { keepPending: boolean },
): Promise<DeviceReportResult> {
  return withUser(db, userId, async (tx) => {
    const fail = refused('setDeviceSettings');
    const current = (await tx.query<SettingsRow>(`${SELECT_SETTINGS} FOR UPDATE`, [deviceId]).catch(fail))[0];
    const before = current ? pickSettings(fromRow(current)) : DEFAULT_DEVICE_SETTINGS;
    const reported: DeviceSettings = {
      volume: report.volume, muted: report.muted, mode: report.mode, dnd: report.dnd,
      ring_seconds: report.ring_seconds ?? before.ring_seconds, ring_sound: report.ring_sound ?? before.ring_sound,
    };
    const wakeWord = report.wake_word ?? before.wake_word;
    if (wakeWord !== undefined) reported.wake_word = wakeWord;
    const wakePending = current?.pending_push === true && current.wake_word_pending;
    const os = readOsReport(current, report);
    const matches = PUSHED_FIELDS.every((field) => before[field] === reported[field])
      && (!wakePending || before.wake_word === reported.wake_word) && os.matches;
    let outcome: DeviceReportResult['outcome'] = 'stored';
    if (current?.pending_push === true) outcome = matches ? 'synced' : options.keepPending ? 'kept_pending' : 'device_override';
    const next = outcome === 'kept_pending' ? before : reported;
    const pendingPush = outcome === 'kept_pending';
    const nextOs = pendingPush ? os.stored : { ...os.stored, ...os.reported };
    const wakeWordPending = pendingPush && wakePending;
    const ringReported = current?.ring_reported === true || report.ring_seconds !== undefined;
    const pendingKeys = pendingPush && current ? fromRow(current).pendingKeys : [];
    const rows = await tx.query<{ id: string }>(
      `UPDATE bob.devices
          SET volume = $3, muted = $4, mode = $5, dnd = $6, ring_seconds = $7, ring_sound = $8,
              pending_push = $9, device_reported = true, ring_reported = ring_reported OR $10,
              wake_word = $11, wake_word_reported = wake_word_reported OR $12, wake_word_pending = $13,
              os_settings = ${jsonbParam('$14')}, pending_keys = $15::text[], settings_updated_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
        RETURNING id`,
      [
        deviceId, userId, next.volume, next.muted, next.mode, next.dnd, next.ring_seconds, next.ring_sound, pendingPush, ringReported,
        next.wake_word ?? null, report.wake_word !== undefined, wakeWordPending, JSON.stringify(nextOs), pendingKeys,
      ],
    ).catch(fail);
    // Same message the old RLS refusal produced (the contract snapshot pins it).
    if (rows.length === 0) throw new StoreError('setDeviceSettings: PostgresError');
    const changed = [...FIELDS.filter((field) => before[field] !== next[field]), ...osChanged(os.stored, nextOs)].sort();
    return { settings: next, pendingPush, pendingKeys, ringReported, wakeWordPending, outcome, changed, ...osField(nextOs) };
  });
}

/** Stores the model a hello board names (Bob's Waveshare) over the paired one:
 *  older firmware paired a Waveshare as "M5Stack Cardputer". Other boards keep it. */
export async function refreshModelFromBoard(db: Db, userId: string, deviceId: string, board: string | undefined): Promise<void> {
  const model = modelForBoard(board);
  if (model === null) return;
  await withUser(db, userId, (tx) => tx.query(
    'UPDATE bob.devices SET model = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL AND model IS DISTINCT FROM $1',
    [model, deviceId, userId],
  ));
}

/** The caller's own IANA time zone from their auth user_metadata, or null when unset. */
export async function getAccountTimeZone(db: Db, userId: string): Promise<string | null> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<{ zone: string | null }>(`SELECT bob_private.account_time_zone() AS zone`);
    return rows[0]?.zone ?? null;
  });
}
