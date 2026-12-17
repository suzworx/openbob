/**
 * Wire contract for the v2 cardputer protocol: Zod DTOs for client and server
 * control messages, protocol constants, the OLX2 PCM frame codec, and session
 * types. The authoritative reference for both the server and device firmware.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { EXPRESS_EMOTIONS, EXPRESS_MAX_SECONDS, riskFor as aiRiskFor, type ExpressEmotion, type UiRisk } from '@bob/ai/express';
import type { RawData } from 'ws';
import type { ChatMessage } from '../conversations/chat-message.ts';
import { CAPTION_MAX, SOURCE_MAX } from '../devices/pictures/limits.ts';
import {
  clipLabel, clipTail, DeviceHealthSchema, EnvelopeSchema, FirmwareVersionSchema, OpaqueIdSchema, uiText, UiTargetIdSchema, UiValueSchema, V2_VERSION,
} from './protocol-base.ts';
import {
  CheckUpdateDtoSchema, LastOtaSchema, OtaBoardSchema, OtaOfferSchema, OtaProgressDtoSchema, UpdateOfferDtoSchema,
} from './protocol-ota.ts';
export { otaOfferWire, type OtaOfferWire } from './protocol-ota.ts';
import { TurnTimingDtoSchema } from './protocol-timing.ts';
export { type TurnTimingDto } from './protocol-timing.ts';
import {
  ANNOUNCE_BODY_MAX, ANNOUNCE_TITLE_MAX, DeviceModeSchema, DndUntilSchema, OS_SETTING_KEYS, OsSettingsSchema, PersonalitySchema, RingSoundSchema,
  WakeWordSchema, type OsSettings,
} from '../devices/settings.ts';

// Domain types the protocol is built on; re-exported so wire importers keep one entry point.
export { type ChatMessage } from '../conversations/chat-message.ts';
export { DeviceModeSchema, RingSoundSchema, WakeWordSchema } from '../devices/settings.ts';

export const V2_PROTOCOL = 'bob.v2' as const;
export { V2_VERSION, FirmwareVersionSchema } from './protocol-base.ts';
export const V2_PATH = '/v2/cardputer' as const;
export const PCM16_16K_MONO_FORMAT = 1 as const;
export const MP3_16K_MONO_FORMAT = 2 as const;
type FormatId = typeof PCM16_16K_MONO_FORMAT | typeof MP3_16K_MONO_FORMAT;
export const PCM16_16K_MONO_RATE_HZ = 16_000;
export const CONTROL_LIMIT_BYTES = 1024;
export const AUDIO_HEADER_BYTES = 20;
export const AUDIO_PAYLOAD_LIMIT_BYTES = 4096;
export const INITIAL_CREDIT_BYTES = 16 * 1024;
// Max conversations in a device `conversations` reply (device RAM bound).
export const CONVERSATIONS_LIST_CAP = 10;
// Max Spaces in a device `spaces` reply (device RAM bound).
export const SPACES_LIST_CAP = 10;
// Bounds the accumulated uplink PCM while the turn is processed (~31 s of
// 16 kHz mono PCM16). The device-side PTT cap is 6 s in the baseline firmware.
export const ACCUMULATE_MAX_BYTES = 1_000_000;
export const DOWNLINK_FRAME_BYTES = 320; // 10 ms PCM16 at 16 kHz mono.
export const DOWNLINK_MP3_CHUNK_BYTES = 1024; // Compressed downlink chunk size.
export const MAX_DOWNLINK_MP3_BYTES = 3 * 1024 * 1024; // ~30 s of MP3 at 128 kbps mono, or minutes at lower bitrates.

const V2ErrorCodeSchema = z.enum([
  'BAD_MESSAGE',
  'BAD_AUDIO',
  'STATE_VIOLATION',
  'FRAME_TOO_LARGE',
  'SEQUENCE_GAP',
  'QUEUE_FULL',
  'INTERNAL',
  'CONVERSATION_NOT_FOUND',
  'UNPAIRED',
  'PAIRING_RATE_LIMITED',
  'SPACE_NOT_FOUND',
  'UPDATE_REQUIRED',
]);
export type V2ErrorCode = z.infer<typeof V2ErrorCodeSchema>;

const StatusStageSchema = z.enum(['thinking', 'speaking', 'idle']);
export type StatusStage = z.infer<typeof StatusStageSchema>;

/** hello's fw_version after Zod rejected the device's value: the hello itself stands. */
const INVALID_FW_VERSION = 'invalid' as const;
/** Capability tokens a firmware advertises in hello; unknown tokens are kept (newer firmware). */
// 18 for the `picture_ask` cap (plan 42.1 B1/B2): a ceiling on a hostile or buggy box, not a target for a real one (the
// frozen released copy in tests/compat/released-schemas.ts stays 16 until a release regenerates it). The Bob box's own
// hello already lists 17 caps, so the box's 18th (`picture_ask`) needs this ceiling raised first: a lower ceiling would
// drop the whole list and silently disable every cap for that hello.
const FW_CAPS_MAX = 18;
const FirmwareCapSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export type FirmwareCap = 'device_control' | 'announce' | 'reply_text' | 'timers_state' | 'ota' | 'turn_conversation' | 'assistant_name' | 'express' | 'scene' | 'turn_timing' | 'wake_word' | 'end_of_turn' | 'selfie'
  | 'transcript' | 'ui' | 'ui_result' | 'os_settings' | 'typed_turn' | 'voice_commands' | 'pair_resume' | 'picture'
  // `game` gates the `game` message below: the box advertises it in hello, and the server sends the message only to a
  // socket whose hello listed it. Unknown caps are kept, so an older box never gets one.
  | 'game'
  // `picture_ask` gates the box's local picture-ask control below: the box sends it only after a welcome that answered
  // picture_ask: true, and the server accepts one only from a socket whose hello listed it.
  | 'picture_ask';

