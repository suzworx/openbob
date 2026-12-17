/**
 * Pictionary (plan 42.2): the preset, the game_state tool, the kid-safe word, no repeats in recent_words, and the
 * word never in a box-bound payload (a tool's spoken `say` or its `view`). A scripted model drives the tools in
 * order, as the one Bob agent would, with in-memory callbacks: no model, no network.
 */
import { describe, expect, it, vi } from 'vitest';
import { asSchema, type Tool } from 'ai';
import { getPreset, PRESETS, presetIds, presetSchema } from '../src/games/presets/index.ts';
import { createGameStateTool, MAX_CLUES, nextPictionaryState, pictionaryClueShown, pictionaryJudge, pictionaryNote, guessMatches, RECENT_WORDS, type PictionaryState } from '../src/games/presets/pictionary.ts';
import { createEngineTools, GameStaleError, type EngineCallbacks, type OpenGame } from '../src/games/engine-tools.ts';

const preset = getPreset('pictionary')!;
const fresh = (): PictionaryState => preset.state.parse(preset.initial) as PictionaryState;

async function run(tools: Record<string, Tool>, name: string, input: unknown): Promise<Record<string, unknown>> {
  const execute = tools[name]!.execute as (i: unknown, o: unknown) => Promise<Record<string, unknown>>;
  return execute(input, { toolCallId: name, messages: [] });
}

/** One conversation's game store in memory: the engine controls and game_state share it, as apps/api binds them. */
function harness(): { tools: Record<string, Tool>; store: { game: OpenGame | null } } {
  const store: { game: OpenGame | null } = { game: null };
  const cb: EngineCallbacks = {
    current: async () => store.game,
    settings: async () => ({ allowedGames: ['pictionary'], maxBand: 'kid' }),
    refusal: async () => null,
    create: async ({ game, presetId, players, seed, state }) => {
      store.game = { game, presetId: presetId ?? null, status: 'active', seed, players, turnIndex: 0, scores: players.map(() => 0), state, version: 1 };
      return store.game;
    },
    pause: vi.fn(),
    resume: vi.fn(),
    end: async () => { store.game = null; return 'ok'; },
    lastEnded: async () => null,
    newSeed: () => 7,
    preset: getPreset,
    presetIds,
  };
  const gameState = createGameStateTool({
    read: async () => store.game!.state,
    write: async (next) => { store.game = { ...store.game!, state: next, version: store.game!.version + 1 }; },
    band: () => 'kid',
  });
  return { tools: { ...createEngineTools(cb), game_state: gameState }, store };
}

