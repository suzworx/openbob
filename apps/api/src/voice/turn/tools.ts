import { createSpaceMemberTools, localTimeDuesEnabled } from '@bob/ai';
import {
  type DeviceControlPatch,
  type GamePayload,
  type PicturePayload,
  type SessionDto,
  type UiTarget,
} from '../protocol.ts';
import { DEFAULT_DEVICE_SETTINGS } from '../../devices/settings-store.ts';
import type { DeviceAuth } from '../../devices/device-auth.ts';
import type { FirstPartyToolContext } from '../tool-providers.ts';
import { sendPictureToBox, type PictureReuse, type UiState } from '../device-tools.ts';
import { getConversationScope, isSharedConversation } from '../../conversations/scope.ts';
import { keepForActiveGame, type GameScope } from '../game-tools.ts';
import { currentGame } from '../games-store.ts';
import { type Db } from '../../platform/db/db.ts';
import { moduleJournal } from '../../platform/logger.ts';
import { ensurePrivateSpace, getSpace } from '../../spaces/store.ts';
import { getActiveSpace } from '../../spaces/active.ts';
import { bindSpaceMemberCallbacks } from '../../conversations/space-member-callbacks.ts';
import { type LocalTimeScope } from '../../conversations/invocations-service.ts';
import { showPicture } from '../../devices/pictures/service.ts';
import type { Tool } from 'ai';
import { sharedTurn, type TurnMemoryContext } from './context.ts';
import { getConversationStream } from '../../conversations/store.ts';
import { guestTurn, guestUiState } from '../../turn/guest.ts';
import type { TurnDeps } from './deps.ts';
import { dropSttPartials, watchSttPartials } from './stream-stt.ts';
import type { GoogleTurnAnchor } from '../../integrations/google-tools.ts';
import {
  firstPartyToolGroups, isLivePrivateScope, lazyAnchor, readGameScope, spaceProductivityTools,
} from '../../turn/tool-wiring.ts';
import { mcpTurnTools } from '../../mcp/turn.ts';

const journal = moduleJournal('voice');

/** The session fields the device tools read: the upgrade outcome (auth) and the box's navigation state. A local shape,
 *  not session-handlers' DeviceSession, whose module imports this one. */
type DeviceTurnSession = SessionDto & { auth?: DeviceAuth; uiCatalog?: readonly UiTarget[]; uiConfirm?: UiState['uiConfirm']; uiPending?: UiState['uiPending'] };

/** The account's active Space when it names a live space the account is
 *  still a member of; null for no pointer, a cleared one, or any read error,
 *  so the turn falls back to the private space. The space kind is
 *  checked separately to gate list_space_members. */
async function resolveActiveSpace(db: Db, userId: string): Promise<{ spaceId: string; name: string } | null> {
  try {
    const active = await getActiveSpace(db, userId);
    if (!active || active.spaceId === null || active.name === null) return null;
    return { spaceId: active.spaceId, name: active.name };
  } catch {
    return null;
  }
}

/** The space a live shared conversation's turn binds its tools to; null
 *  for a private turn or a shared conversation that is gone or archived. */
function sharedSpace(session: SessionDto, memory: TurnMemoryContext): { spaceId: string; name: string } | null {
  const scope = memory.conversation ?? null;
  if (scope === null || scope.spaceId === null || scope.archivedAt !== null || !sharedTurn(session, memory)) return null;
  return { spaceId: scope.spaceId, name: scope.spaceName ?? '' };
}

/**
 * Timers, voice tools (the same Space as the productivity tools; omitted with
 * them when no Space resolved) and device tools. Building them touches no
 * store; the caller's try/catch still degrades the turn if one throws.
 */
function deviceTurnTools(
  deps: TurnDeps,
  session: SessionDto,
  memory: TurnMemoryContext,
  spaceId: string | null,
  spaceKind: 'private' | 'space' = sharedTurn(session, memory) ? 'space' : 'private',
  mcpTools?: Record<string, Tool>,
): { timers: Record<string, Tool>; late: Record<string, Tool> } {
  // `late` (voice, device, MCP) follows memory in the tool order.
  return firstPartyToolGroups(deviceToolContext(deps, session, memory, spaceId, spaceKind, mcpTools));
}

/** The device turn's first-party context: device tools bind to the calling device (the web chat drives every connected one). */
export function deviceToolContext(deps: TurnDeps, session: SessionDto, memory: TurnMemoryContext, spaceId: string | null, spaceKind: 'private' | 'space' = sharedTurn(session, memory) ? 'space' : 'private', mcpTools?: Record<string, Tool>): FirstPartyToolContext {
  const { db, userId, timeZone } = memory;
  const deviceSession = session as DeviceTurnSession;
  const auth = deviceSession.auth;
  return {
    db, userId, timeZone, spaceId, spaceKind,
    conversationId: session.activeConversationId ?? null,
    turnId: session.turnRef ?? null,
    surface: 'device',
    timersChanged: deps.timersChanged,
    ...(mcpTools && Object.keys(mcpTools).length > 0 ? { mcpTools } : {}),
    device: {
      registry: deps.deviceSessions,
      userId,
      deviceId: auth?.kind === 'device' ? auth.deviceId : null,
      ...(auth?.kind === 'device' ? { deviceName: auth.name } : {}),
      state: () => session.deviceState,
      apply: (patch: DeviceControlPatch) => {
        session.deviceState = { ...(session.deviceState ?? DEFAULT_DEVICE_SETTINGS), ...patch };
      },
      // The box's latest ui_catalog and pending confirm card live on its session (device_ui); a guest's turn sees its guest screens only.
      uiState: () => (guestTurn(session) ? guestUiState(deviceSession) : deviceSession),
      privateTurn: !sharedTurn(session, memory) && !guestTurn(session),
      // A picture search started while the person spoke is the show_picture flow's own (I-42.1-lat-d).
      pictureReuse: (input, signal) => reusePictureSpeculation(session, session.turnRef, input, signal),
      // The turn's own stage journal id (never on the wire).
      ...(session.turnRef === undefined ? {} : { turnId: session.turnRef }),
    },
  };
}

