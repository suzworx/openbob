import { z } from 'zod';
import { DeviceModeSchema, DeviceVolumeSchema, RingSecondsSchema, RingSoundSchema, WakeWordSchema } from '../voice/protocol.ts';
import { ANNOUNCE_BODY_MAX, ANNOUNCE_TITLE_MAX, OsSettingsSchema } from './settings.ts';
import { OpaqueId } from '../platform/id-schemas.ts';
import {
  BOX_ERROR_CODES, CONTROL_COMMAND_PAYLOADS, ControlCrashListSchema, ControlMessageSchema, ControlResultSchema, ControlStatusPayloadSchema,
  ControlUpdatePayloadSchema, LOG_LINE_MAX, LOG_STOP_REASONS, MIRROR_FPS_MAX, MIRROR_FPS_MIN,
} from './control/protocol.ts';

/** The device's 8-char user code, as typed. */
export const PairLookupRequestSchema = z.object({ user_code: z.string().min(1).max(16) }).strict();

export const PairApproveRequestSchema = z
  .object({
    pairing_id: z.string().uuid(),
    name: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

export const PairDenyRequestSchema = z.object({ pairing_id: z.string().uuid() }).strict();

const DeviceIdSchema = z.string().uuid();

/** A conversation id ("cnv_...") or a space-thread ref ("thr_<uuid>"). */
export const ConversationIdSchema = z.string().min(1).max(100);

const DeviceSettingsSchema = z
  .object({
    volume: DeviceVolumeSchema,
    muted: z.boolean(),
    mode: DeviceModeSchema,
    dnd: z.boolean(),
    ring_seconds: RingSecondsSchema,
    ring_sound: RingSoundSchema,
    // The stored wake word, else the brand default (Bob's board or a heybob.xyz host: 'bob').
    wake_word: WakeWordSchema,
  })
  .strict();

/** What the connected device last reported; the extras are null when offline or unreported. */
const DeviceLiveSchema = z
  .object({
    connected: z.boolean(),
    battery_pct: z.number().int().min(0).max(100).nullable(),
    charging: z.boolean().nullable(),
    fw_version: z.string().min(1).max(16).nullable(),
  })
  .strict();

/** Why the web may turn a box's mic off but never back on. */
export const MIC_ON_BY_TOUCH = 'only a touch on the box turns the mic back on';

/** Any of the device settings and, for a Bob OS device (409 os_settings_unsupported otherwise), its OS settings:
 *  night and ambient as whole objects. mic_off is true or absent (MIC_ON_BY_TOUCH). */
export const DeviceSettingsPatchSchema = DeviceSettingsSchema
  .extend({ ...OsSettingsSchema.shape, mic_off: OsSettingsSchema.shape.mic_off.refine((off) => off, { message: MIC_ON_BY_TOUCH }) })
  .partial()
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, { message: 'send at least one setting' });

/** `pending` is always true: only the device's matching device_state confirms a change. `os_settings` (with the
 *  defaults filled in) only for a Bob OS device: one that has stored them or whose live hello has cap 'os_settings'. */
export const DeviceSettingsResponseSchema = z
  .object({
    id: z.string().uuid(), settings: DeviceSettingsSchema, os_settings: OsSettingsSchema.optional(), delivered: z.boolean(), pending: z.boolean(),
  })
  .strict();

const DeviceSummarySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(40),
    model: z.string().min(1).max(64),
    paired_at: z.number().int().positive(),
    last_seen_at: z.number().int().positive().nullable(),
    // A live socket in this server process right now.
    connected: z.boolean(),
    settings: DeviceSettingsSchema,
    // A web change the device has not confirmed with device_state yet.
    pending: z.boolean(),
    // The device has ever reported device_state, so its firmware understands device_control.
    settings_supported: z.boolean(),
    // The device has ever reported ring_seconds, so its firmware takes the ring keys.
    ring_settings_supported: z.boolean(),
    // The firmware takes wake_word: it has reported one, or its live hello has cap 'wake_word'.
    wake_word_supported: z.boolean(),
    // A Bob OS device's OS settings, the defaults filled in: present once it has stored them or while its live hello
    // has cap 'os_settings'; absent for every other device.
    os_settings: OsSettingsSchema.optional(),
    live: DeviceLiveSchema,
    // This device's own pointer, when it has one (else it follows the account's).
    active_conversation_id: OpaqueId.nullable().optional(),
    active_space_id: z.string().uuid().nullable().optional(),
  })
  .strict();

export const DevicesResponseSchema = z
  .object({
    devices: z.array(DeviceSummarySchema),
    active_conversation: z
      .object({ id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), title: z.string().min(1).max(200) })
      .strict()
      .nullable(),
    active_space: z.object({ id: z.string().uuid(), name: z.string().min(1).max(60) }).strict().nullable(),
  })
  .strict();

