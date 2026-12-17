/**
 * The Bob box control channel's wire contract (v1, the v1.1 additions and the remote mirror): strict Zod schemas
 * for what the box sends (`status`, `ack`, `log`, `crashes`, `update`, `remote_stop`) and what the server sends
 * (`command`), the command-id minting and the command builder, plus the diagnostics bundle the box POSTs to
 * /v2/device/diagnostics and the log-line redaction the server applies again before storing. Every message is one JSON text frame of at most
 * CONTROL_FRAME_MAX_BYTES with the envelope {v:1, type, id, payload}; an unknown key anywhere is refused. The
 * transport is devices/control/socket.ts, the routing devices/control/registry.ts.
 */
import { randomUUID } from 'node:crypto';
import type { RawData } from 'ws';
import { z } from 'zod';
import { UiTargetIdSchema, UiValueSchema, uiText } from '../../voice/protocol-base.ts';

export const CONTROL_FRAME_MAX_BYTES = 4096;

/** `<prefix>_<20 lowercase hex>`: a command id (`cmd`) or a selfie id (`selfie`). */
export function shortId(prefix: 'cmd' | 'selfie'): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
}

const EnvelopeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const CommandIdSchema = z.string().regex(/^cmd_[0-9a-f]{20}$/);
const SelfieIdSchema = z.string().regex(/^selfie_[0-9a-f]{20}$/);
/** Bob's 0..10 volume scale, the one device_control uses. */
const VolumeSchema = z.number().int().min(0).max(10);
const NoArgsSchema = z.object({}).strict();
/** Unicode format characters (bidi overrides such as U+202E, zero-width joiners): they can disguise a name. */
export const FORMAT_CHAR = /\p{Cf}/u;
/** A person's display name shown on the box: 1..40 characters, never an email, no control or format characters. */
const DisplayNameSchema = uiText(40).refine((name) => !name.includes('@') && !FORMAT_CHAR.test(name));
const PermissionSchema = z.enum(['granted', 'denied']);
const AppVersionSchema = z.string().min(1).max(32);
const VersionCodeSchema = z.number().int().min(0);

/** A short human line: never a token, URL or personal data. */
export const ControlMessageSchema = z.string().max(120);

export const ControlStatusPayloadSchema = z
  .object({
    app_version: AppVersionSchema,
    version_code: VersionCodeSchema,
    bob_in_front: z.boolean(),
    screen_on: z.boolean(),
    volume: VolumeSchema,
    battery: z.object({ percent: z.number().int().min(0).max(100).nullable(), charging: z.boolean().nullable() }).strict(),
    permissions: z.object({ mic: PermissionSchema, camera: PermissionSchema }).strict(),
    wifi: z.object({ rssi_dbm: z.number().int().min(-127).max(0).nullable(), level: z.number().int().min(0).max(4).nullable() }).strict(),
  })
  .strict();

export type ControlStatusPayload = z.infer<typeof ControlStatusPayloadSchema>;

/** One line of Bob's own log: the box cuts longer lines. */
export const LOG_LINE_MAX = 512;
const LogLineSchema = z.string().max(LOG_LINE_MAX);

/** One crash record: the throwable's simple class name (never its message) and its first org.openbob.box frame. */
const ControlCrashSchema = z
  .object({ at: z.iso.datetime(), process: z.enum(['ui', 'control']), exception: z.string().max(80), frame: z.string().max(160) })
  .strict();

/** The box's crash records, newest first. */
export const ControlCrashListSchema = z.array(ControlCrashSchema).max(10);

export type ControlCrash = z.infer<typeof ControlCrashSchema>;

/**
 * The caps header `GET /v2/app/android` sets on every answer. The box reads it to know which control messages this
 * server accepts: a server from before a phase refuses the whole message (these schemas are strict), so the box must
 * not send a new one to it (ControlCodec.update in apps/android).
 */
export const CONTROL_CAPS_HEADER = 'X-Bob-Control-Caps';
/** The control channel accepts `state: "unavailable"` in an `update` message. */
const CONTROL_CAP_UPDATE_UNAVAILABLE = 'update_unavailable';
/** The control channel accepts the post-install `health` key in an `update` message (row 27.1). */
const CONTROL_CAP_UPDATE_HEALTH = 'update_health';
/** Every cap any answer names, in one header value (comma-separated, as the box parses it). */
export const CONTROL_CAPS = [CONTROL_CAP_UPDATE_UNAVAILABLE, CONTROL_CAP_UPDATE_HEALTH].join(',');