describe('pictionary preset', () => {
  it('is registered, valid, reducer-less, with its plan tools, layout and bands', () => {
    expect(PRESETS).toContain(preset);
    expect(presetSchema.safeParse(preset).success).toBe(true);
    expect(preset.reducer).toBeUndefined();
    expect(preset).toMatchObject({ tools: ['show_picture', 'game_state', 'stop_game'], layout: 'clue', bands: ['little', 'kid', 'grown'] });
    expect(preset.instructions).toContain('Follow the server verdict');
    expect(harness().tools.game_state!.description).toContain('Never say or show the word before won or reveal');
    expect(preset.instructions).toContain('show_picture clue');
    expect(preset.instructions).toContain('A clue hints at YOUR word, never it or their guess');
    expect(preset.instructions.length).toBeLessThanOrEqual(200);
    expect(fresh()).toEqual({ word: null, clues_shown: 0, guesses: 0, round: 0, recent_words: [], hints_given: [] });
  });

  it('refuses a word that fails the kid-safe filter, without echoing it', async () => {
    const { tools } = harness();
    await run(tools, 'start_game', { game: 'pictionary' });
    const out = await run(tools, 'game_state', { action: 'set_word', word: 'shit' });
    expect(out).toMatchObject({ ok: false, reason: 'bad_word' });
    expect(JSON.stringify(out)).not.toContain('shit');
  });

  it('refuses a word still in recent_words, and keeps only the last 20', () => {
    const played = { ...fresh(), recent_words: ['cat'] };
    expect(nextPictionaryState(played, { action: 'set_word', word: 'Cat' }, 'kid')).toBe('repeat');
    expect(nextPictionaryState(played, { action: 'set_word', word: 'dog' }, 'kid')).toMatchObject({ word: 'dog', round: 1 });
    const full = { ...fresh(), word: 'kite', recent_words: Array.from({ length: RECENT_WORDS }, (_, i) => `w${i}`) };
    const won = nextPictionaryState(full, { action: 'won' }, 'kid') as PictionaryState;
    expect(won.recent_words).toHaveLength(RECENT_WORDS);
    expect(won.recent_words.at(-1)).toBe('kite');
    expect(won.recent_words).not.toContain('w0');
  });

  it(`counts a clue only when its picture is shown, at most ${MAX_CLUES}; reveal ends the round (I-42.2-a9)`, async () => {
    const { tools, store } = harness();
    await run(tools, 'start_game', { game: 'pictionary' });
    await run(tools, 'game_state', { action: 'set_word', word: 'kite' });
    expect(store.game!.state).toMatchObject({ clues_shown: 0 });
    for (let i = 1; i <= MAX_CLUES; i += 1) {
      store.game!.state = pictionaryClueShown(store.game!.state)!;
      expect(store.game!.state).toMatchObject({ clues_shown: i });
    }
    expect(pictionaryClueShown(store.game!.state)).toBeNull();
    expect(pictionaryClueShown(fresh())).toBeNull();
    expect(preset.clueShown?.({ ...fresh(), word: 'kite' })).toMatchObject({ clues_shown: 1 });
    expect(await run(tools, 'game_state', { action: 'reveal' })).toMatchObject({ ok: true, state: { word: 'kite', recent_words: ['kite'] } });
    expect(store.game!.state).toMatchObject({ word: null });
    expect(await run(tools, 'game_state', { action: 'set_word', word: 'boat' })).toMatchObject({ ok: true, state: { word: 'boat', round: 2, clues_shown: 0 } });
  });

  it("reports a lost write as stale and an unreadable state as error", async () => {
    const lost = createGameStateTool({ read: async () => fresh(), write: async () => { throw new GameStaleError(); }, band: () => 'kid' });
    expect(await run({ game_state: lost }, 'game_state', { action: 'set_word', word: 'kite' })).toMatchObject({ ok: false, reason: 'stale' });
    const broken = createGameStateTool({ read: async () => ({ nope: 1 }), write: vi.fn(), band: () => 'kid' });
    expect(await run({ game_state: broken }, 'game_state', { action: 'read' })).toMatchObject({ ok: false, reason: 'error' });
  });

  it('plays start -> clue -> wrong guess -> right guess -> won, and the word is in no box-bound payload', async () => {
    const { tools, store } = harness();
    const boxBound: unknown[] = [];
    const engine = async (name: string, input: unknown): Promise<Record<string, unknown>> => {
      const out = await run(tools, name, input);
      boxBound.push({ say: out.say, view: out.view });
      return out;
    };

    // Turn 1: the player starts; the scripted model picks the word and shows the first clue.
    expect(await engine('start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] })).toMatchObject({ ok: true });
    expect(await run(tools, 'game_state', { action: 'set_word', word: 'Rainbow' })).toMatchObject({ ok: true, state: { word: 'rainbow', round: 1 } });
    // Turn 2: a wrong guess is counted, the round goes on.
    expect(await run(tools, 'game_state', { action: 'guess' })).toMatchObject({ ok: true, state: { guesses: 1, word: 'rainbow' } });
    expect(await engine('game_status', {})).toMatchObject({ ok: true });
    // Turn 3: a right guess; the model hears the word once to reveal it, the stored round clears it.
    const won = await run(tools, 'game_state', { action: 'guess' }).then(() => run(tools, 'game_state', { action: 'won' }));
    expect(won).toMatchObject({ ok: true, state: { word: 'rainbow', guesses: 2, recent_words: ['rainbow'] } });
    expect(store.game!.state).toMatchObject({ word: null, recent_words: ['rainbow'] });
    // A new round cannot reuse it.
    expect(await run(tools, 'game_state', { action: 'set_word', word: 'rainbow' })).toMatchObject({ ok: false, reason: 'repeat' });
    expect(await engine('stop_game', {})).toMatchObject({ ok: true });

    // game_state never speaks and draws nothing on the box; every say and view the box gets lacks the word.
    expect(Object.keys(won)).not.toContain('say');
    expect(Object.keys(won)).not.toContain('view');
    expect(boxBound.length).toBe(3);
    expect(JSON.stringify(boxBound).toLowerCase()).not.toContain('rainbow');
  });

  it('takes one flat input object with a required action (no anyOf), and refuses set_word without a word', async () => {
    const { tools } = harness();
    const schema = await asSchema(tools.game_state!.inputSchema).jsonSchema as Record<string, unknown>;
    expect(schema).toMatchObject({ type: 'object', required: ['action'] });
    expect(JSON.stringify(schema)).not.toContain('anyOf');
    await run(tools, 'start_game', { game: 'pictionary' });
    expect(await run(tools, 'game_state', { action: 'set_word' })).toMatchObject({ ok: false, reason: 'need_word' });
    expect(nextPictionaryState(fresh(), { action: 'set_word' }, 'kid')).toBe('need_word');
  });

  // I-42.2-fix11: spoken hints described the word almost outright and repeated the first one. The round keeps the hint
  // angles as state: game_state clue records one, the note names the used and unused ones, and a new word clears them.
  it('keeps the round hint angles as state and asks the note for an unused one', async () => {
    const open = nextPictionaryState(fresh(), { action: 'set_word', word: 'kite' }, 'kid') as PictionaryState;
    expect(open.hints_given).toEqual([]);
    expect(nextPictionaryState(open, { action: 'clue' }, 'kid')).toBe('need_angle');
    expect(nextPictionaryState(fresh(), { action: 'clue', angle: 'where' }, 'kid')).toBe('no_word');
    const one = nextPictionaryState(open, { action: 'clue', angle: 'where' }, 'kid') as PictionaryState;
    const two = nextPictionaryState(one, { action: 'clue', angle: 'sound' }, 'kid') as PictionaryState;
    expect(two.hints_given).toEqual(['where', 'sound']);
    expect(nextPictionaryState(two, { action: 'clue', angle: 'where' }, 'kid')).toBe(two);
    const note = pictionaryNote(two)!;
    expect(note).toContain('Hint angles used: where, sound.');
    expect(note).toContain('UNUSED angle: looks, does, feel');
    expect(note).toContain('game_state clue');
    // The judge keeps the angles; a new round clears them; a session saved before the field reads as none.
    expect(pictionaryJudge(two, 'a bird')?.state.hints_given).toEqual(['where', 'sound']);
    expect((nextPictionaryState(two, { action: 'set_word', word: 'boat' }, 'kid') as PictionaryState).hints_given).toEqual([]);
    const { hints_given: _dropped, ...old } = two;
    expect(preset.state.parse(old)).toMatchObject({ hints_given: [] });
    // Through the tool: the angle is committed.
    const { tools, store } = harness();
    await run(tools, 'start_game', { game: 'pictionary', players: [{ name: 'Maya', age: 7 }] });
    await run(tools, 'game_state', { action: 'set_word', word: 'kite' });
    expect(await run(tools, 'game_state', { action: 'clue', angle: 'feel' })).toMatchObject({ ok: true, state: { hints_given: ['feel'] } });
    expect(store.game!.state).toMatchObject({ hints_given: ['feel'] });
  });

  // I-42.2-fix8: "if you cannot see it, call game_state read first" made prod haiku read and narrate instead of clueing;
  // the word now rides the model-only round note itself.
  it('gives a per-turn round note that carries the word on a model-only line, and never asks for a read', () => {
    expect(pictionaryNote(fresh())).toContain('No word in play');
    const open = { ...fresh(), word: 'kite', clues_shown: 2, guesses: 1 };
    const note = pictionaryNote(open)!;
    expect(note).toContain('Clues shown: 2 of 4');
    expect(note).toContain('Secret word (never say it or put it in a picture query until they guess it): kite.');
    expect(note).not.toContain('read first');
    expect(pictionaryNote(fresh())).not.toContain('read first');
    expect(pictionaryNote(fresh())).not.toContain('Secret word');
    expect(note).toContain('RELATED to your secret word');
    expect(pictionaryJudge({ ...open, clues_shown: MAX_CLUES }, 'a bird')?.line).toContain('reveal');
    expect(pictionaryNote({ nope: 1 })).toBeNull();
    expect(preset.note?.(open)).toBe(note);
  });

  it('judges a guess on the server: a right guess closes the round once, a wrong guess keeps it open', async () => {
    const { tools, store } = harness();
    await run(tools, 'start_game', { game: 'pictionary' });
    await run(tools, 'game_state', { action: 'set_word', word: 'butterfly' });
    const miss = await run(tools, 'game_state', { action: 'guess', guess: 'Is it a bird?' });
    expect(miss).toMatchObject({ ok: true, right: false, clues_left: MAX_CLUES, state: { word: 'butterfly', guesses: 1, clues_shown: 0 } });
    const hit = await run(tools, 'game_state', { action: 'guess', guess: 'Is it a BUTTERFLIES?' });
    expect(hit).toMatchObject({ ok: true, right: true, state: { word: 'butterfly', guesses: 2, recent_words: ['butterfly'] } });
    expect(store.game!.state).toMatchObject({ word: null, recent_words: ['butterfly'] });
    expect(await run(tools, 'game_state', { action: 'set_word', word: 'ice cream' })).toMatchObject({ ok: true });
    expect(await run(tools, 'game_state', { action: 'guess', guess: 'icecream!' })).toMatchObject({ right: true });
  });

  it('lists the recent words in the round note and the repeat refusal, so the model can pick a new one', async () => {
    const played = { ...fresh(), round: 2, recent_words: ['rainbow', 'kite'] };
    expect(pictionaryNote(played)).toContain('Already used, do not pick: rainbow, kite');
    expect(pictionaryNote(fresh())).not.toContain('Already used');
    const { tools, store } = harness();
    await run(tools, 'start_game', { game: 'pictionary' });
    store.game!.state = played;
    const refused = await run(tools, 'game_state', { action: 'set_word', word: 'kite' });
    expect(refused).toMatchObject({ ok: false, reason: 'repeat' });
    expect(refused.note).toContain('rainbow, kite');
  });

  it('a wrong guess counts no clue (I-42.2-a9): only a shown clue picture does', () => {
    const open = { ...fresh(), word: 'kite', clues_shown: MAX_CLUES - 1 };
    expect(nextPictionaryState(open, { action: 'guess', guess: 'a bird' }, 'kid')).toMatchObject({ clues_shown: MAX_CLUES - 1, guesses: 1, word: 'kite' });
    const last = { ...open, clues_shown: MAX_CLUES };
    expect(nextPictionaryState(last, { action: 'guess', guess: 'a bird' }, 'kid')).toMatchObject({ clues_shown: MAX_CLUES, guesses: 1, word: 'kite' });
    const note = pictionaryNote({ ...open, clues_shown: 2 })!;
    expect(note).toContain('do not call game_state guess');
    expect(note).toContain('never the word itself, not even "word + a part"');
    expect(pictionaryNote(fresh())).toContain('never the word itself, not even "word + a part"');
  });

  it('a spoken clue is a NEW hint each time and as vague as a picture clue (I-42.2-fix10: it nearly gave the word away)', () => {
    const note = pictionaryNote({ ...fresh(), word: 'sea', clues_shown: 1 })!;
    expect(note).toContain('A spoken clue is a NEW hint every time');
    expect(note).toContain('as vague as a picture clue');
    expect(pictionaryNote(fresh())).toContain('A spoken clue is a NEW hint every time');
  });

  it('a start turn with a leftover word closes it quietly into recent_words and starts fresh', async () => {
    const leftover = { ...fresh(), word: 'kite', clues_shown: 3, guesses: 2, round: 4, recent_words: ['cat'] };
    expect(nextPictionaryState(leftover, { action: 'set_word', word: 'boat' }, 'kid'))
      .toEqual({ word: 'boat', clues_shown: 0, guesses: 0, round: 5, recent_words: ['cat', 'kite'], hints_given: [] });
    expect(nextPictionaryState(leftover, { action: 'set_word', word: 'kite' }, 'kid')).toBe('repeat');
    const { tools } = harness();
    await run(tools, 'start_game', { game: 'pictionary' });
    await run(tools, 'game_state', { action: 'set_word', word: 'kite' });
    const out = await run(tools, 'game_state', { action: 'set_word', word: 'boat' });
    expect(out).toMatchObject({ ok: true, state: { word: 'boat', recent_words: ['kite'] } });
    expect(Object.keys(out)).not.toContain('say');
  });

  it('judges a transcript before the model runs (I-42.2-a6): right closes, a miss records the guess only, none left says reveal', () => {
    expect(pictionaryJudge(fresh(), 'a kite')).toBeNull();
    const open = { ...fresh(), word: 'kite', clues_shown: 1 };
    const right = pictionaryJudge(open, 'is it a kite?')!;
    expect(right.state).toMatchObject({ word: null, guesses: 1, recent_words: ['kite'] });
    expect(right.line).toContain('cheer and say the word kite');
    const wrong = pictionaryJudge(open, 'a bird')!;
    expect(wrong.state).toMatchObject({ word: 'kite', guesses: 1, clues_shown: 1 });
    expect(wrong.line).toBe('Not a match. If they want to stop or are done, that is fine: call stop_game and say a warm goodbye and that it was fun. If they gave up, call game_state reveal; otherwise show the next clue with show_picture purpose clue (a thing related to your secret word, never their guess) and a short try-again. Never say the word.');
    expect(wrong.line).not.toContain('kite');
    const last = pictionaryJudge({ ...open, clues_shown: MAX_CLUES }, 'a bird')!;
    expect(last.line).toContain('game_state reveal');
    expect(getPreset('pictionary')?.judge?.(open, 'a bird')).toEqual(wrong);
  });

  // I-42.2-fix7 (mock, prod haiku): the clue after a miss described the wrong guess, and "stop the game" met a refusal.
  it('a miss points the next clue at the secret word, never the guess, and a stop is a warm goodbye', () => {
    const open = { ...fresh(), word: 'kite', clues_shown: 1 };
    const note = pictionaryNote(open)!;
    expect(note).toContain('RELATED to your secret word');
    expect(note).toContain("never the player's guess");
    expect(note).toContain('Secret word (never say it');
    const instructions = getPreset('pictionary')!.instructions;
    expect(instructions).toContain('never it or their guess');
    expect(instructions).toContain('stop_game, warm goodbye');
    expect(instructions).not.toMatch(/obey/i);
    for (const clues of [1, MAX_CLUES]) {
      const line = pictionaryJudge({ ...open, clues_shown: clues }, 'stop the game')!.line;
      expect(line).toContain('call stop_game and say a warm goodbye');
      expect(line.indexOf('stop_game')).toBeLessThan(line.indexOf('reveal'));
    }
  });

  it('a near miss is not a win: only whole words of the guess, plural cut only', () => {
    const judged = (word: string, guess: string): boolean | undefined => {
      const next = nextPictionaryState({ ...fresh(), word, clues_shown: 1 }, { action: 'guess', guess }, 'kid');
      return typeof next === 'string' ? undefined : next.word === null;
    };
    expect(judged('cat', 'a caterpillar?')).toBe(false);
    for (const guess of ['elephant', 'a plant', 'giant']) expect(judged('ant', guess)).toBe(false);
    expect(judged('sun', 'sunflower')).toBe(false);
    expect(judged('car', 'is it a carrot')).toBe(false);
    expect(judged('butterfly', 'butterflies')).toBe(true);
    expect(judged('ice cream', 'ice creams!')).toBe(true);
    expect(judged('cat', 'a CAT?')).toBe(true);
  });

  it('no phrase rules (I-42.2-a9): the server judges the match only, the model judges intent', () => {
    const open = { ...fresh(), word: 'cat', clues_shown: 2, guesses: 1 };
    // "No, a cat!" and "is it not a cat?" name the word: a right answer is never lost to a negation rule.
    for (const said of ['No, a cat!', 'is it not a cat?']) expect(pictionaryJudge(open, said)!.state.word).toBeNull();
    // A give-up, a stop or a clue request is no match: the guess is recorded, no clue is counted, the word stays
    // hidden, and the line hands the intent to the model (reveal, stop_game or the next clue).
    for (const said of ['is it a bus stop?', 'tell me another clue', 'I give up!']) {
      const out = pictionaryJudge(open, said)!;
      expect(out.state).toEqual({ ...open, guesses: 2 });
      expect(out.line).toContain('game_state reveal');
      expect(out.line).toContain('stop_game');
      expect(out.line).toContain('show_picture purpose clue');
      expect(out.line.toLowerCase()).not.toContain('cat');
    }
  });

  it('once the turn is judged, game_state refuses guess but still reveals (I-42.2-a8)', async () => {
    let state: PictionaryState = { ...fresh(), word: 'kite', clues_shown: 2 };
    const write = vi.fn(async (next: PictionaryState) => { state = next; });
    const tool = createGameStateTool({ read: async () => state, write, band: () => 'kid', judged: () => true });
    const exec = tool.execute as (input: unknown, options: unknown) => Promise<unknown>;
    expect(await exec({ action: 'guess', guess: 'a bird' }, {})).toMatchObject({ ok: false, reason: 'judged', note: expect.stringContaining('Already counted this turn') });
    expect(write).not.toHaveBeenCalled();
    expect(await exec({ action: 'reveal' }, {})).toMatchObject({ ok: true, state: { word: 'kite' } });
  });

  // I-42.2-fix8: c7's right guess left the round open; STT variants of a right guess must close it.
  it.each([
    ['cat', 'the cat'], ['cat', 'a cats'], ['cat', 'Cat.'], ['cat', 'um is it a cat?'], ['cat', 'cat!!'], ['cat', 'um... cat'],
    ['cookie', 'cookies'], ['pie', 'pies'], ['tomato', 'tomatoes'], ['leaf', 'leaves'], ['knife', 'knives'],
    ['butterfly', 'Butterflies!'], ['box', 'boxes'], ['ice cream', 'ice-cream'], ['ice cream', 'icecreams'], ['glass', 'glasses'],
  ])('a right guess matches its STT variant (%s / %s)', (word, guess) => {
    expect(guessMatches(guess, word)).toBe(true);
  });

  it.each([['cat', 'caterpillar'], ['cat', 'a dog'], ['car', 'cart'], ['pie', 'pig']])('a wrong guess never matches (%s / %s)', (word, guess) => {
    expect(guessMatches(guess, word)).toBe(false);
  });

  it('set_word drops a leading article, so the guess "rainbow" wins "a rainbow"', () => {
    const set = nextPictionaryState(fresh(), { action: 'set_word', word: 'a rainbow' }, 'kid') as PictionaryState;
    expect(set.word).toBe('rainbow');
    expect(pictionaryJudge(set, 'a rainbow!')?.state.word).toBeNull();
  });

  it('set_word refuses a word shorter than 3 letters', () => {
    expect(nextPictionaryState(fresh(), { action: 'set_word', word: 'ox' }, 'kid')).toBe('bad_word');
    expect(nextPictionaryState(fresh(), { action: 'set_word', word: 'owl' }, 'kid')).toMatchObject({ word: 'owl' });
  });
});
