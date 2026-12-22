/**
 * E-9.1-e4: a game turn sends the `game` scoreboard to a box whose hello caps list `game`, and to nothing else.
 *
 * The three non-negotiable edges, asserted on the wire rather than on the mapper: the row's `active` goes out as
 * `playing`; the id is `game ?? preset_id` (a reducer-less preset stores its id in `preset_id`); `turn_index` is the
 * row's own value and null once the game ended, never a stale index. A socket without the cap gets nothing, an
 * unchanged row is deduped, and `game_status` (a read) forces the row out anyway. A web turn has no device bound, so
 * it pushes nothing even when a capable box is connected.
 *
 * Real store, real resolveGameScope through the real device turn, a real-SDK harness agent
 * (tests/support/agent-harness.ts); fake Date so no test waits on the wall clock.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ToolLoopAgent } from 'ai';
import type { WebSocket } from 'ws';
import type { CreateBobAgentOptions } from '@bob/ai/testing';
import type { ScriptStep } from '../support/agent-harness.ts';

const state = vi.hoisted(() => ({ steps: [] as ScriptStep[], failStreamRow: false }));

vi.mock('../../src/conversations/store.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/conversations/store.ts')>();
  return {
    ...actual,
    getConversationStream: vi.fn(async (...args: Parameters<typeof actual.getConversationStream>) => {
      if (state.failStreamRow) throw new Error('row read failed');
      return actual.getConversationStream(...args);
    }),
  };
});

vi.mock('../../src/memory/available.ts', () => ({ memoryAvailable: vi.fn(async () => true) }));
vi.mock('../../src/memory/retrieval.ts', () => ({
  startMemoryRetrieval: vi.fn(() => ({ result: Promise.resolve({ block: null, memories: [], dueSoon: [], degraded: false, latencyMs: 1, sourceFullText: 0, sourceSemantic: 0, sourceBoth: 0 }) })),
}));
vi.mock('../../src/memory/callbacks.ts', () => ({ createMemoryCallbacks: vi.fn(() => ({})) }));
vi.mock('@bob/ai', async (importOriginal) => {
  // One factory per specifier: vitest keeps only the last vi.mock, so the overrides layer in order over the real barrel.
  const original = await importOriginal<typeof import('@bob/ai')>();
  type Factory = (orig: typeof importOriginal) => unknown;
  const factories: Factory[] = [
    (async (importOriginal) => {
      const { createAgentHarness } = await import('../support/agent-harness.ts');
      return {
        AI_STUB_MODE: false,
        MAX_TTS_INPUT_CHARS: 700,
        bobAgent: createAgentHarness([[{ type: 'error', message: 'the singleton agent ran: the turn degraded' }]]).agent,
        isProviderError: () => false,
        providerErrorStatus: () => undefined,
        debugLog: vi.fn(),
        isFrameDebugEnabled: () => false,
      };
    }) as Factory,
    (async () => {
      const { tool } = await import('ai');
      return { createMemoryTools: vi.fn(() => ({ remember: tool({ description: 'Remember.', inputSchema: z.object({}).passthrough(), execute: async () => ({ stored: false }) }) })) };
    }) as Factory,
    (async (importOriginal) => {
      const actual = await importOriginal<typeof import('@bob/ai')>();
      const { createAgentHarness } = await import('../support/agent-harness.ts');
      return {
        ...actual,
        /** The real-SDK agent over the tools the turn offered, running the case's script. */
        createBobAgent: vi.fn((opts: CreateBobAgentOptions): ToolLoopAgent =>
          createAgentHarness(state.steps, { tools: { ...opts.memoryTools, ...opts.capabilityTools, ...opts.lateTools } }).agent),
      };
    }) as Factory,
  ];
  let current: object = { ...original };
  const accumulated = (async () => current) as unknown as typeof importOriginal;
  for (const factory of factories) current = Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(current), ...Object.getOwnPropertyDescriptors((await factory(accumulated)) as object) }); // keeps getters live
  return current;
});
vi.mock('../../src/spaces/active.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/spaces/active.ts')>();
  return { ...actual, getActiveSpace: vi.fn(async () => null) };
});
vi.mock('../../src/voice/audio/stt-tts.ts', async (importOriginal) => ({
  createReplySplitter: (await importOriginal<typeof import('../../src/voice/audio/stt-tts.ts')>()).createReplySplitter,
  assemblePcm16: (chunks: Buffer[]): Buffer => Buffer.concat(chunks),
  isEmptyTurn: vi.fn(() => false),
  isTooShortTurn: () => false,
  transcribePcm: vi.fn(async () => ({ text: 'nice move', model: 'stt', seconds: 1 })),
  synthesizePcm: vi.fn(async () => ({ pcm: Buffer.alloc(3200), sourceRateHz: 44100 })),
  synthesizeMp3: vi.fn(async () => ({ mp3: Buffer.alloc(1024) })),
  downlinkFrames: vi.fn(() => [Buffer.alloc(340)]),
  downlinkMp3Frames: vi.fn(() => []),
}));
vi.mock('../../src/voice/cardputer-conversation.ts', () => ({
  loadCardputerHistory: vi.fn(async () => []),
  preparePrivateDeviceTurn: vi.fn(async () => null),
  persistDeviceTurn: vi.fn(async () => ({ conversationId: 'c', created: false, title: 't', userMessageId: 'm', changedAt: 1 })),
}));

