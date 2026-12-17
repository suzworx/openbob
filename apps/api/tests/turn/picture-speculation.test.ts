/**
 * I-42.1-lat-d/e/A3: a picture ask starts the show_picture flow while the model decides, and the tool reuses that
 * vetted result by normalized query. A complete streamed partial starts it at once, so the search runs before the
 * person stops speaking; the fragment guard still rejects articles, modifiers and a word still being spoken. The flow
 * (search, fetch, vet, store) is the one showPicture
 * owns and is faked here; the reuse hook, the parser, the stability clock, the journal and the cleanup are real.
 * The clock is fake: no test sleeps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import type { Tool } from 'ai';
import type { TranscriptStream } from '@bob/ai';
import type { SessionDto } from '../../src/voice/protocol.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const fakes = vi.hoisted(() => ({ showPicture: vi.fn(), currentGame: vi.fn(), getConversationScope: vi.fn() }));
vi.mock('../../src/devices/pictures/service.ts', () => ({ showPicture: fakes.showPicture }));
// The vet-time send reads the conversation's game, as the tool path's own game scope does (I-42.1-lat-f).
vi.mock('../../src/voice/games-store.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/voice/games-store.ts')>()),
  currentGame: fakes.currentGame,
}));
// ... and its scope, the read show_picture's privateTurn is decided on: a raw shared conversation id must not pass the
// early send's gate (the `thr_` prefix alone never shows it).
vi.mock('../../src/conversations/scope.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/conversations/scope.ts')>()),
  getConversationScope: fakes.getConversationScope,
}));

const { createAppDeps } = await import('../../src/app-deps.ts');
const { getDeviceSessions } = await import('../../src/voice/device-sessions.ts');
const { rememberSocketCaps } = await import('../../src/voice/device-caps.ts');
const { createSession, resetSession } = await import('../../src/voice/session-handlers.ts');
const { handleControl } = await import('../../src/voice/session.ts');
const { abortSttStream, openSttStream, pushSttStream } = await import('../../src/voice/turn/stream-stt.ts');
const { firstPartyToolGroups } = await import('../../src/turn/tool-wiring.ts');
const { keepForActiveGame } = await import('../../src/voice/game-tools.ts');
const {
  bindPictureSpeculation, deviceToolContext, endPictureSpeculation, startPictureSpeculation, watchPicturePartials,
} = await import('../../src/voice/turn/tools.ts');
const { onSpeculationEvent } = await import('../../src/voice/turn/speculate.ts');
const { transcribeTurn } = await import('../../src/voice/turn/transcribe.ts');
const { MIN_STT_PCM_BYTES } = await import('../../src/voice/audio/stt-tts.ts');
const { MP3_16K_MONO_FORMAT } = await import('../../src/voice/protocol.ts');

const USER = '5e7b2c10-2222-4a3b-8c4d-9e0f1a2b3c4d';
const DEVICE = 'device-1';
const REF = 'turn_pic_1';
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
/** A session registered on the device registry with the given hello caps, plus its socket. */
function connectedWith(caps: readonly string[]): { session: SessionDto; socket: FakeSocket } {
  const socket: FakeSocket = { readyState: 1, send: (text: string) => { sent.push(text); } };
  rememberSocketCaps(socket as unknown as WebSocket, caps);
  const session = createSession({ kind: 'device', userId: USER, deviceId: DEVICE, name: 'Bob' });
  Object.assign(session, {
    stage: 'responding', turnRef: REF, formatId: MP3_16K_MONO_FORMAT, activeConversationId: scope.conversationId,
    // show_picture is offered on the box catalog path (device_ui's), as a real Bob box's hello sends one.
    uiCatalog: [{ id: 'home', label: 'Home', phrases: ['home'] }],
  });
  registry.register(socket as unknown as WebSocket, session as never, USER, DEVICE);
  return { session, socket };
}

const connected = (caps: readonly string[] = ['ui', 'picture']): SessionDto => connectedWith(caps).session;

/** The speculative start's deps: the real registry (its caps), a fake handle the mocked flow ignores. */
const startDeps = { getDb: async () => db, deviceSessions: registry } as Pick<TurnDeps, 'getDb' | 'deviceSessions'>;
const turnDeps = { ...appDeps.turn, getDb: async () => db };

/** The device turn's late tools: show_picture is bound for a picture-capable box on a private turn. */
function showPictureTool(session: SessionDto): Tool {
  const context = deviceToolContext(appDeps.turn, session, memory, null);
  const late = firstPartyToolGroups(context).late;
  const tool = late.show_picture;
  if (tool?.execute === undefined) throw new Error(`show_picture was not bound (tools: ${Object.keys(late).join(',')})`);
  return tool;
}

const call = (tool: Tool, query: string, purpose: string, signal?: AbortSignal): Promise<unknown> =>
  tool.execute!({ query, purpose } as never, { toolCallId: 't1', messages: [], ...(signal ? { abortSignal: signal } : {}) } as never) as Promise<unknown>;

let lines: Array<Record<string, unknown>> = [];
const specLines = (): Array<Record<string, unknown>> => lines.filter((line) => line.event === 'v2.picture_speculation');
const specLine = (phase: string): Record<string, unknown> | undefined => specLines().find((line) => line.phase === phase);

