// core/game-tools.ts engine controls over the real G2 store (epic #460, unit G3):
// a per-file test database from this checkout's migrations, a toy game
// registered for the file, and the bound tools driven directly with a fake clock.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tool, type Tool } from 'ai';
import { z } from 'zod';
import { type GameDefinition, gameErr, gameErrOf, registerGame, registerPreset, unregisterGame, unregisterPreset, mulberry32 } from '@bob/ai/testing';
import { guardOffScript, offScriptGameReply } from '@bob/ai';
import { withUser, type Db } from '../../src/platform/db/db.ts';
import { createConversation } from '../../src/conversations/store.ts';
import { createSpace } from '../../src/spaces/store.ts';
import { commitGame, currentGame, DEFAULT_GAME_SETTINGS, gameUsageToday, getGameSession, getGameSettings, upsertGameSettings } from '../../src/voice/games-store.ts';
import {
  ACTIVE_GAME_KEEP, CLOSED_IN_GAME, closedOnceGameOpens, guardGameReply, JUDGE_FAILED_LINE, keepForActiveGame, namesWord, newGameTurnState,
  NO_GAME_RUNNING, PLAY_AGAIN_WINDOW_MS, rememberEnded, rememberedEndedCount, resolveGameScope, takeEnded, type GameScope,
} from '../../src/voice/game-tools.ts';
import { prepareToolPolicyFilter } from '../../src/tools/policy.ts';
import type { CreateBobAgentOptions } from '@bob/ai';
import { buildDeviceAgent, type DeviceAgentInput } from '../../src/turn/device-agent.ts';
import { createSession } from '../../src/voice/session-handlers.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

type Toy = { n: number };
const toy: GameDefinition<Toy> = {
  id: 'animal_riddles', bands: ['little', 'kid', 'grown'], minPlayers: 1, maxPlayers: 6, ask: 'Which one?',
  init: (_opts, rng) => ({ n: rng.int(1, 1000) }),
  view: (s, players) => ({ game: 'animal_riddles', title: 'Toy', status: 'prompt', line1: `Pick ${s.n}`,
    scores: players.map((p) => ({ name: p.name, points: 0 })) }),
  tools: (cb) => ({
    toy_score: tool({
      description: 'Score a point.', inputSchema: z.object({ stale: z.boolean().optional(), end: z.boolean().optional() }).strict(),
      execute: async (input) => {
        try {
          const s = await cb.current();
          if (s === null) return gameErr('no_game');
          const next = await cb.commit({ version: input.stale === true ? s.version - 1 : s.version,
            state: { n: s.state.n + 1 }, turnIndex: 0, scores: s.scores.map((x) => x + 1), ...(input.end === true ? { ended: true } : {}) });
          return { ok: true, say: `Score ${next.scores[0]}`, speak_verbatim: false, expect_reply: true, view: toy.view(next.state, next.players) };
        } catch (error) { return gameErrOf(error); }
      },
    }),
  }),
};

/** The toy game under another id, its view naming that id. */
function toyAs(id: GameDefinition<Toy>['id']): GameDefinition<Toy> {
  return { ...toy, id, view: (s, players) => ({ ...toy.view(s, players), game: id }) };
}

const T0 = Date.parse('2030-01-01T12:00:00Z');
let pg: TestDb;
let db: Db;
let clock = T0;
let seeds: number[] = [];

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
  registerGame(toy, { title: 'Toy', pitch: 'A toy game for tests.' });
});

afterAll(async () => {
  unregisterGame('animal_riddles');
  await closeTestDb(pg).catch(() => undefined);
});

type Out = Record<string, unknown> & { ok: boolean; say: string; reason?: string; view?: Record<string, unknown> };
async function call(tools: Record<string, Tool>, name: string, input: unknown = {}): Promise<Out> {
  const run = tools[name]?.execute as ((i: unknown, o: unknown) => Promise<Out>) | undefined;
  if (run === undefined) throw new Error(`tool ${name} not in scope`);
  return run(input, { toolCallId: 't1', messages: [] });
}

async function fresh(): Promise<{ userId: string; conversationId: string; scope: () => Promise<GameScope> }> {
  const { userId } = await addAccount(pg);
  const { id: conversationId } = await createConversation(db, userId, 'Game night');
  clock = T0;
  seeds = [7, 8, 9];
  const scope = (): Promise<GameScope> => resolveGameScope(db, userId,
    { conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => seeds.shift() ?? 1 });
  return { userId, conversationId, scope };
}