/** Null clears the pointer; a device_id moves only that device's own pointer. */
export const ActiveSpaceRequestSchema = z
  .object({ space_id: z.string().uuid().nullable(), device_id: DeviceIdSchema.optional() })
  .strict();

/** A thread_id needs conversation_id null and the thread's own space as space_id. */
export const ActiveConversationRequestSchema = z
  .object({
    conversation_id: ConversationIdSchema.nullable(),
    space_id: z.string().uuid().nullable(),
    thread_id: z.string().uuid().optional(),
    device_id: DeviceIdSchema.optional(),
  })
  .strict()
  .refine((body) => body.thread_id === undefined || (body.conversation_id === null && body.space_id !== null));

export const ActiveSpaceResponseSchema = z
  .object({
    active_space: z.object({ id: z.string().uuid(), name: z.string().min(1).max(60) }).strict().nullable(),
  })
  .strict();

export type ActiveSpaceRequest = z.infer<typeof ActiveSpaceRequestSchema>;
export type ActiveConversationRequest = z.infer<typeof ActiveConversationRequestSchema>;

export const DeviceRenameRequestSchema = z.object({ name: z.string().trim().min(1).max(40) }).strict();

export const DeviceRenameResponseSchema = z
  .object({ id: z.string().uuid(), name: z.string().min(1).max(40) })
  .strict();

export const DeviceAnnounceRequestSchema = z
  .object({
    kind: z.literal('notice'),
    title: z.string().min(1).max(ANNOUNCE_TITLE_MAX),
    body: z.string().max(ANNOUNCE_BODY_MAX).optional(),
    ring: z.boolean(),
  })
  .strict();

/** `held` while the device is busy or in DND. */
export const DeviceAnnounceResponseSchema = z.object({ status: z.enum(['sent', 'held']) }).strict();

export const DEVICE_ACTIVITY_MAX = 20;
export const HEARD_EXCERPT_MAX = 80;

export const DeviceActivityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(DEVICE_ACTIVITY_MAX).default(5),
}).strict();

const ActivityTurnFields = {
  kind: z.literal('turn'),
  at: z.number().int().nonnegative(),
  title: z.string(),
  // Shown to the owner, never journaled.
  heard_excerpt: z.string().max(HEARD_EXCERPT_MAX),
};

/** A timer rings every device, so it carries scope 'account', not a per-device claim. */
const DeviceActivityItemSchema = z.union([
  z.object({ ...ActivityTurnFields, conversation_id: z.string().min(1) }).strict(),
  z.object({ ...ActivityTurnFields, thread_id: z.string().uuid(), space_id: z.string().uuid() }).strict(),
  z.object({
    kind: z.literal('timer'),
    at: z.number().int().nonnegative(),
    label: z.string().nullable(),
    status: z.enum(['fired', 'dismissed']),
    scope: z.literal('account'),
  }).strict(),
]);

export const DeviceActivityResponseSchema = z.object({
  items: z.array(DeviceActivityItemSchema).max(DEVICE_ACTIVITY_MAX),
}).strict();

/** GET /api/devices/:id/control: the Bob box control socket's state. last_seen and status are null until the box
 *  has connected since the server started; offline keeps the last status seen, and the box's latest crashes and
 *  update report. diagnostics is the latest bundle (kept 24 h), logs whether a log stream runs. */
export const DeviceControlStateResponseSchema = z.object({
  online: z.boolean(),
  last_seen: z.iso.datetime().nullable(),
  status: ControlStatusPayloadSchema.nullable(),
  crashes: ControlCrashListSchema,
  update: ControlUpdatePayloadSchema.nullable(),
  diagnostics: z.object({ received_at: z.iso.datetime(), bytes: z.number().int().min(0) }).strict().nullable(),
  logs: z.object({ streaming: z.boolean() }).strict(),
  // Row 15.4: whether a remote session is open, and when the person at the box last tapped Stop (null once a new
  // command opens a session): the web shows "Stopped at the box".
  remote: z.object({ active: z.boolean(), stopped_at_box: z.iso.datetime().nullable() }).strict(),
  // Row 15.2: whether the box acked mirror_start and has not stopped since (fps null when it is not mirroring).
  // frames are read from GET /api/devices/:id/mirror/frame.
  mirror: z.object({ active: z.boolean(), fps: z.number().int().min(MIRROR_FPS_MIN).max(MIRROR_FPS_MAX).nullable() }).strict(),
}).strict();

/** GET /api/devices/:id/control/logs: the kept lines with a seq above `after` (default 0: all of them). */
export const DeviceControlLogsQuerySchema = z.object({ after: z.coerce.number().int().min(0).default(0) }).strict();

/** The box's last 2000 log lines, redacted, with a server seq that only rises for the box; `next` is the `after` to
 *  ask with next time (below the one asked when the server has restarted since: start over). `reason` is why the
 *  last stream ended (the box's own enum), null before one has and for a box that reports none. */