/** The capability half of a device turn's tool set, with its Space context. */
export interface TurnCapabilities {
  /** The actual Space targeted by productivity and voice tools, which may differ from the conversation. */
  toolSpaceId?: string | null;
  capabilityTools: Record<string, Tool>;
  /** The voice and device tools, placed after memory. */
  lateTools?: Record<string, Tool>;
  spaceContext: string | null;
  scope: 'private' | 'space';
  spaceMs: number;
  /** The game scope read's ms, for the prep journal. */
  gameMs?: number;
  /** The conversation's game scope; null with no conversation or when the games store failed. */
  game: GameScope | null;
}

/** The device conversation's game scope, read before any other tool. */
async function turnGameScope(deps: TurnDeps, session: SessionDto, memory: TurnMemoryContext): Promise<GameScope | null> {
  const conversationId = session.activeConversationId;
  // Games live only in private conversations, never a shared one. A guest's turn has none: the game is the household
  // conversation's (its players, its round), so a guest neither resumes it nor leaves one open for them.
  if (!conversationId || sharedTurn(session, memory) || guestTurn(session)) return null;
  const auth = (session as DeviceTurnSession).auth;
  const deviceId = auth?.kind === 'device' ? auth.deviceId : null;
  // The box draws the scoreboard (E-9.1-e4): the row as the wire words it, to this device only, and only when its
  // hello listed the `game` cap (device-sessions.sendGame). A turn with no device bound pushes nothing.
  const pushGame = deviceId === null ? undefined : (payload: GamePayload, force: boolean): void => {
    deps.deviceSessions.sendGame(memory.userId, deviceId, payload, force);
  };
  // Whether this is a stream comes from the conversation row, never the game scope; an unreadable row fails closed.
  const stream = getConversationStream(memory.db, memory.userId, conversationId)
    .then((row) => row?.presetId != null, () => true)
    .then((child) => { memory.streamChild = child; });
  const [scope] = await Promise.all([readGameScope(memory.db, memory.userId, {
    conversationId, deviceId, timeZone: memory.timeZone, streams: true,
    ...(session.typedGame !== undefined ? { start: session.typedGame } : {}),
    ...(pushGame === undefined ? {} : { pushGame }),
  }), stream]);
  return scope;
}

/** The productivity tools and Space context, bound to the active Space
 *  (or the shared conversation's space), else the private one. A spaces-store
 *  failure leaves them out; the rest of the turn's tools still build. */
async function spaceTools(memory: TurnMemoryContext, session: SessionDto): Promise<{
  productivityTools: Record<string, Tool>; spaceContext: string | null; scope: 'private' | 'space'; toolSpaceId: string | null; spaceMs: number;
}> {
  const spaceStartedAt = Date.now();
  const localTimeDues = localTimeDuesEnabled();
  const timeScope: LocalTimeScope = { timeZone: memory.timeZone, localTimeDues };
  try {
    // A shared conversation's turn's tools act on its space.
    const active = sharedSpace(session, memory) ?? await resolveActiveSpace(memory.db, memory.userId);
    if (active) {
      let memberTools: Record<string, Tool> = {};
      let allowNotifyEmail = false;
      // The account's own private Space keeps the private scope (the app, Google and timeline tools need it); any other
      // Space is shared. A failed read stays 'space': the app tools are then withheld rather than offered where they may
      // not belong.
      let spaceKind: 'private' | 'space' = 'space';
      try {
        const space = await getSpace(memory.db, memory.userId, active.spaceId);
        allowNotifyEmail = space.kind === 'private';
        spaceKind = space.kind === 'private' ? 'private' : 'space';
        memberTools = space.kind !== 'private' ? createSpaceMemberTools(bindSpaceMemberCallbacks(memory.db, memory.userId, active.spaceId)) : {};
      } catch {
        // Space fetch failed, skip member tools but continue with context
      }
      return {
        productivityTools: {
          ...spaceProductivityTools(memory.db, memory.userId, active.spaceId, timeScope, {
            calendarName: active.name,
            allowNotifyEmail,
          }),
          ...memberTools,
        },
        spaceContext: `[Active space]
Tasks, events, reminders and notes you create or list belong to the space "${active.name}".`,
        scope: spaceKind,
        toolSpaceId: active.spaceId,
        spaceMs: Date.now() - spaceStartedAt,
      };
    }
    const space = await ensurePrivateSpace(memory.db, memory.userId);
    return {
      productivityTools: spaceProductivityTools(memory.db, memory.userId, space.id, timeScope, { allowNotifyEmail: true }),
      spaceContext: null, scope: 'private', toolSpaceId: space.id, spaceMs: Date.now() - spaceStartedAt,
    };
  } catch {
    return { productivityTools: {}, spaceContext: null, scope: 'private', toolSpaceId: null, spaceMs: Date.now() - spaceStartedAt };
  }
}

/**
 * The capability tools of a device turn, built whether or not memory is
 * available, so memory-on and memory-off turns offer the same set. Productivity
 * tools bind to the active Space, else the private one. A spaces-store failure
 * omits the productivity and voice tools; timers and device tools remain.
 * The game scope and the Space are read in parallel (independent store reads);
 * the Google tools are not built here: they need the prepared anchor, so the
 * caller starts googleTurnTools once the turn is prepared and appends them.
 */
export async function buildTurnCapabilities(deps: TurnDeps, session: SessionDto, memory: TurnMemoryContext): Promise<TurnCapabilities> {
  const spacePromise = spaceTools(memory, session);
  const mcpPromise = isLivePrivateScope(memory.conversation)
    ? mcpTurnTools({
      mcp: deps.mcp, userId: memory.userId, conversationId: session.activeConversationId ?? null,
      turnId: session.turnRef ?? null, surface: 'device',
    })
    : Promise.resolve({});
  const gameStartedAt = Date.now();
  const game = await turnGameScope(deps, session, memory);
  const gameMs = Date.now() - gameStartedAt;
  // An ACTIVE game replaces every capability tool with its own, keeping only
  // set_volume. No Space, productivity, timer, voice or MCP tool is offered for it
  // (the parallel Space read is discarded, and mcpPromise resolves to nothing used).
  if (game?.mode === 'active') {
    const kept = keepForActiveGame(deviceTurnTools(deps, session, memory, null).late, game);
    return { capabilityTools: game.tools, lateTools: kept, spaceContext: null, scope: 'private', spaceMs: 0, gameMs, game };
  }
  const { productivityTools, spaceContext, scope, toolSpaceId, spaceMs } = await spacePromise;
  const mcpTools = await mcpPromise;
  // Timers lead; voice/device/MCP tools go last as `lateTools`, after memory.
  const groups = deviceTurnTools(deps, session, memory, toolSpaceId, scope, mcpTools);
  return { capabilityTools: { ...groups.timers, ...productivityTools, ...(game?.tools ?? {}) }, lateTools: groups.late, toolSpaceId, spaceContext, scope, spaceMs, gameMs, game };
}