describe('game engine tools', () => {
  it('starts a game, and a second start is refused while one is open', async () => {
    const f = await fresh();
    const started = await call((await f.scope()).tools, 'start_game', { game: 'animal_riddles', players: [{ name: 'Maya', band: 'little' }] });
    expect(started).toMatchObject({ ok: true, expect_reply: true, view: { game: 'animal_riddles' } });
    // The opening prompt from view() is spoken and closed by the game's ask, like every later turn.
    expect(started.say).toBe(`Let's play Toy! Pick ${toy.init({} as never, mulberry32(7)).n} Which one?`);
    const row = await currentGame(db, f.userId, f.conversationId, clock);
    expect(row).toMatchObject({ seed: 7, status: 'active', players: [{ name: 'Maya', band: 'little' }], state: toy.init({} as never, mulberry32(7)) });
    const again = await call((await f.scope()).tools, 'start_game', { game: 'animal_riddles' });
    expect(again).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(again.say).toMatch(/stop it first/);
  });

  it('a said age picks the band on the server, wins over the model band, and is never stored', async () => {
    const f = await fresh();
    const started = await call((await f.scope()).tools, 'start_game', {
      game: 'animal_riddles', band: 'kid',
      players: [{ name: 'Maya', age: 6, band: 'kid' }, { name: 'Tom', age: 3 }, { name: 'Leo', age: 10 }, { name: 'Dad', age: 40 }, { name: 'Kit' }],
    });
    expect(started).toMatchObject({ ok: true });
    const row = await currentGame(db, f.userId, f.conversationId, clock);
    // 6 and 3 are little, 10 is kid, 40 is grown clamped to the default max band (kid); no age means the start's band.
    expect(row!.players).toEqual([
      { name: 'Maya', band: 'little' }, { name: 'Tom', band: 'little' }, { name: 'Leo', band: 'kid' },
      { name: 'Dad', band: 'kid' }, { name: 'Kit', band: 'kid' },
    ]);
    const tools = (await f.scope()).tools;
    await call(tools, 'stop_game');
    for (const age of [2, 100, 6.5]) {
      const bad = tools.start_game!.inputSchema as unknown as { safeParse(v: unknown): { success: boolean } };
      expect(bad.safeParse({ game: 'animal_riddles', players: [{ name: 'Maya', age }] }).success, `age ${age}`).toBe(false);
    }
  });

  it('pauses, resumes with the prompt replayed, and stops with the scores; players are emptied', async () => {
    const f = await fresh();
    await call((await f.scope()).tools, 'start_game', { game: 'animal_riddles' });
    const id = (await currentGame(db, f.userId, f.conversationId, clock))!.id;
    expect(await call((await f.scope()).tools, 'pause_game')).toMatchObject({ ok: true, view: { status: 'paused' } });
    const paused = await f.scope();
    expect(paused.mode).toBe('paused');
    const resumed = await call(paused.tools, 'resume_game');
    expect(resumed).toMatchObject({ ok: true, expect_reply: true });
    expect(resumed.say).toMatch(/^We're back! Pick \d+ Which one\?$/);
    const stopped = await call((await f.scope()).tools, 'stop_game');
    expect(stopped).toMatchObject({ ok: true, view: { status: 'ended' } });
    expect(stopped.say).toMatch(/Game over! You got 0 points/);
    expect(await getGameSession(db, f.userId, id, clock)).toMatchObject({ status: 'ended', players: [], endReason: 'stopped' });
    expect((await f.scope()).mode).toBe('none');
  });

  it('play_again starts the ended game again with a new seed and the same players', async () => {
    const f = await fresh();
    await call((await f.scope()).tools, 'start_game', { game: 'animal_riddles', players: [{ name: 'Maya' }, { name: 'Leo', band: 'little' }] });
    await call((await f.scope()).tools, 'stop_game');
    const again = await call((await f.scope()).tools, 'play_again', { same_players: true });
    expect(again).toMatchObject({ ok: true });
    const row = await currentGame(db, f.userId, f.conversationId, clock);
    expect(row).toMatchObject({ seed: 8, players: [{ name: 'Maya', band: 'kid' }, { name: 'Leo', band: 'little' }] });
    // Replay is the seed: the stored state is exactly init() under that seed.
    expect(row!.state).toEqual(toy.init({} as never, mulberry32(8)));
    await call((await f.scope()).tools, 'stop_game');
    await call((await f.scope()).tools, 'play_again', { same_players: false });
    expect(await call((await f.scope()).tools, 'play_again', { same_players: true })).toMatchObject({ ok: false, reason: 'not_allowed' });
  });

  it('records usage per game turn, skipping gaps over 2 minutes, and reports a lost race as stale', async () => {
    const f = await fresh();
    await call((await f.scope()).tools, 'start_game', { game: 'animal_riddles' });
    clock = T0 + 60_000;
    expect(await call((await f.scope()).tools, 'toy_score')).toMatchObject({ ok: true, say: 'Score 1' });
    clock = T0 + 6 * 60_000;
    expect(await call((await f.scope()).tools, 'toy_score')).toMatchObject({ ok: true, say: 'Score 2' });
    expect(await gameUsageToday(db, f.userId, { now: clock, timeZone: 'UTC' })).toBe(60);
    expect(await call((await f.scope()).tools, 'toy_score', { stale: true })).toMatchObject({ ok: false, reason: 'stale' });
  });
});

describe('game streams (plan 42.8)', () => {
  const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });

  it('start_game opens a child of the conversation; stop_game hands back the parent', async () => {
    const f = await fresh();
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(start.tools, 'start_game', { game: 'animal_riddles' })).toMatchObject({ ok: true });
    const child = start.turn.switchTo!;
    expect(child).not.toBe(f.conversationId);
    expect(await currentGame(db, f.userId, f.conversationId, clock)).toBeNull();
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ presetId: 'animal_riddles', status: 'active' });
    const play = await resolveGameScope(db, f.userId, opts(child));
    expect(play.turn.switchTo).toBeNull();
    await call(play.tools, 'stop_game');
    expect(play.turn.switchTo).toBe(f.conversationId);
  });

  it('the timeout hands back the parent on the next turn in the child', async () => {
    const f = await fresh();
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'animal_riddles' });
    clock = T0 + 24 * 60 * 60 * 1000;
    const late = await resolveGameScope(db, f.userId, opts(start.turn.switchTo!));
    expect(late.mode).toBe('none');
    expect(late.turn.switchTo).toBe(f.conversationId);
  });

  it('a preset game that ends itself hands back the parent, where play_again is offered', async () => {
    const f = await fresh();
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'animal_riddles' });
    const child = start.turn.switchTo!;
    // The game's own last move ends it (bindGame.commit with ended), no stop_game.
    const play = await resolveGameScope(db, f.userId, opts(child));
    expect(await call(play.tools, 'toy_score', { end: true })).toMatchObject({ ok: true });
    expect(play.turn.switchTo).toBe(f.conversationId);
    expect(await currentGame(db, f.userId, child, clock)).toBeNull();
    const parent = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(Object.keys(parent.tools)).toContain('play_again');
  });

  it("a shared space's conversation plays a preset in place, never a store error", async () => {
    const f = await fresh();
    const space = await createSpace(db, f.userId, { name: 'Family' });
    await withUser(db, f.userId, (tx) => tx.query('UPDATE bob.conversations SET space_id = $1 WHERE id = $2', [space.id, f.conversationId]));
    const scope = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(scope.tools, 'start_game', { game: 'animal_riddles' })).toMatchObject({ ok: true });
    expect(scope.turn.switchTo).toBeNull();
    expect(await currentGame(db, f.userId, f.conversationId, clock)).toMatchObject({ presetId: null });
  });

  it('without streams a game plays in the conversation as before', async () => {
    const f = await fresh();
    const scope = await f.scope();
    await call(scope.tools, 'start_game', { game: 'animal_riddles' });
    expect(scope.turn.switchTo).toBeNull();
    expect(await currentGame(db, f.userId, f.conversationId, clock)).toMatchObject({ presetId: null });
    const stop = await f.scope();
    await call(stop.tools, 'stop_game');
    expect(stop.turn.switchTo).toBeNull();
  });
});

// S1 output guard, generic over any game's prompt cue (a toy cue here, not Simon's).
describe('off-script game reply guard', () => {
  const cues = ['Captain orders'];
  it('keeps a reply that only repeats the cues the tools gave this turn', () => {
    const says = ['Captain orders: wave!'];
    expect(offScriptGameReply('Ready? Captain orders: wave!', says, cues)).toBe(false);
    expect(guardOffScript('Great job! Captain  ORDERS: wave!', says, cues, 'Fallback')).toBe('Great job! Captain  ORDERS: wave!');
    expect(offScriptGameReply('Nice listening, everyone!', [], cues)).toBe(false);
  });

  it('replaces a reply with a cue no tool gave: the last say, else the fallback', () => {
    expect(offScriptGameReply('Captain orders: hop!', [], cues)).toBe(true);
    expect(guardOffScript('Captain orders: hop!', [], cues, 'Fallback')).toBe('Fallback');
    const says = ['Gotcha!', 'Captain orders: wave!'];
    expect(guardOffScript('Captain orders: wave! And captain orders: spin!', says, cues, 'Fallback')).toBe('Captain orders: wave!');
  });

  it('matches whole words only and ignores empty cues', () => {
    expect(offScriptGameReply("The captain's orders were fun", [], cues)).toBe(false);
    expect(offScriptGameReply('Anything at all', [], ['', '  '])).toBe(false);
  });
});

// GAMES-GUARD finding 5: play_again's memory never outlives its window, so player names do not pile up.
describe('recently ended games', () => {
  it('a write sweeps every entry older than the play_again window', () => {
    const t = Date.parse('2030-01-01T10:00:00Z');
    const players = [{ name: 'Maya', band: 'kid' as const }];
    const before = rememberedEndedCount();
    for (let i = 0; i < 50; i++) rememberEnded('sweep-user', `c${i}`, 'animal_riddles', players, t);
    expect(rememberedEndedCount()).toBe(before + 50);
    rememberEnded('sweep-user', 'fresh', 'animal_riddles', players, t + PLAY_AGAIN_WINDOW_MS + 1);
    expect(rememberedEndedCount()).toBeLessThanOrEqual(before + 1);
    expect(takeEnded('sweep-user', 'c0', t + PLAY_AGAIN_WINDOW_MS + 1)).toBeNull();
    expect(takeEnded('sweep-user', 'fresh', t + PLAY_AGAIN_WINDOW_MS + 2)).toMatchObject({ game: 'animal_riddles', players });
  });
});

