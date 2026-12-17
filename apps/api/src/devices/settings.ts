/** Device setting vocabularies shared by the settings store, the tools and the wire. */
import { z } from 'zod';
import { UiTargetIdSchema, uiText } from '../voice/protocol-base.ts';

export const DeviceModeSchema = z.enum(['ptt', 'wake', 'announce_only']);
export type DeviceMode = z.infer<typeof DeviceModeSchema>;

export const RingSoundSchema = z.enum(['classic', 'chime', 'pulse']);
export type RingSound = z.infer<typeof RingSoundSchema>;

/** The phrase the device wakes to: "Hey Bob", the only one (devices.wake_word's check still allows it). */
export const WakeWordSchema = z.enum(['bob']);
export type WakeWord = z.infer<typeof WakeWordSchema>;

// Bob OS settings (the Portal Bob box): set from the web or the box, stored in bob.devices.os_settings, sent in
// device_control only to a socket whose hello caps list 'os_settings'. The box reports the first four in device_state.
/** Bob's style in his replies. */
export const PersonalitySchema = z.enum(['cheerful', 'calm', 'playful', 'gentle']);
export type Personality = z.infer<typeof PersonalitySchema>;
/** What an alert banner shows: who and what, a private line, or full only for a recognised household member. */
const NotificationPrivacySchema = z.enum(['full', 'private', 'auto']);
export const AMBIENT_KINDS = ['photos', 'tasks', 'routines', 'timers', 'calendar'] as const;
/** A wall-clock time, 00:00..23:59. */
const ClockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const NightScheduleSchema = z.object({ schedule_on: z.boolean(), from: ClockTimeSchema, until: ClockTimeSchema }).strict();
/** The ambient slideshow: when it starts, how long a slide stays, and which kinds of slide it shows. */
const AmbientSettingsSchema = z.object({
  enabled: z.boolean(),
  start_after_s: z.number().int().min(30).max(3600),
  slide_s: z.number().int().min(5).max(120),
  kinds: z.array(z.enum(AMBIENT_KINDS)).max(AMBIENT_KINDS.length)
    .refine((kinds) => new Set(kinds).size === kinds.length, { message: 'kinds are unique' }),
}).strict();
export type AmbientSettings = z.infer<typeof AmbientSettingsSchema>;
/** When do-not-disturb ends (epoch ms, the box's own timer); null for no end time. */
export const DndUntilSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable();
/** Which photos the slideshow shows: Bob's own selfies only, or the owner's chat uploads too (opted into from the web). */
const AmbientPhotosSchema = z.enum(['selfies', 'selfies_and_chat']);
export type AmbientPhotos = z.infer<typeof AmbientPhotosSchema>;
/** Voice commands for the box's catalog targets: extra phrases per target id, and the targets voice may not reach.
 *  Never a default: it is shown and pushed only once set, and pushed only to a hello with cap 'voice_commands'. */
const VOICE_ALIAS_TARGETS_MAX = 64;
const VOICE_ALIAS_PHRASES_MAX = 5;
const VOICE_ALIAS_PHRASE_MAX = 40;
const VoiceCommandsSchema = z.object({
  aliases: z.record(UiTargetIdSchema, z.array(uiText(VOICE_ALIAS_PHRASE_MAX)).min(1).max(VOICE_ALIAS_PHRASES_MAX))
    .refine((aliases) => Object.keys(aliases).length <= VOICE_ALIAS_TARGETS_MAX, { message: 'too many aliased targets' }),
  disabled: z.array(UiTargetIdSchema).max(VOICE_ALIAS_TARGETS_MAX),
}).strict();
export const OsSettingsSchema = z.object({
  mic_off: z.boolean(),
  silent: z.boolean(),
  dnd_until: DndUntilSchema,
  personality: PersonalitySchema,
  night: NightScheduleSchema,
  notification_privacy: NotificationPrivacySchema,
  ambient: AmbientSettingsSchema,
  ambient_photos: AmbientPhotosSchema,
  voice_commands: VoiceCommandsSchema.optional(),
}).strict();
export type OsSettings = z.infer<typeof OsSettingsSchema>;
/** The Bob OS keys in their device_control order (after every older key). */
export const OS_SETTING_KEYS = Object.keys(OsSettingsSchema.shape) as Array<keyof OsSettings>;

// The Waveshare round board is Bob's body: its hello `board` or its paired `model` names it.
const BOB_BOARD = /^waveshare-/i;
const BOB_MODEL = /waveshare/i;
const BOB_MODEL_LABEL = 'Bob (Waveshare 1.85C)';

/** True for a Bob-brand device: a Waveshare board id (hello `board`) or model (pair_request `model`). */
export function isBobDevice(device: { model: string; board: string | null }): boolean {
  return (device.board !== null && BOB_BOARD.test(device.board)) || BOB_MODEL.test(device.model);
}

/** The model a hello board names, or null when the board does not name one (keep the paired model). */
export function modelForBoard(board: string | undefined): string | null {
  return board !== undefined && BOB_BOARD.test(board) ? BOB_MODEL_LABEL : null;
}

/** What the web app lists the device as: Bob's board gets Bob's label, others keep their paired model. */
export function deviceModelLabel(device: { model: string; board: string | null }): string {
  return isBobDevice(device) ? BOB_MODEL_LABEL : device.model;
}

/** The wake word a device shows when it has none stored or reported. Display only: never pushed. */
export const DEFAULT_WAKE_WORD: WakeWord = 'bob';

export const ANNOUNCE_TITLE_MAX = 28;
export const ANNOUNCE_BODY_MAX = 200;