beforeEach(() => {
  vi.clearAllMocks();
  lines = [];
  sent = [];
  setJournalSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
  // The stability window is the only timer; faking it with the clock means no test sleeps.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-03T18:00:00.000Z'));
  fakes.showPicture.mockResolvedValue(picture());
  fakes.currentGame.mockResolvedValue(null);
  fakes.getConversationScope.mockReset();
  fakes.getConversationScope.mockResolvedValue(scope);
});
afterEach(() => {
  vi.useRealTimers();
  setJournalSink(null);
  registry.clear();
});

/** Moves the fake clock and runs the stability timer, then settles its promise chain. */
async function waitStable(ms = 250): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

/** A streaming turn with the stable-partial watcher installed, and `say` for one partial's words. */
function partialTurn(): { session: SessionDto; say: (text: string) => void } {
  const { session } = connectedWith(['ui', 'picture']);
  session.stage = 'capturing';
  const stream: TranscriptStream & { hypothesis: string } = {
    model: 'test/stream-1', setupMs: 10, stats: { finals: 0, partials: 0, bytesRead: 0 }, hypothesis: '',
    push: vi.fn(), finish: vi.fn(async () => ({ text: '', model: 'test/stream-1' })), abort: vi.fn(),
  };
  // The stream is opened before the watcher, as at turn_start (openSttStream drops an earlier watch).
  openSttStream(session, () => stream);
  watchPicturePartials(startDeps, session, REF);
  const say = (text: string): void => { stream.hypothesis = text; pushSttStream(session, new Uint8Array(0)); };
  return { session, say };
}

describe('speculative picture start: the ask parser', () => {
  it('starts on a final transcript that reads as a picture ask, with the query and purpose the model would name', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'Hey Bob, show me a red panda please.', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
    expect(specLine('started')).toMatchObject({ turn_id: REF, phase: 'started', origin: 'final' });
  });

  it('starts on a stable partial, and a recipe ask keeps its purpose', async () => {
    const partial = connected();
    startPictureSpeculation(startDeps, partial, REF, 'what does a pangolin look like', 'partial');
    await flush();
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'pangolin', purpose: 'answer' });

    fakes.showPicture.mockClear();
    const recipe = connected();
    startPictureSpeculation(startDeps, recipe, REF, 'Hey Bob, show me a recipe for pancakes', 'final');
    await flush();
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'pancakes', purpose: 'recipe' });
  });

  it('starts nothing on an unrelated ask, a non-picture "show me", a box without the picture cap or an unpaired turn', async () => {
    startPictureSpeculation(startDeps, connected(), REF, 'what time is it', 'final');
    startPictureSpeculation(startDeps, connected(), REF, 'set a timer for five minutes', 'final');
    startPictureSpeculation(startDeps, connected(), REF, 'show me the time', 'final');
    startPictureSpeculation(startDeps, connected(), REF, 'show me a story', 'final');
    startPictureSpeculation(startDeps, connected(), REF, 'show me a picture', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();

    // A Cardputer or any box without the picture cap never gets a search spent for it.
    const noCap = connected(['ui']);
    startPictureSpeculation(startDeps, noCap, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();

    // The tool is only offered on a Bob OS box's catalog path: a picture cap without `ui` is not enough.
    const noUi = connected(['picture']);
    startPictureSpeculation(startDeps, noUi, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();

    // An unpaired session has no owner to store a picture for.
    const unpaired = createSession();
    Object.assign(unpaired, { stage: 'capturing', turnRef: REF });
    startPictureSpeculation(startDeps, unpaired, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();

    // A guest's turn is never offered show_picture: no search is spent on it.
    const guest = connected();
    guest.guestTurn = true;
    startPictureSpeculation(startDeps, guest, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
  });

  it('the partial end-of-turn event starts it, and a drop cancels the flow', async () => {
    const session = connected();
    onSpeculationEvent(turnDeps, session, REF, 'end', 'what does a pangolin look like');
    await flush();
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'pangolin', purpose: 'answer' });
    const signal = fakes.showPicture.mock.calls[0]?.[3]?.signal as AbortSignal;
    onSpeculationEvent(turnDeps, session, REF, 'drop', 'what does a pangolin look like');
    expect(signal.aborted).toBe(true);
    expect(specLine('discarded')).toMatchObject({ reason: 'aborted' });
  });

  it('the final transcript starts it before the model runs, and a non-picture final starts nothing', async () => {
    const session = connected();
    const stt = vi.fn(async () => ({ text: 'what does a pangolin look like', model: 'stt-1', seconds: 1 }));
    const deps = { ...turnDeps, stt } as TurnDeps;
    expect(await transcribeTurn(deps, session, Buffer.alloc(MIN_STT_PCM_BYTES), REF)).toBe('what does a pangolin look like');
    await flush();
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'pangolin', purpose: 'answer' });

    fakes.showPicture.mockClear();
    stt.mockResolvedValueOnce({ text: 'what time is it', model: 'stt-1', seconds: 1 });
    expect(await transcribeTurn(deps, connected(), Buffer.alloc(MIN_STT_PCM_BYTES), REF)).toBe('what time is it');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
  });
});