describe('tools closed once a game opens mid-turn (defect 8)', () => {
  const calls: string[] = [];
  const make = (name: string): Tool => tool({
    description: name, inputSchema: z.object({}).strict(),
    execute: async () => { calls.push(name); return { ok: true }; },
  });
  const run = (tools: Record<string, Tool>, name: string): Promise<unknown> =>
    (tools[name]!.execute as (i: unknown, o: unknown) => Promise<unknown>)({}, { toolCallId: 't', messages: [] });
  const open = new Set(['resume_game', ...ACTIVE_GAME_KEEP]);

  it('runs a closed tool until the game opens, then refuses it without running it', async () => {
    calls.length = 0;
    const turn = newGameTurnState();
    const tools = closedOnceGameOpens({ remember: make('remember') }, turn, open);
    expect(await run(tools, 'remember')).toEqual({ ok: true });
    turn.gameTurn = true;
    expect(await run(tools, 'remember')).toEqual(CLOSED_IN_GAME);
    expect(calls).toEqual(['remember']);
  });

  it('leaves the tools an active game keeps untouched', async () => {
    calls.length = 0;
    const kept = { resume_game: make('resume_game'), set_volume: make('set_volume') };
    const tools = closedOnceGameOpens({ ...kept, remember: make('remember') }, { ...newGameTurnState(), gameTurn: true }, open);
    expect(tools.resume_game).toBe(kept.resume_game);
    expect(tools.set_volume).toBe(kept.set_volume);
    expect(await run(tools, 'set_volume')).toEqual({ ok: true });
    expect(calls).toEqual(['set_volume']);
  });

  it('returns the same object the caller passed when nothing is gated', () => {
    const kept = { set_volume: make('set_volume'), plain: { description: 'no execute', inputSchema: z.object({}) } as Tool };
    expect(closedOnceGameOpens(kept, newGameTurnState(), open)).toBe(kept);
    const any = { remember: make('remember') };
    expect(closedOnceGameOpens(any, null, open)).toBe(any);
  });
});

describe('a preset registered at runtime layers its instructions on a registered game (item-9 step)', () => {
  // Defined here and registered through the public registry API: no app file names it. It reuses the toy reducer.
  const quiz = { id: 'family_quiz', title: 'Family Quiz', instructions: 'Play Family Quiz: every point comes from toy_score.',
    tools: ['toy_score', 'stop_game'], state: z.object({ n: z.number() }).strict(), reducer: 'family_quiz', layout: 'bob', bands: ['kid'] } as const;

  beforeAll(() => {
    registerGame(toyAs('family_quiz'), { title: quiz.title, pitch: 'A quiz for tests.' });
    registerPreset(quiz);
  });

  afterAll(() => {
    unregisterPreset(quiz.id);
    unregisterGame('family_quiz');
  });

  it('plays start, one turn and stop through the real game tools, in its own stream', async () => {
    const f = await fresh();
    const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(start.tools, 'start_game', { game: 'family_quiz' })).toMatchObject({ ok: true });
    const child = start.turn.switchTo!;
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ game: 'family_quiz', presetId: 'family_quiz', status: 'active' });
    const play = await resolveGameScope(db, f.userId, opts(child));
    expect(play.presetInstructions).toBe(quiz.instructions);
    expect(await call(play.tools, 'toy_score')).toMatchObject({ ok: true, say: 'Score 1' });
    const stop = await resolveGameScope(db, f.userId, opts(child));
    expect(await call(stop.tools, 'stop_game')).toMatchObject({ ok: true });
    expect(stop.turn.switchTo).toBe(f.conversationId);
    expect(await currentGame(db, f.userId, child, clock)).toBeNull();
  });
});

describe('pictionary (plan 42.2): game_state persists through the preset session, the word stays off the box', () => {
  const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });

  it('offers game_state, commits set_word, guess and won to game_sessions.state, and shows no word', async () => {
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary'] });
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    const started = await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    expect(started).toMatchObject({ ok: true });
    const child = start.turn.switchTo!;
    const play = await resolveGameScope(db, f.userId, opts(child));
    expect(play).toMatchObject({ mode: 'active', presetTools: ['show_picture', 'game_state', 'stop_game'] });
    expect(Object.keys(play.tools).sort()).toEqual(['game_state', 'game_status', 'pause_game', 'stop_game']);
    expect(await call(play.tools, 'game_state', { action: 'set_word', word: 'damn' })).toMatchObject({ ok: false, reason: 'bad_word' });
    expect(await call(play.tools, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: true });
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ state: { word: 'kite', clues_shown: 0, round: 1 } });
    const next = await resolveGameScope(db, f.userId, opts(child));
    expect(await call(next.tools, 'game_state', { action: 'guess' })).toMatchObject({ ok: true, state: { guesses: 1 } });
    expect(await call(next.tools, 'game_state', { action: 'won' })).toMatchObject({ ok: true, state: { word: 'kite' } });
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ state: { word: null, recent_words: ['kite'] } });
    // A clue that names the word in play is refused before any picture is fetched.
    const show = vi.fn(async () => ({ ok: true }));
    await call(next.tools, 'game_state', { action: 'set_word', word: 'boat' });
    const guarded = keepForActiveGame({ show_picture: { execute: show } as unknown as Tool }, next);
    expect(await call(guarded, 'show_picture', { query: 'a red Boat', purpose: 'clue' })).toMatchObject({ ok: false });
    expect(await call(guarded, 'show_picture', { query: 'something that floats', purpose: 'clue' })).toMatchObject({ ok: true });
    expect(show).toHaveBeenCalledTimes(1);
    const status = await call(next.tools, 'game_status');
    const stop = await call(next.tools, 'stop_game');
    // I-42.2-fix7: a reducer-less preset keeps no score, so the stop thanks and never says "0 points" after a win.
    // I-42.2-fix11: the say Bob speaks is itself warm and fun, and it replaces the model's own "stopping now" line.
    expect(stop.say).toBe('That was fun! Thanks for playing Pictionary, you were great!');
    expect(await guardGameReply('Okay! Stopping the game now.', next.turn, () => undefined)).toBe(stop.say);
    // I-42.2-fix8: the stop reply is a warm goodbye.
    expect(stop.host_notes).toContain('Say a warm goodbye and that it was fun');
    expect(status.say).not.toMatch(/point|score/i);
    // Box-bound: every say and view, and the turn's spoken lines.
    expect(JSON.stringify([started, status, stop, play.turn.says, next.turn.says]).toLowerCase()).not.toContain('kite');
  });

  // Escaped defect I-42.2-fix: on the mock, a device turn offered pause_game, stop_game, game_status and show_picture,
  // never game_state, so set_word could not run. The tool policy filter (device-agent.ts / chat-agent.ts) keeps only
  // catalog tools, and game_state was missing from the catalog. Assemble the turn's tools the production way.
  it('offers game_state and show_picture through the real tool policy filter of a device or chat turn', async () => {
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary'] });
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    const child = start.turn.switchTo!;
    const play = await resolveGameScope(db, f.userId, opts(child));
    const normal = { show_picture: { execute: vi.fn(async () => ({ ok: true })) } as unknown as Tool, set_volume: {} as Tool, remember: {} as Tool };
    const filter = await prepareToolPolicyFilter(db, f.userId, { conversationId: child });
    const offered = Object.keys(filter({ ...play.tools, ...keepForActiveGame(normal, play) })).sort();
    expect(offered).toEqual(['game_state', 'game_status', 'pause_game', 'set_volume', 'show_picture', 'stop_game']);
  });
});

