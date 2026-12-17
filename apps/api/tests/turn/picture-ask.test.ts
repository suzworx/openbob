/**
 * Plan 42.1 B1/B2: the box's local picture ask. The box sends a strict `picture_ask {query}` control only after a
 * welcome that answered `picture_ask: true`; the server starts the same speculative show_picture flow a streamed
 * partial starts, keyed by the same normalized query, at most once per turn. The ask is a hint, never authority (A7):
 * its picture is sent only once the final transcript, a typed turn or the model's matching show_picture call confirms
 * it, and a final with other words discards it before anything can show. The flow itself is the one showPicture owns
 * and is faked here; the handler, the parser, the keyed reuse, the journal and the cleanup are real. No clock waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import type { Tool } from 'ai';
import type { SessionDto } from '../../src/voice/protocol.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const fakes = vi.hoisted(() => ({ showPicture: vi.fn(), currentGame: vi.fn(), getConversationScope: vi.fn() }));
vi.mock('../../src/devices/pictures/service.ts', () => ({ showPicture: fakes.showPicture }));
// The vet-time send reads the conversation's game, as the tool path's own game scope does (a failed read fails closed).
vi.mock('../../src/voice/games-store.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/voice/games-store.ts')>()),
  currentGame: fakes.currentGame,
}));
// The scope read startLocalPictureAsk makes (the same read the vet-time send makes) decides whether a raw conversation
// id is private; the `thr_` prefix alone never shows that.
vi.mock('../../src/conversations/scope.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/conversations/scope.ts')>()),
  getConversationScope: fakes.getConversationScope,
}));

const { createAppDeps } = await import('../../src/app-deps.ts');
const { getDeviceSessions } = await import('../../src/voice/device-sessions.ts');
const { rememberSocketCaps } = await import('../../src/voice/device-caps.ts');
const { createSession, resetPictureAskRateLimit } = await import('../../src/voice/session-handlers.ts');
type SessionDeps = import('../../src/voice/session-handlers.ts').SessionDeps;
const { handleControl } = await import('../../src/voice/session.ts');
const { firstPartyToolGroups } = await import('../../src/turn/tool-wiring.ts');
const {
  deviceToolContext, endPictureSpeculation, startLocalPictureAsk, startPictureSpeculation,
} = await import('../../src/voice/turn/tools.ts');
const { V2_VERSION } = await import('../../src/voice/protocol.ts');

const USER = '5e7b2c10-2222-4a3b-8c4d-9e0f1a2b3c4d';
const DEVICE = 'device-1';
const REF = 'turn_picask_1';
const appDeps = createAppDeps();
const registry = getDeviceSessions();
const db = {} as Db;
const scope = {
  conversationId: 'conv_aaaaaaaa', spaceId: 'space_private', spaceKind: 'private' as const, spaceName: null,
  spaceArchived: false, archivedAt: null, title: 'Chat',
};
const memory: TurnMemoryContext = { db, userId: USER, memoryOn: true, timeZone: 'UTC', conversation: scope };

interface Shown { shown: 'picture'; pictureId: string; caption: string; source: string }
const picture = (id = 'pic-1', caption = 'red panda'): Shown => ({ shown: 'picture', pictureId: id, caption, source: 'Jane Doe, CC0' });

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const flush = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

let sent: string[];
interface FakeSocket { readyState: number; send(text: string): void }

/** A paired box registered with the given hello caps, in its capturing turn unless `stage` says otherwise. */
function box(caps: readonly string[], overrides: Partial<SessionDto> = {}): { session: SessionDto; socket: FakeSocket } {
  const socket: FakeSocket = { readyState: 1, send: (text: string) => { sent.push(text); } };
  rememberSocketCaps(socket as unknown as WebSocket, caps);
  const session = createSession({ kind: 'device', userId: USER, deviceId: DEVICE, name: 'Bob' });
  Object.assign(session, {
    stage: 'capturing', turnRef: REF, formatId: 2, activeConversationId: scope.conversationId,
    uiCatalog: [{ id: 'home', label: 'Home', phrases: ['home'] }],
    ...overrides,
  });
  registry.register(socket as unknown as WebSocket, session as never, USER, DEVICE);
  return { session, socket };
}

/** The speculative start's deps: the real registry (its caps) and the test handle the mocked flow ignores. */
const startDeps = { getDb: async () => db, deviceSessions: registry } as Pick<TurnDeps, 'getDb' | 'deviceSessions'>;
/** handleControl's deps: only the local ask path reads these. */
const controlDeps = (): Parameters<typeof handleControl>[0] =>
  ({ getDb: async () => db, deviceSessions: registry }) as unknown as Parameters<typeof handleControl>[0];

