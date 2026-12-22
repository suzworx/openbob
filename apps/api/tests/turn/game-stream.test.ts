/**
 * Game streams on the box (plan 42.8, I-42.8-c): a preset game started in a device turn moves the box's active
 * conversation to its own child; the child's turns carry a parent summary (first names, bands) and write no memory;
 * stop_game moves the box back, where play_again is offered. Real store, real resolveGameScope, a real-SDK harness agent.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ToolLoopAgent } from 'ai';
import type { WebSocket } from 'ws';
import type { CreateBobAgentOptions } from '@bob/ai/testing';
import type { ScriptStep } from '../support/agent-harness.ts';

const state = vi.hoisted(() => ({
  steps: [] as ScriptStep[], contexts: [] as Array<string | undefined>, memoryTools: [] as boolean[], offered: [] as string[][],
  heard: 'hello',
  failScope: false, failSetActive: false, failStreamRow: false,
}));

vi.mock('../../src/turn/tool-wiring.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/turn/tool-wiring.ts')>();
  // A failed game-scope read is null (readGameScope swallows the error).
  return { ...actual, readGameScope: vi.fn(async (...args: Parameters<typeof actual.readGameScope>) => (state.failScope ? null : actual.readGameScope(...args))) };
});
vi.mock('../../src/conversations/active.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/conversations/active.ts')>();
  return {
    ...actual,
    setActive: vi.fn(async (...args: Parameters<typeof actual.setActive>) => {
      if (state.failSetActive) throw new Error('pointer write failed');
      return actual.setActive(...args);
    }),
  };
});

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
  const actual = await importOriginal<typeof import('@bob/ai')>();
  const { createAgentHarness } = await import('../support/agent-harness.ts');
  const { tool } = await import('ai');
  const { z } = await import('zod');
  return {
    ...actual,
    AI_STUB_MODE: false,
    bobAgent: createAgentHarness([[{ type: 'error', message: 'the singleton agent ran: the turn degraded' }]]).agent,
    isProviderError: () => false,
    providerErrorStatus: () => undefined,
    createMemoryTools: vi.fn(() => ({ remember: tool({ description: 'Remember.', inputSchema: z.object({}).passthrough(), execute: async () => ({ stored: true }) }) })),
    createBobAgent: vi.fn((opts: CreateBobAgentOptions): ToolLoopAgent => {
      state.contexts.push(opts.memoryContext);
      state.memoryTools.push(opts.memoryTools !== undefined && Object.keys(opts.memoryTools).length > 0);
      const tools = { ...opts.memoryTools, ...opts.capabilityTools, ...opts.lateTools };
      state.offered.push(Object.keys(tools));
      return createAgentHarness(state.steps, { tools }).agent;
    }),
  };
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
  transcribePcm: vi.fn(async () => ({ text: state.heard, model: 'stt', seconds: 1 })),
  synthesizePcm: vi.fn(async () => ({ pcm: Buffer.alloc(3200), sourceRateHz: 44100 })),
  synthesizeMp3: vi.fn(async () => ({ mp3: Buffer.alloc(1024) })),
  downlinkFrames: vi.fn(() => [Buffer.alloc(340)]),
  downlinkMp3Frames: vi.fn(() => [Buffer.alloc(340)]),
}));
vi.mock('../../src/voice/cardputer-conversation.ts', () => ({
  loadCardputerHistory: vi.fn(async () => []),
  preparePrivateDeviceTurn: vi.fn(async () => null),
  // The turn is saved where it was pinned, as a real user message.
  persistDeviceTurn: vi.fn(async (db: import('../../src/platform/db/db.ts').Db, user: string, input: { pinnedRef: string; transcriptText: string }) => {
    const { appendMessage: append } = await import('../../src/conversations/store.ts');
    const saved = await append(db, user, input.pinnedRef, { role: 'user', parts: [{ type: 'text', text: input.transcriptText }], origin: 'device' });
    return { conversationId: input.pinnedRef, created: false, title: 't', userMessageId: saved!.id, changedAt: 1 };
  }),
}));

import { runTurn } from '../../src/workflows/workflow-voice-turn.ts';
import { createSession, handleCancel, handleTurnStart, type DeviceSession } from '../../src/voice/session-handlers.ts';
import { MP3_16K_MONO_FORMAT } from '../../src/voice/protocol.ts';
import { setSharedDb, withUser, type Db } from '../../src/platform/db/db.ts';
import { getAccountEvents } from '../../src/devices/pairing-service.ts';
import type { AccountEvent } from '../../src/account/events-bus.ts';
import { appendMessage, createConversation, getConversationStream } from '../../src/conversations/store.ts';
import { listUnextracted } from '../../src/memory/extract-queue.ts';
import { getActive, setActive } from '../../src/conversations/active.ts';
import { DeviceSessions } from '../../src/voice/device-sessions.ts';
import { currentGame } from '../../src/voice/games-store.ts';
import { adminDatabaseUrl, withAdmin } from '../support/pg-template.ts';
import { asDb, addAccount, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import { words } from '../support/agent-harness.ts';
import { createAppDeps } from '../../src/app-deps.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const appDeps = createAppDeps();
let pg: TestDb;
let db: Db;

const START: ScriptStep = [{ type: 'tool', name: 'start_game', input: { game: 'animal_riddles', players: [{ name: 'Maya Smith', band: 'kid' }] } }];
const STOP: ScriptStep = [{ type: 'tool', name: 'stop_game' }];
/** A Pictionary start as the model does it: start_game, then set_word in the same step (I-42.2-fix3). */
const START_PICTIONARY: ScriptStep[] = [[
  { type: 'tool', name: 'start_game', input: { game: 'pictionary', players: [{ name: 'Maya', band: 'kid' }] } },
  { type: 'tool', name: 'game_state', input: { action: 'set_word', word: 'otter' } },
]];