const HelloDtoSchema = EnvelopeSchema.extend({
  type: z.literal('hello'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  // fw_version and caps are optional (older firmware sends neither) and never
  // fail the hello: a bad version reads as INVALID_FW_VERSION, bad caps as absent.
  // Unknown keys are stripped, not refused: a strict hello turned every newer
  // firmware field into BAD_MESSAGE with no welcome.
  payload: z.object({
    format_id: z.union([z.literal(PCM16_16K_MONO_FORMAT), z.literal(MP3_16K_MONO_FORMAT)]),
    fw_version: FirmwareVersionSchema.optional().catch(INVALID_FW_VERSION),
    caps: z.array(FirmwareCapSchema).max(FW_CAPS_MAX).optional().catch(undefined),
    board: OtaBoardSchema.optional().catch(undefined),
    last_ota: LastOtaSchema.optional().catch(undefined),
    ota_slot: z.union([z.literal(0), z.literal(1)]).optional().catch(undefined),
  }).strip(),
});
/** A typed turn's words: one short request, as long as the screen's heard line. */
const TYPED_TEXT_MAX = 200;
const TurnStartDtoSchema = EnvelopeSchema.extend({
  type: z.literal('turn_start'),
  turn_ref: OpaqueIdSchema,
  seq: z.undefined().optional(),
  // conversation_id: the device's active conversation (the picker's id,
  // a conversation or thread ref). Optional: older firmware omits it. It only
  // correlates the turn, and only after the server checks the account can open it.
  // Firmware sends it only after a welcome with turn_conversation: true.
  payload: z.object({
    conversation_id: OpaqueIdSchema.optional(),
    // A bounded presentation preference, only after welcome acknowledges it.
    assistant_name: z.enum(['bob']).optional(),
    // A typed turn, only after welcome acknowledges typed_turn: the words a tap on the box speaks for the person
    // ("Let's play Animal Riddles"). They stand in for the transcript (turn_end follows with no audio); never journaled.
    text: z.string().trim().min(1).max(TYPED_TEXT_MAX).regex(/^[^\u0000-\u001f\u007f]+$/).optional(),
    // A Games tile's game or preset id (list_games), only beside `text`: the turn's one model call must start exactly
    // it (start_game). An id the server does not know is ignored and the words alone start the turn (plan 42.9).
    game: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional(),
  }).strict(),
});
const TurnEndDtoSchema = EnvelopeSchema.extend({
  type: z.literal('turn_end'),
  turn_ref: OpaqueIdSchema,
  seq: z.number().int().nonnegative(),
  payload: z.object({}).strict(),
});
// The box's own confident picture ask (plan 42.1 B1/B2), heard while the person speaks in a turn. A hint, never
// authority: the server starts a speculative show_picture flow for it, and only the final transcript or the model's
// own show_picture call may put a picture on screen (A7). Sent only after a welcome that answered picture_ask: true.
// `query` shares cleanQuery's 60-code-point subject bound (the wire counts UTF-16 units, a stricter bound).
const PICTURE_ASK_QUERY_MAX = 60;
const PictureAskDtoSchema = EnvelopeSchema.extend({
  type: z.literal('picture_ask'),
  turn_ref: OpaqueIdSchema,
  seq: z.undefined().optional(),
  payload: z.object({ query: z.string().min(1).max(PICTURE_ASK_QUERY_MAX) }).strict(),
});
const CancelDtoSchema = EnvelopeSchema.extend({
  type: z.literal('cancel'),
  turn_ref: OpaqueIdSchema.optional(),
  seq: z.undefined().optional(),
  payload: z.object({}).strict(),
});
const PongDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pong'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({}).strict(),
});
const ListConversationsDtoSchema = EnvelopeSchema.extend({
  type: z.literal('list_conversations'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({}).strict(),
});
const SelectConversationDtoSchema = EnvelopeSchema.extend({
  type: z.literal('select_conversation'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ conversation_id: OpaqueIdSchema }).strict(),
});
// Clears the account's active-conversation pointer; the next device turn
// creates the conversation. request_id makes a retry idempotent.
const NewConversationDtoSchema = EnvelopeSchema.extend({
  type: z.literal('new_conversation'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ request_id: OpaqueIdSchema }).strict(),
});
// The Space picker. A Space id is the store's uuid; null clears the
// account's active-Space pointer.
const ListSpacesDtoSchema = EnvelopeSchema.extend({
  type: z.literal('list_spaces'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({}).strict(),
});
const SelectSpaceDtoSchema = EnvelopeSchema.extend({
  type: z.literal('select_space'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ space_id: z.string().uuid().nullable() }).strict(),
});
export const PairRequestDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pair_request'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({
    model: z.string().min(1).max(64),
    fw_version: z.string().min(1).max(32),
    claim: z.string().regex(/^[0-9a-f]{32}$/),
    resume: z.string().uuid().optional(),
  }).strict(),
});

// `mode` and the 0..10 volume are shared by
// device_state (device -> server) and device_control (server -> device).
export const DeviceVolumeSchema = z.number().int().min(0).max(10);
// How long a timer or alarm rings before it counts as missed, and with which built-in sound.
const RING_SECONDS_MIN = 10;
const RING_SECONDS_MAX = 120;
export const RingSecondsSchema = z.number().int().min(RING_SECONDS_MIN).max(RING_SECONDS_MAX);
// Ring firmware always sends both ring keys; older firmware sends neither.
const DeviceStatePayloadSchema = z.object({
  volume: DeviceVolumeSchema,
  muted: z.boolean(),
  mode: DeviceModeSchema,
  dnd: z.boolean(),
  ring_seconds: RingSecondsSchema.optional(),
  ring_sound: RingSoundSchema.optional(),
  // Firmware with cap 'wake_word' reports its wake word; a value outside the
  // server's two reads as absent, never costing the report.
  wake_word: WakeWordSchema.optional().catch(undefined),
  // Bob OS firmware (cap 'os_settings', after a welcome that answered os_settings: true) also reports these; a
  // personality outside the server's four reads as absent, never costing the report.
  mic_off: z.boolean().optional(),
  silent: z.boolean().optional(),
  dnd_until: DndUntilSchema.optional(),
  personality: PersonalitySchema.optional().catch(undefined),
  // A Bob OS box in guest mode (a visitor may use timers, music and photos, nothing of the household's) says so on
  // every report; absent means no guest. Live on the session only, never a stored setting (turn/guest.ts).
  guest: z.boolean().optional(),
  // A Bob OS box whose camera is held off (its Camera switch, or privacy) says so on every report: the turn then offers
  // no take_selfie (voice/tool-providers.ts). Live on the session only, never a stored setting.
  camera_off: z.boolean().optional(),
  battery_pct: z.number().int().min(0).max(100).nullable(),
  charging: z.boolean().nullable(),
  fw_version: z.string().min(1).max(16),
  ...DeviceHealthSchema.shape,
}).strict().refine(
  (payload) => (payload.ring_seconds === undefined) === (payload.ring_sound === undefined),
  { message: 'device_state carries both ring keys or neither' },
);
type DeviceState = z.infer<typeof DeviceStatePayloadSchema>;
// The device's live settings, sent after welcome and on every local change.
const DeviceStateDtoSchema = EnvelopeSchema.extend({
  type: z.literal('device_state'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: DeviceStatePayloadSchema,
});
// An announce_id is at most 60 chars so `ann_<announce_id>` stays an OpaqueId.
const AnnounceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,60}$/);
// Missed = the ring ran its full ring_seconds with no dismiss.
const AnnounceActionSchema = z.enum(['played', 'dismissed', 'snoozed', 'missed']);
const AnnounceAckDtoSchema = EnvelopeSchema.extend({
  type: z.literal('announce_ack'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ announce_id: AnnounceIdSchema, action: AnnounceActionSchema }).strict(),
});