type Ask = Parameters<typeof handleControl>[3];
const ask = (turnRef: string, query: string): Ask =>
  ({ v: V2_VERSION, type: 'picture_ask', id: 'picask_0123456789abcdef', turn_ref: turnRef, payload: { query } }) as unknown as Ask;
const sendAsk = (session: SessionDto, socket: FakeSocket, query: string, turnRef = REF): Promise<void> =>
  handleControl(controlDeps(), socket as unknown as WebSocket, session, ask(turnRef, query), vi.fn());

/** The device turn's late tools: show_picture is bound for a picture-capable box on a private turn. */
function showPictureTool(session: SessionDto): Tool {
  const context = deviceToolContext(appDeps.turn, session, memory, null);
  const tool = firstPartyToolGroups(context).late.show_picture;
  if (tool?.execute === undefined) throw new Error('show_picture was not bound');
  return tool;
}

const call = (tool: Tool, query: string, purpose: string): Promise<unknown> =>
  tool.execute!({ query, purpose } as never, { toolCallId: 't1', messages: [] } as never) as Promise<unknown>;

let lines: Array<Record<string, unknown>> = [];
const eventLines = (name: string): Array<Record<string, unknown>> => lines.filter((line) => line.event === name);
const askLines = (): Array<Record<string, unknown>> => eventLines('v2.picture_ask');
const specLines = (): Array<Record<string, unknown>> => eventLines('v2.picture_speculation');
const specLine = (phase: string): Record<string, unknown> | undefined => specLines().find((line) => line.phase === phase);
/** The `picture` messages the box got, in order. */
const pictures = (): Array<{ type?: string; payload?: Record<string, unknown> }> =>
  sent.map((text) => JSON.parse(text) as { type?: string; payload?: Record<string, unknown> })
    .filter((dto) => dto.type === 'picture');

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  lines = [];
  sent = [];
  setJournalSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
  resetPictureAskRateLimit();
  fakes.showPicture.mockResolvedValue(picture());
  fakes.currentGame.mockResolvedValue(null);
  fakes.getConversationScope.mockReset();
  fakes.getConversationScope.mockResolvedValue(scope);
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetPictureAskRateLimit();
  setJournalSink(null);
  registry.clear();
});

describe('picture_ask on the wire: cap negotiation', () => {
  /** A fresh unpaired hello's welcome, exactly as handleHello answers it (no store read). */
  async function welcomeFor(caps: readonly string[] | undefined): Promise<Record<string, unknown>> {
    sent = [];
    const socket: FakeSocket = { readyState: 1, send: (text: string) => { sent.push(text); } };
    const deps = { getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } } as unknown as SessionDeps;
    const hello = { v: V2_VERSION, type: 'hello', id: 'hello_0123456789abcdef', payload: { format_id: 2, ...(caps ? { caps } : {}) } } as unknown as Ask;
    await handleControl(deps, socket as unknown as WebSocket, createSession(), hello, vi.fn());
    const welcome = sent.map((text) => JSON.parse(text) as { type: string; payload: Record<string, unknown> })
      .find((dto) => dto.type === 'welcome');
    if (welcome === undefined) throw new Error('no welcome sent');
    return welcome.payload;
  }

  it('answers picture_ask only to a hello that listed the cap: an older box (no caps) never sees it', async () => {
    expect(await welcomeFor(['picture_ask'])).toMatchObject({ picture_ask: true });
    expect(await welcomeFor(['typed_turn', 'picture_ask'])).toMatchObject({ picture_ask: true });
    expect(await welcomeFor(['typed_turn'])).not.toHaveProperty('picture_ask');
    expect(await welcomeFor(undefined)).not.toHaveProperty('picture_ask');
  });
});