// Escaped defect I-42.2-fix3: "let's play Pictionary" ran start_game, but game_state was offered only when a session was
// already active at prep, so the start turn ended with no word and no first clue. The no-game scope now registers a
// lazy game_state, hidden from the model (hiddenTools) until start_game opens the game in this turn.
describe('pictionary (I-42.2-fix3): the start turn sets the word and shows the first clue', () => {
  const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });
  const allow = (userId: string, games: string[]) => upsertGameSettings(db, userId, { allowedGames: games });

  it('offers game_state through the real policy filter in step 2 after start_game, and set_word commits to the new session', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    const filter = await prepareToolPolicyFilter(db, f.userId, { conversationId: f.conversationId });
    const offered = filter({ ...start.tools });
    expect(Object.keys(offered)).toContain('game_state');
    // Step 1: game_state is registered but not active.
    expect(start.hiddenTools?.()).toEqual(['game_state']);
    expect(await call(offered, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] })).toMatchObject({ ok: true });
    // Step 2: active, and set_word lands on the session start_game just opened (the stream's child).
    expect(start.hiddenTools?.()).toEqual([]);
    expect(await call(offered, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: true });
    expect(await currentGame(db, f.userId, start.turn.switchTo!, clock)).toMatchObject({ state: { word: 'kite', round: 1 } });
  });

  it('keeps show_picture open after start_game and refuses a clue that names the word', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    const show = vi.fn(async () => ({ ok: true }));
    const open = new Set([...Object.keys(start.tools), ...ACTIVE_GAME_KEEP]);
    const normal = closedOnceGameOpens({ show_picture: { execute: show } as unknown as Tool, remember: { execute: vi.fn() } as unknown as Tool }, start.turn, open);
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    await call(start.tools, 'game_state', { action: 'set_word', word: 'kite' });
    expect(await call(normal, 'remember')).toEqual(CLOSED_IN_GAME);
    expect(await call(normal, 'show_picture', { query: 'a kite', purpose: 'clue' })).toMatchObject({ ok: false });
    expect(await call(normal, 'show_picture', { query: 'a windy day', purpose: 'clue' })).toMatchObject({ ok: true });
    expect(await currentGame(db, f.userId, start.turn.switchTo!, clock)).toMatchObject({ state: { clues_shown: 1 } });
  });

  // I-42.2-fix8: c7's start turn ran set_word beside start_game in one step; set_word ran first and was refused.
  it('a set_word in the same step as start_game waits for the start and lands', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    const [set, started] = await Promise.all([
      call(start.tools, 'game_state', { action: 'set_word', word: 'kite' }),
      call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] }),
    ]);
    expect(started).toMatchObject({ ok: true });
    expect(set).toMatchObject({ ok: true });
    expect(await currentGame(db, f.userId, start.turn.switchTo!, clock)).toMatchObject({ state: { word: 'kite', round: 1 } });
  });

  it('game_state is not active before start_game, refuses with no game, and is absent when pictionary is not allowed', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const before = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(before.hiddenTools?.()).toEqual(['game_state']);
    expect(await call(before.tools, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: false });
    const g = await fresh();
    await allow(g.userId, DEFAULT_GAME_SETTINGS.allowedGames.filter((game) => game !== 'pictionary'));
    const off = await resolveGameScope(db, g.userId, opts(g.conversationId));
    expect(off.tools.game_state).toBeUndefined();
    expect(off.hiddenTools?.() ?? []).toEqual([]);
  });

  // I-42.2-fix4: a stale write re-reads the bound session's own conversation (the stream's child), not the parent.
  it('a stale set_word re-reads the child session, so the retry in the same turn lands', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    const child = start.turn.switchTo!;
    const open = (await currentGame(db, f.userId, child, clock))!;
    // Another writer moves the row on.
    await commitGame(db, f.userId, open.id, { version: open.version, state: open.state, turnIndex: open.turnIndex, scores: open.scores }, clock);
    expect(await call(start.tools, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: false, reason: 'stale' });
    expect(await call(start.tools, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: true });
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ state: { word: 'kite' } });
  });

  it('rebinds game_state to the latest session when start_game succeeds twice in one turn', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] })).toMatchObject({ ok: true });
    const first = start.turn.started!;
    await call(start.tools, 'game_state', { action: 'set_word', word: 'kite' });
    expect(await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] })).toMatchObject({ ok: true });
    const second = start.turn.started!;
    expect(second.id).not.toBe(first.id);
    expect(await call(start.tools, 'game_state', { action: 'set_word', word: 'boat' })).toMatchObject({ ok: true });
    expect(await getGameSession(db, f.userId, second.id)).toMatchObject({ state: { word: 'boat' } });
  });

  it('a Pictionary tile start runs one more step after start_game; a reducer tile still ends there', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const tile = await resolveGameScope(db, f.userId, { ...opts(f.conversationId), start: 'pictionary' });
    const stop = tile.oneStep!.stopWhen as (o: { steps: unknown[] }) => boolean | PromiseLike<boolean>;
    expect(await stop({ steps: [] })).toBe(false);
    await call(tile.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    expect(tile.hiddenTools?.()).toEqual([]);
    // fix5: start_game, then the word step with its clue, and it ends.
    expect(await stop({ steps: [{ toolCalls: [{ toolName: 'start_game' }] }] })).toBe(false);
    expect(await stop({ steps: [{ toolCalls: [{ toolName: 'start_game' }] }, { toolCalls: [{ toolName: 'game_state' }, { toolName: 'show_picture' }], toolResults: [{ toolName: 'show_picture', output: { ok: true } }] }] })).toBe(true);
    const g = await fresh();
    await allow(g.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const riddles = await resolveGameScope(db, g.userId, { ...opts(g.conversationId), start: 'animal_riddles' });
    await call(riddles.tools, 'start_game', { game: 'animal_riddles', players: [{ name: 'Maya', age: 7 }] });
    expect(await (riddles.oneStep!.stopWhen as (o: { steps: unknown[] }) => boolean | PromiseLike<boolean>)({ steps: [{}] })).toBe(true);
  });

  // Escaped defect I-42.2-fix6 (mock c4, prod haiku): after a spoken start (stream switch, word set, the clue picture
  // failed: clues_shown 0), the wrong guess turn in the child got neither the verdict line nor the round note.
  it('the wrong guess turn after a spoken start with no clue shown gets the round note and a not-a-match line', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    expect(await call(start.tools, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: true });
    const child = start.turn.switchTo!;
    const guess = await resolveGameScope(db, f.userId, opts(child));
    expect(guess.mode).toBe('active');
    // Through device-agent's turnContext composition: the round note (with the model-only secret line) and the judge's line.
    const create = vi.fn((_options: CreateBobAgentOptions) => ({}) as AgentImpl);
    const agent = { kind: 'real', base: () => ({}) as AgentImpl, create, createInvocation: () => ({}) as never, withOfferedTools: (given: unknown) => given } as unknown as AgentPort;
    const capabilities = { capabilityTools: guess.tools, lateTools: {}, spaceContext: null, scope: 'private', spaceMs: 0, gameMs: 0, game: guess };
    await buildDeviceAgent({
      deps: { agent }, session: createSession(), turnRef: 'turn_guess', transcript: 'is it a dog?',
      memory: { db, userId: f.userId, memoryOn: false, timeZone: 'UTC', conversation: null },
      prep: { capabilities: Promise.resolve(capabilities), policy: Promise.resolve((tools: Record<string, Tool>) => tools), google: Promise.resolve({}), appTools: Promise.resolve({}) },
      block: null, toolGate: undefined, signal: undefined, waits: {}, speculative: {}, journal: vi.fn(),
    } as unknown as DeviceAgentInput);
    const context = create.mock.calls[0]![0].memoryContext ?? '';
    expect(context).toContain('[Pictionary] A word is in play');
    expect(context).toContain('Not a match. If they want to stop');
    expect(context).toContain('show_picture purpose clue');
    // I-42.2-fix8: the word rides the model-only round note once, on its secret line, and nowhere else.
    const secret = 'Secret word (never say it or put it in a picture query until they guess it): kite.';
    expect(context).toContain(secret);
    expect(context.replace(secret, '').toLowerCase()).not.toContain('kite');
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ state: { word: 'kite', clues_shown: 0, guesses: 1 } });
  });

  // I-42.2-fix5 (prod haiku): start_game ran and the model stopped, promising a word it never set.
  type Prep = (o: { stepNumber: number; steps: Array<{ toolCalls: Array<{ toolName: string }>; toolResults?: Array<{ toolName: string; output: unknown }> }> }) => unknown;
  const afterStart = { stepNumber: 1, steps: [{ toolCalls: [{ toolName: 'start_game' }] }] };

  it('forces the step after start_game opens Pictionary: a required call, only game_state and show_picture', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(start.oneStep?.context).toBeNull();
    const prep = start.oneStep!.prepareStep as unknown as Prep;
    expect(await prep({ stepNumber: 0, steps: [] })).toEqual({});
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    expect(await prep(afterStart)).toEqual({ toolChoice: 'required', activeTools: ['show_picture', 'game_state'] });
    // set_word alone: the next step is the first clue, forced; the one after that lets Bob speak.
    const worded = [...afterStart.steps, { toolCalls: [{ toolName: 'game_state' }] }];
    expect(await prep({ stepNumber: 2, steps: worded })).toEqual({ toolChoice: 'required', activeTools: ['show_picture'] });
    expect(await prep({ stepNumber: 3, steps: [...worded, { toolCalls: [{ toolName: 'show_picture' }] }] })).toEqual({});
    expect(await (start.oneStep!.stopWhen as (o: { steps: unknown[] }) => boolean | PromiseLike<boolean>)({ steps: [{}, {}] })).toBe(false);
  });

  it('skips the forced clue step when the word step already showed a clue', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    const prep = start.oneStep!.prepareStep as unknown as Prep;
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    const shown = { toolCalls: [{ toolName: 'game_state' }, { toolName: 'show_picture' }], toolResults: [{ toolName: 'show_picture', output: { ok: true } }] };
    expect(await prep({ stepNumber: 2, steps: [...afterStart.steps, shown] })).toEqual({});
    // A clue refused for naming the word was not shown: the clue step is still forced.
    const refused = { ...shown, toolResults: [{ toolName: 'show_picture', output: { ok: false } }] };
    expect(await prep({ stepNumber: 2, steps: [...afterStart.steps, refused] })).toEqual({ toolChoice: 'required', activeTools: ['show_picture'] });
  });

  it('a Pictionary tile forces start_game, then the word step; a reducer tile and a reducer start are unchanged', async () => {
    const f = await fresh();
    await allow(f.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const tile = await resolveGameScope(db, f.userId, { ...opts(f.conversationId), start: 'pictionary' });
    const prep = tile.oneStep!.prepareStep as unknown as Prep;
    expect(await prep({ stepNumber: 0, steps: [] })).toEqual({ toolChoice: { type: 'tool', toolName: 'start_game' }, activeTools: ['start_game'] });
    await call(tile.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    expect(await prep(afterStart)).toEqual({ toolChoice: 'required', activeTools: ['show_picture', 'game_state'] });
    const worded = [...afterStart.steps, { toolCalls: [{ toolName: 'game_state' }] }];
    expect(await prep({ stepNumber: 2, steps: worded })).toEqual({ toolChoice: 'required', activeTools: ['show_picture'] });
    const stop = tile.oneStep!.stopWhen as (o: { steps: unknown[] }) => boolean | PromiseLike<boolean>;
    expect(await stop({ steps: worded })).toBe(false);
    expect(await stop({ steps: [...worded, { toolCalls: [{ toolName: 'show_picture' }] }] })).toBe(true);
    const g = await fresh();
    await allow(g.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const riddles = await resolveGameScope(db, g.userId, { ...opts(g.conversationId), start: 'animal_riddles' });
    await call(riddles.tools, 'start_game', { game: 'animal_riddles', players: [{ name: 'Maya', age: 7 }] });
    expect(await (riddles.oneStep!.prepareStep as unknown as Prep)(afterStart)).toEqual({});
    const h = await fresh();
    await allow(h.userId, [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary']);
    const spoken = await resolveGameScope(db, h.userId, opts(h.conversationId));
    await call(spoken.tools, 'start_game', { game: 'animal_riddles', players: [{ name: 'Maya', age: 7 }] });
    expect(await (spoken.oneStep!.prepareStep as unknown as Prep)(afterStart)).toEqual({});
  });

  it('a reducer game started in a no-game turn hides nothing and offers no game_state', async () => {
    const f = await fresh();
    await allow(f.userId, ['animal_riddles']);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(start.tools.game_state).toBeUndefined();
    expect(start.oneStep).toBeUndefined();
    expect(await call(start.tools, 'start_game', { game: 'animal_riddles', players: [{ name: 'Maya', age: 7 }] })).toMatchObject({ ok: true });
    expect(start.hiddenTools?.() ?? []).toEqual([]);
  });
});

describe('pictionary (plan 42.2): game_state runs one after another, and the clue guard sees a word set later in the step', () => {
  const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });
  async function playing(): Promise<{ scope: Awaited<ReturnType<typeof resolveGameScope>>; child: string; userId: string }> {
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary'] });
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    const child = start.turn.switchTo!;
    return { scope: await resolveGameScope(db, f.userId, opts(child)), child, userId: f.userId };
  }

  it('two game_state calls started together both commit: no stale', async () => {
    const { scope, child, userId } = await playing();
    await call(scope.tools, 'game_state', { action: 'set_word', word: 'kite' });
    const both = await Promise.all([
      call(scope.tools, 'game_state', { action: 'guess', guess: 'a bird' }),
      call(scope.tools, 'game_state', { action: 'guess', guess: 'a fish' }),
    ]);
    expect(both).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: 'kite', guesses: 2, clues_shown: 0 } });
  });

  it('a clue counts only when its picture is shown (I-42.2-a9), after a set_word in the same step', async () => {
    const { scope, child, userId } = await playing();
    let shown = true;
    const show = vi.fn(async () => (shown ? { ok: true } : { ok: false, reason: 'no picture' }));
    const guarded = keepForActiveGame({ show_picture: { execute: show } as unknown as Tool }, scope);
    await Promise.all([
      call(scope.tools, 'game_state', { action: 'set_word', word: 'kite' }),
      call(guarded, 'show_picture', { query: 'a windy day', purpose: 'clue' }),
    ]);
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: 'kite', clues_shown: 1 } });
    // A failed picture or an answer picture counts nothing.
    shown = false;
    await call(guarded, 'show_picture', { query: 'string and wind', purpose: 'clue' });
    shown = true;
    await call(guarded, 'show_picture', { query: 'the sky', purpose: 'answer' });
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { clues_shown: 1 } });
    await call(guarded, 'show_picture', { query: 'string and wind', purpose: 'clue' });
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { clues_shown: 2 } });
  });

  it('a show_picture emitted before set_word in the same step is checked against the new word', async () => {
    const { scope } = await playing();
    const show = vi.fn(async () => ({ ok: true }));
    const guarded = keepForActiveGame({ show_picture: { execute: show } as unknown as Tool }, scope);
    const [picture, set] = await Promise.all([
      call(guarded, 'show_picture', { query: 'a kite in the sky', purpose: 'clue' }),
      call(scope.tools, 'game_state', { action: 'set_word', word: 'kite' }),
    ]);
    expect(set).toMatchObject({ ok: true });
    expect(picture).toMatchObject({ ok: false });
    expect(show).not.toHaveBeenCalled();
  });
});