/** The Google tools of a private, prepared device turn; {} when it is not one,
 *  when no Google runtime is configured, or on any failure. They go last in
 *  the capability tools, after the game tools. */
export async function googleTurnTools(deps: TurnDeps, memory: TurnMemoryContext, signal?: AbortSignal, gate?: Promise<void>): Promise<Record<string, Tool>> {
  if (gate !== undefined) {
    // A speculative run: the anchor message is written after turn_end, so the tools get it lazily, once the commit has
    // released the gate (after prepare settled). A discarded run never calls it.
    const conversationId = memory.conversation?.conversationId;
    if (!deps.googleTools || !conversationId || !mayOfferGoogleTools(deps, memory)) return {};
    const anchor = lazyAnchor(gate, () => preparedAnchor(memory, conversationId));
    return deps.googleTools({ userId: memory.userId, anchor, allowNewOperations: true, signal }).catch(() => ({}));
  }
  const prepared = memory.prepared;
  if (!deps.googleTools || !prepared || !mayOfferGoogleTools(deps, memory)) return {};
  return deps.googleTools({ userId: memory.userId, conversationId: prepared.conversationId, messageId: prepared.userMessageId, allowNewOperations: true, signal }).catch(() => ({}));
}

/** Whether a device turn in this scope could be offered the Google runtime's tools (the Google tools and the routine tools):
 *  the runtime is wired and the scope is a live private space. The routine tools reach every private turn (routines/tools.ts,
 *  through google-runtime.ts), so a linked-account read could not narrow this. A speculative run gets them on a lazy anchor. */
function mayOfferGoogleTools(deps: TurnDeps, memory: TurnMemoryContext): boolean {
  return deps.googleTools !== undefined && isLivePrivateScope(memory.conversation);
}

/** The anchor prepareTurn wrote, in `conversationId`; null before the write, or when it landed the turn elsewhere. */
function preparedAnchor(memory: TurnMemoryContext, conversationId: string): GoogleTurnAnchor | null {
  const prepared = memory.prepared;
  return prepared && prepared.conversationId === conversationId ? { conversationId, messageId: prepared.userMessageId } : null;
}

/** An app's tools, on a live private space only; {} without the extension, outside that scope, or on any failure. With
 * `gate` (the early prep, or a speculative run's commit) they are built at once on a lazy anchor, like the Google tools:
 * the model never waits for the anchor write, and each execution reads the anchor once `gate` settles (failing closed when
 * it never landed in this conversation), then checks it with the installation, scope and policy. Without `gate` the turn
 * is prepared already. */
export async function appTurnTools(deps: TurnDeps, memory: TurnMemoryContext, signal?: AbortSignal, gate?: Promise<void>): Promise<Record<string, Tool>> {
  const apps = deps.appTurnTools;
  const scope = memory.conversation;
  if (!apps || !isLivePrivateScope(scope)) return {};
  const { conversationId } = scope;
  const lazy = gate === undefined ? null : lazyAnchor(gate, () => preparedAnchor(memory, conversationId));
  const anchor = lazy === null ? preparedAnchor(memory, conversationId) : { conversationId, messageId: () => lazy().then(({ messageId }) => messageId) };
  if (!anchor) return {};
  signal?.throwIfAborted();
  const binding = await apps.preflight(memory.db, memory.userId, conversationId).catch(() => null);
  if (!binding) return {};
  signal?.throwIfAborted();
  const { tools } = await apps.tools(memory.db, memory.userId, binding, anchor).catch(() => ({ tools: {} }));
  signal?.throwIfAborted();
  return tools;
}

// ---------------------------------------------------------------- speculative picture start

/**
 * A speculative picture start (I-42.1-lat-d/e/f, A7): as soon as a turn's words read as a picture ask, the show_picture
 * flow starts (search, fetch, vet, store) while the model decides, and the tool reuses that vetted result by normalized
 * query instead of starting its own. A complete streamed partial starts it at once (A3), while the person is still
 * speaking, so the search runs before the model's tool call; the fragment guard still rejects an article, a bare
 * modifier or a word still being spoken. A partial is a prefetch, never a decision: the flow's vetted picture is pushed
 * to the box the moment it lands (I-42.1-lat-f) only once the ask is confirmed (the final transcript, a typed turn or
 * the model's own tool call), so a final that adds or changes words ("dog" -> "dog sled")
 * supersedes the partial flow before its picture can appear. The tool then reports the picture already on screen and
 * never sends a second one. Only a private, non-guest device turn with the picture tools gets that push; a saved
 * stand-in, an unsure, a timeout, a cancel and a discarded flow send nothing. A keyed miss, a budget spent early or a
 * turn that never asks falls back to the normal flow. The vet gate is the flow's own: a reused result is a result
 * showPicture produced. The box's own local ask (plan 42.1 B1/B2, origin `local_ask`) enters the same flow: one per
 * turn, at the same run cap, and just as much a prefetch — a final with other words discards it before it can show.
 * Journal: v2.picture_speculation { phase: started | reused | discarded, origin, reason, pipeline, ms }, never the query.
 *   A differing final's discard is `reason: superseded`, origin the partial.
 */

type PictureInput = Parameters<typeof showPicture>[2];
type PicturePurpose = PictureInput['purpose'];
type PictureResult = Awaited<ReturnType<typeof showPicture>>;
/** Where the ask was first read: a changed streamed partial, the partial at the end of turn, the final transcript,
 *  a typed turn's text, or the box's own confident local ask (plan 42.1 B1/B2). */
type PictureSource = 'partial' | 'partial_stable' | 'final' | 'typed' | 'local_ask';
/** The sources the turn's own words can start (everything but the box's local hint). */
type PictureSpeculationSource = Exclude<PictureSource, 'local_ask'>;
/** The asks that are the turn's own final words: the final transcript and a typed turn. Only one of these (or a
 *  matching tool call) confirms a prefetch for an early send (A7). The end-of-turn hypothesis, every streamed partial
 *  and the box's local ask are prefetches: their flow may start and search, but its picture waits for the final
 *  words. */