describe('speculative picture start: a typed turn keeps it alive', () => {
  it('a typed turn_start starts the flow, turn_end reuses it in flight, and no discarded aborted line is written', async () => {
    const { session, socket } = connectedWith(['ui', 'picture', 'typed_turn']);
    session.stage = 'ready';
    const waiting = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(waiting.promise);
    const stream = { push: vi.fn(), abort: vi.fn(), hypothesis: '' };
    const finished = deferred<void>();
    const deps = {
      getDb: async () => db,
      deviceSessions: registry,
      turn: {
        sttStream: (() => stream) as never,
        onEndOfTurn: (s: SessionDto, ref: string, event: 'end' | 'resume' | 'closed' | 'drop', hypothesis: string): void => {
          onSpeculationEvent(turnDeps, s, ref, event, hypothesis);
        },
      },
    } as unknown as Parameters<typeof handleControl>[0];
    let failure: unknown;
    let outcome: unknown;
    let sentBeforeResult = -1;
    const onTurnEnd = async (s: SessionDto): Promise<void> => {
      try {
        // runTurn's no-audio cleanup for a typed turn, before the reply: it must not read as a cancel.
        abortSttStream(s);
        const pending = call(showPictureTool(s), 'red panda', 'answer', s.turnAbort?.signal);
        await flush();
        sentBeforeResult = sent.length;
        waiting.resolve(picture('pic-typed', 'red panda'));
        outcome = await pending;
        resetSession({ deviceSessions: registry }, s);
      } catch (error) {
        failure = error;
      } finally {
        finished.resolve();
      }
    };
    const start = { v: 2, id: 'm1', type: 'turn_start', turn_ref: REF, payload: { text: 'show me a red panda' } } as unknown as Parameters<typeof handleControl>[3];
    const end = { v: 2, id: 'm2', type: 'turn_end', turn_ref: REF, seq: 0 } as unknown as Parameters<typeof handleControl>[3];

    await handleControl(deps, socket as unknown as WebSocket, session, start, () => undefined);
    const endTurn = handleControl(deps, socket as unknown as WebSocket, session, end, onTurnEnd);
    await finished.promise;
    await endTurn;
    if (failure !== undefined) throw failure;

    expect(outcome).toMatchObject({ ok: true });
    expect(sentBeforeResult).toBe(0);
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
    const pictures = sent.map((text) => JSON.parse(text) as { type: string; payload?: Record<string, unknown> })
      .filter((dto) => dto.type === 'picture');
    expect(pictures).toHaveLength(1);
    expect(pictures[0]?.payload).toMatchObject({ picture_id: 'pic-typed', caption: 'red panda', layout: 'full' });
    expect(specLine('started')).toMatchObject({ origin: 'typed' });
    expect(specLine('reused')).toMatchObject({ pipeline: 'shown' });
    expect(specLines().filter((line) => line.phase === 'discarded')).toEqual([]);
    expect(stream.abort).toHaveBeenCalledTimes(1);
  });
});

describe('speculative picture start: keyed reuse', () => {
  it('reuses a finished flow for the model\'s own query, without starting a second search', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);

    const result = await call(showPictureTool(session), 'a red panda', 'answer');
    expect(result).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ picture_id: 'pic-1', caption: 'red panda', layout: 'full' });
    expect(specLine('reused')).toMatchObject({ phase: 'reused', pipeline: 'shown', origin: 'final' });
    expect(specLine('reused')?.ms as number).toBeGreaterThanOrEqual(0);
  });

  it('awaits an in-flight flow and sends nothing until its vetted picture is ready', async () => {
    const session = connected();
    const waiting = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(waiting.promise);
    startPictureSpeculation(startDeps, session, REF, 'what does a pangolin look like', 'partial');
    await flush();

    const pending = call(showPictureTool(session), 'pangolin', 'answer');
    await flush();
    expect(sent).toEqual([]);
    waiting.resolve(picture('pic-pangolin', 'pangolin'));
    expect(await pending).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ picture_id: 'pic-pangolin', caption: 'pangolin' });
  });

  it('a keyed miss falls back to the tool\'s own flow and journals the discard', async () => {
    const session = connected();
    fakes.showPicture
      .mockResolvedValueOnce(picture('pic-red', 'red panda'))
      .mockResolvedValueOnce(picture('pic-pangolin', 'pangolin'));
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();

    expect(await call(showPictureTool(session), 'pangolin', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    // The speculative guess may already be on screen; the model's own query is the last picture sent.
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent.at(-1)!).payload).toMatchObject({ picture_id: 'pic-pangolin' });
    expect(specLine('discarded')).toMatchObject({ phase: 'discarded', reason: 'miss' });
  });

  it('a clue call on a flow that was not shown early keeps its neutral caption', async () => {
    const session = connected();
    // A saved stand-in is never pushed at vet time: only a vetted picture is (I-42.1-lat-f).
    fakes.showPicture.mockResolvedValueOnce({ shown: 'saved', pictureId: 'pic-saved', caption: 'a red panda', source: 'saved' });
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(sent).toEqual([]);

    await call(showPictureTool(session), 'red panda', 'clue');
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(specLine('reused')).toMatchObject({ phase: 'reused', pipeline: 'saved' });
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ picture_id: 'pic-saved', caption: 'Clue', layout: 'clue' });
    expect(sent[0]).not.toContain('red panda');
  });

  it('a reused "unsure" result never reaches the screen (the vet gate stays authoritative)', async () => {
    const session = connected();
    fakes.showPicture.mockResolvedValue({ shown: 'none', reason: 'unsure' });
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(await call(showPictureTool(session), 'red panda', 'answer')).toMatchObject({ ok: false });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
    expect(specLine('reused')).toMatchObject({ pipeline: 'none' });
  });

  it('a flow that spent its whole budget is retried with a fresh one, not shown as none', async () => {
    const session = connected();
    fakes.showPicture
      .mockResolvedValueOnce({ shown: 'none', reason: 'timeout' })
      .mockResolvedValueOnce(picture('pic-late', 'red panda'));
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(await call(showPictureTool(session), 'red panda', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ picture_id: 'pic-late' });
    expect(specLine('discarded')).toMatchObject({ reason: 'timeout' });
  });
});