describe('pictionary (I-42.2-a6): the server judges the committed transcript before the model runs', () => {
  const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });
  async function playing(): Promise<{ scope: GameScope; child: string; userId: string }> {
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary'] });
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    await call(start.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    const child = start.turn.switchTo!;
    return { scope: await resolveGameScope(db, f.userId, opts(child)), child, userId: f.userId };
  }

  it('no word in play gives no line and commits nothing', async () => {
    const { scope, child, userId } = await playing();
    expect(scope.judge).toBeTypeOf('function');
    expect(await scope.judge!('is it a butterfly')).toBeNull();
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: null, guesses: 0 } });
  });

  it('a right transcript closes the round into recent_words and the line cheers with the word', async () => {
    const { scope, child, userId } = await playing();
    await call(scope.tools, 'game_state', { action: 'set_word', word: 'butterfly' });
    const next = await resolveGameScope(db, userId, opts(child));
    const line = await next.judge!('Is it a butterflies?');
    expect(line).toContain('cheer and say the word butterfly');
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: null, guesses: 1, recent_words: ['butterfly'] } });
  });

  it('a wrong transcript keeps the round open, records the guess only and asks for the next clue (I-42.2-a9)', async () => {
    const { scope, child, userId } = await playing();
    await call(scope.tools, 'game_state', { action: 'set_word', word: 'butterfly' });
    const next = await resolveGameScope(db, userId, opts(child));
    const line = await next.judge!('a bird');
    expect(line).toContain('show the next clue with show_picture purpose clue');
    expect(line!.toLowerCase()).not.toContain('butterfly');
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: 'butterfly', guesses: 1, clues_shown: 0 } });
  });

  it('after the judge, game_state refuses guess this turn (no double count) but still reveals (I-42.2-a8)', async () => {
    const { scope, child, userId } = await playing();
    await call(scope.tools, 'game_state', { action: 'set_word', word: 'butterfly' });
    const next = await resolveGameScope(db, userId, opts(child));
    await next.judge!('a bird');
    expect(await call(next.tools, 'game_state', { action: 'guess', guess: 'a moth' })).toMatchObject({ ok: false, reason: 'judged' });
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: 'butterfly', guesses: 1, clues_shown: 0 } });
    expect(await call(next.tools, 'game_state', { action: 'reveal' })).toMatchObject({ ok: true });
  });

  it('a give-up leaves clues unchanged and the line offers reveal; an aborted turn commits nothing (I-42.2-a9)', async () => {
    const { scope, child, userId } = await playing();
    await call(scope.tools, 'game_state', { action: 'set_word', word: 'butterfly' });
    const aborted = new AbortController();
    aborted.abort();
    expect(await (await resolveGameScope(db, userId, opts(child))).judge!('a bird', aborted.signal)).toBeNull();
    const line = await (await resolveGameScope(db, userId, opts(child))).judge!('I give up, tell me!');
    expect(line).toContain('game_state reveal');
    expect(await currentGame(db, userId, child, clock)).toMatchObject({ state: { word: 'butterfly', guesses: 1, clues_shown: 0 } });
  });

  it('a failed commit gives the fallback line, never null (I-42.2-a8)', async () => {
    const { scope, child, userId } = await playing();
    await call(scope.tools, 'game_state', { action: 'set_word', word: 'butterfly' });
    const next = await resolveGameScope(db, userId, opts(child));
    // Another turn moves the version first, so the judge's commit loses the race.
    await call((await resolveGameScope(db, userId, opts(child))).tools, 'game_state', { action: 'guess', guess: 'a moth' });
    expect(await next.judge!('a bird')).toBe(JUDGE_FAILED_LINE);
  });
});

