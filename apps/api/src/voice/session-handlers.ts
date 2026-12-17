import type { WebSocket } from 'ws';
import { debugLog, recordObservationMetrics, toSpanAttrs, traceSpan } from '@bob/ai';
import {
  CONVERSATIONS_LIST_CAP, FirmwareVersionSchema, INITIAL_CREDIT_BYTES, PCM16_16K_MONO_FORMAT,
  SPACES_LIST_CAP, V2_VERSION, compareFirmwareVersions, messageId,
  type ActiveConversationDto, type ActiveSpaceDto, type ClientControlDto, type FirmwareCap,
  type OtaOfferWire, type PairCodeDto, type PairDeniedDto, type PairResumedDto, type PairExpiredDto, type PairedDto,
  type PairingRequiredDto, type ServerControlDto, type SessionDto, type SpaceRef, type StatusStage, type UiTarget, type UpdateRequiredReason,
  type V2ErrorCode,
} from './protocol.ts';
import { moduleJournal } from '../platform/logger.ts';
import { type Db } from '../platform/db/db.ts';
import { createTokenBucket } from '../platform/http/rate-limit.ts';
import { getActive } from '../conversations/active.ts';
import { listConversations, type StoredConversation } from '../conversations/store.ts';
import { listThreads } from '../conversations/thread-store.ts';
import { getActiveSpace } from '../spaces/active.ts';
import { listSpaces } from '../spaces/store.ts';
import { threadRef } from '../devices/conversation-ref.ts';
import { type DeviceAuth } from '../devices/device-auth.ts';
import { getAccountEvents } from '../devices/pairing-service.ts';
import { forFirmware, pendingOnly, REPORTED_OS_KEYS, setDeviceSettings } from '../devices/settings-store.ts';
import type { DeviceSessions } from './device-sessions.ts';
import { rejectControl } from './control-diagnostics.ts';
import { deviceCorrelation } from './socket-diagnostics.ts';
import { capsOf, socketHasCap } from './device-caps.ts';
import { settleUiResult, type UiState } from './device-tools.ts';
import { guestAtBox } from '../turn/guest.ts';
import { sessionUserId } from './turn-core.ts';
import { flushUplink, pcmFrames } from './turn/uplink.ts';
import { closeTurnRoot, runInTurnRoot, setTurnRootConversation, turnRootOf } from './turn/turn-root.ts';
import {
  bindPictureSpeculation, endPictureSpeculation, startLocalPictureAsk, startPictureSpeculation, type LocalPictureAskReason,
} from './turn/tools.ts';
import { pinDeviceConversation } from './turn-start-conversation.ts';
import { notifyCaptureClosed, recordTurnEnd } from './turn/stream-stt.ts';

const journal = moduleJournal('voice');
const deviceJournal = moduleJournal('devices', 'device');


/** The session state plus the upgrade outcome. `auth` is absent only while server.ts has not
 *  passed request.deviceAuth through, in which case hello answers a plain `welcome`. */
export interface DeviceSession extends SessionDto {
  /** This connection negotiated the bounded turn_start name preference. */
  assistantNameSupported?: boolean;
  auth?: DeviceAuth;
  /** The pairing_id of the code shown to an unpaired socket; a new pair_request unregisters it. */
  pairingId?: string;
  /** The pinned conversation's title, so active.changed and the welcome need no extra store read. */
  activeConversationTitle?: string;
  /** The last new_conversation this session applied: a repeat of the same
   *  request_id re-sends this ack instead of clearing the pointer again, so a
   *  retry cannot clobber a pointer another surface set in between. */
  lastNewConversation?: { requestId: string; changedAt: number };
  /** Set once the first device_state is handled: a web change still pending then is re-pushed once, never again. */
  settingsReported?: boolean;
  /** When device_control was last sent to this socket (for ack_ms). */
  settingsPushedAt?: number;
  /** The hello's fw_version, 'unknown' when absent or 'invalid'. */
  fwVersion?: string;
  /** Set when hello answered update_required; turns are refused. */
  updateRequired?: boolean;
  /** The last check_update answer and when it was given (one fresh answer a minute). */
  lastUpdateCheck?: { at: number; payload: UpdateOfferPayload };
  /** The device's latest ui_catalog (Bob OS voice navigation), in memory only; device_ui names one of its targets. */
  uiCatalog?: UiTarget[];
  /** The confirm card device_ui last asked this device to show, and the turn that asked: a `confirmed` call must answer
   *  it from a later turn within 10 s (voice/device-tools.ts). */
  uiConfirm?: { target: string; value?: string; at: number; turnRef?: string };
  /** The device_ui call waiting for this device's ui_result (voice/device-tools.ts). */
  uiPending?: UiState['uiPending'];
}