const DeviceLogCounter = z.number().int().min(0).max(0xffff_ffff);
/** Diagnostics are enum + numbers, never the firmware's free-form journal. */
const DeviceLogDtoSchema = EnvelopeSchema.extend({
  type: z.literal('device_log'),
  seq: z.undefined().optional(),
  payload: z.object({
    event: z.enum(['welcome_accepted', 'turn_started', 'turn_ended', 'playback_started', 'turn_cancelled', 'server_error', 'capture_failed', 'downlink_stalled', 'audio_down_seq_gap']),
    uptime_ms: DeviceLogCounter,
    heap_free: DeviceLogCounter,
    heap_largest: DeviceLogCounter,
  }).strict(),
});

// Bob OS voice navigation. A device with cap 'ui' sends its catalog (every target a person can reach by touch) after
// a welcome that answered ui: true, and whenever it changes; the server keeps the latest per session and the
// device_ui tool sends `ui` for one of its targets. It is the one message allowed past CONTROL_LIMIT_BYTES.
// The box is the authority on its shape (apps/android Catalog.wire(); tests/contract/android-ui-catalog.test.ts).
export const UI_CATALOG_LIMIT_BYTES = 6 * 1024;
/** none: act at once; confirm: confirm card, act on a yes or a tap; touch_only: voice never acts, only a tap. */
const UiRiskSchema = z.enum(['none', 'confirm', 'touch_only']) satisfies z.ZodType<UiRisk>;
const UI_VALUE_RISK_MAX_ENTRIES = 16;
const UiTargetSchema = z.object({
  id: UiTargetIdSchema,
  label: uiText(40),
  phrases: z.array(uiText(60)).max(16),
  // Only on a target that asks first: the device shows a confirm card, and acts only on a yes (device_ui confirmed:
  // true) or a tap. Absent: the device acts at once.
  risk: z.literal('confirm').optional(),
  // The values it takes, as the box describes them for the model: '0..10', '1..720 minutes|on|off|morning', '<app>'.
  value: uiText(80).optional(),
  // Per-value risk, overriding `risk` for the values it lists (privacy: on 'none', off 'touch_only'); keys are values
  // as UiValueSchema bounds them, or the box's placeholder ('<name>'). Read it only through riskFor.
  value_risk: z.record(UiValueSchema, UiRiskSchema)
    .refine((map) => Object.keys(map).length <= UI_VALUE_RISK_MAX_ENTRIES, { message: 'too many value_risk entries' })
    .optional(),
}).strict();
export type UiTarget = z.infer<typeof UiTargetSchema>;

/** How a target acts on `value`: the one rule in @bob/ai (device_ui reads it too), typed for a parsed target. */
export function riskFor(target: UiTarget, value: string | undefined): UiRisk {
  return aiRiskFor(target, value);
}

const UiCatalogDtoSchema = EnvelopeSchema.extend({
  type: z.literal('ui_catalog'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ targets: z.array(UiTargetSchema).max(64) }).strict()
    .refine((payload) => new Set(payload.targets.map((target) => target.id)).size === payload.targets.length, { message: 'target ids are unique' }),
});

// The box's answer to one `ui` command: whether the move landed, and when it did not, a short line the model can say
// ("Volume is already at ten."). Sent after each `ui` by a box with cap `ui_result`; the session settles the waiting device_ui call (D-24.1-d).
export const UI_RESULT_LINE_MAX = 120;
const UiResultDtoSchema = EnvelopeSchema.extend({
  type: z.literal('ui_result'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ target: UiTargetIdSchema, ok: z.boolean(), line: uiText(UI_RESULT_LINE_MAX).optional() }).strict(),
});

export const ClientControlDtoSchema = z.discriminatedUnion('type', [
  HelloDtoSchema,
  DeviceStateDtoSchema, DeviceLogDtoSchema, TurnTimingDtoSchema,
  AnnounceAckDtoSchema,
  TurnStartDtoSchema,
  TurnEndDtoSchema,
  PictureAskDtoSchema,
  CancelDtoSchema,
  PongDtoSchema,
  ListConversationsDtoSchema,
  SelectConversationDtoSchema,
  NewConversationDtoSchema,
  ListSpacesDtoSchema,
  SelectSpaceDtoSchema,
  PairRequestDtoSchema,
  CheckUpdateDtoSchema,
  OtaProgressDtoSchema,
  UiCatalogDtoSchema,
  UiResultDtoSchema,
]);
export type ClientControlDto = z.infer<typeof ClientControlDtoSchema>;

const DeviceRefSchema = z.object({ id: z.string().uuid(), name: z.string().min(1).max(40) }).strict();
const ActiveConversationRefSchema = z.object({
  id: OpaqueIdSchema.nullable(),
  title: z.string().min(1).max(64).nullable(),
}).refine((payload) => (payload.id === null) === (payload.title === null), {
  message: 'id and title must both be null or both be set',
}).strict();
// A Space as the device sees it. `name` (never `title`) is the store's
// 1..60-char Space name.
const SpaceIdSchema = z.string().uuid();
const SpaceNameSchema = z.string().min(1).max(60);
const SpaceRefSchema = z.object({ id: SpaceIdSchema, name: SpaceNameSchema }).strict();
const NullableSpaceRefShape = z.object({
  id: SpaceIdSchema.nullable(),
  name: SpaceNameSchema.nullable(),
}).refine((payload) => (payload.id === null) === (payload.name === null), {
  message: 'id and name must both be null or both be set',
}).strict();
export type SpaceRef = z.infer<typeof SpaceRefSchema>;

const WelcomeDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('welcome'), id: OpaqueIdSchema,
  payload: z.object({
    protocol: z.literal(V2_PROTOCOL), format_id: z.union([z.literal(PCM16_16K_MONO_FORMAT), z.literal(MP3_16K_MONO_FORMAT)]),
    max_audio_bytes: z.literal(AUDIO_PAYLOAD_LIMIT_BYTES), credit_bytes: z.literal(INITIAL_CREDIT_BYTES),
    session_id: OpaqueIdSchema, device_log: z.literal(true).optional(),
    // Only to a device that advertised cap 'turn_conversation'; it then may send turn_start.conversation_id.
    turn_conversation: z.literal(true).optional(),
    assistant_name: z.literal(true).optional(),
    // Only to a device that advertised cap 'turn_timing'; it then may send turn_timing.
    turn_timing: z.literal(true).optional(),
    // Only to a device that advertised cap 'ui'; it then may send ui_catalog.
    ui: z.literal(true).optional(),
    // Only to a device that advertised cap 'os_settings'; it then may send the Bob OS device_state keys.
    os_settings: z.literal(true).optional(),
    // Only to a device that advertised cap 'typed_turn'; it then may send turn_start.text.
    typed_turn: z.literal(true).optional(),
    // Only to a device that advertised cap 'picture_ask'; it then may send picture_ask. Absent for an older box, which
    // never sends the control (its strict payload would refuse it).
    picture_ask: z.literal(true).optional(),
    device: DeviceRefSchema.nullable().optional(),
    active_conversation: ActiveConversationRefSchema.nullable().optional(),
    active_space: SpaceRefSchema.nullable().optional(),
    // The server's minimum firmware, only when BOB_MIN_FW_VERSION is set.
    min_fw_version: FirmwareVersionSchema.optional(),
    // Only to a device that advertised cap 'ota' when an offer exists.
    update_offer: OtaOfferSchema.optional(),
  }).strict(),
}).strict();
// Sent right after welcome to a device below the minimum (or whose
// version is unknown while a minimum is set); its turns are then refused.
const UpdateRequiredReasonSchema = z.enum(['below_minimum', 'unknown_version']);
export type UpdateRequiredReason = z.infer<typeof UpdateRequiredReasonSchema>;
const UpdateRequiredDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('update_required'), id: OpaqueIdSchema,
  payload: z.object({ min_version: FirmwareVersionSchema, reason: UpdateRequiredReasonSchema }).strict(),
}).strict();
const AckDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('ack'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({ credit_bytes: z.number().int().min(0).max(INITIAL_CREDIT_BYTES) }).strict(),
}).strict();
const PlaybackStartDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('playback_start'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({}).strict(),
}).strict();
const PlaybackEndDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('playback_end'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({}).strict(),
}).strict();
const StatusDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('status'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({ stage: StatusStageSchema }).strict(),
}).strict();
const ErrorDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('error'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema.optional(),
  payload: z.object({ code: V2ErrorCodeSchema }).strict(),
}).strict();
const ConversationSummarySchema = z.object({ id: OpaqueIdSchema, title: z.string().min(1).max(200) }).strict();
const ConversationsDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('conversations'), id: OpaqueIdSchema,
  payload: z.object({ conversations: z.array(ConversationSummarySchema).max(CONVERSATIONS_LIST_CAP) }).strict(),
}).strict();
const ConversationSelectedDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('conversation_selected'), id: OpaqueIdSchema,
  payload: z.object({ conversation_id: OpaqueIdSchema, title: z.string().min(1).max(200) }).strict(),
}).strict();
// Acknowledges new_conversation. changed_at is the pointer write's stamp,
// so a later write from another surface is observably newer (last commit wins).
const ConversationClearedDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('conversation_cleared'), id: OpaqueIdSchema,
  payload: z.object({ request_id: OpaqueIdSchema, changed_at: z.number().int().positive() }).strict(),
}).strict();
// The reply to list_spaces (live, member Spaces only, capped).
const SpacesDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('spaces'), id: OpaqueIdSchema,
  payload: z.object({ spaces: z.array(SpaceRefSchema).max(SPACES_LIST_CAP) }).strict(),
}).strict();
// Acknowledges select_space; both null when the selection was cleared.
const SpaceSelectedDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('space_selected'), id: OpaqueIdSchema,
  payload: z.object({
    space_id: SpaceIdSchema.nullable(),
    name: SpaceNameSchema.nullable(),
  }).refine((payload) => (payload.space_id === null) === (payload.name === null), {
    message: 'space_id and name must both be null or both be set',
  }).strict(),
}).strict();