describe('item 9: a new game is a new preset, not new app code (plan 42.9)', () => {
  // Data only: registerPreset and NO registerGame. No app file names it; it has no reducer.
  const tales = { id: 'tall_tales', title: 'Tall Tales', instructions: 'Tell one tall tale; show_picture may draw a page.',
    tools: ['show_picture'], state: z.object({ page: z.number().int() }).strict(), initial: { page: 0 }, layout: 'picture',
    bands: ['kid'] } as const;
  const allowTales = (userId: string, maxBand: 'little' | 'kid' = 'kid'): Promise<unknown> =>
    upsertGameSettings(db, userId, { allowedGames: [...DEFAULT_GAME_SETTINGS.allowedGames, tales.id], maxBand });
  const opts = (conversationId: string) => ({ conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true });

  // The id cap matches the wire (games-store presetId) and the box's parseGames: 40 chars pass, 41 fail the schema.
  it('a preset id of 41 characters fails presetSchema; 40 passes', () => {
    const id40 = `t${'a'.repeat(39)}`;
    expect(() => registerPreset({ ...tales, id: `${id40}a` })).toThrow();
    registerPreset({ ...tales, id: id40 });
    unregisterPreset(id40);
  });

  beforeAll(() => registerPreset(tales));
  afterAll(() => unregisterPreset(tales.id));

  it('a data-only preset plays start -> turn -> stop with no registered game', async () => {
    const f = await fresh();
    await allowTales(f.userId);
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(start.tools, 'start_game', { game: tales.id, players: [{ name: 'Maya', age: 9 }] }))
      .toMatchObject({ ok: true, say: "Let's start Tall Tales!", view: { game: tales.id, title: tales.title } });
    const child = start.turn.switchTo!;
    expect(await currentGame(db, f.userId, child, clock))
      .toMatchObject({ game: null, presetId: tales.id, state: { page: 0 }, status: 'active' });
    const play = await resolveGameScope(db, f.userId, opts(child));
    expect(play).toMatchObject({ mode: 'active', presetInstructions: tales.instructions, presetTools: ['show_picture'] });
    expect(Object.keys(play.tools).sort()).toEqual(['game_status', 'pause_game', 'stop_game']);
    expect(await call(play.tools, 'game_status')).toMatchObject({ ok: true });
    const stop = await resolveGameScope(db, f.userId, opts(child));
    expect(await call(stop.tools, 'stop_game')).toMatchObject({ ok: true });
    expect(stop.turn.switchTo).toBe(f.conversationId);
    expect(await currentGame(db, f.userId, child, clock)).toBeNull();
  });

  it("keeps only the preset's tools of the turn's normal tools: a tool not in preset.tools is absent", () => {
    const normal = Object.fromEntries(['show_picture', 'photo_folder', 'remember', ...ACTIVE_GAME_KEEP]
      .map((name) => [name, { execute: async () => ({}) } as unknown as Tool]));
    const kept = keepForActiveGame(normal, { presetTools: tales.tools });
    expect(Object.keys(kept).sort()).toEqual([...ACTIVE_GAME_KEEP, 'show_picture'].sort());
    expect(Object.keys(keepForActiveGame(normal)).sort()).toEqual([...ACTIVE_GAME_KEEP].sort());
  });

  /** Starts Tall Tales in a stream at the clock; returns the child conversation and the session id. */
  async function startTales(userId: string, conversationId: string): Promise<{ child: string; id: string }> {
    const start = await resolveGameScope(db, userId, opts(conversationId));
    expect(await call(start.tools, 'start_game', { game: tales.id })).toMatchObject({ ok: true });
    const child = start.turn.switchTo!;
    return { child, id: (await currentGame(db, userId, child, clock))!.id };
  }

  it('counts each turn as played time toward the daily limit, and the limit ends it', async () => {
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: ['animal_riddles', tales.id], dailyLimitMinutes: 1 });
    const { child, id } = await startTales(f.userId, f.conversationId);
    clock += 50_000;
    expect((await resolveGameScope(db, f.userId, opts(child))).mode).toBe('active');
    expect(await gameUsageToday(db, f.userId, { now: clock, timeZone: 'UTC' })).toBe(50);
    clock += 50_000;
    expect((await resolveGameScope(db, f.userId, opts(child))).mode).toBe('active');
    expect(await gameUsageToday(db, f.userId, { now: clock, timeZone: 'UTC' })).toBe(100);
    clock += 50_000;
    const over = await resolveGameScope(db, f.userId, opts(child));
    expect(over.mode).toBe('none');
    expect(over.turn.switchTo).toBe(f.conversationId);
    expect(await getGameSession(db, f.userId, id, clock)).toMatchObject({ status: 'ended', endReason: 'time_limit' });
  });

  it('quiet hours stop a running story', async () => {
    const f = await fresh();
    await allowTales(f.userId);
    const { child, id } = await startTales(f.userId, f.conversationId);
    await upsertGameSettings(db, f.userId, { quietHours: { start: '12:05', end: '13:00' } });
    clock += 6 * 60_000;
    expect((await resolveGameScope(db, f.userId, opts(child))).mode).toBe('none');
    expect(await getGameSession(db, f.userId, id, clock)).toMatchObject({ status: 'ended', endReason: 'quiet_hours' });
  });

  it('does not auto-pause while the story is being played', async () => {
    const f = await fresh();
    await allowTales(f.userId);
    const { child } = await startTales(f.userId, f.conversationId);
    for (let i = 0; i < 4; i += 1) {
      clock += 5 * 60_000;
      expect((await resolveGameScope(db, f.userId, opts(child))).mode).toBe('active');
    }
    expect(await currentGame(db, f.userId, child, clock)).toMatchObject({ status: 'active', lastTurnAt: clock });
  });

  it('keeps saved settings readable after a preset they allow is removed', async () => {
    const f = await fresh();
    registerPreset({ ...tales, id: 'gone_game' });
    await upsertGameSettings(db, f.userId, { allowedGames: ['gone_game', 'stories'], dailyLimitMinutes: 30 });
    unregisterPreset('gone_game');
    expect(await getGameSettings(db, f.userId)).toMatchObject({ allowedGames: ['stories'], dailyLimitMinutes: 30 });
  });

  it('the allowed-games shape check rejects a 2-D array and a comma inside one element', async () => {
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: ['stories'] });
    const write = (literal: string): Promise<unknown> => withUser(db, f.userId, (tx) =>
      tx.query('UPDATE bob.user_state SET games_allowed_games = $1::text[] WHERE user_id = $2', [literal, f.userId]));
    await expect(write('{{stories},{slideshow}}')).rejects.toThrow(/games_allowed_games_shape_check/);
    await expect(write('{"stories,slideshow"}')).rejects.toThrow(/games_allowed_games_shape_check/);
    await expect(write('{stories,slideshow}')).resolves.toBeDefined();
    await expect(write('{}')).resolves.toBeDefined();
  });

  it('refuses a preset off the allow list (blocked)', async () => {
    const f = await fresh();
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(start.tools, 'start_game', { game: tales.id })).toMatchObject({ ok: false, reason: 'not_allowed' });
    expect(start.turn.switchTo).toBeNull();
  });

  it('tells the model, once, that the game ended on quiet time or the time limit', async () => {
    const quiet = await fresh();
    await allowTales(quiet.userId);
    const { child } = await startTales(quiet.userId, quiet.conversationId);
    await upsertGameSettings(db, quiet.userId, { quietHours: { start: '12:05', end: '13:00' } });
    clock += 6 * 60_000;
    const ended = await resolveGameScope(db, quiet.userId, opts(child));
    expect(ended).toMatchObject({ mode: 'none', presetInstructions: expect.stringContaining('The game ended: quiet time.') });
    // Said once; later turns only say no game is running (I-42.2-fix10).
    expect((await resolveGameScope(db, quiet.userId, opts(child))).presetInstructions).toBe(NO_GAME_RUNNING);

    const limit = await fresh();
    await upsertGameSettings(db, limit.userId, { allowedGames: ['animal_riddles', tales.id], dailyLimitMinutes: 1 });
    const started = await startTales(limit.userId, limit.conversationId);
    for (let i = 0; i < 2; i += 1) {
      clock += 50_000;
      expect((await resolveGameScope(db, limit.userId, opts(started.child))).mode).toBe('active');
    }
    clock += 50_000;
    expect((await resolveGameScope(db, limit.userId, opts(started.child))).presetInstructions)
      .toContain('The game ended: the time limit.');
  });

  it('a no-game turn says no game is running only when the chat or a stream under it holds an ended game (I-42.2-fix10)', async () => {
    const f = await fresh();
    await allowTales(f.userId);
    // An ordinary turn: no line at all.
    expect((await resolveGameScope(db, f.userId, opts(f.conversationId))).presetInstructions).toBeUndefined();
    const { child } = await startTales(f.userId, f.conversationId);
    await call((await resolveGameScope(db, f.userId, opts(child))).tools, 'stop_game');
    // The parent whose Pictionary-style stream ended (the old rounds sit in its thread), and the stream itself.
    expect((await resolveGameScope(db, f.userId, opts(f.conversationId))).presetInstructions).toBe(NO_GAME_RUNNING);
    expect((await resolveGameScope(db, f.userId, opts(child))).presetInstructions).toBe(NO_GAME_RUNNING);
  });

  it('list_games lists an allowed reducer-less preset with its title and bands', async () => {
    const f = await fresh();
    await allowTales(f.userId);
    const out = await call((await resolveGameScope(db, f.userId, opts(f.conversationId))).tools, 'list_games');
    const games = out.games as Array<Record<string, unknown>>;
    expect(games).toContainEqual({ game: tales.id, title: 'Tall Tales', bands: ['kid'] });
    expect(games).toContainEqual({ game: 'slideshow', title: 'Slideshow', bands: ['little', 'kid', 'grown'] });
    expect(games.find(({ game }) => game === 'animal_riddles')).toMatchObject({ title: 'Toy', bands: expect.any(Array) });
    expect(out.say).toContain('Tall Tales');
    await upsertGameSettings(db, f.userId, { allowedGames: ['animal_riddles'] });
    const narrowed = await call((await resolveGameScope(db, f.userId, opts(f.conversationId))).tools, 'list_games');
    expect((narrowed.games as Array<{ game: string }>).map(({ game }) => game)).toEqual(['animal_riddles']);
  });

  it('play_again starts a reducer-less preset again after stop_game', async () => {
    const f = await fresh();
    await allowTales(f.userId);
    const { child } = await startTales(f.userId, f.conversationId);
    expect(await call((await resolveGameScope(db, f.userId, opts(child))).tools, 'stop_game')).toMatchObject({ ok: true });
    const back = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(Object.keys(back.tools)).toContain('play_again');
    expect(await call(back.tools, 'play_again', { same_players: true }))
      .toMatchObject({ ok: true, say: "Let's start Tall Tales!", view: { game: tales.id } });
    expect(await currentGame(db, f.userId, back.turn.switchTo!, clock)).toMatchObject({ game: null, presetId: tales.id, status: 'active' });
  });

  it("refuses a preset whose bands do not fit the account's max band", async () => {
    const f = await fresh();
    await allowTales(f.userId, 'little');
    const start = await resolveGameScope(db, f.userId, opts(f.conversationId));
    expect(await call(start.tools, 'start_game', { game: tales.id })).toMatchObject({ ok: false, reason: 'not_allowed' });
  });
});