/**
 * The box's update states. `unavailable` means the check could not run (the release source is not set up: 503
 * `releases_unavailable`; a 5xx; or no answer): it is never `idle` ("up to date"). Added server-first; an older
 * server refuses the message, so the box sends it only to a server whose caps name it (and `failed` + `check_failed`
 * to one that does not).
 */
const UpdateStateSchema = z.enum(['idle', 'checking', 'downloading', 'ready', 'installing', 'installed', 'failed', 'unavailable']);

const UPDATE_ERROR_CODES = [
  'check_failed', 'download_failed', 'hash_mismatch', 'signature_mismatch', 'no_space', 'install_failed', 'install_cancelled',
] as const;

/** The post-install health states and the bounded reasons a failed one may name (row 27.1, D18). */
const UPDATE_HEALTH_STATES = ['checking', 'ok', 'failed'] as const;
const UPDATE_HEALTH_REASONS = ['welcome_timeout', 'crash'] as const;

/** The new build's health since it started: still checking, well, or failed with one bounded reason. */
const ControlUpdateHealthSchema = z
  .object({ state: z.enum(UPDATE_HEALTH_STATES), reason: z.enum(UPDATE_HEALTH_REASONS).nullable() })
  .strict();

/**
 * The box's update state. The target is null while there is none (idle or unavailable, or nothing newer). `health` is
 * additive: an older box sends no key (undefined), and this server accepts it; a new box sends it only when the check's
 * caps named `update_health`, because an older server's strict schema would refuse the whole message.
 */
export const ControlUpdatePayloadSchema = z
  .object({
    state: UpdateStateSchema,
    current_version_code: VersionCodeSchema,
    target_version_code: VersionCodeSchema.nullable(),
    target_version_name: AppVersionSchema.nullable(),
    progress: z.number().int().min(0).max(100).nullable(),
    error: z.object({ code: z.enum(UPDATE_ERROR_CODES), message: ControlMessageSchema }).strict().nullable(),
    health: ControlUpdateHealthSchema.nullable().optional(),
  })
  .strict();

export type ControlUpdatePayload = z.infer<typeof ControlUpdatePayloadSchema>;

export const CONTROL_COMMAND_NAMES = [
  'ping', 'bring_to_front', 'restart_bob', 'take_selfie', 'set_volume', 'screen', 'logs_start', 'logs_stop', 'collect_diagnostics',
  'check_update', 'go', 'remote', 'mirror_start', 'mirror_stop',
] as const;

export type ControlCommandName = (typeof CONTROL_COMMAND_NAMES)[number];

/** How many frames a second the box mirrors (row 15.2): the plan's 1..5; one frame a second is the fallback. */
export const MIRROR_FPS_MIN = 1;
export const MIRROR_FPS_MAX = 5;
const MirrorFpsSchema = z.number().int().min(MIRROR_FPS_MIN).max(MIRROR_FPS_MAX);