const AUTHORITATIVE_SOURCES: ReadonlySet<PictureSource> = new Set(['final', 'typed']);
/** The narrow dependency surface a start needs. */
type PictureDeps = Pick<TurnDeps, 'getDb' | 'deviceSessions'>;
type PictureDiscard = 'declined' | 'miss' | 'superseded' | 'aborted' | 'timeout' | 'error';

/** Runs one turn may start: a partial that parses, then the final that corrects it. */
const PICTURE_SPECULATION_RUNS = 2;

/** A partial that ends on a bare modifier is still the noun's beginning ("show me a red" before "red panda"). A
 *  final or end-of-turn start is never gated by this: by then the person has stopped speaking. */
const PARTIAL_INCOMPLETE_MODIFIERS: ReadonlySet<string> = new Set([
  'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'violet', 'pink', 'brown', 'black', 'white', 'grey', 'gray',
  'gold', 'golden', 'silver', 'big', 'small', 'little', 'tiny', 'huge', 'giant', 'baby', 'cute', 'young', 'old',
]);

/** Common picture subjects a partial's last word may be a cut version of: "pan" is still "panda" being spoken
 *  ("panther", "pangolin"), "whal" is "whale". The complete word itself is complete; only a strict prefix waits. */
const PARTIAL_KNOWN_NOUNS: readonly string[] = [
  'ant', 'bear', 'beaver', 'bee', 'bird', 'buffalo', 'butterfly', 'camel', 'cat', 'cheetah', 'chicken', 'cow',
  'crocodile', 'deer', 'dog', 'dolphin', 'donkey', 'duck', 'eagle', 'elephant', 'emu', 'fish', 'flamingo', 'fox',
  'frog', 'giraffe', 'goat', 'gorilla', 'hamster', 'hedgehog', 'hippo', 'horse', 'kangaroo', 'kitten', 'koala',
  'leopard', 'lion', 'lizard', 'llama', 'lobster', 'monkey', 'moose', 'mouse', 'octopus', 'ostrich', 'otter', 'owl',
  'panda', 'pangolin', 'panther', 'parrot', 'peacock', 'pelican', 'penguin', 'pig', 'pigeon', 'pony', 'puppy',
  'rabbit', 'raccoon', 'reindeer', 'rhino', 'robin', 'rocket', 'rooster', 'shark', 'sheep', 'snail', 'snake',
  'spider', 'squirrel', 'swan', 'tiger', 'toad', 'turkey', 'turtle', 'whale', 'wolf', 'wombat', 'zebra',
];

/** Every word a partial's cut tail may be the beginning of. */
const PARTIAL_COMPLETIONS: readonly string[] = [...PARTIAL_KNOWN_NOUNS, ...PARTIAL_INCOMPLETE_MODIFIERS];

/** True while `word` is only the beginning of a known modifier or picture noun ("pan" before "panda"). */
function cutPartialWord(word: string): boolean {
  return PARTIAL_COMPLETIONS.some((known) => known.length > word.length && known.startsWith(word));
}

/** A query that names no subject of its own: an article, a demonstrative, a pronoun or a linking word. */
const SUBJECTLESS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'some', 'this', 'that', 'these', 'those', 'of', 'for', 'with', 'and', 'or', 'to',
  // Pronouns and a bare "show me" are the person still speaking, never a subject ("show me" must not become "me").
  'me', 'us', 'it', 'them', 'him', 'her', 'you',
]);

interface PictureAsk { query: string; purpose: PicturePurpose }

interface PictureSpeculation {
  turnRef: string;
  /** The normalized query (pictureKey) the flow was started for. */
  key: string;
  /** The ask's purpose, for the caption and layout of a picture sent at vet time. */
  purpose: PicturePurpose;
  source: PictureSource;
  startedAt: number;
  controller: AbortController;
  promise: Promise<PictureResult>;
  /** The ask is the turn's own final words (the final transcript, a typed turn or a matching tool call), never a bare
   *  streamed partial or idea-of-the-moment hypothesis. Only a confirmed flow may push at vet time (A7). */
  confirmed: boolean;
  /** Resolves once the ask is confirmed, or the slot is discarded or aborted; never rejects. */
  confirmation: Promise<void>;
  confirm: () => void;
  /** The `picture` payload already pushed to the box at vet time (I-42.1-lat-f), or null until then. */
  delivered: PicturePayload | null;
  /** Resolves once the vet-time push was attempted (never rejects), so a tool reuse reads its outcome. */
  delivery: Promise<void>;
  /** The abort signal already bound to this slot (a cancel aborts the flow). */
  bound?: AbortSignal;
  /** Its result reached show_picture (a discard after this is silent: the flow was used). */
  reused: boolean;
}

interface PictureRuns { turnRef: string; runs: number }

const pictureSpeculations = new WeakMap<SessionDto, PictureSpeculation>();
const pictureRuns = new WeakMap<SessionDto, PictureRuns>();
/** The turn a box's local ask was last taken for: at most one per turn (plan 42.1 B2). */
const localAsks = new WeakMap<SessionDto, string>();

/** The account and its calling box; the picture flow needs both, and only a paired device has them. */
function pictureOwner(session: SessionDto): { userId: string; deviceId: string } | null {
  const auth = (session as DeviceTurnSession).auth;
  return auth?.kind === 'device' ? { userId: auth.userId, deviceId: auth.deviceId } : null;
}

/** The ask lead: a wake word and "please" never reach the query the model names. */
const ASK_LEAD = String.raw`(?:(?:hey|hi|okay|ok)\s+)?(?:bob\b[,\s]*)?(?:please\s+)?`;

function askPattern(body: string): RegExp {
  return new RegExp(`^${ASK_LEAD}${body}`, 'iu');
}