describe('the word in play never reaches the screen (I-42.2-a2)', () => {
  it('namesWord: any case and spacing, simple plurals, and the word inside a compound', () => {
    expect(namesWord('a  red	Boat ', 'boat')).toBe(true);
    expect(namesWord('two boats', 'boat')).toBe(true);
    expect(namesWord('three boxes', 'box')).toBe(true);
    expect(namesWord('a sailboat', 'boat')).toBe(true);
    expect(namesWord('a rain bow', 'rainbow')).toBe(true);
    expect(namesWord('a rain-bow', 'rainbow')).toBe(true);
    expect(namesWord('something that floats', 'boat')).toBe(false);
    expect(namesWord('a boat', null)).toBe(false);
  });

  it('show_picture refuses every purpose whose query names the word, and the refusal never echoes it', async () => {
    const show = vi.fn(async () => ({ ok: true }));
    const guarded = keepForActiveGame({ show_picture: { execute: show } as unknown as Tool }, { presetTools: ['show_picture'], secret: () => 'rainbow' });
    for (const purpose of ['answer', 'clue', 'recipe', 'story']) {
      const out = await call(guarded, 'show_picture', { query: 'a big Rain Bow', purpose });
      expect(out).toMatchObject({ ok: false });
      expect(JSON.stringify(out).toLowerCase()).not.toContain('rainbow');
    }
    expect(show).not.toHaveBeenCalled();
    expect(await call(guarded, 'show_picture', { query: 'colours after rain', purpose: 'answer' })).toMatchObject({ ok: true });
    expect(show).toHaveBeenCalledTimes(1);
  });
});