describe('picture_ask on the session: the handler', () => {
  it('accepts one ask in the capturing turn, starts the same flow with origin local_ask, and journals no query', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    const vet = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(vet.promise);

    await sendAsk(session, socket, 'show me a red panda');

    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
    expect(specLine('started')).toMatchObject({ turn_id: REF, phase: 'started', origin: 'local_ask' });
    expect(askLines()).toEqual([expect.objectContaining({ turn_id: REF, outcome: 'accepted', chars: 19 })]);
    // A hint, never authority: nothing reaches the box until the final or the tool call confirms it.
    expect(pictures()).toEqual([]);
    expect(JSON.stringify(askLines())).not.toContain('red panda');
    expect(JSON.stringify(specLines())).not.toContain('red panda');

    vet.resolve(picture('pic-late', 'red panda'));
    await flush();
    expect(pictures()).toEqual([]);
    endPictureSpeculation(session, REF, false);
    await flush();
  });

  it('normalizes the box\'s own grammar and a bare subject the way show_picture\'s query is', async () => {
    const drawn = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(drawn.session, drawn.socket, 'draw a cat');
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'cat', purpose: 'answer' });

    registry.clear();
    const bare = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(bare.session, bare.socket, 'a red panda');
    expect(fakes.showPicture.mock.calls[1]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
  });

  it('takes at most one ask a turn: a second ask is ignored as duplicate and starts nothing', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(session, socket, 'red panda');
    await sendAsk(session, socket, 'blue whale');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toMatchObject({ query: 'red panda' });
    expect(askLines().map((line) => [line.outcome, line.reason])).toEqual([['accepted', undefined], ['ignored', 'duplicate']]);
  });

  it('ignores a stale or unknown turn ref and an ask outside the capturing turn', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(session, socket, 'red panda', 'turn_other_000001');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'stale_turn' });

    const responding = box(['ui', 'picture', 'picture_ask'], { stage: 'responding' });
    await sendAsk(responding.session, responding.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'no_turn' });

    const ready = box(['ui', 'picture', 'picture_ask'], { stage: 'ready', turnRef: undefined });
    await sendAsk(ready.session, ready.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'no_turn' });
    expect(fakes.showPicture).not.toHaveBeenCalled();
  });

  it('refuses a guest, a shared-space thread and a non-private conversation: no search is spent', async () => {
    const guest = box(['ui', 'picture', 'picture_ask'], { guestTurn: true });
    await sendAsk(guest.session, guest.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'guest' });

    const thread = box(['ui', 'picture', 'picture_ask'], { activeConversationId: 'thr_5e7b2c10-2222-4a3b-8c4d-9e0f1a2b3c4d' });
    await sendAsk(thread.session, thread.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'shared' });

    const pair = box(['ui', 'picture', 'picture_ask'], { activeConversationId: '5f0c9d2e-1111-4a3b-8c4d-9e0f1a2b3c4d' });
    fakes.getConversationScope.mockResolvedValueOnce({ ...scope, conversationId: pair.session.activeConversationId, spaceKind: 'pair' });
    await sendAsk(pair.session, pair.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'not_private' });

    // A failed scope read fails closed too: no search without knowing the conversation is private.
    const offline = box(['ui', 'picture', 'picture_ask']);
    fakes.getConversationScope.mockRejectedValueOnce(new Error('store down'));
    await sendAsk(offline.session, offline.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'not_private' });

    expect(fakes.showPicture).not.toHaveBeenCalled();
    expect(pictures()).toEqual([]);
  });

  it('refuses a box without the cap, a box without the picture tools, and a non-device session', async () => {
    const oldBox = box(['ui', 'picture']);
    await sendAsk(oldBox.session, oldBox.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'no_cap' });

    const buttonBox = box(['picture_ask']);
    await sendAsk(buttonBox.session, buttonBox.socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'not_picture_turn' });

    const web = createSession();
    Object.assign(web, { stage: 'capturing', turnRef: REF });
    const socket: FakeSocket = { readyState: 1, send: () => undefined };
    rememberSocketCaps(socket as unknown as WebSocket, ['picture_ask']);
    await sendAsk(web, socket, 'red panda');
    expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'not_paired' });

    expect(fakes.showPicture).not.toHaveBeenCalled();
  });

  it('rate-limits the control per session (10 a minute by default; BOB_PICTURE_ASK_RPM overrides it)', async () => {
    vi.stubEnv('BOB_PICTURE_ASK_RPM', '2');
    resetPictureAskRateLimit();
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(session, socket, 'red panda');
    await sendAsk(session, socket, 'blue whale');
    await sendAsk(session, socket, 'green turtle');
    expect(askLines().map((line) => line.reason)).toEqual([undefined, 'duplicate', 'rate_limited']);
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
  });

  it('refuses a query that is not a plausible short subject', async () => {
    // One ask a turn: each fragment gets its own turn's box, or the second would read as a duplicate.
    for (const query of ['a', 'the', 'show me a', 'show me a picture', 'show me a red', 'show me a red pan']) {
      registry.clear();
      const { session, socket } = box(['ui', 'picture', 'picture_ask']);
      await sendAsk(session, socket, query);
      expect(askLines().at(-1)).toMatchObject({ outcome: 'ignored', reason: 'not_a_subject' });
    }
    expect(fakes.showPicture).not.toHaveBeenCalled();
  });
});