interface Box { userId: string; parent: string; session: DeviceSession; enqueue: ReturnType<typeof vi.fn<(userId: string) => void>> }

async function box(deviceId = 'dev', account?: string): Promise<Box> {
  const userId = account ?? (await addAccount(pg)).userId;
  const { id: parent } = await createConversation(db, userId, 'Kitchen');
  const session = createSession({ kind: 'device', userId, deviceId, name: 'cardputer' }) as DeviceSession;
  session.activeConversationId = parent;
  return { userId, parent, session, enqueue: vi.fn<(userId: string) => void>() };
}

/** One device turn on the box running `steps`; the box keeps its active conversation for the next. */
async function turn(b: Box, steps: ScriptStep[]): Promise<string[]> {
  state.steps = steps;
  Object.assign(b.session, { stage: 'responding', turnRef: 'turn_dev', formatId: MP3_16K_MONO_FORMAT, audioChunks: [Buffer.alloc(320)] });
  const sent: unknown[] = [];
  const socket = { readyState: 1, send: vi.fn((data: unknown) => sent.push(data)) } as unknown as WebSocket;
  await runTurn(appDeps.turn, socket, b.session, 'turn_dev', { enqueue: b.enqueue, scanUnprocessed: vi.fn(async () => 0), idle: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) });
  return sent.map((data) => (typeof data === 'string' ? (JSON.parse(data) as { type: string }).type : 'audio_down'));
}

/** A turn whose transcript-free prep ran at turn_start (the real Portal shape): startEarlyPrep, then runTurn takes it. */
async function earlyTurn(b: Box, steps: ScriptStep[], heard: string): Promise<string[]> {
  state.heard = heard;
  appDeps.turn.startEarlyPrep?.(b.session, 'turn_dev');
  // Let the prep read the conversation, the game scope and the history, as while the person speaks.
  await new Promise((resolve) => setTimeout(resolve, 25));
  return turn(b, steps);
}

/** Whether each of the conversation's user messages is out of the unextracted set, oldest first. */
async function extracted(userId: string, conversationId: string): Promise<boolean[]> {
  const rows = await withUser(db, userId, (tx) => tx.query<{ done: unknown }>(
    `SELECT memory_extracted_at IS NOT NULL AS done FROM bob.messages WHERE conversation_id = $1 AND role = 'user' ORDER BY position`,
    [conversationId],
  ));
  return rows.map((row) => row.done === true);
}

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
  setSharedDb(Promise.resolve(db));
});
afterAll(async () => { await closeTestDb(pg).catch(() => undefined); });