import { tool } from 'ai';
import type { GameId } from '@bob/ai';
import { webChat } from '../../src/conversations/chat-http.ts';
import { runTurn } from '../../src/workflows/workflow-voice-turn.ts';
import { createSession, type DeviceSession } from '../../src/voice/session-handlers.ts';
import { GameDtoSchema, type GamePayload } from '../../src/voice/protocol.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { createGameSession, currentGame } from '../../src/voice/games-store.ts';
import { setSharedDb, type Db } from '../../src/platform/db/db.ts';
import { createConversation } from '../../src/conversations/store.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import { gameErrOf, registerGame, unregisterGame, type GameDefinition } from '@bob/ai/testing';

import { createAppDeps } from '../../src/app-deps.ts';
const appDeps = createAppDeps();

const SEED_GAME = 'animal_riddles';
const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
/** The score a `toy_score` move writes: two players, one turn on. */
const COMMITTED: GamePayload['scores'] = [3, 2];
const COMMITTED_TURN = 1;
/** The score a `toy_finish` move ends on. */
const FINISHED: GamePayload['scores'] = [4, 1];

const toy: GameDefinition<{ n: number }> = {
  id: SEED_GAME, bands: ['little', 'kid', 'grown'], minPlayers: 1, maxPlayers: 6,
  init: () => ({ n: 1 }),
  view: (s) => ({ game: SEED_GAME, title: 'Toy', status: 'prompt', line1: `Pick ${s.n}`, scores: [] }),
  tools: (cb) => ({
    toy_score: tool({
      description: 'Score.',
      inputSchema: z.object({}).strict(),
      execute: async () => {
        try {
          const open = await cb.current();
          if (open === null) return gameErrOf(new Error('no game'));
          await cb.commit({ version: open.version, state: { n: open.state.n + 1 }, turnIndex: COMMITTED_TURN, scores: COMMITTED });
          return { ok: true, say: 'Nice one!' };
        } catch (error) { return gameErrOf(error); }
      },
    }),
    toy_finish: tool({
      description: 'Finish.',
      inputSchema: z.object({}).strict(),
      execute: async () => {
        try {
          const open = await cb.current();
          if (open === null) return gameErrOf(new Error('no game'));
          // The game ends itself: the ended row's commit is where a stream's parent read can fail (E-9.1-e4).
          await cb.commit({ version: open.version, state: open.state, turnIndex: open.turnIndex, scores: FINISHED, ended: true });
          return { ok: true, say: 'All done!' };
        } catch (error) { return gameErrOf(error); }
      },
    }),
  }),
};

/** One device turn's wire, as `game` payloads (typed by the contract's own schema). */
interface Box {
  session: DeviceSession;
  socket: WebSocket;
  frames: Array<Record<string, unknown>>;
}

const boxes: Box[] = [];
let boxCount = 0;
const worker = { enqueue: vi.fn(), scanUnprocessed: vi.fn(async () => 0), idle: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) };

/** A paired box, registered in the production registry exactly as a hello would, with (or without) the `game` cap. */
function openBox(userId: string, conversationId: string, caps: string[] | null): Box {
  boxCount += 1;
  const deviceId = `dev-${boxCount}`;
  const frames: Array<Record<string, unknown>> = [];
  const socket = { readyState: 1, send: (data: string) => { frames.push(JSON.parse(data) as Record<string, unknown>); } } as unknown as WebSocket;
  if (caps !== null) rememberSocketCaps(socket, caps);
  const session = createSession({ kind: 'device', userId, deviceId, name: 'cardputer' }) as DeviceSession;
  Object.assign(session, { stage: 'responding', turnRef: 'turn_game', activeConversationId: conversationId, formatId: 1, audioChunks: [Buffer.alloc(320)] });
  getDeviceSessions().register(socket, session, userId, deviceId);
  const box = { session, socket, frames };
  boxes.push(box);
  return box;
}