describe('speculative picture start: the vetted picture reaches the box at vet time (I-42.1-lat-f)', () => {
  /** The `picture` messages the box got, in order. */
  const pictures = (): Array<{ type?: string; payload?: Record<string, unknown> }> =>
    sent.map((text) => JSON.parse(text) as { type?: string; payload?: Record<string, unknown> })
      .filter((dto) => dto.type === 'picture');

  it('sends the vetted picture once at vet time, before the tool call, and the tool does not send again', async () => {
    const session = connected();
    const waiting = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(waiting.promise);
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(sent).toEqual([]);

    waiting.resolve(picture('pic-early', 'red panda'));
    await flush();
    // The box has it before the model has called anything.
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({
      picture_id: 'pic-early', caption: 'red panda', source: 'Jane Doe, CC0', seconds: 12, layout: 'full',
    });

    expect(await call(showPictureTool(session), 'red panda', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(specLine('reused')).toMatchObject({ phase: 'reused', pipeline: 'shown' });
  });

  it('a later tool call, even with another purpose, reports the shown picture and never sends a second one', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(pictures()).toHaveLength(1);

    // The person's own ask already put the answer picture up; the model calling it a clue cannot unsend it, and a
    // second `picture` message would restart the box's timer for the same image. The tool reports what is on screen.
    await call(showPictureTool(session), 'red panda', 'clue');
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ caption: 'red panda', layout: 'full' });
  });

  it('a decline keeps the already-shown picture and sends nothing more', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(pictures()).toHaveLength(1);

    // The model answered in words and never called show_picture.
    endPictureSpeculation(session, REF, false);
    await flush();
    expect(pictures()).toHaveLength(1);
    expect(specLine('discarded')).toMatchObject({ phase: 'discarded', reason: 'declined' });
  });

  it('a web turn, an unpaired session, a no-picture box and a shared thread send nothing from the speculation', async () => {
    const noCap = connected(['ui']);
    startPictureSpeculation(startDeps, noCap, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
    expect(sent).toEqual([]);

    // The web chat binds device tools with no calling device: no owner, so no speculative flow.
    const web = createSession();
    Object.assign(web, { stage: 'responding', turnRef: REF });
    startPictureSpeculation(startDeps, web, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
    expect(sent).toEqual([]);

    // show_picture is never offered on a shared-space thread (privateTurn): no search, no early picture.
    const { session: shared } = connectedWith(['ui', 'picture']);
    shared.activeConversationId = 'thr_5e7b2c10-2222-4a3b-8c4d-9e0f1a2b3c4d';
    startPictureSpeculation(startDeps, shared, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('a vet decline, a timeout, an abort and a discarded flow send nothing', async () => {
    fakes.showPicture.mockResolvedValueOnce({ shown: 'none', reason: 'unsure' });
    startPictureSpeculation(startDeps, connected(), REF, 'show me a red panda', 'final');
    await flush();
    expect(sent).toEqual([]);

    fakes.showPicture.mockResolvedValueOnce({ shown: 'none', reason: 'timeout' });
    startPictureSpeculation(startDeps, connected(), REF, 'show me a blue whale', 'final');
    await flush();
    expect(sent).toEqual([]);

    // A cancel after the bytes vetted but before the push: the turn is over, so nothing reaches the box.
    const aborted = connected();
    const cancelling = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(cancelling.promise);
    startPictureSpeculation(startDeps, aborted, REF, 'show me a red panda', 'final');
    await flush();
    aborted.turnAbort = new AbortController();
    bindPictureSpeculation(aborted, REF, aborted.turnAbort.signal);
    aborted.turnAbort.abort();
    cancelling.resolve(picture('pic-cancelled', 'red panda'));
    await flush();
    expect(sent).toEqual([]);

    // A flow the turn discarded before its result landed sends nothing either.
    const discarded = connected();
    const late = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(late.promise);
    startPictureSpeculation(startDeps, discarded, REF, 'show me a red panda', 'final');
    await flush();
    endPictureSpeculation(discarded, REF, false);
    late.resolve(picture('pic-late', 'red panda'));
    await flush();
    expect(sent).toEqual([]);
  });

  it('a decline or a cancel while the game read is pending never sends the vetted picture', async () => {
    // The vet lands, the gate parks on the game read, and the turn is declined meanwhile: the late `null` must not send.
    const declined = connected();
    const declinedVet = deferred<Shown>();
    const declinedGame = deferred<{ status: string } | null>();
    fakes.showPicture.mockReturnValueOnce(declinedVet.promise);
    fakes.currentGame.mockReturnValueOnce(declinedGame.promise);
    startPictureSpeculation(startDeps, declined, REF, 'show me a red panda', 'final');
    await flush();

    declinedVet.resolve(picture('pic-race-declined', 'red panda'));
    await flush();
    expect(pictures()).toHaveLength(0); // parked on the game read, nothing pushed yet
    endPictureSpeculation(declined, REF, false);
    declinedGame.resolve(null);
    await flush();
    expect(pictures()).toHaveLength(0);
    expect(specLine('discarded')).toMatchObject({ phase: 'discarded', reason: 'declined' });

    // A cancel (the turn's abort handle) while the same read is pending sends nothing either.
    const cancelled = connected();
    const cancelledVet = deferred<Shown>();
    const cancelledGame = deferred<{ status: string } | null>();
    fakes.showPicture.mockReturnValueOnce(cancelledVet.promise);
    fakes.currentGame.mockReturnValueOnce(cancelledGame.promise);
    startPictureSpeculation(startDeps, cancelled, REF, 'show me a blue whale', 'final');
    await flush();

    cancelledVet.resolve(picture('pic-race-cancelled', 'blue whale'));
    await flush();
    cancelled.turnAbort = new AbortController();
    bindPictureSpeculation(cancelled, REF, cancelled.turnAbort.signal);
    cancelled.turnAbort.abort();
    cancelledGame.resolve(null);
    await flush();
    expect(pictures()).toHaveLength(0);
  });

  it('a new flow started while the old game read is pending wins; the stale result never reaches the box', async () => {
    const session = connected();
    const staleVet = deferred<Shown>();
    const staleGame = deferred<{ status: string } | null>();
    fakes.showPicture.mockReturnValueOnce(staleVet.promise); // the first flow's vet
    fakes.currentGame.mockReturnValueOnce(staleGame.promise); // its gate parks here
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();

    staleVet.resolve(picture('pic-stale', 'red panda'));
    await flush();
    // The final transcript corrects the ask while the old gate is still on the game read: the new flow supersedes it.
    startPictureSpeculation(startDeps, session, REF, 'show me a blue whale', 'final');
    await flush();
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-1' });

    staleGame.resolve(null);
    await flush();
    // Last wins: the stale flow resolved after its slot was superseded, so it must not repaint the box.
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-1' });
    expect(specLine('discarded')).toMatchObject({ phase: 'discarded', reason: 'superseded' });
  });

  it('a raw shared conversation id is held by the scope read, and a failed or unknown scope fails closed', async () => {
    // A `thr_` ref is refused at the start; a raw conversation id accepted by turn_start can still name a pair or a
    // group conversation, and the `thr_` prefix alone never shows it. The early send reads the same scope the tool
    // path's privateTurn is decided on, so the picture is held for the tool path's own gate to decide.
    const rawShared = connected();
    rawShared.activeConversationId = '5f0c9d2e-1111-4a3b-8c4d-9e0f1a2b3c4d';
    fakes.getConversationScope.mockResolvedValueOnce({
      ...scope, conversationId: rawShared.activeConversationId, spaceId: 'space_pair', spaceName: 'Family', spaceKind: 'pair',
    });
    startPictureSpeculation(startDeps, rawShared, REF, 'show me a red panda', 'final');
    await flush();
    // The search runs (the tool may reuse it), but no picture reaches a shared screen ahead of the tool path's gate.
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(0);

    // A scope read that fails, or names nothing, fails closed too: no early picture without knowing it is private.
    fakes.getConversationScope.mockRejectedValueOnce(new Error('store down'));
    startPictureSpeculation(startDeps, connected(), REF, 'show me a blue whale', 'final');
    await flush();
    expect(pictures()).toHaveLength(0);

    fakes.getConversationScope.mockResolvedValueOnce(null);
    startPictureSpeculation(startDeps, connected(), REF, 'show me a green turtle', 'final');
    await flush();
    expect(pictures()).toHaveLength(0);

    // A private conversation is unchanged: its vetted picture still reaches the box at vet time.
    startPictureSpeculation(startDeps, connected(), REF, 'show me a snow leopard', 'final');
    await flush();
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-1' });
  });

  it('a tool call before the flow finishes waits and sends exactly once', async () => {
    const session = connected();
    const waiting = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(waiting.promise);
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();

    const pending = call(showPictureTool(session), 'red panda', 'answer');
    await flush();
    expect(sent).toEqual([]);
    waiting.resolve(picture('pic-race', 'red panda'));
    expect(await pending).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-race' });
    expect(specLine('reused')).toMatchObject({ pipeline: 'shown' });
  });

  it('a Games tile turn never pushes a picture from the speculation (the game guard decides at the tool call)', async () => {
    const { session } = connectedWith(['ui', 'picture', 'typed_turn']);
    session.typedGame = 'pictionary';
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it('an active voice game never gets the vet-time picture; its guarded tool call decides', async () => {
    fakes.currentGame.mockResolvedValue({ status: 'active' });
    const { session } = connectedWith(['ui', 'picture']);
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    // The search still runs (the tool may reuse it), but nothing reaches the screen ahead of the game's own guard.
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(0);

    // The model's call goes through the active game's guard: a query naming the word in play is refused, nothing is sent.
    const context = deviceToolContext(appDeps.turn, session, memory, null);
    const guarded = keepForActiveGame(firstPartyToolGroups(context).late, { presetTools: ['show_picture'], secret: async () => 'red panda' });
    const tool = guarded.show_picture;
    if (tool?.execute === undefined) throw new Error('show_picture was not kept for the active game');
    expect(await call(tool, 'red panda', 'clue')).toMatchObject({ ok: false });
    expect(pictures()).toHaveLength(0);

    // A game read that fails fails closed too: no early picture without knowing whether a game is in play.
    fakes.currentGame.mockRejectedValueOnce(new Error('store down'));
    startPictureSpeculation(startDeps, connected(), REF, 'show me a green turtle', 'final');
    await flush();
    expect(pictures()).toHaveLength(0);

    // A turn with no active game is unchanged: its vetted picture still reaches the box at vet time.
    fakes.currentGame.mockResolvedValue(null);
    startPictureSpeculation(startDeps, connected(), REF, 'show me a blue whale', 'final');
    await flush();
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-1' });
  });
});

describe('speculative picture start: discard and cleanup', () => {
  it('a model decline journals a discard and frees the slot; a later ask starts its own flow', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    endPictureSpeculation(session, REF, false);
    expect(specLine('discarded')).toMatchObject({ phase: 'discarded', reason: 'declined', origin: 'final' });

    fakes.showPicture.mockResolvedValueOnce(picture('pic-2', 'red panda'));
    await call(showPictureTool(session), 'red panda', 'answer');
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    // The first flow already put its picture up before the decline; the tool's own search replaces it.
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent.at(-1)!).payload).toMatchObject({ picture_id: 'pic-2' });
  });

  it('a cancel aborts the flow\'s signal; resetSession journals it aborted and clears the turn', async () => {
    const session = connected();
    const waiting = deferred<{ shown: 'none'; reason: 'timeout' }>();
    fakes.showPicture.mockReturnValueOnce(waiting.promise);
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    const signal = fakes.showPicture.mock.calls[0]?.[3]?.signal as AbortSignal;
    session.turnAbort = new AbortController();
    bindPictureSpeculation(session, REF, session.turnAbort.signal);
    session.turnAbort.abort();
    expect(signal.aborted).toBe(true);
    waiting.resolve({ shown: 'none', reason: 'timeout' });
    await flush();

    resetSession({ deviceSessions: registry }, session);
    expect(specLine('discarded')).toMatchObject({ reason: 'aborted' });
    expect(session.turnRef).toBeUndefined();
    // The slot is gone: the next turn's tool call searches on its own.
    fakes.showPicture.mockResolvedValueOnce(picture('pic-next', 'red panda'));
    await call(showPictureTool(session), 'red panda', 'answer');
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
  });

  it('replaces a partial whose later words are a different ask, within the two-run limit', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'partial');
    await flush();
    startPictureSpeculation(startDeps, session, REF, 'show me a pangolin', 'partial');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(specLines().filter((line) => line.phase === 'discarded')).toHaveLength(1);
    expect(specLine('discarded')).toMatchObject({ reason: 'superseded' });
    // A third distinct ask is one run too many: the final transcript takes the pipeline over.
    startPictureSpeculation(startDeps, session, REF, 'show me a pancakes', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
  });

  it('the journal never holds the ask, transcript, query, caption or picture id', async () => {
    const session = connected();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    await call(showPictureTool(session), 'red panda', 'answer');
    endPictureSpeculation(session, REF, false);
    const text = JSON.stringify(lines);
    for (const secret of ['red panda', 'pangolin', 'pancakes', 'pic-1', 'Jane Doe']) expect(text).not.toContain(secret);
  });
});

describe('speculative picture start: a complete partial starts at once (I-42.1-lat-e, A3)', () => {
  it('starts on the first complete partial, with no stability wait, and reuses the vetted result', async () => {
    const { session, say } = partialTurn();
    say('show me a red panda');
    await flush(); // no 250 ms window: the complete noun starts the flow
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
    expect(specLine('started')).toMatchObject({ phase: 'started', origin: 'partial_stable' });
    expect(session.stage).toBe('capturing');

    // The same words arriving again, and a final that matches them, add no second search.
    say('show me a red panda');
    say('show me a red panda please');
    await flush();
    startPictureSpeculation(startDeps, session, REF, 'Hey Bob, show me a red panda.', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(specLines().filter((line) => line.phase === 'started')).toHaveLength(1);

    // The tool reuses the flow that started while the person spoke; its vetted picture is what shows.
    expect(await call(showPictureTool(session), 'red panda', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ picture_id: 'pic-1', caption: 'red panda' });
    expect(specLine('reused')).toMatchObject({ origin: 'partial_stable', pipeline: 'shown' });
  });

  it('fragments do not start: a bare colour, a mid-word and an unfinished ask wait for the complete phrase', async () => {
    const { say } = partialTurn();
    for (const fragment of ['show me', 'show me a', 'show me a red', 'show me a red pan']) {
      say(fragment);
      await flush();
      expect(fakes.showPicture).not.toHaveBeenCalled();
    }
    say('show me a red panda');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
  });

  it('an article-only partial never starts', async () => {
    const { say } = partialTurn();
    for (const fragment of ['show me a', 'show me the', 'show me some', 'a picture of a']) {
      say(fragment);
      await flush();
    }
    expect(fakes.showPicture).not.toHaveBeenCalled();
    expect(specLines().filter((line) => line.phase === 'started')).toEqual([]);
  });

  it('a partial ending on an incomplete modifier never starts', async () => {
    const { say } = partialTurn();
    say('show me a big red');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
    // The complete noun phrase after it still starts once.
    say('show me a big red panda');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'big red panda', purpose: 'answer' });
  });

  it('a partial whose last word is still being spoken ("red pan") never starts', async () => {
    const { say } = partialTurn();
    say('show me a red pan');
    await flush();
    expect(fakes.showPicture).not.toHaveBeenCalled();
    say('show me a red panda');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
  });

  it('a fragment after a complete ask neither duplicates nor replaces the started flow', async () => {
    const { say } = partialTurn();
    say('show me a red panda');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    say('show me a'); // not a subject: no second flow
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    say('show me a blue whale'); // a later complete ask supersedes within the run limit
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(specLine('discarded')).toMatchObject({ reason: 'superseded' });
  });

  it('a changed complete query supersedes the first flow at once', async () => {
    const { say } = partialTurn();
    say('show me a red panda');
    await flush();
    say('show me a blue whale');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(fakes.showPicture.mock.calls[1]?.[2]).toEqual({ query: 'blue whale', purpose: 'answer' });
    expect(specLine('discarded')).toMatchObject({ origin: 'partial_stable', reason: 'superseded' });
  });

  it('a final after the immediate partial start reuses it', async () => {
    const { session, say } = partialTurn();
    say('show me a red panda');
    await flush();
    startPictureSpeculation(startDeps, session, REF, 'show me a red panda', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(specLine('started')).toMatchObject({ origin: 'partial_stable' });
    expect(specLines().filter((line) => line.phase === 'started')).toHaveLength(1);
  });

  it('a partial start the final changes is superseded, and a keyed miss falls back to the tool\'s own search', async () => {
    const { session, say } = partialTurn();
    say('show me a red panda');
    await flush();
    startPictureSpeculation(startDeps, session, REF, 'show me a pangolin', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(specLine('discarded')).toMatchObject({ origin: 'partial_stable', reason: 'superseded' });

    // The model asks for the words the partial began: the flow holds another key, so the tool searches itself.
    fakes.showPicture.mockResolvedValueOnce(picture('pic-own', 'red panda'));
    expect(await call(showPictureTool(session), 'red panda', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(3);
    // Both speculative guesses may already be up; the model's own search is the last picture sent.
    expect(JSON.parse(sent.at(-1)!).payload).toMatchObject({ picture_id: 'pic-own' });
    expect(specLines().filter((line) => line.reason === 'miss')).toHaveLength(1);
  });

  it('a partial heard after the final never supersedes the final\'s own flow', async () => {
    const { session, say } = partialTurn();
    say('show me a red panda');
    await flush();
    startPictureSpeculation(startDeps, session, REF, 'show me a blue whale', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    say('show me a red panda'); // a late STT revision cannot reopen the watch
    await waitStable(500);
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(await call(showPictureTool(session), 'blue whale', 'answer')).toMatchObject({ ok: true });
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(specLine('reused')).toMatchObject({ origin: 'final', pipeline: 'shown' });
  });

  it('two changed complete queries spend the cap; a third starts nothing', async () => {
    const { say } = partialTurn();
    say('show me a red panda');
    await flush();
    say('show me a blue whale');
    await flush();
    say('show me a green turtle');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(2);
    expect(specLines().filter((line) => line.phase === 'started')).toHaveLength(2);
  });

  it('a turn that ends after a partial start discards it', async () => {
    const { session, say } = partialTurn();
    say('show me a red panda');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    endPictureSpeculation(session, REF, false);
    await waitStable(1000);
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(specLine('discarded')).toMatchObject({ reason: 'declined', origin: 'partial_stable' });
  });

  it('starts at once on a bare "a picture of a blue whale" or "an image of a red panda"', async () => {
    const { say } = partialTurn();
    say('a picture of a blue whale');
    await flush();
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'blue whale', purpose: 'answer' });

    fakes.showPicture.mockClear();
    const second = partialTurn();
    second.say('an image of a red panda');
    await flush();
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'red panda', purpose: 'answer' });
  });

  it('the partial journal never holds the query, transcript, caption, source or id', async () => {
    const { session, say } = partialTurn();
    say('show me a red panda');
    await flush();
    await call(showPictureTool(session), 'red panda', 'answer');
    endPictureSpeculation(session, REF, false);
    const text = JSON.stringify(lines);
    for (const secret of ['red panda', 'blue whale', 'pangolin', 'pic-1', 'Jane Doe']) expect(text).not.toContain(secret);
    expect(specLine('started')).toMatchObject({ origin: 'partial_stable' });
  });

  it('handleControl installs the watcher for a streaming voice turn and the partial starts the flow', async () => {
    const { session, socket } = connectedWith(['ui', 'picture']);
    session.stage = 'ready';
    const stream: TranscriptStream & { hypothesis: string } = {
      model: 'test/stream-1', setupMs: 10, stats: { finals: 0, partials: 0, bytesRead: 0 }, hypothesis: '',
      push: vi.fn(), finish: vi.fn(async () => ({ text: '', model: 'test/stream-1' })), abort: vi.fn(),
    };
    const deps = {
      getDb: async () => db,
      deviceSessions: registry,
      turn: { getDb: async () => db, deviceSessions: registry, sttStream: (() => stream) as never },
    } as unknown as Parameters<typeof handleControl>[0];
    const start = { v: 2, id: 'm1', type: 'turn_start', turn_ref: REF, payload: {} } as unknown as Parameters<typeof handleControl>[3];

    await handleControl(deps, socket as unknown as WebSocket, session, start, () => undefined);
    stream.hypothesis = 'show me a red panda';
    pushSttStream(session, new Uint8Array(0));
    await waitStable();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(specLine('started')).toMatchObject({ origin: 'partial_stable' });
  });
});

describe('speculative picture start: a partial is a prefetch, never a decision (A7)', () => {
  /** The `picture` messages the box got, in order. */
  const pictures = (): Array<{ type?: string; payload?: Record<string, unknown> }> =>
    sent.map((text) => JSON.parse(text) as { type?: string; payload?: Record<string, unknown> })
      .filter((dto) => dto.type === 'picture');

  it('a differing final cancels the partial; only the full request reaches the box, once', async () => {
    const pairs = [
      ['show me a dog', 'show me a dog sled', 'dog', 'dog sled'],
      ['show me a car', 'show me a red car', 'car', 'red car'],
      ['show me a panda', 'show me a baby panda', 'panda', 'baby panda'],
      ['show me a leopard', 'show me a snow leopard', 'leopard', 'snow leopard'],
    ] as const;
    for (const [partialAsk, finalAsk, partialQuery, fullQuery] of pairs) {
      lines = [];
      sent = [];
      const { session, say } = partialTurn();
      const partial = deferred<Shown>();
      const full = deferred<Shown>();
      fakes.showPicture.mockReset();
      fakes.showPicture.mockReturnValueOnce(partial.promise).mockReturnValueOnce(full.promise);

      say(partialAsk);
      await flush();
      expect(fakes.showPicture).toHaveBeenCalledTimes(1);
      expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: partialQuery, purpose: 'answer' });

      // The partial's search and vet land while the person is still speaking: a prefetch must not put it on screen.
      partial.resolve(picture(`pic-${partialQuery}`, partialQuery));
      await flush();
      expect(pictures()).toHaveLength(0);

      // The final adds a modifier: the partial flow is discarded (journaled) and the full request gets its own flow.
      startPictureSpeculation(startDeps, session, REF, finalAsk, 'final');
      await flush();
      expect(fakes.showPicture).toHaveBeenCalledTimes(2);
      expect(fakes.showPicture.mock.calls[1]?.[2]).toEqual({ query: fullQuery, purpose: 'answer' });
      expect(fakes.showPicture.mock.calls[0]?.[3]?.signal.aborted).toBe(true);
      expect(specLine('discarded')).toMatchObject({ phase: 'discarded', origin: 'partial_stable', reason: 'superseded' });

      full.resolve(picture(`pic-${fullQuery}`, fullQuery));
      await flush();
      expect(pictures()).toHaveLength(1);
      expect(pictures()[0]?.payload).toMatchObject({ picture_id: `pic-${fullQuery}`, caption: fullQuery });

      // show_picture names the full request and reports the picture already on screen: no second send.
      expect(await call(showPictureTool(session), fullQuery, 'answer')).toMatchObject({ ok: true });
      expect(fakes.showPicture).toHaveBeenCalledTimes(2);
      expect(pictures()).toHaveLength(1);
      endPictureSpeculation(session, REF, false);
      registry.clear();
    }
  });

  it('a final that matches the partial confirms the prefetch: its vetted picture still goes early, once', async () => {
    const { session, say } = partialTurn();
    const vet = deferred<Shown>();
    fakes.showPicture.mockReturnValueOnce(vet.promise);

    say('show me a dog sled');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(fakes.showPicture.mock.calls[0]?.[2]).toEqual({ query: 'dog sled', purpose: 'answer' });

    // The vet lands before the final: the ask is still only a partial, so nothing may go to the box yet.
    vet.resolve(picture('pic-sled', 'dog sled'));
    await flush();
    expect(pictures()).toHaveLength(0);

    // The final says the same words: the prefetch is confirmed, the search is not repeated, and the picture goes once.
    startPictureSpeculation(startDeps, session, REF, 'show me a dog sled', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0]?.payload).toMatchObject({ picture_id: 'pic-sled', caption: 'dog sled' });

    expect(await call(showPictureTool(session), 'a dog sled', 'answer')).toMatchObject({ ok: true });
    expect(pictures()).toHaveLength(1);
    expect(specLine('reused')).toMatchObject({ origin: 'partial_stable', pipeline: 'shown' });
  });

  it('a final that is not a picture ask never confirms the partial: its picture is not shown', async () => {
    const { session, say } = partialTurn();
    fakes.showPicture.mockResolvedValueOnce(picture('pic-dog', 'dog'));
    say('show me a dog');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);

    // The person finished with something else ("what time is it now"): no final ask starts or confirms a flow.
    startPictureSpeculation(startDeps, session, REF, 'what time is it now', 'final');
    await flush();
    expect(fakes.showPicture).toHaveBeenCalledTimes(1);
    expect(pictures()).toHaveLength(0);

    endPictureSpeculation(session, REF, false);
    await flush();
    expect(pictures()).toHaveLength(0);
    expect(specLine('discarded')).toMatchObject({ phase: 'discarded', origin: 'partial_stable', reason: 'declined' });
  });
});