export type UpdateOfferPayload = OtaOfferWire | { offer: null };

export interface SessionDeps {
  getDb(): Promise<Db>;
  deviceSessions: DeviceSessions;
}

export interface ControlContext {
  deps: SessionDeps;
  socket: WebSocket;
  session: DeviceSession;
  onTurnEnd: (session: SessionDto, turnRef: string) => void | Promise<void>;
}

export function createSession(auth?: DeviceAuth): DeviceSession {
  return {
    id: messageId('session'), stage: 'await_hello', nextUplinkSeq: 0, creditBytes: INITIAL_CREDIT_BYTES,
    audioChunks: [], totalAudioBytes: 0, messages: [], formatId: PCM16_16K_MONO_FORMAT, downFramesSent: 0, auth,
  };
}

export function resetSession(deps: Pick<SessionDeps, 'deviceSessions'>, session: SessionDto): void {
  flushUplink(session, sessionUserId(session as DeviceSession));
  // A picture search started for this turn that show_picture never used stops here (I-42.1-lat-d).
  endPictureSpeculation(session, session.turnRef, session.turnAbort?.signal.aborted === true);
  // A running pipeline is still inside the root; handleTurnEnd ends it when the pipeline settles.
  if (session.turnDone === undefined) closeTurnRoot(session);
  session.stage = 'ready'; session.turnRef = undefined; session.nextUplinkSeq = 0; session.creditBytes = INITIAL_CREDIT_BYTES;
  session.audioChunks = []; session.totalAudioBytes = 0;
  // The finished turn's abort handle goes with it (a cancel already holding
  // its turnDone still awaits the same promise).
  session.turnAbort = undefined; session.turnDone = undefined;
  // A held active_conversation push is flushed now that the session is ready
  // again: the turn calls resetSession right after playback_end, which is the
  // point the contract allows the display to redraw.
  deps.deviceSessions.flushPending(session);
}


/** The server-originated pairing envelopes, which ServerControlDtoSchema does
 *  not list, so sendDto accepts them too. */
type PairingServerControlDto =
  | PairingRequiredDto | PairCodeDto | PairedDto | PairExpiredDto | PairDeniedDto | PairResumedDto | ActiveConversationDto | ActiveSpaceDto;

/** Messages sent only to a device whose hello caps include the token. */
const CAP_GATED: Partial<Record<string, FirmwareCap>> = { reply_text: 'reply_text' };

export function sendDto(socket: WebSocket, dto: ServerControlDto | PairingServerControlDto): void {
  if (socket.readyState !== 1) return;
  const cap = CAP_GATED[dto.type];
  const caps = capsOf(socket);
  if (cap !== undefined && caps !== undefined && !caps.has(cap)) {
    journal('v2.message_skipped', { type: dto.type, reason: 'no_cap' });
    return;
  }
  socket.send(JSON.stringify(dto));
}

export function sendStatus(socket: WebSocket, session: SessionDto, stage: StatusStage, turnRef: string): void {
  sendDto(socket, { v: V2_VERSION, type: 'status', id: messageId('status'), turn_ref: turnRef, payload: { stage } });
}

export function errorDto(session: SessionDto, code: V2ErrorCode): ServerControlDto {
  return { v: V2_VERSION, type: 'error', id: messageId('error'), ...(session.turnRef ? { turn_ref: session.turnRef } : {}), payload: { code } };
}

export function sendError(socket: WebSocket, session: SessionDto, code: V2ErrorCode): void {
  rejectControl(code);
  journal('v2.error', { session: session.id, stage: session.stage, code }); sendDto(socket, errorDto(session, code));
  debugLog('session.error_sent', {
    session: session.id, stage: session.stage, code, turn_ref: session.turnRef,
    uplink_frames: pcmFrames(session.totalAudioBytes), uplink_msgs: session.nextUplinkSeq, credit_bytes: session.creditBytes,
  });
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}


const PAIR_REQUEST_RPM = 5;

export function envPositiveInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

let pairRequestBucket = createTokenBucket(envPositiveInt('BOB_PAIR_REQUEST_RPM', PAIR_REQUEST_RPM));

/** Test seam: rebuilds the pair_request bucket, re-reading the env rate. */
export function resetPairRequestBucket(): void {
  pairRequestBucket = createTokenBucket(envPositiveInt('BOB_PAIR_REQUEST_RPM', PAIR_REQUEST_RPM));
}

/** Takes one pair_request token for this client IP; false when it is over the rate. */
export function takePairRequestToken(ip: string): boolean {
  return pairRequestBucket.take(ip);
}

const PICTURE_ASK_RPM = 10;

let pictureAskBucket = createTokenBucket(envPositiveInt('BOB_PICTURE_ASK_RPM', PICTURE_ASK_RPM));