describe('a preset game on the box runs in its own stream', () => {
  it('start_game moves the box to the child; its turns carry the parent summary and write no memory; stop_game moves back', async () => {
    const b = await box();
    await turn(b, [START, words('Here we go!')]);
    const child = b.session.activeConversationId!;
    expect(child).not.toBe(b.parent);
    expect(await getConversationStream(db, b.userId, child)).toEqual({ parentConversationId: b.parent, presetId: 'animal_riddles' });
    expect((await getActive(db, b.userId))?.conversationId).toBe(child);
    // The start turn itself belonged to the parent: it fed memory as usual.
    expect(b.enqueue).toHaveBeenCalledTimes(1);

    state.contexts.length = 0; state.memoryTools.length = 0;
    await turn(b, [words('Is it a cat?')]);
    expect(b.session.activeConversationId).toBe(child);
    expect(state.contexts.at(-1)).toContain('You are playing with: Maya (kid).');
    expect(state.contexts.at(-1)).not.toContain('Smith');
    expect(state.memoryTools.at(-1)).toBe(false);
    expect(b.enqueue).toHaveBeenCalledTimes(1);

    await turn(b, [STOP, words('Bye game!')]);
    expect(b.session.activeConversationId).toBe(b.parent);
    expect((await getActive(db, b.userId))?.conversationId).toBe(b.parent);
    expect(await currentGame(db, b.userId, child)).toBeNull();
    expect(b.enqueue).toHaveBeenCalledTimes(1);

    // Back in the parent: play_again is offered, memory is back on, and no family summary rides along.
    state.contexts.length = 0; state.memoryTools.length = 0; state.offered.length = 0;
    await turn(b, [words('That was fun.')]);
    expect(state.offered.at(-1)).toContain('play_again');
    expect(state.memoryTools.at(-1)).toBe(true);
    expect(state.contexts.at(-1) ?? '').not.toContain('[Family]');
    expect(b.enqueue).toHaveBeenCalledTimes(2);
  });

  it('a stream turn whose game-scope read failed still gets no memory tools and feeds no memory', async () => {
    const b = await box();
    await turn(b, [START, words('Here we go!')]);
    const child = b.session.activeConversationId!;
    expect(child).not.toBe(b.parent);
    state.memoryTools.length = 0;
    state.failScope = true;
    try {
      await turn(b, [words('Is it a cat?')]);
    } finally {
      state.failScope = false;
    }
    expect(b.session.activeConversationId).toBe(child);
    expect(state.memoryTools.at(-1)).toBe(false);
    expect(b.enqueue).toHaveBeenCalledTimes(1);
  });

  it('a pointer write that throws while moving to the stream does not fail the turn', async () => {
    const b = await box();
    state.failSetActive = true;
    let frames: string[];
    try {
      frames = await turn(b, [START, words('Here we go!')]);
    } finally {
      state.failSetActive = false;
    }
    expect(frames).toContain('reply_text');
    expect(frames).toContain('playback_end');
    expect(b.session.activeConversationId).toBe(b.parent);
  });

  it("a stream's messages are never unextracted memory work; the parent's are", async () => {
    const b = await box();
    const child = await createConversation(db, b.userId, 'Animal Riddles', { parentConversationId: b.parent, presetId: 'animal_riddles' });
    const inChild = await appendMessage(db, b.userId, child.id, { role: 'user', parts: [{ type: 'text', text: 'is it a cat' }], origin: 'device' });
    const inParent = await appendMessage(db, b.userId, b.parent, { role: 'user', parts: [{ type: 'text', text: 'hello' }], origin: 'device' });
    const queued = (await listUnextracted(db, b.userId, 50)).map((turn) => turn.messageId);
    expect(queued).toContain(inParent!.id);
    expect(queued).not.toContain(inChild!.id);
  });

  it("a stream turn's message is marked extracted when saved; the parent's stays memory work", async () => {
    const b = await box();
    await turn(b, [START, words('Here we go!')]);
    const child = b.session.activeConversationId!;
    await turn(b, [words('Is it a cat?')]);
    // The seeded start line (I-42.8-seed) and the guess: both marked, neither is memory work.
    expect(await extracted(b.userId, child)).toEqual([true, true]);
    expect(await extracted(b.userId, b.parent)).toEqual([false]);
  });

  it('a turn whose conversation row read failed gets no memory tools and feeds no memory, but keeps its memory work', async () => {
    const b = await box();
    state.memoryTools.length = 0;
    state.failStreamRow = true;
    try {
      await turn(b, [words('Hi Bob.')]);
    } finally {
      state.failStreamRow = false;
    }
    expect(state.memoryTools.at(-1)).toBe(false);
    expect(b.enqueue).not.toHaveBeenCalled();
    // Not a real stream: the message is not marked done, so a later pass can still extract it.
    expect(await extracted(b.userId, b.parent)).toEqual([false]);
  });

  it("moving into the stream tells only this box (device_id), so another device or the web app stays put", async () => {
    const { userId } = await addAccount(pg);
    const url = await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName);
    const newDevice = async (name: string): Promise<string> => (await withAdmin(url, async (s) => [...(await s.unsafe<Array<{ id: string }>>(
      `insert into bob.devices (user_id, name, model, fw_version) values ($1::uuid, $2, 'cardputer', '1.0.0') returning id`, [userId, name],
    ))]))[0]!.id;
    const deviceId = await newDevice('Portal');
    const otherId = await newDevice('Kitchen');
    const b = await box(deviceId, userId);
    // The account (the web app, and any device with no pointer of its own) is on the parent.
    await withUser(db, userId, (tx) => setActive(tx, userId, b.parent, 'web_text'));
    // A second connected device that follows the account.
    const registry = new DeviceSessions(getAccountEvents());
    registry.rememberDb(async () => db);
    const sendOther = vi.fn();
    registry.register({ readyState: 1, send: sendOther, close: vi.fn() } as unknown as WebSocket, { id: 'sess-other', stage: 'ready' }, userId, otherId);
    registry.register({ readyState: 1, send: vi.fn(), close: vi.fn() } as unknown as WebSocket, { id: b.session.id, stage: 'ready' }, userId, deviceId);
    const events: AccountEvent[] = [];
    const unsubscribe = getAccountEvents().subscribe(b.userId, (event) => events.push(event));
    try {
      await turn(b, [START, words('Here we go!')]);
      await registry.flushDeliveries();
    } finally {
      unsubscribe();
      registry.clear();
    }
    const child = b.session.activeConversationId!;
    expect(child).not.toBe(b.parent);
    const moved = events.filter((event) => event.type === 'active.changed' && event.conversation_id === child);
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ device_id: deviceId });
    expect((await getActive(db, userId))?.conversationId).toBe(b.parent);
    const pushedToOther = sendOther.mock.calls
      .map((call) => JSON.parse(String(call[0])) as { type: string; payload?: { id?: string | null } })
      .filter((dto) => dto.type === 'active_conversation' && dto.payload?.id === child);
    expect(pushedToOther).toEqual([]);
  });

  it('a quick next turn (cancel + turn_start right after playback_end) runs in the child with its game scope (I-42.8-race)', async () => {
    const { userId } = await addAccount(pg);
    const url = await adminDatabaseUrl((pg as unknown as { databaseName: string }).databaseName);
    const rows = await withAdmin(url, async (s) => [...(await s.unsafe<Array<{ id: string }>>(
      `insert into bob.devices (user_id, name, model, fw_version) values ($1::uuid, 'Portal', 'cardputer', '1.0.0') returning id`, [userId],
    ))]);
    const deviceId = rows[0]!.id;
    const b = await box(deviceId, userId);
    await withUser(db, userId, (tx) => setActive(tx, userId, b.parent, 'device', { deviceId, moveAccount: false }));
    const registry = new DeviceSessions(getAccountEvents());
    registry.rememberDb(async () => db);
    const sent: string[] = [];
    let chain: Promise<void> = Promise.resolve();
    let seenAtStart: { stage: string; conversation: string | undefined } | undefined;
    let ctx: Parameters<typeof handleCancel>[0];
    // The box's follow-up: the moment playback_end lands it sends cancel then turn_start, handled in arrival order
    // on one chain, as device-socket.ts does.
    const socket = {
      readyState: 1,
      send: vi.fn((data: unknown) => {
        if (typeof data !== 'string') return;
        sent.push(data);
        if ((JSON.parse(data) as { type: string }).type !== 'playback_end') return;
        chain = chain
          .then(() => handleCancel(ctx))
          .then(() => handleTurnStart(ctx, { v: 2, type: 'turn_start', id: 'msg_quick', turn_ref: 'turn_quick', payload: {} } as unknown as Parameters<typeof handleTurnStart>[1]))
          .then(() => { seenAtStart = { stage: b.session.stage, conversation: b.session.activeConversationId }; });
      }),
    } as unknown as WebSocket;
    ctx = { deps: { getDb: async () => db, deviceSessions: registry }, socket, session: b.session, onTurnEnd: vi.fn() };
    state.steps = [START, words('Here we go!')];
    Object.assign(b.session, { stage: 'responding', turnRef: 'turn_dev', formatId: MP3_16K_MONO_FORMAT, audioChunks: [Buffer.alloc(320)] });
    // Armed as handleTurnEnd arms it: cancel aborts this handle and waits for the pipeline to unwind.
    b.session.turnAbort = new AbortController();
    const done = runTurn(appDeps.turn, socket, b.session, 'turn_dev', { enqueue: b.enqueue, scanUnprocessed: vi.fn(async () => 0), idle: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) });
    b.session.turnDone = done.catch(() => undefined);
    await done;
    await chain;
    registry.clear();
    expect(sent.map((d) => JSON.parse(d) as { type: string }).filter((d) => d.type === 'error')).toEqual([]);
    const child = (await getActive(db, userId, { deviceId }))?.conversationId;
    expect(child).not.toBe(b.parent);
    // The quick turn was accepted (capturing) and pinned to the child, never the parent.
    expect(seenAtStart).toEqual({ stage: 'capturing', conversation: child });
    expect(await getConversationStream(db, userId, child!)).toEqual({ parentConversationId: b.parent, presetId: 'animal_riddles' });
  });

  it('a turn with no game stays in its conversation', async () => {
    const b = await box();
    await turn(b, [words('Hi Bob.')]);
    expect(b.session.activeConversationId).toBe(b.parent);
  });
});