/** Runs one turn on the box; the session is re-armed as turn_start would, so the same socket can take a second turn. */
async function deviceTurn(box: Box, steps: ScriptStep[]): Promise<void> {
  state.steps = steps;
  Object.assign(box.session, { stage: 'responding', turnRef: 'turn_game', activeConversationId: box.session.activeConversationId, audioChunks: [Buffer.alloc(320)], turnAbort: undefined, turnDone: undefined });
  await runTurn(appDeps.turn, box.socket, box.session, 'turn_game', worker);
}

const gamePayloads = (box: Box): GamePayload[] =>
  box.frames.filter((frame) => frame.type === 'game').map((frame) => frame.payload as GamePayload);

const gameEnvelopes = (box: Box): Array<Record<string, unknown>> => box.frames.filter((frame) => frame.type === 'game');

let pg: TestDb;
let db: Db;
let journalLines: string[] = [];

async function account(): Promise<{ userId: string; conversationId: string }> {
  const { userId } = await addAccount(pg);
  const { id: conversationId } = await createConversation(db, userId, 'Game night');
  return { userId, conversationId };
}

/** A game running in the conversation: a reducer game, or (game null) a reducer-less preset under `preset_id`. */
async function running(a: { userId: string; conversationId: string }, game: GameId | null, presetId?: string): Promise<void> {
  await createGameSession(db, a.userId, {
    conversationId: a.conversationId, game,
    ...(presetId === undefined ? {} : { presetId }),
    players: [{ name: 'Maya', band: 'kid' }, { name: 'Sam', band: 'kid' }], state: { n: 1 }, seed: 1,
  }, T0);
}

/** Runs one web turn in `conversationId` through the real chat handler. */
async function webTurn(userId: string, conversationId: string, id: string): Promise<void> {
  const res = { statusCode: 200, writableEnded: false, status() { return this; }, setHeader: vi.fn(),
    write: vi.fn(() => true), end() { this.writableEnded = true; }, json: vi.fn(), on() { return this; } };
  await webChat(appDeps)({
    body: { id: conversationId, message: { id, role: 'user', parts: [{ type: 'text', text: 'go on' }] } },
    on: vi.fn(), account: { userId, sessionId: 's', exp: 1 },
  } as never, res as never);
}

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
  setSharedDb(Promise.resolve(db));
  setJournalSink((line) => journalLines.push(line));
  registerGame(toy, { title: 'Toy', pitch: 'A toy.', cues: [] });
});
afterAll(async () => {
  unregisterGame(SEED_GAME);
  setJournalSink(null);
  await closeTestDb(pg).catch(() => undefined);
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  journalLines = [];
  state.failStreamRow = false;
  worker.enqueue.mockClear();
});
afterEach(() => {
  for (const box of boxes.splice(0)) getDeviceSessions().unregister(box.session);
  vi.useRealTimers();
});