/** The asks worth a search before the model decides, most specific first; each captures the subject it names. */
const PICTURE_ASKS: ReadonlyArray<readonly [RegExp, PicturePurpose]> = [
  [askPattern(String.raw`show\s+me\s+(?:a\s+|an\s+|the\s+)?recipe\s+(?:for|of)\s+(.+)$`), 'recipe'],
  [askPattern(String.raw`how\s+(?:do|can|could|should)\s+(?:i|you|we)\s+make\s+(.+)$`), 'recipe'],
  [askPattern(String.raw`how\s+to\s+make\s+(.+)$`), 'recipe'],
  [askPattern(String.raw`what\s+(?:does|do)\s+(.+?)\s+look\s+like\b`), 'answer'],
  [askPattern(String.raw`(?:show|tell)\s+me\s+what\s+(.+?)\s+(?:looks?|is)\s+like\b`), 'answer'],
  [askPattern(String.raw`(?:show\s+me|show|let\s+me\s+see|i\s+want\s+to\s+see)\s+(?:a\s+|an\s+|the\s+)?(?:picture|photo|image|drawing|pic)\s+of\s+(.+)$`), 'answer'],
  [askPattern(String.raw`(?:a\s+|an\s+|the\s+)?(?:picture|photo|image|drawing|pic)\s+of\s+(.+)$`), 'answer'],
  [askPattern(String.raw`(?:show\s+me|show|let\s+me\s+see|i\s+want\s+to\s+see)\s+(.+)$`), 'answer'],
];

/** Nouns that a "show me ..." asks for as a screen or a spoken answer, not a picture search. */
const NOT_A_PICTURE: ReadonlySet<string> = new Set([
  'time', 'date', 'day', 'weather', 'forecast', 'temperature', 'news', 'timer', 'alarm', 'reminder', 'schedule',
  'task', 'tasks', 'note', 'notes', 'message', 'messages', 'email', 'emails', 'battery', 'volume', 'status',
  'joke', 'story', 'song', 'game', 'score', 'calendar',
  // The media noun alone is a fragment ("show me a picture"), never a subject to search for.
  'picture', 'photo', 'image', 'drawing', 'pic',
]);

/** A query that starts with an instruction is the ask itself, not its subject ("show me how to ..."). */
const VERB_START = /^(?:how|what|where|when|who|why|which|if|whether|to|can|could|would|should|do|does|did|is|are)\b/iu;

/** The query a picture ask names, or null when the rest is not a thing a picture can show. */
function cleanQuery(raw: string): string | null {
  let query = raw.normalize('NFC').trim().replace(/[.!?,;:]+$/u, '').trim();
  query = query.replace(/^(?:a|an|the|some)\s+/iu, '');
  query = query.replace(/[\s,]+(?:please|for me|now)$/iu, '').trim();
  query = query.replace(/\s+/g, ' ');
  if (query === '' || Array.from(query).length > 60) return null;
  const lower = query.toLowerCase();
  const lastWord = lower.split(' ').at(-1);
  if (lastWord !== undefined && SUBJECTLESS.has(lastWord)) return null;
  if (NOT_A_PICTURE.has(lower) || VERB_START.test(query)) return null;
  return query;
}

/** The subject and purpose of a picture ask, or null for anything else. Never includes the wake word. */
function pictureAsk(text: string): PictureAsk | null {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (oneLine === '') return null;
  for (const [pattern, purpose] of PICTURE_ASKS) {
    const match = pattern.exec(oneLine);
    if (match === null) continue;
    const query = cleanQuery(match[1] ?? '');
    if (query !== null) return { query, purpose };
  }
  return null;
}

/** The ask a streamed partial names, or null while it is still a fragment: a bare colour, a modifier with no noun
 *  yet ("show me a big red") or a word still being spoken ("red pan" before "red panda") is not a complete ask. */
function partialPictureAsk(text: string): PictureAsk | null {
  const ask = pictureAsk(text);
  if (ask === null) return null;
  const last = ask.query.split(' ').at(-1);
  if (last === undefined) return null;
  const lower = last.toLowerCase();
  return PARTIAL_INCOMPLETE_MODIFIERS.has(lower) || cutPartialWord(lower) ? null : ask;
}

/** The box's own "draw ..." grammar (plan 42.1 B1): the subject it names, searched like every other ask. */
function drawAsk(text: string): PictureAsk | null {
  const match = askPattern(String.raw`(?:draw|sketch|paint)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(.+)$`).exec(text);
  if (match === null) return null;
  const query = cleanQuery(match[1] ?? '');
  return query === null ? null : { query, purpose: 'answer' };
}

/** A line that still reads as an instruction is an ask, never a subject of its own: "show me a picture" must not
 *  become a search for those words. */
const LOCAL_ASK_START = /^(?:show|tell|let|draw|sketch|paint|give|see|i\s+want|can|could|would)\b/iu;

/** The subject a box's local ask names, or null when it is not a plausible short one (plan 42.1 B1/B2). The box sends
 *  the words its own grammar heard ("show me ...", "what does ... look like", "a picture of ...", "draw ...") or the
 *  bare subject it extracted: a full ask is parsed exactly as the final transcript is (plus the box's `draw` verb), and
 *  a bare subject is cleaned the way show_picture's query is, so a matching tool call pairs on the same normalized
 *  key. The fragment guard still holds: a bare modifier, an article, a media noun or a word still being spoken starts
 *  nothing. */
function localPictureAsk(raw: string): PictureAsk | null {
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  if (oneLine === '') return null;
  const named = pictureAsk(oneLine) ?? drawAsk(oneLine);
  const subject = named?.query ?? (LOCAL_ASK_START.test(oneLine) ? null : cleanQuery(oneLine));
  if (subject === null) return null;
  const last = subject.split(' ').at(-1)?.toLowerCase();
  if (last === undefined || PARTIAL_INCOMPLETE_MODIFIERS.has(last) || cutPartialWord(last)) return null;
  return named ?? { query: subject, purpose: 'answer' };
}

/** The normalized query that pairs a started flow with the model's own request; case, articles, filler words and
 *  punctuation never split a pair. The purpose is deliberately not part of it: the flow's vet is decided on the query
 *  and the image, the same rules for every purpose, and a reused clue picture still gets its neutral caption. */