/** Test seam: rebuilds the picture_ask bucket, re-reading the env rate. */
export function resetPictureAskRateLimit(): void {
  pictureAskBucket = createTokenBucket(envPositiveInt('BOB_PICTURE_ASK_RPM', PICTURE_ASK_RPM));
}


/** The account a device or legacy session acts as; undefined for a session
 *  with no auth (pre-wiring server.ts), whose store lookups are skipped. Re-exported from turn-core, which the
 *  turn's lower modules import without reaching this handler. */
export { sessionUserId };

/** The paired device id behind this session, so the active-pointer helpers use
 *  that device's own pointer. Undefined for a legacy session (no device of its
 *  own) or one with no auth yet, which keep account-only behaviour. */
export function sessionDeviceId(session: DeviceSession): string | undefined {
  const auth = session.auth;
  return auth?.kind === 'device' ? auth.deviceId : undefined;
}

/** Applies the active pointer to the session, pinning its id for a turn. A null
 *  result leaves the session unpinned: the next device turn creates a
 *  conversation instead. The in-memory history is dropped too, or a
 *  cleared/deleted pointer would feed the previous conversation into the next
 *  agent call (buildAgentMessages falls back to it when nothing is pinned). */
export function applyActiveToSession(session: DeviceSession, active: Awaited<ReturnType<typeof getActive>> | null): void {
  if (active !== null && active.conversationId !== null) {
    session.activeConversationId = active.conversationId;
    session.activeConversationTitle = active.title ?? undefined;
  } else {
    session.activeConversationId = undefined;
    session.activeConversationTitle = undefined;
    session.messages = [];
  }
}

/** How many of the active Space's threads the picker lists. */
const PICKER_THREAD_SLOTS = 5;

/** A read or a Space move cleared a thread pointer, so the account's other
 *  surfaces (and its device) learn the null pointer. deviceId, when the clear
 *  came from that device's own pointer, scopes the push to that one device. */
export function publishActiveCleared(userId: string, changedAt: number, deviceId?: string): void {
  getAccountEvents().publish(userId, {
    type: 'active.changed', conversation_id: null, title: null, surface: 'device', changed_at: changedAt, device_id: deviceId,
  });
  journal('v2.active_changed', { surface: 'device' });
}

/** The picker's thread rows. With an active Space, up to PICKER_THREAD_SLOTS of
 *  its non-archived threads, most recently updated first (listThreads' order);
 *  the current thread pointer is always present, taking the last slot when it
 *  is not already listed. deviceId scopes both pointer reads to the calling
 *  device, so device B's picker is never built from device A's pointer. */
async function pickerThreads(db: Db, userId: string, deviceId?: string): Promise<{ id: string; title: string }[]> {
  const space = await getActiveSpace(db, userId, deviceId);
  if (space !== null && space.cleared) {
    getAccountEvents().publish(userId, {
      type: 'active_space.changed', space_id: null, name: null, surface: 'device', changed_at: space.changedAt, device_id: deviceId,
    });
  }
  const rows = space === null || space.spaceId === null
    ? []
    : (await listThreads(db, userId, space.spaceId)).slice(0, PICKER_THREAD_SLOTS)
      .map((thread) => ({ id: threadRef(thread.id), title: thread.title }));
  const active = await getActive(db, userId, { deviceId });
  if (active !== null && active.cleared) publishActiveCleared(userId, active.changedAt, deviceId);
  if (active?.kind === 'thread' && active.conversationId !== null && active.title !== null) {
    const current = active.conversationId;
    if (!rows.some((row) => row.id === current)) {
      if (rows.length === PICKER_THREAD_SLOTS) rows.pop();
      rows.push({ id: current, title: active.title });
    }
  }
  return rows;
}


/** Why a device must update before it may take turns, or undefined. With no
 *  minimum nothing is required. An absent version (all firmware that predates
 *  the field) is never gated, or setting a minimum would lock out the whole
 *  fleet; a reported version that is not SemVer cannot prove it is new enough. */
export function updateRequiredReason(fwVersion: string | undefined, minVersion: string | undefined): UpdateRequiredReason | undefined {
  if (minVersion === undefined || fwVersion === undefined) return undefined;
  if (!FirmwareVersionSchema.safeParse(fwVersion).success) return 'unknown_version';
  return compareFirmwareVersions(fwVersion, minVersion) < 0 ? 'below_minimum' : undefined;
}


type TurnStartDto = Extract<ClientControlDto, { type: 'turn_start' }>;