describe('picture_ask: the local ask is a prefetch, never a decision (A7)', () => {
  it('a matching final confirms the local flow: exactly one search and exactly one picture', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    const vet = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(vet.promise);
    await sendAsk(session, socket, 'show me a red panda');
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });

    // The partial's hint lands first: still nothing may show until the final confirms the same words.
    vet.resolve(picture('pic-local', 'red panda'));
    await flush();
    expect(pictures()).toEqual([]);

    startPictureSpeculation(startDeps, session, REF, 'Hey Bob, show me a red panda.', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-local', caption: 'red panda', layout: 'full' });

    // The model's own call reports the picture already on screen: no second search, no second message.
    expect(await call(showPictureTool(session), 'a red panda', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(specLine('reused')).toMatchObject({ origin: 'local_ask', pipeline: 'shown' });
  });

  it('a differing final (dog -> dog sled) discards the local flow: its picture never shows, the final\'s does', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    const localVet = deferred<Shown>();
    const finalVet = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(localVet.promise).mockReturnValueOnce(finalVet.promise);
    await sendAsk(session, socket, 'show me a dog');
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'dog', purpose: 'answer' });

    // The local picture vets while the person is still speaking: a prefetch may not put a dog on screen for "dog sled".
    localVet.resolve(picture('pic-dog', 'dog'));
    await flush();
    expect(pictures()).toEqual([]);

    startPictureSpeculation(startDeps, session, REF, 'show me a dog sled', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(fakes.showPicture.mock.calls[1]?.[2]).toEqual({ query: 'dog sled', purpose: 'answer' });
    expect(fakes.showPicture.mock.calls[0]?.[3]?.signal.aborted).toBe(true);
    expect(specLines().filter((line) => line.phase === 'discarded' && line.origin === 'local_ask'))
      .toEqual([expect.objectContaining({ reason: 'superseded' })]);
    expect(pictures()).toEqual([]);

    finalVet.resolve(picture('pic-sled', 'dog sled'));
    await flush();
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-sled', caption: 'dog sled' });
  });

  it('a matching show_picture call confirms and reuses the in-flight local flow: no second search, one picture', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    const vet = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(vet.promise);
    await sendAsk(session, socket, 'what does a pangolin look like');
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'pangolin', purpose: 'answer' });

    const pending = call(showPictureTool(session), 'pangolin', 'answer');
    await flush();
    expect(sent).toEqual([]);
    vet.resolve(picture('pic-pangolin', 'pangolin'));
    expect(await pending).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-pangolin' });
    expect(specLine('reused')).toMatchObject({ origin: 'local_ask', pipeline: 'shown' });
  });

  it('a non-picture final never confirms it: zero pictures and a declined discard', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(session, socket, 'show me a red panda');
    await flush();
    expect(pictures()).toEqual([]);

    startPictureSpeculation(startDeps, session, REF, 'what time is it now', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toEqual([]);

    endPictureSpeculation(session, REF, false);
    expect(specLine('discarded')).toMatchObject({ origin: 'local_ask', reason: 'declined' });
    expect(pictures()).toEqual([]);
  });

  it('the journal never holds the query, the transcript, the caption or the picture id', async () => {
    const { session, socket } = box(['ui', 'picture', 'picture_ask']);
    await sendAsk(session, socket, 'show me a red panda');
    await flush();
    await call(showPictureTool(session), 'red panda', 'answer');
    endPictureSpeculation(session, REF, false);
    const text = JSON.stringify(lines);
    for (const secret of ['red panda', 'pangolin', 'pic-1', 'Jane Doe']) expect(text).not.toContain(secret);
  });
});

describe('startLocalPictureAsk: direct outcomes', () => {
  it('reports not_a_subject for a bare modifier without spending a search, and keeps the turn claimed', async () => {
    const { session } = box(['ui', 'picture', 'picture_ask']);
    expect(await startLocalPictureAsk(startDeps, session, REF, 'big red')).toEqual({ accepted: false, reason: 'not_a_subject' });
    expect(await startLocalPictureAsk(startDeps, session, REF, 'red panda')).toEqual({ accepted: false, reason: 'duplicate' });
    expect(fakes.showPicture).not.toHaveBeenCalled();
  });

  it('reports turn_ended when the turn closes during the scope read, and starts nothing', async () => {
    const { session } = box(['ui', 'picture', 'picture_ask']);
    fakes.getConversationScope.mockImplementationOnce(async () => {
      session.turnRef = 'turn_next_000002';
      session.stage = 'responding';
      return scope;
    });
    expect(await startLocalPictureAsk(startDeps, session, REF, 'red panda')).toEqual({ accepted: false, reason: 'turn_ended' });
    expect(fakes.showPicture).not.toHaveBeenCalled();
  });
});