export const PairingRequiredDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pairing_required'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ reason: z.enum(['none', 'unknown', 'revoked']) }).strict(),
});
export const PairCodeDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pair_code'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({
    pairing_id: z.string().uuid(),
    user_code: z.string().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/),
    verification_uri: z.string().min(1).max(200),
    expires_in: z.literal(600),
  }).strict(),
});
export const PairedDtoSchema = EnvelopeSchema.extend({
  type: z.literal('paired'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({
    device_id: z.string().uuid(),
    device_token: z.string().regex(/^olxd_[A-Za-z0-9_-]{43}$/),
    name: z.string().min(1).max(40),
  }).strict(),
});
export const PairExpiredDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pair_expired'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ pairing_id: z.string().uuid() }).strict(),
});
// The device's pending pairing is still alive after a reconnect: the code it already shows stays valid.
// Sent only to a socket whose hello caps list 'pair_resume'; the device keeps the code text itself.
export const PairResumedDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pair_resumed'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ pairing_id: z.string().uuid(), expires_at: z.string().datetime() }).strict(),
});
export const PairDeniedDtoSchema = EnvelopeSchema.extend({
  type: z.literal('pair_denied'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({ pairing_id: z.string().uuid() }).strict(),
});
export const ActiveConversationDtoSchema = EnvelopeSchema.extend({
  type: z.literal('active_conversation'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: z.object({
    id: OpaqueIdSchema.nullable(),
    title: z.string().min(1).max(64).nullable(),
  }).refine((payload) => (payload.id === null) === (payload.title === null), {
    message: 'id and title must both be null or both be set',
  }).strict(),
});
// The account's active-Space pointer changed (pushed like
// active_conversation: immediately when ready, else held until playback_end).
export const ActiveSpaceDtoSchema = EnvelopeSchema.extend({
  type: z.literal('active_space'),
  turn_ref: z.undefined().optional(),
  seq: z.undefined().optional(),
  payload: NullableSpaceRefShape,
});
export type PairingRequiredDto = z.infer<typeof PairingRequiredDtoSchema>;
export type ActiveSpaceDto = z.infer<typeof ActiveSpaceDtoSchema>;
export type PairCodeDto = z.infer<typeof PairCodeDtoSchema>;
export type PairedDto = z.infer<typeof PairedDtoSchema>;
export type PairExpiredDto = z.infer<typeof PairExpiredDtoSchema>;
export type PairDeniedDto = z.infer<typeof PairDeniedDtoSchema>;
export type PairResumedDto = z.infer<typeof PairResumedDtoSchema>;
export type ActiveConversationDto = z.infer<typeof ActiveConversationDtoSchema>;

/** An `active_conversation` title clipped to the wire's 64-char bound. */
export function titleForDevice(title: string | null): string | null {
  if (title === null) return null;
  return title.length > 64 ? title.slice(0, 64) : title;
}

// Server -> device. Key order in every payload is the contract's
// order: the firmware parser is order-sensitive.
const REPLY_TEXT_HEARD_MAX = 200;
const REPLY_TEXT_REPLY_MAX = 700;
const DeviceControlPayloadSchema = z.object({
  volume: DeviceVolumeSchema.optional(),
  muted: z.boolean().optional(),
  mode: DeviceModeSchema.optional(),
  dnd: z.boolean().optional(),
  ring_seconds: RingSecondsSchema.optional(),
  ring_sound: RingSoundSchema.optional(),
  // Last: older firmware parses in this order and ignores what it does not know.
  // Sent only to a socket whose hello caps list 'wake_word'.
  wake_word: WakeWordSchema.optional(),
  // The Bob OS keys, after every older one (OS_SETTING_KEYS order): sent only to a socket whose hello caps list
  // 'os_settings', so every other device keeps its strict payload.
  ...OsSettingsSchema.partial().shape,
}).strict().refine(
  (payload) => Object.values(payload).some((value) => value !== undefined),
  { message: 'device_control needs at least one field' },
);
export type DeviceControlPatch = z.infer<typeof DeviceControlPayloadSchema>;
/** device_control's keys in contract order. */
const DEVICE_CONTROL_KEYS = ['volume', 'muted', 'mode', 'dnd', 'ring_seconds', 'ring_sound', 'wake_word', ...OS_SETTING_KEYS] as const;
// Applied by the device (volume live, mode/dnd at Ready), which answers with device_state.
const DeviceControlDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('device_control'), id: OpaqueIdSchema,
  payload: DeviceControlPayloadSchema,
}).strict();
// The turn's transcript and reply for the screen, sent before playback_start. Never journaled.
const ReplyTextDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('reply_text'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({
    heard: z.string().max(REPLY_TEXT_HEARD_MAX),
    reply: z.string().max(REPLY_TEXT_REPLY_MAX),
  }).strict(),
}).strict();
// urgent: a reminder the person called important (O59); baby: a baby-monitor alert (O60, real source with row 28).
// Older devices drop an announce whose kind they do not know (cardputer parseAnnounceKind).
const AnnounceKindSchema = z.enum(['timer', 'alarm', 'reminder', 'notice', 'urgent', 'baby']);
const AnnouncePayloadSchema = z.object({
  announce_id: AnnounceIdSchema,
  kind: AnnounceKindSchema,
  title: z.string().min(1).max(ANNOUNCE_TITLE_MAX),
  body: z.string().max(ANNOUNCE_BODY_MAX),
  ring: z.boolean(),
  expires_at: z.number().int().positive(),
}).strict();
export type AnnouncePayload = z.infer<typeof AnnouncePayloadSchema>;
// An unsolicited card (timer/alarm ring, reminder/notice chime + optional speech).
const AnnounceDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('announce'), id: OpaqueIdSchema,
  payload: AnnouncePayloadSchema,
}).strict();
// The account's running timers and alarms for the Ready screen, soonest
// first. The device counts down locally from fires_in_ms at receipt, so this is
// sent only after welcome and when the list changes; an empty list clears it.
const TIMERS_STATE_MAX = 4;
const TIMERS_STATE_LABEL_MAX = 24;
/** setTimeout's ceiling, and the firmware's wrap-safe uint32 millis() delta. */
const TIMERS_STATE_FIRES_IN_MAX_MS = 2_147_483_647;
const TimersStateEntrySchema = z.object({
  id: OpaqueIdSchema,
  kind: z.enum(['timer', 'alarm']),
  label: z.string().max(TIMERS_STATE_LABEL_MAX),
  fires_in_ms: z.number().int().min(0).max(TIMERS_STATE_FIRES_IN_MAX_MS),
}).strict();
const TimersStateDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('timers_state'), id: OpaqueIdSchema,
  payload: z.object({ timers: z.array(TimersStateEntrySchema).max(TIMERS_STATE_MAX) }).strict(),
}).strict();

// express / scene (server -> device): Bob's feeling and the action scene of a
// succeeded tool call. Sent only to a device whose hello caps list the token.
export const SCENE_NAMES = [
  'timer_set', 'timer_done', 'alarm', 'weather_sun', 'weather_cloud', 'weather_rain', 'weather_snow', 'music',
  'task_added', 'note_added', 'reminder', 'calendar', 'search', 'message_sent', 'success', 'failed',
] as const;
export type SceneName = (typeof SCENE_NAMES)[number];
export const SCENE_LABEL_MAX = 24;
const ExpressDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('express'), id: OpaqueIdSchema,
  payload: z.object({
    emotion: z.enum(EXPRESS_EMOTIONS),
    seconds: z.number().int().min(1).max(EXPRESS_MAX_SECONDS),
  }).strict(),
}).strict();
const SceneDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('scene'), id: OpaqueIdSchema,
  payload: z.object({
    scene: z.enum(SCENE_NAMES),
    seconds: z.number().int().min(1).max(20),
    label: z.string().max(SCENE_LABEL_MAX).optional(),
    value: z.number().int().optional(),
  }).strict(),
}).strict();
// Sent only to a socket whose hello caps list 'selfie': the device counts down, takes a front-camera
// photo, shows it, and uploads it under selfie_id (mint it with messageId('selfie')).
export const SelfieDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('selfie'), id: OpaqueIdSchema,
  payload: z.object({
    selfie_id: z.string().regex(/^selfie_[0-9a-f]{20}$/),
    countdown_s: z.number().int().min(1).max(10),
    preview_s: z.number().int().min(1).max(10),
  }).strict(),
}).strict();