/** Why this turn_start is refused, or undefined when the session may start it. */
function turnStartRejection(socket: WebSocket, session: DeviceSession, dto: TurnStartDto): V2ErrorCode | undefined {
  if (session.stage !== 'ready') return 'STATE_VIOLATION';
  if (dto.payload.assistant_name !== undefined && !session.assistantNameSupported) return 'BAD_MESSAGE';
  if ((dto.payload.text !== undefined || dto.payload.game !== undefined) && !socketHasCap(socket, 'typed_turn')) return 'BAD_MESSAGE';
  if (dto.payload.game !== undefined && dto.payload.text === undefined) return 'BAD_MESSAGE';
  return undefined;
}

export async function handleTurnStart(ctx: ControlContext, dto: TurnStartDto): Promise<void> {
  const { deps, socket, session } = ctx;
  const rejection = turnStartRejection(socket, session, dto);
  if (rejection !== undefined) return sendError(socket, session, rejection);
  session.typedText = dto.payload.text;
  session.typedGame = dto.payload.game;
  session.assistantName = ({ bob: 'Bob', none: undefined } as const)[dto.payload.assistant_name ?? 'none'];
  // Whose turn it is, pinned like the name: a box that enters or leaves guest mode mid-turn changes only the next turn.
  // A Bob OS box that has not reported yet (a reconnect mid-visit) is read as a guest's.
  session.guestTurn = guestAtBox(session, socketHasCap(socket, 'os_settings'));
  session.stage = 'capturing'; session.turnRef = dto.turn_ref; session.nextUplinkSeq = 0; session.creditBytes = INITIAL_CREDIT_BYTES;
  // turn_id joins this to the stage events and v2.turn_completed.
  const userId = sessionUserId(session);
  await traceSpan(
    'device-turn-started',
    toSpanAttrs({ surface: 'device', workflowNamespace: session.id, turnId: dto.turn_ref, ...(userId !== undefined ? { userId } : {}) }),
    () => journal('v2.turn_started', { session: session.id, turn_id: dto.turn_ref, stage: session.stage, assistant_name: dto.payload.assistant_name }),
  );
  debugLog('session.turn_start', { session: session.id, turn_ref: dto.turn_ref, credit_bytes: session.creditBytes });
  // Resolve the active pointer once here and pin it for the whole turn: a
  // mid-turn pointer change must not move this turn, which persists to the
  // pinned id.
  const claimed = dto.payload.conversation_id;
  if (userId === undefined) {
    if (claimed !== undefined) journal('v2.turn_conversation_ignored', { session: session.id, reason: 'unpaired' });
    return;
  }
  try {
    const db = await deps.getDb();
    const deviceId = sessionDeviceId(session);
    const active = await getActive(db, userId, { deviceId });
    applyActiveToSession(session, active);
    if (active !== null && active.cleared) publishActiveCleared(userId, active.changedAt, deviceId);
  } catch (error) {
    journal('v2.conversation_resolve_failed', { session: session.id, error: errorName(error) });
  }
  if (claimed !== undefined && claimed !== session.activeConversationId) await pinDeviceConversation(deps.getDb, session, userId, claimed);
  const conversationId = deviceCorrelation(session, userId).conversationId;
  if (conversationId !== undefined) setTurnRootConversation(session, conversationId);
  // A typed turn's words are its transcript already: its picture ask starts now, with the turn's conversation pinned
  // (a shared thread never offers show_picture), while the pipeline waits for turn_end.
  if (dto.payload.text !== undefined) startPictureSpeculation(deps, session, dto.turn_ref, dto.payload.text, 'typed');
}