describe('the game scoreboard reaches the box', () => {
  it('sends the playing row after a move commits, with the row\'s scores and turn', async () => {
    const a = await account();
    await running(a, SEED_GAME);
    const box = openBox(a.userId, a.conversationId, ['reply_text', 'game']);

    await deviceTurn(box, [
      [{ type: 'tool', name: 'toy_score' }],
      [{ type: 'text', text: 'Nice one!' }],
    ]);

    // One envelope, exactly the contract's payload: the row's active went out as playing, never as active.
    expect(gamePayloads(box)).toEqual([
      { status: 'playing', scores: COMMITTED, turn_index: COMMITTED_TURN, game: SEED_GAME },
    ]);
    const [envelope] = gameEnvelopes(box);
    expect(envelope).toBeDefined();
    expect(envelope).toMatchObject({ v: 1, type: 'game', payload: { status: 'playing' } });
    expect(envelope === undefined ? '' : String(envelope.id)).toMatch(/^gmst_/);
    expect(GameDtoSchema.safeParse(envelope).success).toBe(true);
    // The scoreboard is the household's own: the journal never carries it.
    expect(journalLines.join('\n')).not.toContain('"scores"');
    expect(journalLines.join('\n')).not.toContain('"turn_index"');
  });

  it('sends nothing to a box whose hello does not list the game cap', async () => {
    const a = await account();
    await running(a, SEED_GAME);
    const box = openBox(a.userId, a.conversationId, ['reply_text']);

    await deviceTurn(box, [
      [{ type: 'tool', name: 'toy_score' }],
      [{ type: 'text', text: 'Nice one!' }],
    ]);

    // The turn really ran (its text reached the box), and no game envelope did.
    expect(box.frames.some((frame) => frame.type === 'reply_text')).toBe(true);
    expect(gameEnvelopes(box)).toEqual([]);
    expect((await currentGame(db, a.userId, a.conversationId, T0))?.scores).toEqual(COMMITTED);
  });

  it('sends a reducer-less preset as preset_id, because that row names no game', async () => {
    const a = await account();
    await running(a, null, 'stories');
    const box = openBox(a.userId, a.conversationId, ['game']);

    await deviceTurn(box, [[{ type: 'text', text: 'Once upon a time.' }]]);

    expect(gamePayloads(box)).toEqual([
      { status: 'playing', scores: [0, 0], turn_index: 0, game: 'stories' },
    ]);
  });

  it('sends an ended row with turn_index null, not the turn it ended on', async () => {
    const a = await account();
    await running(a, SEED_GAME);
    const box = openBox(a.userId, a.conversationId, ['game']);

    await deviceTurn(box, [
      [{ type: 'tool', name: 'stop_game' }],
      [{ type: 'text', text: 'Game over!' }],
    ]);

    expect(gamePayloads(box)).toEqual([
      { status: 'ended', scores: [0, 0], turn_index: null, game: SEED_GAME },
    ]);
  });

  it('passes a paused row through as paused', async () => {
    const a = await account();
    await running(a, SEED_GAME);
    const box = openBox(a.userId, a.conversationId, ['game']);

    await deviceTurn(box, [
      [{ type: 'tool', name: 'pause_game' }],
      [{ type: 'text', text: 'Taking a break.' }],
    ]);

    expect(gamePayloads(box)).toEqual([
      { status: 'paused', scores: [0, 0], turn_index: 0, game: SEED_GAME },
    ]);
  });

  it('still delivers an ended self-commit when the stream-parent read fails', async () => {
    const a = await account();
    const child = await createConversation(db, a.userId, 'Toy stream', { parentConversationId: a.conversationId, presetId: SEED_GAME });
    await running({ userId: a.userId, conversationId: child.id }, SEED_GAME, SEED_GAME);
    const box = openBox(a.userId, child.id, ['game']);

    // The ended commit's read after it (the stream's parent lookup) fails; the write is already committed.
    state.failStreamRow = true;
    await deviceTurn(box, [
      [{ type: 'tool', name: 'toy_finish' }],
      [{ type: 'text', text: 'All done!' }],
    ]);

    // The final score reached the box before that read: the push precedes rememberStreamEnd.
    expect(gamePayloads(box)).toEqual([
      { status: 'ended', scores: FINISHED, turn_index: null, game: SEED_GAME },
    ]);
  });
});

describe('dedupe and force', () => {
  it('an unchanged write sends nothing the second time', async () => {
    const a = await account();
    await running(a, null, 'stories');
    const box = openBox(a.userId, a.conversationId, ['game']);

    await deviceTurn(box, [[{ type: 'text', text: 'The end.' }]]);
    expect(gamePayloads(box)).toHaveLength(1);
    const before = await currentGame(db, a.userId, a.conversationId, T0);

    box.frames.length = 0;
    await deviceTurn(box, [[{ type: 'text', text: 'And again.' }]]);

    // The second turn's preset commit moved the row (a new version) and the unchanged scoreboard was deduped.
    expect((await currentGame(db, a.userId, a.conversationId, T0))?.version).toBeGreaterThan(before?.version ?? 0);
    expect(gamePayloads(box)).toEqual([]);
  });

  it('game_status forces the same row out again (a read, so no commit moves it)', async () => {
    const a = await account();
    await running(a, SEED_GAME);
    const box = openBox(a.userId, a.conversationId, ['game']);
    const status: ScriptStep[] = [
      [{ type: 'tool', name: 'game_status' }],
      [{ type: 'text', text: "It's Maya's turn." }],
    ];

    await deviceTurn(box, status);
    expect(gamePayloads(box)).toEqual([{ status: 'playing', scores: [0, 0], turn_index: 0, game: SEED_GAME }]);

    box.frames.length = 0;
    await deviceTurn(box, status);

    expect(gamePayloads(box)).toEqual([{ status: 'playing', scores: [0, 0], turn_index: 0, game: SEED_GAME }]);
  });
});

describe('the web turn (no device bound)', () => {
  it('sends nothing, even with a capable box connected to the account', async () => {
    const a = await account();
    await running(a, SEED_GAME);
    const box = openBox(a.userId, a.conversationId, ['game']);

    state.steps = [[{ type: 'tool', name: 'toy_score' }], [{ type: 'text', text: 'Nice one!' }]];
    await webTurn(a.userId, a.conversationId, 'msg-game-push-1');

    // The game moved (the web turn's tool ran) and still nothing went to the box: the web turn binds no push.
    expect((await currentGame(db, a.userId, a.conversationId, T0))?.scores).toEqual(COMMITTED);
    expect(gameEnvelopes(box)).toEqual([]);
  });
});