// Sent only to a socket whose hello caps list 'end_of_turn'; the device closes capture as if its own end-of-speech fired (its silence timer stays the fallback).
export const EndOfTurnDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('end_of_turn'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({}).strict(),
}).strict();
export type EndOfTurnDto = z.infer<typeof EndOfTurnDtoSchema>;

// Live captions, sent only to a socket whose hello caps list 'transcript': partials (final false) while the person
// talks, and the final sentence (final true) right after speech-to-text, before the agent runs. Never journaled.
const TRANSCRIPT_TEXT_MAX = 200;
const TranscriptDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('transcript'), id: OpaqueIdSchema, turn_ref: OpaqueIdSchema,
  payload: z.object({ text: z.string().max(TRANSCRIPT_TEXT_MAX), final: z.boolean() }).strict(),
}).strict();
type TranscriptDto = z.infer<typeof TranscriptDtoSchema>;

// A navigation or setting command for one catalog target, sent only to a socket whose hello caps list 'ui'
// (the device_ui tool). confirm: true asks the device to show a confirm card and wait for a yes or a tap;
// absent, the device acts at once. Payload keys in this order.
const UiDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('ui'), id: OpaqueIdSchema,
  payload: z.object({ target: UiTargetIdSchema, value: UiValueSchema.optional(), confirm: z.boolean().optional() }).strict(),
}).strict();
type UiDto = z.infer<typeof UiDtoSchema>;
export type UiCommand = UiDto['payload'];

// An already-cleared picture (row 42.5), sent only to a socket whose hello caps list 'picture'. There is no URL: the box
// GETs /v2/device/ambient/picture/:picture_id with its device token, and never searches. Payload keys in this order.
/** 1..max code points, as bob.pictures' char_length counts (a panda emoji is one, not two UTF-16 units). */
const codePoints = (max: number): z.ZodType<string> =>
  z.string().refine((text) => { const n = Array.from(text).length; return n >= 1 && n <= max; });
const PictureDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('picture'), id: OpaqueIdSchema,
  payload: z.object({
    picture_id: z.string().uuid(),
    caption: codePoints(CAPTION_MAX),
    source: codePoints(SOURCE_MAX),
    seconds: z.number().int().min(1).max(30),
    layout: z.enum(['full', 'clue']),
  }).strict(),
}).strict();

// Game state for the box's Game layout (queue row E-9.1-g), sent only to a socket whose hello caps list 'game': a game
// turn pushes it after bindGame.commit, and again when game_status runs (E-9.1-e4). Payload keys in this order, because
// the box's Kotlin parser reads them in order and mirrors this shape. `status` is the wire's own word: the row's
// 'active' goes out as 'playing'.
// The game id the box itself sent in turn_start (`game`): the same rule as turn_start.game and as a preset id
// (ai/games/presets/preset.ts), so the box can match the message to the tile it tapped. 40 characters is that bound.
const GAME_NAME_MAX = 40;
// One score per player, position-keyed: GAME_MAX_PLAYERS in voice/games-store.ts (every game and preset caps players
// at 6), so six numbers is the whole scoreboard.
const GAME_SCORES_MAX = 6;
export const GamePayloadSchema = z.object({
  status: z.enum(['playing', 'paused', 'ended']),
  scores: z.array(z.number().int()).max(GAME_SCORES_MAX),
  // Index into players/scores (whose turn), null when there is no turn: ended, or waiting to start. Not capped above:
  // the row's turn_index is written by the game preset, and a refused push would be no game state on the box at all.
  turn_index: z.number().int().min(0).nullable(),
  game: z.string().min(1).max(GAME_NAME_MAX).regex(/^[a-z][a-z0-9_]*$/),
}).strict();
export type GamePayload = z.infer<typeof GamePayloadSchema>;
export const GameDtoSchema = z.object({
  v: z.literal(V2_VERSION), type: z.literal('game'), id: OpaqueIdSchema,
  payload: GamePayloadSchema,
}).strict();

export const ServerControlDtoSchema = z.discriminatedUnion('type', [
  WelcomeDtoSchema, AckDtoSchema, PlaybackStartDtoSchema, PlaybackEndDtoSchema, StatusDtoSchema, ErrorDtoSchema,
  ConversationsDtoSchema, ConversationSelectedDtoSchema, ConversationClearedDtoSchema,
  SpacesDtoSchema, SpaceSelectedDtoSchema,
  DeviceControlDtoSchema, ReplyTextDtoSchema, AnnounceDtoSchema, TimersStateDtoSchema,
  UpdateRequiredDtoSchema, UpdateOfferDtoSchema, ExpressDtoSchema, SceneDtoSchema, EndOfTurnDtoSchema, SelfieDtoSchema,
  TranscriptDtoSchema, UiDtoSchema, PictureDtoSchema, GameDtoSchema,
]);

/** One side of a SemVer comparison: the numeric core and the pre-release ids. */
function versionParts(version: string): { core: number[]; pre: string[] } {
  const noBuild = version.split('+')[0] ?? '';
  const dash = noBuild.indexOf('-');
  const core = (dash < 0 ? noBuild : noBuild.slice(0, dash)).split('.').map(Number);
  return { core, pre: dash < 0 ? [] : noBuild.slice(dash + 1).split('.') };
}

/** SemVer precedence of two FirmwareVersionSchema strings, build metadata
 *  ignored: negative when a < b, 0 when equal, positive when a > b. A
 *  pre-release sorts below its release ("1.2.0-dev+abc" < "1.2.0"). */
export function compareFirmwareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length;
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i += 1) {
    const x = left.pre[i]!;
    const y = right.pre[i]!;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) - Number(y);
    if (xNum !== yNum) return xNum ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return left.pre.length - right.pre.length;
}
export type DeviceControlDto = z.infer<typeof DeviceControlDtoSchema>;
export type ReplyTextDto = z.infer<typeof ReplyTextDtoSchema>;
export type AnnounceDto = z.infer<typeof AnnounceDtoSchema>;
export type ExpressDto = z.infer<typeof ExpressDtoSchema>;
export type SceneDto = z.infer<typeof SceneDtoSchema>;
export type ScenePayload = SceneDto['payload'];
export type SelfieDto = z.infer<typeof SelfieDtoSchema>;
export type PictureDto = z.infer<typeof PictureDtoSchema>;
export type PicturePayload = PictureDto['payload'];
export type GameDto = z.infer<typeof GameDtoSchema>;
export type TimersStateDto = z.infer<typeof TimersStateDtoSchema>;