// Live proof (opt-in, I-42.2-fix10): BOB_LIVE_PICTIONARY_HISTORY=1 BOB_CHAT_MODEL=anthropic/claude-haiku-5.5 with
// AI_GATEWAY_API_KEY. A thread already holds an ended Pictionary round (prod haiku then called no tool, said "Pictionary
// is ready!" and reused an old hint). Three tries of "let's play Pictionary" on the parent with the no-game scope and its
// NO_GAME_RUNNING line as the turn context: start_game must be called every time. Default runs skip it.
describe.runIf(process.env.BOB_LIVE_PICTIONARY_HISTORY === '1')('live: Pictionary again in a thread with an ended round', () => {
  it('calls start_game 3 of 3 times', async () => {
    const { createBobAgent } = await import('@bob/ai');
    const { stepCountIs } = await import('ai');
    const f = await fresh();
    const opts = { conversationId: f.conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true };
    const first = await resolveGameScope(db, f.userId, opts);
    expect(await call(first.tools, 'start_game', { game: 'pictionary' })).toMatchObject({ ok: true });
    const child = first.turn.switchTo!;
    await call((await resolveGameScope(db, f.userId, { ...opts, conversationId: child })).tools, 'stop_game');
    const history = [
      { role: 'user' as const, content: "let's play Pictionary" },
      { role: 'assistant' as const, content: 'Pictionary is ready! Here is your first clue: it lives in the sea and has eight arms.' },
      { role: 'user' as const, content: 'an octopus!' },
      { role: 'assistant' as const, content: 'Yes, an octopus! You got it, great guessing!' },
    ];
    console.log(`[live] model=${process.env.BOB_CHAT_MODEL ?? '(default)'}`);
    let cost = 0;
    const results: boolean[] = [];
    for (let i = 0; i < 3; i += 1) {
      clock += 60_000;
      const scope = await resolveGameScope(db, f.userId, opts);
      expect(scope.presetInstructions).toBe(NO_GAME_RUNNING);
      const agent = createBobAgent({
        capabilityTools: scope.tools, timeZone: 'UTC', mode: 'device', assistantName: 'Bob',
        memoryContext: scope.presetInstructions, hiddenTools: scope.hiddenTools, stopWhen: stepCountIs(1),
      });
      const result = await agent.generate({ messages: [...history, { role: 'user', content: "let's play Pictionary" }] } as never);
      for (const step of result.steps) {
        const c = Number((step.providerMetadata as { gateway?: { cost?: string } } | undefined)?.gateway?.cost ?? 0);
        cost += Number.isFinite(c) ? c : 0;
      }
      const calls = result.steps.flatMap((step) => step.toolCalls.map((c) => c.toolName));
      results.push(calls.includes('start_game'));
      console.log(`[live] try ${i + 1}: calls=${JSON.stringify(calls)}`);
      // Close the round it opened, so the next try starts from no open game again.
      const opened = scope.turn.switchTo;
      if (opened) await call((await resolveGameScope(db, f.userId, { ...opts, conversationId: opened })).tools, 'stop_game').catch(() => undefined);
    }
    console.log(`[live] start_game ${results.filter(Boolean).length}/3 cost=$${cost.toFixed(4)}`);
    expect(results).toEqual([true, true, true]);
  }, 120_000);
});

// Live proof (opt-in, I-42.2-fix11): BOB_LIVE_PICTIONARY_HINTS=1 BOB_CHAT_MODEL=anthropic/claude-haiku-5.5 with
// AI_GATEWAY_API_KEY. Five wrong guesses in a row while every clue picture fails (show_picture finds none): each turn's
// spoken hint takes a new angle (game_state clue) and no reply names the word. Prints the angles only, never the hints.
describe.runIf(process.env.BOB_LIVE_PICTIONARY_HINTS === '1')('live: spoken Pictionary hints take new angles', () => {
  it('5 wrong guesses with no pictures: 5 different angles, the word never said', async () => {
    const { createBobAgent } = await import('@bob/ai');
    const { stepCountIs } = await import('ai');
    const f = await fresh();
    await upsertGameSettings(db, f.userId, { allowedGames: [...DEFAULT_GAME_SETTINGS.allowedGames, 'pictionary'] });
    const opts = { conversationId: f.conversationId, deviceId: null, timeZone: 'UTC', now: () => clock, seed: () => 7, streams: true };
    const first = await resolveGameScope(db, f.userId, opts);
    expect(await call(first.tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] })).toMatchObject({ ok: true });
    const child = { ...opts, conversationId: first.turn.switchTo! };
    expect(await call((await resolveGameScope(db, f.userId, child)).tools, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: true });
    const none = { execute: async () => ({ ok: false, reason: 'No picture this time: say so kindly and describe it in words instead.' }) } as unknown as Tool;
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: "let's play Pictionary" },
      { role: 'assistant', content: "Let's play! I picked a word. No picture this time, so here's a hint: it loves windy days. What is it?" },
    ];
    console.log(`[live] model=${process.env.BOB_CHAT_MODEL ?? '(default)'}`);
    let cost = 0;
    const angles: string[] = [];
    let named = 0;
    for (const guess of ['is it a bird?', 'a cloud?', 'a balloon?', 'an airplane?', 'a butterfly?']) {
      clock += 30_000;
      const scope = await resolveGameScope(db, f.userId, child);
      const verdict = await scope.judge!(guess);
      const tools = { ...scope.tools, ...keepForActiveGame({ show_picture: none }, scope) };
      const context = [scope.presetInstructions, scope.oneStep?.context, verdict].filter(Boolean).join('\n');
      const agent = createBobAgent({
        capabilityTools: tools, timeZone: 'UTC', mode: 'device', assistantName: 'Bob', memoryContext: context,
        stopWhen: (o: never) => Boolean((scope.oneStep!.stopWhen as (x: never) => unknown)(o)) || Boolean((stepCountIs(3) as (x: never) => unknown)(o)),
      } as never);
      const result = await agent.generate({ messages: [...history, { role: 'user', content: guess }] } as never);
      for (const step of result.steps) {
        const c = Number((step.providerMetadata as { gateway?: { cost?: string } } | undefined)?.gateway?.cost ?? 0);
        cost += Number.isFinite(c) ? c : 0;
      }
      const reply = await guardGameReply(result.text, scope.turn, () => undefined);
      if (namesWord(reply, 'kite')) named += 1;
      const clue = result.steps.flatMap((s) => s.toolCalls).filter((c) => c.toolName === 'game_state' && (c.input as { action?: string }).action === 'clue')
        .map((c) => (c.input as { angle?: string }).angle ?? '?');
      angles.push(clue.join('+') || '(none)');
      console.log(`[live] turn ${angles.length}: calls=${JSON.stringify(result.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)))} angle=${angles.at(-1)} named=${namesWord(reply, 'kite')}`);
      history.push({ role: 'user', content: guess }, { role: 'assistant', content: reply });
    }
    const state = (await currentGame(db, f.userId, child.conversationId, clock))?.state as { hints_given?: string[] } | undefined;
    console.log(`[live] angles=${JSON.stringify(angles)} hints_given=${JSON.stringify(state?.hints_given)} named=${named} cost=$${cost.toFixed(4)}`);
    expect(named).toBe(0);
    expect(new Set(angles).size).toBe(5);
  }, 180_000);
});