export async function handleTurnEnd(ctx: ControlContext, dto: Extract<ClientControlDto, { type: 'turn_end' }>): Promise<void> {
  const { socket, session, onTurnEnd } = ctx;
  if (session.stage !== 'capturing' || dto.turn_ref !== session.turnRef) return sendError(socket, session, 'SEQUENCE_GAP');
  const expectedSeq = session.nextUplinkSeq === 0 ? 0 : session.nextUplinkSeq - 1;
  if (dto.seq !== expectedSeq) return sendError(socket, session, 'SEQUENCE_GAP');
  recordTurnEnd(session, dto.turn_ref); // the server's turn_end receipt, for eot_lag_ms and eot_source
  session.stage = 'responding'; flushUplink(session, sessionUserId(session)); // the receive window ends here
  await traceSpan(
    'device-turn-ended',
    toSpanAttrs({ surface: 'device', workflowNamespace: session.id, turnId: dto.turn_ref, metadata: { frames: String(pcmFrames(session.totalAudioBytes)) } }),
    () => journal('v2.turn_ended', { session: session.id, turn_id: dto.turn_ref, stage: session.stage, frames: pcmFrames(session.totalAudioBytes), msgs: session.nextUplinkSeq }),
  );
  debugLog('session.turn_end', {
    session: session.id, turn_ref: dto.turn_ref, uplink_frames: pcmFrames(session.totalAudioBytes), uplink_msgs: session.nextUplinkSeq, uplink_bytes: session.totalAudioBytes,
    uplink_duration_ms: Math.round((session.totalAudioBytes / 2 / 16_000) * 1000),
  });
  // Capture is closed: a turn with no live speculative reply starts one on the latest hypothesis while its final lands.
  notifyCaptureClosed(session);
  // The turn gets its own abort handle; `cancel` aborts it and waits for the
  // pipeline to unwind (playback_end if started, status idle, reset), so a
  // turn_start queued behind the cancel always finds ready. The whole pipeline
  // runs inside the workflow root: STT, agent generations, tool calls, TTS
  // usage, and playback nest under one trace.
  session.turnAbort = new AbortController();
  // A picture ask's search started while the person spoke is cancelled with the turn (I-42.1-lat-d).
  bindPictureSpeculation(session, dto.turn_ref, session.turnAbort.signal);
  const userId = sessionUserId(session);
  const root = turnRootOf(session);
  const done = runInTurnRoot(session, dto.turn_ref, () => traceSpan(
    'turn-pipeline',
    toSpanAttrs({
      surface: 'device', workflowNamespace: session.id, turnId: dto.turn_ref,
      ...deviceCorrelation(session, userId),
    }),
    () => onTurnEnd(session, dto.turn_ref),
  ));
  // The root ends once the pipeline has unwound (resetSession leaves it open while turnDone is set).
  if (done instanceof Promise) {
    session.turnDone = done.catch(() => undefined);
    void done.then(() => root?.end(), () => root?.end(true));
  } else root?.end();
}

type PictureAskDto = Extract<ClientControlDto, { type: 'picture_ask' }>;

/** Why a box's local picture ask was ignored: the control's own gates, then the flow's (LocalPictureAskReason). */
type PictureAskReason = 'not_paired' | 'no_cap' | 'rate_limited' | 'no_turn' | 'stale_turn' | LocalPictureAskReason;

/**
 * The box's local picture-ask hint (plan 42.1 B1/B2), sent while the person speaks. It starts the same speculative
 * show_picture flow the streamed partials start, keyed by the same normalized query, so the model's own show_picture
 * call reuses that vetted result. It is a prefetch, never authority (A7): its picture is sent only once the final
 * transcript, a typed turn or the matching tool call confirms what was heard. Accepted only from a paired box whose
 * hello listed `picture_ask`, in its active capturing turn; at most one ask a turn, rate-limited per session. Every
 * outcome is journaled with a closed reason and the query's length, never the query.
 */
export async function handlePictureAsk(ctx: ControlContext, dto: PictureAskDto): Promise<void> {
  const { deps, socket, session } = ctx;
  if (session.stage === 'await_hello') return sendError(socket, session, 'STATE_VIOLATION');
  const journalAsk = (outcome: 'accepted' | 'ignored', reason?: PictureAskReason): void => {
    journal('v2.picture_ask', {
      session: session.id, turn_id: dto.turn_ref, outcome, ...(reason !== undefined ? { reason } : {}),
      chars: Array.from(dto.payload.query).length,
    });
  };
  if (session.auth?.kind !== 'device') return journalAsk('ignored', 'not_paired');
  if (!socketHasCap(socket, 'picture_ask')) return journalAsk('ignored', 'no_cap');
  if (!pictureAskBucket.take(session.id)) return journalAsk('ignored', 'rate_limited');
  if (session.stage !== 'capturing' || session.turnRef === undefined) return journalAsk('ignored', 'no_turn');
  if (dto.turn_ref !== session.turnRef) return journalAsk('ignored', 'stale_turn');
  const outcome = await startLocalPictureAsk(
    { getDb: deps.getDb, deviceSessions: deps.deviceSessions }, session, dto.turn_ref, dto.payload.query,
  );
  journalAsk(outcome.accepted ? 'accepted' : 'ignored', outcome.accepted ? undefined : outcome.reason);
}

export async function handleCancel(ctx: ControlContext): Promise<void> {
  const { deps, socket, session } = ctx;
  if (session.stage === 'await_hello') return sendError(socket, session, 'STATE_VIOLATION');
  await traceSpan(
    'device-turn-cancelled',
    toSpanAttrs({ surface: 'device', workflowNamespace: session.id, ...(session.turnRef !== undefined ? { turnId: session.turnRef } : {}) }),
    () => journal('v2.cancelled', { session: session.id, stage: session.stage }),
  );
  debugLog('session.cancelled', { session: session.id, stage: session.stage, turn_ref: session.turnRef });
  const inFlight = session.turnDone;
  if (session.turnAbort !== undefined && inFlight !== undefined) {
    session.turnAbort.abort();
    await inFlight;
    return;
  }
  // A cancel during capture has no turn abort yet: a picture ask started on the partials stops here.
  endPictureSpeculation(session, session.turnRef, true);
  resetSession(deps, session);
}