/** timers_state from the account's pending timers (any order): soonest four,
 *  keys in contract order (id, kind, label, fires_in_ms); a null label is "". */
export function timersStateDto(
  timers: readonly { id: string; kind: 'timer' | 'alarm'; label: string | null; remainingMs: number }[],
): TimersStateDto {
  const soonest = [...timers].sort((a, b) => a.remainingMs - b.remainingMs).slice(0, TIMERS_STATE_MAX);
  return {
    v: V2_VERSION, type: 'timers_state', id: messageId('tmrs'),
    payload: {
      timers: soonest.map((timer) => ({
        id: timer.id,
        kind: timer.kind,
        label: clipLabel(timer.label ?? '', TIMERS_STATE_LABEL_MAX),
        fires_in_ms: Math.min(TIMERS_STATE_FIRES_IN_MAX_MS, Math.max(0, Math.round(timer.remainingMs))),
      })),
    },
  };
}

/** device_control with its payload rebuilt in contract order (volume, muted, mode, dnd, ring_seconds,
 *  ring_sound, wake_word, then the Bob OS keys), absent fields omitted. */
export function deviceControlDto(patch: DeviceControlPatch): DeviceControlDto {
  const payload: Record<string, unknown> = {};
  for (const key of DEVICE_CONTROL_KEYS) if (patch[key] !== undefined) payload[key] = patch[key];
  return { v: V2_VERSION, type: 'device_control', id: messageId('dctl'), payload: payload as DeviceControlPatch };
}

/** express: Bob shows `emotion` for `seconds` (1..15). */
export function expressDto(emotion: ExpressEmotion, seconds: number): ExpressDto {
  return { v: V2_VERSION, type: 'express', id: messageId('expr'), payload: { emotion, seconds } };
}

/** scene with its payload rebuilt in contract order (scene, seconds, label, value), absent fields omitted. */
export function sceneDto(scene: ScenePayload): SceneDto {
  const payload: ScenePayload = { scene: scene.scene, seconds: scene.seconds };
  if (scene.label !== undefined) payload.label = scene.label;
  if (scene.value !== undefined) payload.value = scene.value;
  return { v: V2_VERSION, type: 'scene', id: messageId('scne'), payload };
}

/** selfie in contract order (selfie_id, countdown_s, preview_s): a 3-2-1 countdown, then the photo for 4 s. */
export function selfieDto(selfieId: string): SelfieDto {
  return { v: V2_VERSION, type: 'selfie', id: messageId('slfi'), payload: { selfie_id: selfieId, countdown_s: 3, preview_s: 4 } };
}

/** end_of_turn: the server's streaming-STT end of turn, with the turn_ref on the envelope and an empty payload. */
export function endOfTurnDto(turnRef: string): EndOfTurnDto {
  return { v: V2_VERSION, type: 'end_of_turn', id: messageId('eotn'), turn_ref: turnRef, payload: {} };
}

/** transcript in contract order (text, final): a partial keeps its last 200 characters (the words being said), the
 *  final its first 200, as reply_text's heard does. */
export function transcriptDto(turnRef: string, text: string, final: boolean): TranscriptDto {
  const clipped = final ? clipLabel(text, TRANSCRIPT_TEXT_MAX) : clipTail(text, TRANSCRIPT_TEXT_MAX);
  return { v: V2_VERSION, type: 'transcript', id: messageId('trns'), turn_ref: turnRef, payload: { text: clipped, final } };
}

/** picture in contract order (picture_id, caption, source, seconds, layout). */
export function pictureDto(picture: PicturePayload): PictureDto {
  const { picture_id, caption, source, seconds, layout } = picture;
  return { v: V2_VERSION, type: 'picture', id: messageId('pict'), payload: { picture_id, caption, source, seconds, layout } };
}

/** game in contract order (status, scores, turn_index, game): rebuilt, so the box's order-sensitive parser reads them. */
export function gameDto(payload: GamePayload): GameDto {
  return {
    v: V2_VERSION, type: 'game', id: messageId('gmst'),
    payload: { status: payload.status, scores: payload.scores, turn_index: payload.turn_index, game: payload.game },
  };
}

/** ui in contract order (target, value, confirm), absent fields omitted. */
export function uiDto(command: UiCommand): UiDto {
  const payload: UiCommand = { target: command.target };
  if (command.value !== undefined) payload.value = command.value;
  if (command.confirm !== undefined) payload.confirm = command.confirm;
  return { v: V2_VERSION, type: 'ui', id: messageId('uicm'), payload };
}

/** reply_text, clipped to the screen bounds (heard 200, reply 700). */
export function replyTextDto(turnRef: string, heard: string, reply: string): ReplyTextDto {
  return {
    v: V2_VERSION, type: 'reply_text', id: messageId('rtxt'), turn_ref: turnRef,
    payload: { heard: heard.slice(0, REPLY_TEXT_HEARD_MAX), reply: reply.slice(0, REPLY_TEXT_REPLY_MAX) },
  };
}

/** announce with its payload rebuilt in contract order. */
export function announceDto(announcement: AnnouncePayload): AnnounceDto {
  const { announce_id, kind, title, body, ring, expires_at } = announcement;
  return { v: V2_VERSION, type: 'announce', id: messageId('annc'), payload: { announce_id, kind, title, body, ring, expires_at } };
}
export type ServerControlDto = z.infer<typeof ServerControlDtoSchema>;