/** Each command's {name, args} on the wire, args in contract key order. */
export const CONTROL_COMMAND_PAYLOADS = {
  ping: z.object({ name: z.literal('ping'), args: NoArgsSchema }).strict(),
  bring_to_front: z.object({ name: z.literal('bring_to_front'), args: NoArgsSchema }).strict(),
  restart_bob: z.object({ name: z.literal('restart_bob'), args: NoArgsSchema }).strict(),
  take_selfie: z.object({ name: z.literal('take_selfie'), args: z.object({ selfie_id: SelfieIdSchema }).strict() }).strict(),
  set_volume: z.object({ name: z.literal('set_volume'), args: z.object({ volume: VolumeSchema }).strict() }).strict(),
  screen: z.object({ name: z.literal('screen'), args: z.object({ on: z.boolean() }).strict() }).strict(),
  // The caps are always written out: an absent one is the contract's default.
  logs_start: z.object({
    name: z.literal('logs_start'),
    args: z.object({
      max_seconds: z.number().int().min(1).max(600).default(300),
      max_bytes: z.number().int().min(1024).max(1_048_576).default(262_144),
    }).strict(),
  }).strict(),
  logs_stop: z.object({ name: z.literal('logs_stop'), args: NoArgsSchema }).strict(),
  collect_diagnostics: z.object({ name: z.literal('collect_diagnostics'), args: NoArgsSchema }).strict(),
  check_update: z.object({ name: z.literal('check_update'), args: NoArgsSchema }).strict(),
  // Home, Back or open-app from the web or phone: a ui_catalog target id and its optional value (voice/protocol.ts).
  go: z.object({ name: z.literal('go'), args: z.object({ target: UiTargetIdSchema, value: UiValueSchema.optional() }).strict() }).strict(),
  // Someone is controlling the box from the web or phone (active) or has stopped: by is their display name, never an email.
  remote: z.object({
    name: z.literal('remote'),
    args: z.discriminatedUnion('active', [
      z.object({ by: DisplayNameSchema, active: z.literal(true) }).strict(),
      z.object({ by: DisplayNameSchema.optional(), active: z.literal(false) }).strict(),
    ]),
  }).strict(),
  // The live mirror (row 15.2): JPEG frames the box POSTs to /v2/device/mirror/frame, 1..5 a second, until mirror_stop.
  mirror_start: z.object({ name: z.literal('mirror_start'), args: z.object({ fps: MirrorFpsSchema }).strict() }).strict(),
  mirror_stop: z.object({ name: z.literal('mirror_stop'), args: NoArgsSchema }).strict(),
} satisfies Record<ControlCommandName, z.ZodType>;

/** What each command's ok ack carries. */
export const CONTROL_COMMAND_RESULTS = {
  ping: z.object({ uptime_s: z.number().int().min(0) }).strict(),
  bring_to_front: NoArgsSchema,
  restart_bob: NoArgsSchema,
  take_selfie: NoArgsSchema,
  set_volume: z.object({ volume: VolumeSchema }).strict(),
  screen: z.object({ screen_on: z.boolean() }).strict(),
  logs_start: z.object({ streaming: z.literal(true) }).strict(),
  logs_stop: z.object({ streaming: z.literal(false) }).strict(),
  collect_diagnostics: NoArgsSchema,
  check_update: z.object({ state: UpdateStateSchema }).strict(),
  go: NoArgsSchema,
  remote: NoArgsSchema,
  mirror_start: NoArgsSchema,
  mirror_stop: NoArgsSchema,
} satisfies Record<ControlCommandName, z.ZodType>;

/** Any command's ok result (the ack does not name its command; the registry checks the command's own). */
export const ControlResultSchema = z.union([
  CONTROL_COMMAND_RESULTS.ping, CONTROL_COMMAND_RESULTS.set_volume, CONTROL_COMMAND_RESULTS.screen,
  z.object({ streaming: z.boolean() }).strict(), CONTROL_COMMAND_RESULTS.check_update, NoArgsSchema,
]);

export type ControlResult = z.infer<typeof ControlResultSchema>;

export const BOX_ERROR_CODES = ['unknown_command', 'invalid_args', 'busy', 'unsupported', 'failed'] as const;

export type BoxErrorCode = (typeof BOX_ERROR_CODES)[number];

/** A box -> server message: the envelope around one strict payload. */
function boxMessage<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({ v: z.literal(1), type: z.literal(type), id: EnvelopeIdSchema, payload }).strict();
}

export const ControlStatusSchema = boxMessage('status', ControlStatusPayloadSchema);

export const ControlAckSchema = boxMessage('ack', z.discriminatedUnion('ok', [
  z.object({ command_id: CommandIdSchema, ok: z.literal(true), result: ControlResultSchema }).strict(),
  z.object({
    command_id: CommandIdSchema,
    ok: z.literal(false),
    error: z.object({ code: z.enum(BOX_ERROR_CODES), message: ControlMessageSchema }).strict(),
  }).strict(),
]));

export type ControlAck = z.infer<typeof ControlAckSchema>['payload'];

const SeqSchema = z.number().int().min(0);

/** Why a log stream ended, as the box reports it on its done frame (LogStream.kt: stopped | time | bytes | error). */
export const LOG_STOP_REASONS = ['stopped', 'time', 'bytes', 'error'] as const;

export type LogStopReason = (typeof LOG_STOP_REASONS)[number];