export const DeviceControlLogsResponseSchema = z.object({
  lines: z.array(z.object({ seq: z.number().int().min(1), text: z.string().max(LOG_LINE_MAX) }).strict()).max(2000),
  streaming: z.boolean(),
  reason: z.enum(LOG_STOP_REASONS).nullable(),
  next: z.number().int().min(0),
}).strict();

const COMMAND = CONTROL_COMMAND_PAYLOADS;

/** POST /api/devices/:id/control/commands: one command by name; take_selfie takes no args (the server mints its
 *  selfie id), logs_start's caps default to the contract's. An unknown name is 400 unknown_command, anything else
 *  off this schema 400 invalid_args. */
export const DeviceControlCommandRequestSchema = z.discriminatedUnion('name', [
  COMMAND.ping, COMMAND.bring_to_front, COMMAND.restart_bob,
  z.object({ name: z.literal('take_selfie'), args: z.object({}).strict() }).strict(),
  COMMAND.set_volume, COMMAND.screen, COMMAND.logs_start, COMMAND.logs_stop, COMMAND.collect_diagnostics, COMMAND.check_update,
  COMMAND.go, COMMAND.mirror_start, COMMAND.mirror_stop,
]);

/** The box's result with the round trip's ms, or why not: offline (no control socket), timeout (no ack in 10 s),
 *  no_private_chat (take_selfie with no private chat on the box), stopped_at_box (2 minutes after Stop at the box) or the\n *  box's own code. */
export const DeviceControlCommandResponseSchema = z.union([
  z.object({ ok: z.literal(true), result: ControlResultSchema, ms: z.number().int().min(0) }).strict(),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.enum([...BOX_ERROR_CODES, 'offline', 'timeout', 'no_private_chat', 'stopped_at_box']), message: ControlMessageSchema }).strict(),
  }).strict(),
]);

/** A local date ('2026-11-28') or local wall time ('2026-11-28T16:00') in the account's time zone. */
const LocalWhenSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/);

/** GET /v2/device/ambient: what a Bob box's slideshow shows, for the kinds its ambient settings enable (each other
 *  list is empty, every list when the slideshow is off). A kind whose read failed is left out: the box keeps the copy
 *  it has for that kind. Tasks: the open top-level tasks of the owner's private space,
 *  overdue and due today first, then by due date, undated last. Routines: today's routine results, newest first.
 *  Agenda: the next items within 24 hours, Bob's calendars and connected Google ones (asked only when the feed is built,
 *  2 s at most; Google down or slow leaves the agenda out, and a calendar waiting on its owner to reconnect or grant
 *  access leaves out only its own items). No timers: the box has them live over its socket
 *  (timers_state), and its timer slides count down from those. Photos: the newest messages flagged as photos of the
 *  owner's private chats that are not archived, newest first, by message id: Bob's selfies, and the owner's uploads
 *  once they opt in (ambient_photos selfies_and_chat); each is fetched from GET /v2/device/ambient/photo/:id. */
/** A card's title: one line of at most 80 characters, as devices/ambient.ts clips it (AMBIENT_TITLE_MAX). */
const CardTitleSchema = z.string().max(80);
export const AmbientFeedSchema = z.object({
  settings: OsSettingsSchema.shape.ambient,
  tasks: z.array(z.object({ id: z.string().min(1).max(64), title: CardTitleSchema, due: LocalWhenSchema.nullable(), overdue: z.boolean() }).strict()).max(8).optional(),
  routines: z.array(z.object({ title: CardTitleSchema, summary: z.string().max(140), at: z.number().int() }).strict()).max(3).optional(),
  agenda: z.array(z.object({ title: CardTitleSchema, start: LocalWhenSchema, all_day: z.boolean() }).strict()).max(3).optional(),
  photos: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), at: z.number().int() }).strict()).max(30).optional(),
}).strict();

/** GET /v2/device/ambient/photos: the box's Gallery, the photos its ambient_photos source allows whether or not the
 *  slideshow is on, newest first (devices/ambient.ts GALLERY_MAX); a guest at the box gets the owner's slideshow folder
 *  when one is chosen (with none the D31 rules stand), an empty list when a folder chosen during the visit was deleted or
 *  emptied (D-40.4-b4). Each is fetched from GET /v2/device/ambient/photo/:id. */
export const GalleryPhotosSchema = z.object({
  photos: z.array(AmbientFeedSchema.shape.photos.unwrap().element).max(60),
}).strict();

/** POST /v2/device/selfie: the selfie id the box's Camera app uploads its photo to (POST /v2/device/selfie/:selfieId). */
export const SelfieMintSchema = z.object({ selfie_id: z.string().min(1) }).strict();

export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;
export type DevicesResponse = z.infer<typeof DevicesResponseSchema>;
export type DeviceControlCommandRequest = z.infer<typeof DeviceControlCommandRequestSchema>;