/** The `v2.game_judge` lines a turn journaled: outcome and, on a skip, a closed reason only. */
function judgeLines(lines: string[]): Array<{ outcome: unknown; reason?: unknown }> {
  return lines.map((line) => JSON.parse(line) as { event?: string; outcome?: unknown; reason?: unknown })
    .filter((line) => line.event === 'v2.game_judge')
    .map((line) => ({ outcome: line.outcome, ...(line.reason === undefined ? {} : { reason: line.reason }) }));
}

describe('the Pictionary server judge on the real store (42.2)', () => {
  it('counts a miss, a near right guess and an exact right guess, clears the word and journals each outcome', async () => {
    const b = await box();
    state.heard = 'hello';
    await turn(b, [...START_PICTIONARY, words('Game on!')]);
    const child = b.session.activeConversationId!;
    expect(child).not.toBe(b.parent);
    expect(await currentGame(db, b.userId, child)).toMatchObject({ state: { word: 'otter', guesses: 0, round: 1 } });

    const lines: string[] = [];
    setJournalSink((line) => lines.push(line));
    try {
      // A miss: the judge counts it and the turn's context carries the miss line.
      state.contexts.length = 0;
      await earlyTurn(b, [words('Not quite!')], 'Bob is it a banana');
      expect(await currentGame(db, b.userId, child)).toMatchObject({ state: { word: 'otter', guesses: 1 } });
      expect(state.contexts.at(-1)).toContain('Not a match');
      expect(judgeLines(lines)).toEqual([{ outcome: 'wrong' }]);

      // A near right guess ("an otter"): the round closes, the word clears and the context cheers with it.
      lines.length = 0;
      state.contexts.length = 0;
      await earlyTurn(b, [words('You got it!')], 'Bob is it an otter');
      expect(await currentGame(db, b.userId, child)).toMatchObject({ state: { word: null, guesses: 2, recent_words: ['otter'] } });
      expect(state.contexts.at(-1)).toContain('cheer and say the word otter');
      expect(judgeLines(lines)).toEqual([{ outcome: 'correct' }]);

      // A second round with a new word, guessed exactly: the same judge path, no fixed deck.
      state.contexts.length = 0;
      await earlyTurn(b, [[{ type: 'tool', name: 'game_state', input: { action: 'set_word', word: 'kite' } }], words('New word!')], 'hello');
      expect(await currentGame(db, b.userId, child)).toMatchObject({ state: { word: 'kite', round: 2 } });
      lines.length = 0;
      state.contexts.length = 0;
      await earlyTurn(b, [words('Yes!')], 'Bob is it a kite');
      expect(await currentGame(db, b.userId, child)).toMatchObject({ state: { word: null, guesses: 1, recent_words: ['otter', 'kite'] } });
      expect(state.contexts.at(-1)).toContain('cheer and say the word kite');
      expect(judgeLines(lines)).toEqual([{ outcome: 'correct' }]);
    } finally {
      setJournalSink(null);
    }
  });
});