function pictureKey(input: { query: string }): string {
  return input.query.normalize('NFC').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/^(?:picture|photo|image|drawing|pic)\s+of\s+/u, '')
    .replace(/^(?:a|an|the|some)\s+/u, '')
    .replace(/\s+(?:please|for me|now)$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The turn's started runs, reset by a new turn. */
function runsFor(session: SessionDto, turnRef: string): PictureRuns {
  const found = pictureRuns.get(session);
  if (found !== undefined && found.turnRef === turnRef) return found;
  const fresh = { turnRef, runs: 0 };
  pictureRuns.set(session, fresh);
  return fresh;
}

/** The flow itself: showPicture never throws, so a store failure is this result, not a rejected slot. */
function speculatedSearch(
  deps: Pick<TurnDeps, 'getDb'>, userId: string, ask: PictureAsk, signal: AbortSignal, turnRef: string,
): Promise<PictureResult> {
  return deps.getDb()
    .then((db) => showPicture(db, userId, ask, { signal, turnId: turnRef }))
    .catch((): PictureResult => ({ shown: 'none', reason: 'error' }));
}

/** Marks a slot's ask authoritative (once) and releases its confirmation wait. Idempotent. */
function confirmSpeculation(slot: PictureSpeculation): void {
  if (slot.confirmed) return;
  slot.confirmed = true;
  slot.confirm();
}

/** Binds a cancel to the flow; one signal per slot. */
function bindSpeculation(slot: PictureSpeculation, signal: AbortSignal | undefined): void {
  if (signal === undefined || slot.bound === signal) return;
  slot.bound = signal;
  if (signal.aborted) {
    slot.controller.abort();
    confirmSpeculation(slot);
    return;
  }
  signal.addEventListener('abort', () => {
    slot.controller.abort();
    // A cancelled flow never sends; confirming lets a delivery already waiting on the gate finish instead of hanging.
    confirmSpeculation(slot);
  }, { once: true });
}

/** The turn is over: a flow nothing reused stops now and is journaled discarded. Silent once it was reused. */
function discardPictureSpeculation(session: SessionDto, turnRef: string, reason: PictureDiscard): void {
  const slot = pictureSpeculations.get(session);
  if (slot === undefined || slot.turnRef !== turnRef) return;
  pictureSpeculations.delete(session);
  slot.controller.abort();
  // Releases a delivery waiting for the final (A7); it then sees the slot gone and sends nothing.
  confirmSpeculation(slot);
  if (!slot.reused) journal('v2.picture_speculation', { turn_id: turnRef, phase: 'discarded', origin: slot.source, reason });
}

/** Stops listening to the stream: a later origin owns this turn (I-42.1-lat-e). */
function stopPicturePartials(session: SessionDto): void {
  dropSttPartials(session);
}

/**
 * Records one streamed partial (A3): a complete picture ask starts the flow at once, while the person is still
 * speaking, so the search, fetch and vet overlap speech and the model's own step. A fragment (an article, a bare
 * modifier, a word still being spoken or a near-miss) starts nothing. Repeating the same normalized query is a no-op
 * (startPictureAsk keeps one flow per key); a later, different complete ask supersedes within the turn's run limit.
 */
function notePicturePartial(deps: PictureDeps, session: SessionDto, turnRef: string, text: string): void {
  try {
    const ask = partialPictureAsk(text);
    if (ask === null) return;
    startPictureAsk(deps, session, turnRef, ask, 'partial_stable');
  } catch {
    // Best effort: a partial never breaks the uplink.
  }
}

/**
 * Watches the turn's streamed partials for a complete picture ask (I-42.1-lat-e/A3): the first complete ask starts
 * the flow while the person is still speaking. Called at turn_start for a paired, streaming turn; a typed turn, a guest
 * or a box without the picture tools gets no watch.
 */
export function watchPicturePartials(deps: Partial<PictureDeps>, session: SessionDto, turnRef: string): void {
  const { getDb, deviceSessions } = deps;
  if (getDb === undefined || deviceSessions === undefined) return;
  try {
    if (pictureTurn(deviceSessions, session) === null) return;
    stopPicturePartials(session);
    const pictureDeps: PictureDeps = { getDb, deviceSessions };
    watchSttPartials(session, (hypothesis) => { notePicturePartial(pictureDeps, session, turnRef, hypothesis); });
  } catch {
    // Best effort: a watch that cannot be installed never fails the turn.
  }
}

/** Whether this turn is one show_picture is offered on: a paired box with the `picture` and `ui` caps, a private
 *  conversation, and not a guest's visit. A shared-space thread never offers it (privateTurn in the tool context). */
function pictureTurn(registry: NonNullable<TurnDeps['deviceSessions']>, session: SessionDto): { userId: string; deviceId: string } | null {
  const owner = pictureOwner(session);
  if (owner === null || session.guestTurn === true) return null;
  if (isSharedConversation(session.activeConversationId, null)) return null;
  if (!registry.hasCap(owner.userId, owner.deviceId, 'picture') || !registry.hasCap(owner.userId, owner.deviceId, 'ui')) return null;
  return owner;
}

/** Whether the conversation has an active game right now, read as the turn's tool path reads its game scope. A failed
 *  read counts as one (fail closed): a speculative picture must never reach the screen ahead of the game's own guard. */
async function activeGameNow(deps: PictureDeps, userId: string, conversationId: string | undefined): Promise<boolean> {
  if (conversationId === undefined) return false;
  try {
    return (await currentGame(await deps.getDb(), userId, conversationId))?.status === 'active';
  } catch {
    return true;
  }
}

/** Whether the pinned conversation is private, read as the turn's tool path reads it (`getConversationScope`, the same
 *  scope `privateTurn` is decided on): the `thr_` prefix alone never shows that a raw conversation id names a pair or
 *  group conversation. A thread ref, an unknown conversation and a failed read all answer false (fail closed): no
 *  speculative picture can reach a shared screen ahead of the tool path's own private gate. */
async function privateConversationNow(deps: PictureDeps, userId: string, ref: string | undefined): Promise<boolean> {
  if (ref === undefined) return true;
  if (isSharedConversation(ref, null)) return false;
  try {
    return (await getConversationScope(await deps.getDb(), userId, ref))?.spaceKind === 'private';
  } catch {
    return false;
  }
}

/** The vet-time push's synchronous invariants: this flow is still the turn's current one, it was not cancelled, the
 *  session is still on its turn, and its picture was not pushed yet. Read before the gate's awaits and again right
 *  before the send: a cancel, a decline, a supersede or a turn change can land while a read is in flight. */
function speculativeDeliveryCurrent(session: SessionDto, slot: PictureSpeculation): boolean {
  return pictureSpeculations.get(session) === slot
    && !slot.controller.signal.aborted
    && session.turnRef === slot.turnRef
    && slot.delivered === null;
}

/** Whether the vet-time push may run: the turn is still this flow's, it was not cancelled, show_picture would be offered
 *  now, the conversation is private and no game is in play. A Games tile turn or an active voice game hands its picture
 *  to the game guard at the tool call instead, so no speculative picture can bypass it (and in Pictionary the ask may
 *  name the word in play). A failed game or scope read answers false (fail closed). */
async function pictureDeliveryAllowed(
  deps: PictureDeps, session: SessionDto, owner: { userId: string; deviceId: string }, slot: PictureSpeculation,
): Promise<boolean> {
  const registry = deps.deviceSessions;
  if (registry === undefined) return false;
  if (!speculativeDeliveryCurrent(session, slot)) return false;
  if (session.typedGame !== undefined) return false;
  const allowed = pictureTurn(registry, session);
  if (allowed === null || allowed.userId !== owner.userId || allowed.deviceId !== owner.deviceId) return false;
  // Independent reads: one round trip's wait, and either one holds the picture.
  const [game, privateConversation] = await Promise.all([
    activeGameNow(deps, allowed.userId, session.activeConversationId),
    privateConversationNow(deps, allowed.userId, session.activeConversationId),
  ]);
  return !game && privateConversation;
}

/** Pushes a flow's vetted picture the moment it lands, before the model's tool call (I-42.1-lat-f): the box shows it
 *  while the reply is still being written, which is the whole point of the latency fix.
 *  A7: only a confirmed ask may send. A streamed partial (and the end-of-turn hypothesis) is a prefetch; the send waits
 *  for the final transcript, the typed turn or a matching tool call. A final that adds or changes words supersedes this
 *  slot while it waits, so a partial query ("dog") can never put its picture on screen for a fuller request ("dog sled").
 *  Only a `picture` the vet approved is pushed early: a saved stand-in, an `unsure`, a timeout and an aborted or
 *  discarded flow send nothing (the tool's own path still handles a saved fallback).
 *  Never throws; a failed or missed send leaves `delivered` null, so the tool sends as before. */
function deliverPictureSpeculation(
  deps: PictureDeps, session: SessionDto, owner: { userId: string; deviceId: string }, slot: PictureSpeculation,
): Promise<void> {
  const registry = deps.deviceSessions;
  if (registry === undefined) return Promise.resolve();
  return slot.promise.then(async (result) => {
    if (result.shown !== 'picture') return;
    await slot.confirmation;
    if (!speculativeDeliveryCurrent(session, slot)) return;
    if (!(await pictureDeliveryAllowed(deps, session, owner, slot))) return;
    // The gate awaited the confirmation, the game and scope reads: a cancel, a decline, a supersede or a turn change may
    // have landed since. Re-read the invariants synchronously, immediately before the send (`sendPictureToBox` never
    // awaits), so a stale result can never reach a box whose flow is gone.
    if (!speculativeDeliveryCurrent(session, slot)) return;
    const { sent, payload } = sendPictureToBox(registry, owner.userId, owner.deviceId, result, slot.purpose, slot.turnRef);
    if (sent > 0) slot.delivered = payload;
  }).catch(() => undefined);
}

/** True when `running` already owns this ask: the same turn and normalized key. An authoritative source (the final
 *  transcript or a typed turn) confirms its prefetch; a partial repeating itself confirms nothing. */
function keepsRunningAsk(running: PictureSpeculation, turnRef: string, key: string, source: PictureSource): boolean {
  if (running.turnRef !== turnRef || running.key !== key) return false;
  if (AUTHORITATIVE_SOURCES.has(source)) confirmSpeculation(running);
  return true;
}

/** Starts the picture flow for one parsed ask unless the same ask is already running. Never throws. */
function startPictureAsk(
  deps: PictureDeps,
  session: SessionDto,
  turnRef: string,
  ask: PictureAsk,
  source: PictureSource,
  signal?: AbortSignal,
): void {
  try {
    const registry = deps.deviceSessions;
    if (registry === undefined) return;
    const owner = pictureTurn(registry, session);
    if (owner === null) return;
    const key = pictureKey(ask);
    const running = pictureSpeculations.get(session);
    if (running !== undefined) {
      // The final/typed ask confirms the partial's prefetch: only now may its vetted picture be sent early (A7). A
      // partial repeating itself never confirms anything.
      if (keepsRunningAsk(running, turnRef, key, source)) return;
      discardPictureSpeculation(session, running.turnRef, running.turnRef === turnRef ? 'superseded' : 'aborted');
    }
    const runs = runsFor(session, turnRef);
    if (runs.runs >= PICTURE_SPECULATION_RUNS) return;
    runs.runs += 1;
    const controller = new AbortController();
    let confirm!: () => void;
    const confirmation = new Promise<void>((resolve) => { confirm = resolve; });
    const slot: PictureSpeculation = {
      turnRef, key, purpose: ask.purpose, source, startedAt: Date.now(), controller, reused: false,
      confirmed: false, confirmation, confirm,
      delivered: null, delivery: Promise.resolve(),
      promise: speculatedSearch(deps, owner.userId, ask, controller.signal, turnRef),
    };
    pictureSpeculations.set(session, slot);
    slot.delivery = deliverPictureSpeculation(deps, session, owner, slot);
    bindSpeculation(slot, signal);
    // A typed turn is already the person's own words: its picture may be sent at vet time; a voice turn's end-of-turn
    // hypothesis waits for the final transcript (A7).
    if (AUTHORITATIVE_SOURCES.has(source)) confirmSpeculation(slot);
    journal('v2.picture_speculation', { turn_id: turnRef, phase: 'started', origin: source });
  } catch (error) {
    journal('v2.picture_speculation', {
      turn_id: turnRef, phase: 'discarded', origin: source, reason: 'error', error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

/** Starts the picture flow when `text` reads as a picture ask, unless the same ask is already running. Never throws.
 *  A start from anything but the stable partial (the end-of-turn hypothesis, the final, a typed turn) is the turn's
 *  authoritative words: it stops the partial watch, so a late STT revision can never supersede this run. */
export function startPictureSpeculation(
  deps: PictureDeps,
  session: SessionDto,
  turnRef: string | undefined,
  text: string,
  source: PictureSpeculationSource,
  signal?: AbortSignal,
): void {
  if (turnRef === undefined) return;
  try {
    // A guest's turn is never offered show_picture (bindDeviceTools), so a search for it would only be wasted.
    if (source !== 'partial_stable') stopPicturePartials(session);
    if (session.guestTurn === true) return;
    const ask = pictureAsk(text);
    if (ask === null) return;
    startPictureAsk(deps, session, turnRef, ask, source, signal);
  } catch (error) {
    journal('v2.picture_speculation', {
      turn_id: turnRef, phase: 'discarded', origin: source, reason: 'error', error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

/** Why a box's local picture ask started nothing; a closed set (the journal never carries the query). */
export type LocalPictureAskReason =
  | 'guest' | 'shared' | 'not_picture_turn' | 'duplicate' | 'not_a_subject' | 'not_private' | 'turn_ended' | 'limit' | 'error';

/** Whether the local ask started the flow, or the closed reason it did not. */
type LocalPictureAskOutcome = { accepted: true } | { accepted: false; reason: LocalPictureAskReason };

/**
 * Starts the speculative picture flow for a box's own confident ask (plan 42.1 B1/B2). The guards are the speculative
 * path's own plus the ask's: a paired, private, non-guest turn with the `picture` and `ui` caps (`pictureTurn`), a
 * `thr_` thread refused, and a raw conversation id read as the same scope show_picture's `privateTurn` is decided on
 * (a failed read fails closed), and at most one local ask per turn. The ask is a prefetch, never authority (A7): its
 * picture is sent only once the final transcript, a typed turn or the model's matching show_picture call confirms it,
 * and a final with other words supersedes it before anything can be shown. The partial watch stays installed, so the
 * person's own streamed words may still correct or supersede this hint. Never throws.
 */
export async function startLocalPictureAsk(
  deps: PictureDeps, session: SessionDto, turnRef: string, rawQuery: string,
): Promise<LocalPictureAskOutcome> {
  try {
    const registry = deps.deviceSessions;
    if (registry === undefined) return { accepted: false, reason: 'not_picture_turn' };
    if (session.guestTurn === true) return { accepted: false, reason: 'guest' };
    if (isSharedConversation(session.activeConversationId, null)) return { accepted: false, reason: 'shared' };
    const owner = pictureTurn(registry, session);
    if (owner === null) return { accepted: false, reason: 'not_picture_turn' };
    // At most one local ask a turn claims, even when it names no subject: a second ask in the same turn starts nothing.
    if (localAsks.get(session) === turnRef) return { accepted: false, reason: 'duplicate' };
    localAsks.set(session, turnRef);
    const ask = localPictureAsk(rawQuery);
    if (ask === null) return { accepted: false, reason: 'not_a_subject' };
    if (!(await privateConversationNow(deps, owner.userId, session.activeConversationId))) return { accepted: false, reason: 'not_private' };
    // The scope read yields: a turn_end, a cancel or the server's own prefetch can land while it is in flight.
    if (session.turnRef !== turnRef || session.stage !== 'capturing') return { accepted: false, reason: 'turn_ended' };
    if (pictureSpeculations.get(session)?.turnRef === turnRef) return { accepted: false, reason: 'duplicate' };
    startPictureAsk(deps, session, turnRef, ask, 'local_ask');
    // The turn's run cap may already be spent by its own partials and end-of-turn hypothesis.
    return pictureSpeculations.get(session)?.turnRef === turnRef ? { accepted: true } : { accepted: false, reason: 'limit' };
  } catch (error) {
    localAsks.delete(session);
    journal('v2.picture_speculation', {
      turn_id: turnRef, phase: 'discarded', origin: 'local_ask', reason: 'error', error: error instanceof Error ? error.name : 'unknown',
    });
    return { accepted: false, reason: 'error' };
  }
}

/** Binds a turn's cancel to the flow it already started (called once the turn has its abort handle). */
export function bindPictureSpeculation(session: SessionDto, turnRef: string, signal: AbortSignal): void {
  const slot = pictureSpeculations.get(session);
  if (slot !== undefined && slot.turnRef === turnRef) bindSpeculation(slot, signal);
}

/** The turn ended: a started flow nothing reused is stopped and journaled discarded (`aborted` on a cancel), and a
 *  partial that had not started yet never does. The next turn may take a local ask again. */
export function endPictureSpeculation(session: SessionDto, turnRef: string | undefined, aborted: boolean): void {
  if (turnRef === undefined) return;
  stopPicturePartials(session);
  if (localAsks.get(session) === turnRef) localAsks.delete(session);
  discardPictureSpeculation(session, turnRef, aborted ? 'aborted' : 'declined');
}

/**
 * show_picture's reuse hook: the started flow's result for the same normalized query, in flight or
 * finished; null on a miss (the tool's own flow runs) or when a flow that spent its whole budget must be retried
 * with a fresh one. A result this returns came from showPicture, so the vet gate is unchanged. A matching call is the
 * model's own confirmation of the ask (A7): it releases the vet-time send even when the flow started from a partial.
 */
function reusePictureSpeculation(
  session: SessionDto, turnRef: string | undefined, input: PictureInput, signal?: AbortSignal,
): Promise<PictureReuse | null> | null {
  if (turnRef === undefined) return null;
  const slot = pictureSpeculations.get(session);
  if (slot === undefined || slot.turnRef !== turnRef) return null;
  if (slot.key !== pictureKey(input)) {
    discardPictureSpeculation(session, turnRef, 'miss');
    return null;
  }
  confirmSpeculation(slot);
  bindSpeculation(slot, signal);
  // The vet-time push runs first (it was attached when the flow started), so `delivered` is final here.
  return slot.delivery.then(() => slot.promise).then((result): PictureReuse | null => {
    const aborted = signal?.aborted === true;
    // A start that used the whole budget is no faster than one now, and the fresh one may still show a picture.
    if (!aborted && result.shown === 'none' && result.reason === 'timeout') {
      discardPictureSpeculation(session, turnRef, 'timeout');
      return null;
    }
    if (!aborted && !slot.reused) {
      slot.reused = true;
      journal('v2.picture_speculation', {
        turn_id: turnRef, phase: 'reused', origin: slot.source, ms: Math.max(0, Date.now() - slot.startedAt),
        pipeline: result.shown === 'none' ? 'none' : result.shown === 'picture' ? 'shown' : 'saved',
      });
    }
    return { result, shown: slot.delivered };
  });
}