/** A batch of Bob's log lines: seq +1 per message within one stream (0 on logs_start); the last says why it ended. */
const ControlLogSchema = boxMessage('log', z.discriminatedUnion('done', [
  z.object({ seq: SeqSchema, lines: z.array(LogLineSchema), done: z.literal(false) }).strict(),
  z.object({ seq: SeqSchema, lines: z.array(LogLineSchema), done: z.literal(true), reason: z.enum(LOG_STOP_REASONS) }).strict(),
]));

export type ControlLogPayload = z.infer<typeof ControlLogSchema>['payload'];

const ControlCrashesSchema = boxMessage('crashes', z.object({ items: ControlCrashListSchema }).strict());

const ControlUpdateSchema = boxMessage('update', ControlUpdatePayloadSchema);

/** The person at the box tapped Stop on the "controlling Bob remotely" notice. */
const ControlRemoteStopSchema = boxMessage('remote_stop', NoArgsSchema);

const BoxMessageSchema = z.discriminatedUnion('type', [
  ControlStatusSchema, ControlAckSchema, ControlLogSchema, ControlCrashesSchema, ControlUpdateSchema, ControlRemoteStopSchema,
]);

type BoxMessage = z.infer<typeof BoxMessageSchema>;

const P = CONTROL_COMMAND_PAYLOADS;

export const ControlCommandSchema = z
  .object({
    v: z.literal(1),
    type: z.literal('command'),
    id: CommandIdSchema,
    payload: z.discriminatedUnion('name', [
      P.ping, P.bring_to_front, P.restart_bob, P.take_selfie, P.set_volume, P.screen, P.logs_start, P.logs_stop, P.collect_diagnostics,
      P.check_update, P.go, P.remote, P.mirror_start, P.mirror_stop,
    ]),
  })
  .strict();

export type ControlCommandDto = z.infer<typeof ControlCommandSchema>;

/** A command's args as a caller gives them: a defaulted arg may be left out, the built frame always carries it. */
export type ControlCommandArgs<N extends ControlCommandName> = z.input<(typeof CONTROL_COMMAND_PAYLOADS)[N]>['args'];

/** The command frame in contract key order (v, type, id, payload {name, args}); the id is minted unless given. */
export function commandDto<N extends ControlCommandName>(name: N, args: ControlCommandArgs<N>, id = shortId('cmd')): ControlCommandDto {
  return ControlCommandSchema.parse({ v: 1, type: 'command', id, payload: { name, args } });
}

type DropReason = 'binary' | 'too_large' | 'not_json' | 'invalid';

/** One inbound frame, parsed strictly: a box message, else why it is dropped. */
export function parseBoxMessage(raw: RawData, isBinary: boolean): { ok: true; message: BoxMessage } | { ok: false; reason: DropReason } {
  if (isBinary) return { ok: false, reason: 'binary' };
  const bytes = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (bytes.length > CONTROL_FRAME_MAX_BYTES) return { ok: false, reason: 'too_large' };
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  const parsed = BoxMessageSchema.safeParse(json);
  return parsed.success ? { ok: true, message: parsed.data } : { ok: false, reason: 'invalid' };
}

/** POST /v2/device/diagnostics: what the box collected for collect_diagnostics. */
export const DiagnosticsBundleSchema = z
  .object({
    created_at: z.iso.datetime(),
    app_version: AppVersionSchema,
    version_code: VersionCodeSchema,
    status: ControlStatusPayloadSchema,
    crashes: ControlCrashListSchema,
    logs: z.array(LogLineSchema).max(4000),
  })
  .strict();

/** What the box redacts before sending, redacted again on the server. Each pattern is linear in the line: URLs
 *  first (they can hold the others), an e-mail's local part only from where its run starts. */
const REDACTED_PATTERNS = [
  /\b(?:https?|wss?):\/\/\S+/gi,
  /\bBearer\s+\S+/gi,
  /bobd_[\w-]+/g,
  /(?<![\w.%+-])[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g,
];

/** A box log line as the server keeps it: tokens, bearer credentials, URLs and e-mail addresses become
 *  `[redacted]`, and it is at most LOG_LINE_MAX chars. */
export function redactLine(line: string): string {
  return REDACTED_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[redacted]'), line).slice(0, LOG_LINE_MAX);
}