const SessionStageSchema = z.enum(['await_hello', 'ready', 'capturing', 'responding']);
export type SessionStage = z.infer<typeof SessionStageSchema>;
export interface SessionDto {
  id: string;
  stage: SessionStage;
  turnRef?: string;
  nextUplinkSeq: number;
  creditBytes: number;
  audioChunks: Buffer[];
  totalAudioBytes: number;
  messages: ChatMessage[];
  formatId: FormatId;
  /** The conversation this session's turns read from and append to, resolved at hello. */
  activeConversationId?: string;
  /** Best-effort downlink frames sent by the last turn, for close diagnostics. */
  downFramesSent?: number;
  /** The device's last reported (or persisted) settings. */
  deviceState?: DeviceSettingsState;
  /** Set when the device names Bob at turn_start (it picks Bob's voice); omitted keeps the default voice. */
  assistantName?: 'Bob';
  /** Whether the turn in flight is a guest's (Bob OS guest mode), pinned at turn_start from the box's last
   *  device_state: a turn never changes sides halfway (turn/guest.ts). */
  guestTurn?: boolean;
  /** A typed turn's words, pinned at turn_start (turn_start.text) and taken once by the turn: they stand in for STT. */
  typedText?: string;
  /** A Games tile's game, pinned at turn_start (turn_start.game): the turn's first model call is start_game with it. */
  typedGame?: string;
  /** A guest's chat, kept here for the visit only and never stored: it goes when guest mode starts or ends. */
  guestMessages?: ChatMessage[];
  /** Aborts the in-flight turn (or announcement playback) on `cancel`. */
  turnAbort?: AbortController;
  /** Settles when the in-flight turn has fully unwound; cancel awaits it. */
  turnDone?: Promise<void>;
}

/** The persisted subset of device_state plus the live-only extras when known; a Bob OS box adds its OS settings. */
export type DeviceSettingsState = Pick<DeviceState, 'volume' | 'muted' | 'mode' | 'dnd'>
  & Partial<Pick<DeviceState, 'ring_seconds' | 'ring_sound' | 'wake_word' | 'battery_pct' | 'charging' | 'fw_version' | 'guest' | 'camera_off'>>
  & Partial<OsSettings>;

interface AudioFrameHeaderDto {
  magic: 'OLX2';
  version: typeof V2_VERSION;
  kind: 'audio_up' | 'audio_down';
  formatId: FormatId;
  channels: 1;
  turnHandle: number;
  sequence: number;
  payloadBytes: number;
}
export interface AudioFrameDto { header: AudioFrameHeaderDto; payload: Buffer }
export type DtoParseResult<T> = { ok: true; value: T } | { ok: false; code: V2ErrorCode };

export function messageId(prefix: string): string { return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`; }

/** Every control fits CONTROL_LIMIT_BYTES except ui_catalog, which may take up to UI_CATALOG_LIMIT_BYTES. */
export function parseClientControl(raw: RawData): DtoParseResult<ClientControlDto> {
  const text = Buffer.from(raw as Buffer).toString('utf8');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > UI_CATALOG_LIMIT_BYTES) return { ok: false, code: 'FRAME_TOO_LARGE' };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, code: bytes > CONTROL_LIMIT_BYTES ? 'FRAME_TOO_LARGE' : 'BAD_MESSAGE' };
  }
  if (bytes > CONTROL_LIMIT_BYTES && (json as { type?: unknown } | null)?.type !== 'ui_catalog') return { ok: false, code: 'FRAME_TOO_LARGE' };
  const parsed = ClientControlDtoSchema.safeParse(json);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, code: 'BAD_MESSAGE' };
}

export function parseAudioUp(raw: RawData, session: SessionDto): DtoParseResult<AudioFrameDto> {
  const frame = Buffer.from(raw as Buffer);
  if (frame.length < AUDIO_HEADER_BYTES || frame.length > AUDIO_HEADER_BYTES + AUDIO_PAYLOAD_LIMIT_BYTES) return { ok: false, code: 'FRAME_TOO_LARGE' };
  if (frame.subarray(0, 4).toString('ascii') !== 'OLX2' || frame.readUInt8(4) !== V2_VERSION || frame.readUInt8(5) !== 1) return { ok: false, code: 'BAD_AUDIO' };
  const rawFormatId = frame.readUInt8(6);
  if (rawFormatId !== PCM16_16K_MONO_FORMAT && rawFormatId !== MP3_16K_MONO_FORMAT) return { ok: false, code: 'BAD_AUDIO' };
  const header: AudioFrameHeaderDto = {
    magic: 'OLX2', version: V2_VERSION, kind: 'audio_up', formatId: rawFormatId,
    channels: frame.readUInt8(7) as 1, turnHandle: frame.readUInt32BE(8), sequence: frame.readUInt32BE(12), payloadBytes: frame.readUInt32BE(16),
  };
  if (header.formatId !== PCM16_16K_MONO_FORMAT || header.channels !== 1 || header.payloadBytes !== frame.length - AUDIO_HEADER_BYTES) return { ok: false, code: 'BAD_AUDIO' };
  if (header.payloadBytes > AUDIO_PAYLOAD_LIMIT_BYTES) return { ok: false, code: 'FRAME_TOO_LARGE' };
  if (header.sequence !== session.nextUplinkSeq) return { ok: false, code: 'SEQUENCE_GAP' };
  if (header.payloadBytes > session.creditBytes) return { ok: false, code: 'QUEUE_FULL' };
  return { ok: true, value: { header, payload: frame.subarray(AUDIO_HEADER_BYTES) } };
}

/** Builds a silent 10 ms downlink PCM frame DTO with the given handle and sequence. */
export function encodeAudioDown(turnHandle: number, sequence: number): AudioFrameDto {
  const payload = Buffer.alloc(320); // 10 ms silent PCM16 at 16 kHz mono.
  return { header: { magic: 'OLX2', version: V2_VERSION, kind: 'audio_down', formatId: PCM16_16K_MONO_FORMAT, channels: 1, turnHandle, sequence, payloadBytes: payload.length }, payload };
}

/** Serializes an audio frame DTO into the 20-byte-header OLX2 binary layout. */
export function serializeAudioFrame(frame: AudioFrameDto): Buffer {
  const output = Buffer.alloc(AUDIO_HEADER_BYTES + frame.payload.length);
  output.write(frame.header.magic, 0, 'ascii'); output.writeUInt8(frame.header.version, 4);
  output.writeUInt8(frame.header.kind === 'audio_up' ? 1 : 2, 5); output.writeUInt8(frame.header.formatId, 6); output.writeUInt8(frame.header.channels, 7);
  output.writeUInt32BE(frame.header.turnHandle, 8); output.writeUInt32BE(frame.header.sequence, 12); output.writeUInt32BE(frame.header.payloadBytes, 16);
  frame.payload.copy(output, AUDIO_HEADER_BYTES);
  return output;
}