type DeviceStatePayload = Extract<ClientControlDto, { type: 'device_state' }>['payload'];
type RingKeys = { ring_seconds: number; ring_sound: NonNullable<DeviceStatePayload['ring_sound']> } | Record<string, never>;

/** The optional health keys present in a device_state, or undefined when none is. */
function healthFields(payload: DeviceStatePayload): Partial<Record<'rssi_dbm' | 'heap_free' | 'heap_largest' | 'log_dropped', number>> | undefined {
  const fields: Partial<Record<'rssi_dbm' | 'heap_free' | 'heap_largest' | 'log_dropped', number>> = {};
  for (const key of ['rssi_dbm', 'heap_free', 'heap_largest', 'log_dropped'] as const) {
    const value = payload[key];
    if (value !== undefined) fields[key] = value;
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

type ReportedOs = Partial<Pick<DeviceStatePayload, (typeof REPORTED_OS_KEYS)[number]>>;

/** The Bob OS keys of a report, only from a socket whose hello caps list 'os_settings'. */
function reportedOs(socket: WebSocket, payload: DeviceStatePayload): ReportedOs {
  if (!socketHasCap(socket, 'os_settings')) return {};
  const os: Record<string, unknown> = {};
  for (const key of REPORTED_OS_KEYS) if (payload[key] !== undefined) os[key] = payload[key];
  return os as ReportedOs;
}

/** The Bob OS keys the session already holds (reported earlier or seeded at hello): a report without a key keeps it. */
function keptOs(socket: WebSocket, state: SessionDto['deviceState']): ReportedOs {
  if (!socketHasCap(socket, 'os_settings') || state === undefined) return {};
  const os: Record<string, unknown> = {};
  for (const key of REPORTED_OS_KEYS) if (state[key] !== undefined) os[key] = state[key];
  return os as ReportedOs;
}

/** Whether a Bob OS box (cap 'os_settings') reports a guest at it: live on the session only, never a stored setting.
 *  Once it has said a guest is there, only an explicit false ends the visit: a report without the key keeps it. */
function reportedGuest(socket: WebSocket, payload: DeviceStatePayload, wasGuest: boolean): { guest?: boolean } {
  if (!socketHasCap(socket, 'os_settings')) return {};
  if (payload.guest !== undefined) return { guest: payload.guest };
  return wasGuest ? { guest: true } : {};
}

/** Whether a Bob OS box (cap 'os_settings') reports its camera held off: live on the session only, never stored. */
function reportedCamera(socket: WebSocket, payload: DeviceStatePayload): { camera_off?: boolean } {
  return socketHasCap(socket, 'os_settings') && payload.camera_off !== undefined ? { camera_off: payload.camera_off } : {};
}

/** The reported Bob OS keys as journal fields: the DND end time only as whether one is set (`dnd_timer`). */
function osJournalFields(os: ReportedOs): Record<string, string | boolean | undefined> {
  const { dnd_until: dndUntil, ...rest } = os;
  return dndUntil === undefined ? rest : { ...rest, dnd_timer: dndUntil !== null };
}

/** Stores a paired device's reported settings. They are the truth unless a web
 *  change is pending; then a matching report clears it, the session's first
 *  differing report gets one re-push (it may predate the push sent after
 *  welcome), and any later differing report wins, so a clamped value never sticks. */
async function syncReportedSettings(
  ctx: ControlContext, userId: string, deviceId: string, payload: DeviceStatePayload, ring: RingKeys, os: ReportedOs, firstReport: boolean,
): Promise<void> {
  const { deps, socket, session } = ctx;
  const { volume, muted, mode, dnd, wake_word: wakeWord } = payload;
  const wake = wakeWord !== undefined ? { wake_word: wakeWord } : {};
  try {
    const db = await deps.getDb();
    const result = await setDeviceSettings(db, userId, deviceId, { volume, muted, mode, dnd, ...ring, ...wake, ...os }, { keepPending: firstReport });
    if (result.outcome === 'synced') {
      const pushedAt = session.settingsPushedAt;
      journal('v2.device_settings_synced', {
        session: session.id, direction: 'to_device', ...(pushedAt !== undefined ? { ack_ms: Date.now() - pushedAt } : {}),
      });
    } else if (result.outcome === 'kept_pending') {
      // The one re-push carries only what is still pending, never the whole stored set.
      deps.deviceSessions.pushDeviceControl(socket, session, pendingOnly(forFirmware(result.settings, result.ringReported, result.wakeWordPending, result.os), result.pendingKeys));
    } else if (result.outcome === 'device_override') {
      journal('v2.device_settings_synced', { session: session.id, direction: 'device_override' });
    } else if (firstReport) {
      journal('v2.device_settings_synced', { session: session.id, direction: 'from_device' });
    }
    if (result.changed.length > 0) {
      await traceSpan(
        'device-settings-changed',
        toSpanAttrs({ surface: 'device', userId, metadata: { fields: result.changed.join(',') } }),
        () => deviceJournal('v2.device_settings_changed', { session: session.id, fields: result.changed.join(',') }),
      );
    }
  } catch (error) {
    journal('v2.device_settings_write_failed', { session: session.id, error: errorName(error) });
  }
}

export async function handleDeviceState(ctx: ControlContext, dto: Extract<ClientControlDto, { type: 'device_state' }>): Promise<void> {
  const { deps, socket, session } = ctx;
  // Allowed in any paired stage (the device reports a volume key press
  // mid-playback). Kept on the session, where the registry and the web read
  // it, and persisted per device (legacy sessions have none).
  if (session.stage === 'await_hello') return sendError(socket, session, 'STATE_VIOLATION');
  const wasDnd = session.deviceState?.dnd === true;
  const wasGuest = session.deviceState?.guest === true;
  // What the announcements read until now: a guest, or a Bob OS box that had not said yet.
  const wasHeld = guestAtBox(session, socketHasCap(socket, 'os_settings'));
  const { volume, muted, mode, dnd, ring_seconds, ring_sound, wake_word, battery_pct, charging, fw_version } = dto.payload;
  // Older firmware reports no ring keys and no wake word.
  const ring: RingKeys = ring_seconds !== undefined && ring_sound !== undefined ? { ring_seconds, ring_sound } : {};
  const wake = wake_word !== undefined ? { wake_word } : {};
  // A Bob OS box also reports mic off, silent, its DND end and its personality (the turn reads silent and personality).
  const os = reportedOs(socket, dto.payload);
  // And whether a guest is at it: the turn (turn/guest.ts) and the announcements read it.
  const guest = reportedGuest(socket, dto.payload, wasGuest);
  const isGuest = guest.guest === true;
  // And whether its camera is held off: the turn then offers no selfie.
  const camera = reportedCamera(socket, dto.payload);
  session.deviceState = { volume, muted, mode, dnd, ...ring, ...wake, ...keptOs(socket, session.deviceState), ...os, ...guest, ...camera, battery_pct, charging, fw_version };
  // A guest's chat starts empty and goes with the guest.
  if (wasGuest !== isGuest) session.guestMessages = undefined;
  const health = healthFields(dto.payload);
  deviceJournal('v2.device_state', { session: session.id, volume, muted, mode, dnd, ...ring, ...wake, ...osJournalFields(os), ...guest, ...camera, ...health });
  const userId = sessionUserId(session);
  if (health !== undefined) {
    const metadata = Object.fromEntries(Object.entries(health).map(([key, value]) => [key, String(value)]));
    await traceSpan('device-health', toSpanAttrs({ surface: 'device', ...(userId !== undefined ? { userId } : {}), metadata }), () => undefined);
  }
  const auth = session.auth;
  const firstReport = session.settingsReported !== true;
  session.settingsReported = true;
  if (userId !== undefined && auth?.kind === 'device') {
    await syncReportedSettings(ctx, userId, auth.deviceId, dto.payload, ring, os, firstReport);
    getAccountEvents().publish(userId, { type: 'device.changed', device_id: auth.deviceId });
  }
  // Leaving DND, a guest leaving, or a Bob OS box's first report with no guest delivers what was held (a no-op unless ready).
  if ((wasDnd && !dnd) || (wasHeld && !isGuest)) deps.deviceSessions.flushPending(session);
}

// Weak ownership follows socket lifetime; no global device-id registry grows.
const lastDeviceLogAt = new WeakMap<DeviceSession, number>();

export async function handleDeviceLog(ctx: ControlContext, dto: Extract<ClientControlDto, { type: 'device_log' }>): Promise<void> {
  const { session, socket } = ctx;
  if (session.stage === 'await_hello') return sendError(socket, session, 'STATE_VIOLATION');
  if (session.auth?.kind !== 'device' && session.auth?.kind !== 'legacy') return sendError(socket, session, 'UNPAIRED');
  const now = Date.now();
  const previous = lastDeviceLogAt.get(session);
  if (previous !== undefined && now - previous < 1000) return;
  lastDeviceLogAt.set(session, now);
  const { event, uptime_ms, heap_free, heap_largest } = dto.payload;
  const userId = sessionUserId(session);
  await traceSpan('device-log', toSpanAttrs({
    surface: 'device', workflowNamespace: session.id,
    ...(dto.turn_ref !== undefined ? { turnId: dto.turn_ref } : {}),
    ...(userId !== undefined ? { userId } : {}),
    metadata: { device_event: event, uptime_ms: String(uptime_ms), heap_free: String(heap_free), heap_largest: String(heap_largest) },
  }), () => {
    recordObservationMetrics([
      { name: 'device.heap_free_bytes', value: heap_free }, { name: 'device.heap_largest_bytes', value: heap_largest },
      { name: 'device.uptime_ms', value: uptime_ms },
    ]);
    deviceJournal('v2.device_log', {
      session: session.id, ...(dto.turn_ref !== undefined ? { turn_id: dto.turn_ref } : {}),
      device_event: event, uptime_ms, heap_free, heap_largest,
    });
  });
}

/** Keeps the device's latest navigation catalog, in any paired stage (a pin can change while Bob speaks). The
 *  journal gets its size only, never a label or phrase. */
export function handleUiCatalog(ctx: ControlContext, dto: Extract<ClientControlDto, { type: 'ui_catalog' }>): void {
  const { socket, session } = ctx;
  if (session.stage === 'await_hello') return sendError(socket, session, 'STATE_VIOLATION');
  session.uiCatalog = dto.payload.targets;
  journal('v2.ui_catalog', { session: session.id, targets: dto.payload.targets.length });
}

/** The box's answer to a `ui` command, handed to the device_ui call waiting for that target. Only from a socket whose
 *  hello listed cap 'ui_result'; an unmatched one is ignored. The journal never carries its line. */
export function handleUiResult(ctx: ControlContext, dto: Extract<ClientControlDto, { type: 'ui_result' }>): void {
  const { socket, session } = ctx;
  const matched = socketHasCap(socket, 'ui_result') && settleUiResult(session, dto.payload);
  journal('v2.ui_result', { session: session.id, ok: dto.payload.ok, matched });
}

export async function handleAnnounceAck(ctx: ControlContext, dto: Extract<ClientControlDto, { type: 'announce_ack' }>): Promise<void> {
  const { deps, socket, session } = ctx;
  if (session.stage === 'await_hello') return sendError(socket, session, 'STATE_VIOLATION');
  const userId = sessionUserId(session);
  const known = userId !== undefined && deps.deviceSessions.ackAnnouncement(userId, dto.payload.announce_id);
  traceSpan(
    'device-announce-acked',
    toSpanAttrs({ surface: 'device', ...(userId !== undefined ? { userId } : {}), metadata: { action: dto.payload.action } }),
    () => journal('v2.announce_acked', { session: session.id, action: dto.payload.action, known }),
  );
}


export async function handleListConversations(ctx: ControlContext): Promise<void> {
  const { deps, socket, session } = ctx;
  if (session.stage !== 'ready') return sendError(socket, session, 'STATE_VIOLATION');
  let conversations: Pick<StoredConversation, 'id' | 'title'>[] = [];
  const userId = sessionUserId(session);
  if (userId !== undefined) {
    // The active Space's threads first. A failure here costs only the thread
    // rows, never the General list below.
    let threads: { id: string; title: string }[] = [];
    try {
      threads = await pickerThreads(await deps.getDb(), userId, sessionDeviceId(session));
    } catch (error) {
      journal('v2.conversation_list_failed', { session: session.id, error: errorName(error) });
    }
    try {
      const general = await listConversations(await deps.getDb(), userId, { limit: CONVERSATIONS_LIST_CAP - threads.length });
      conversations = [...threads, ...general];
    } catch (error) {
      journal('v2.conversation_list_failed', { session: session.id, error: errorName(error) });
      conversations = threads;
    }
  }
  journal('v2.conversation_listed', { session: session.id, count: conversations.length });
  return sendDto(socket, {
    v: V2_VERSION, type: 'conversations', id: messageId('conv'), payload: { conversations: conversations.map(({ id, title }) => ({ id, title })) },
  });
}

export async function handleListSpaces(ctx: ControlContext): Promise<void> {
  const { deps, socket, session } = ctx;
  if (session.stage !== 'ready') return sendError(socket, session, 'STATE_VIOLATION');
  // Live Spaces the account is an active member of (archived and revoked never
  // listed), newest first, capped for device RAM. A store outage answers an
  // empty list, as list_conversations does.
  let spaces: SpaceRef[] = [];
  const userId = sessionUserId(session);
  if (userId !== undefined) {
    try {
      spaces = (await listSpaces(await deps.getDb(), userId)).slice(0, SPACES_LIST_CAP).map(({ id, name }) => ({ id, name }));
    } catch (error) {
      journal('v2.space_list_failed', { session: session.id, error: errorName(error) });
    }
  }
  journal('v2.space_listed', { session: session.id, count: spaces.length });
  return sendDto(socket, { v: V2_VERSION, type: 'spaces', id: messageId('spcs'), payload: { spaces } });
}
