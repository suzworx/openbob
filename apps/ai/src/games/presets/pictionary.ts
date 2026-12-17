/**
 * Pictionary (plan 42.2) as data: no reducer and no deck. The model picks each word, shows picture clues one per
 * turn through show_picture (purpose "clue", whose layout hides the caption on the box) and judges each guess
 * itself. Its round state lives in game_sessions.state and is read and set only through game_state, which runs
 * the word through the kid-safe word filter and refuses a repeat of recent_words. The word stays on the server:
 * game_state's output goes to the model alone (it has no `say` and no `view`), and the preset's view is its title.
 */
import { z } from 'zod';
import { tool } from 'ai';
import type { Tool } from 'ai';
import type { Band } from '../engine.ts';
import { wordFilter } from '../word-filter.ts';
import { GameStaleError } from '../engine-tools.ts';
import type { Preset } from './preset.ts';

/** At most this many clues a round (plan 42.2: from vague to clear, at most four). */
export const MAX_CLUES = 4;
/** recent_words keeps this many past words, so no word repeats within them (plan 42.2). */
export const RECENT_WORDS = 20;
/** The angles a hint can take (I-42.2-fix11): each hint in a round takes an unused one, so no two hints repeat. */
const HINT_ANGLES = ['looks', 'where', 'does', 'sound', 'feel'] as const;
const hintAngleSchema = z.enum(HINT_ANGLES);

const pictionaryStateSchema = z.object({
  word: z.string().min(1).max(40).nullable(),
  clues_shown: z.number().int().min(0).max(MAX_CLUES),
  guesses: z.number().int().min(0),
  round: z.number().int().min(0),
  recent_words: z.array(z.string().min(1).max(40)).max(RECENT_WORDS),
  // The angles of this round's hints, picture or spoken (I-42.2-fix11); sessions saved before it read as none.
  hints_given: z.array(hintAngleSchema).max(HINT_ANGLES.length).default([]),
}).strict();
export type PictionaryState = z.infer<typeof pictionaryStateSchema>;

export const pictionaryPreset: Preset = {
  id: 'pictionary',
  title: 'Pictionary',
  instructions: 'Start: game_state set_word + show_picture clue. Follow the server verdict. A clue hints at YOUR word, never it or their guess (cat: "yarn"). Stop is fine: stop_game, warm goodbye. Never narrate tools.',
  note: (state) => pictionaryNote(state),
  judge: (state, transcript) => pictionaryJudge(state, transcript),
  clueShown: (state) => pictionaryClueShown(state),
  tools: ['show_picture', 'game_state', 'stop_game'],
  state: pictionaryStateSchema,
  initial: { word: null, clues_shown: 0, guesses: 0, round: 0, recent_words: [], hints_given: [] } satisfies PictionaryState,
  layout: 'clue',
  bands: ['little', 'kid', 'grown'],
};

/**
 * One flat object, not a discriminated union: the union's anyOf JSON schema made the production model call
 * game_state with `{}` (eval 2026-12-02, 9/10 start turns). set_word without a word is refused (`need_word`).
 */
const gameStateInputSchema = z.object({
  action: z.enum(['read', 'set_word', 'guess', 'won', 'reveal', 'clue']),
  word: z.string().min(1).max(40).optional().describe('set_word only: the secret word'),
  guess: z.string().min(1).max(200).optional().describe("guess only: the player's guess, in their words"),
  angle: hintAngleSchema.optional().describe('clue only: the angle of the hint you give now (looks, where, does, sound, feel)'),
}).strict();
type GameStateInput = z.infer<typeof gameStateInputSchema>;

type GameStateRefusal = 'need_word' | 'need_angle' | 'bad_word' | 'repeat' | 'no_word' | 'judged' | 'stale' | 'error';
const gameStateResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    state: pictionaryStateSchema,
    right: z.boolean().optional(),
    clues_left: z.number().int().min(0).optional(),
    next: z.string().max(300).optional(),
  }).strict(),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['need_word', 'need_angle', 'bad_word', 'repeat', 'no_word', 'judged', 'stale', 'error']),
    note: z.string().max(1200),
  }).strict(),
]);
type GameStateResult = z.infer<typeof gameStateResultSchema>;

/** What the model hears on a refusal: never the refused word itself. */
const NOTES: Record<GameStateRefusal, string> = {
  need_word: 'set_word needs a word. Call set_word again now with one, and show a new clue.',
  need_angle: 'clue needs an angle: one of looks, where, does, sound, feel not used yet this round.',
  bad_word: 'That word is not allowed. Call set_word again now with a different word, and show a new clue.',
  repeat: 'That word was used recently. Call set_word again now with a different word, and show a new clue.',
  no_word: 'No word is set yet. Set one with set_word first.',
  judged: 'Already counted this turn: follow the verdict line.',
  stale: 'Try that again.',
  error: 'The game state could not be read. Offer to start a new round.',
};

/** The past words (never the one in play), so the model can pick a new word: it cannot see recent_words otherwise. */
function usedWords(state: PictionaryState): string {
  return state.recent_words.length === 0 ? '' : ` Already used, do not pick: ${state.recent_words.join(', ')}.`;
}

/** Injected by apps/api, bound to one preset session. */
export interface GameStateCallbacks {
  /** The session's current state. */
  read(): Promise<unknown>;
  /** Commits the next state; rejects with GameStaleError on a lost optimistic lock (re-reading first), else any error. */
  write(next: PictionaryState): Promise<void>;
  /** The lowest band among the players: the word filter's band. */
  band(): Band;
  /** True once the server judge committed this turn's verdict: guess is then refused (a7 round 6 counted twice). */
  judged?(): boolean;
}

/**
 * The per-turn round state (plan 42.2): what this turn should call, so the model judges and acts in one step without a
 * read. With a word in play it carries the word on a model-only line (I-42.2-fix8: a "read first" hint cost a step and
 * spoken narration): the per-turn context goes to the model alone, never to the box, the journal or the conversation.
 */
export function pictionaryNote(raw: unknown): string | null {
  const parsed = pictionaryStateSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { word, clues_shown: clues, guesses } = parsed.data;
  // I-42.2-fix7: prod haiku's clue after a miss described the player's wrong guess, not the word. The example queries
  // are one or two words (prod 2026-12-05: sentence-like clue queries returned no picture: v2.picture no_results 3/3).
  const hint = 'a show_picture clue query is ONE OR TWO WORDS for a thing RELATED to your secret word, never a sentence, never the player\'s guess and never the word itself, not even "word + a part" (cat: "yarn"; rainbow: "raindrops")';
  const speak = 'Say your short line in the SAME step as the tool calls (text first, then the calls); never a step of calls with no text, never wait for results.';
  // I-42.2-fix10: a spoken clue (the picture failed) nearly gave the word away and repeated the last hint.
  const spoken = 'A spoken clue is a NEW hint every time (never one already given), as vague as a picture clue, never the word, its sound or its letters.';
  const angles = angleLine(parsed.data.hints_given);
  if (word === null) return `[Pictionary] No word in play (whatever earlier messages say). This turn, always: game_state set_word (a new word) and show_picture clue (${hint}).${usedWords(parsed.data)} ${spoken} ${speak}`;
  return `[Pictionary] A word is in play. ${secretLine(word)} Clues shown: ${clues} of ${MAX_CLUES}. Guesses: ${guesses}. The server already judged what the player said: follow the verdict line below exactly, and do not call game_state guess. On a wrong guess, ${hint}; never say or hint the word's letters. ${spoken} ${angles} If this is a new round instead, game_state set_word closes the old word. ${speak}`;
}

/** Which hint angles this round used and which are left (I-42.2-fix11: spoken hints repeated the first one). */
function angleLine(given: readonly string[]): string {
  const left = HINT_ANGLES.filter((angle) => !given.includes(angle));
  const used = given.length === 0 ? 'No hint angle used yet.' : `Hint angles used: ${given.join(', ')}.`;
  const next = left.length === 0 ? 'Every angle is used: give a vaguer new detail.' : `Your next hint (picture or spoken) takes an UNUSED angle: ${left.join(', ')} (looks: shape or colour; where: where it is found; does: what it does or is used for; sound: a sound it makes; feel: how it feels to touch).`;
  return `${used} ${next} With that hint, call game_state clue with its angle in the same step.`;
}

/** The model-only line naming the word in play (I-42.2-fix8). */
function secretLine(word: string): string {
  return `Secret word (never say it or put it in a picture query until they guess it): ${word}.`;
}

/** Letters and digits only, lower case. */
function squash(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** The singular forms a squashed word may stand for: itself and its plural cuts ("cookies": cookie, cooky;
 *  "leaves": leaf, leave; "tomatoes": tomato). Two words match when their forms meet (I-42.2-fix8: one cut rule
 *  turned "cookies" into "cooky", never "cookie"). */
function forms(text: string): Set<string> {
  const word = squash(text);
  const out = new Set([word]);
  if (word.length < 3) return out;
  if (word.endsWith('s') && !word.endsWith('ss')) out.add(word.slice(0, -1));
  if (word.endsWith('es')) out.add(word.slice(0, -2));
  if (word.endsWith('ies')) out.add(`${word.slice(0, -3)}y`);
  if (word.endsWith('ves')) { out.add(`${word.slice(0, -3)}f`); out.add(`${word.slice(0, -3)}fe`); }
  return out;
}

/** Whether `text` and a word's forms meet. */
function sameWord(text: string, target: Set<string>): boolean {
  for (const form of forms(text)) if (target.has(form)) return true;
  return false;
}

/** Whether a guess names the word (lead 2026-12-02): a run of the guess's whole words equals it, plural cut only, so
 *  "caterpillar" never wins "cat". Judged on the server, since the production model skips won. No phrase rules
 *  (I-42.2-a9): "No, a cat!" and "is it not a kite?" name the word and win; intent (a give-up, a stop) is the model's. */
export function guessMatches(guess: string, word: string): boolean {
  if (squash(word) === '') return false;
  const target = forms(word);
  // Punctuation splits words too: STT's "cat,dog" or "um...cat".
  const words = guess.split(/[^\p{L}\p{N}'-]+/u).filter((part) => part !== '');
  // Any run of the guess's words, so "ice creams" matches "ice cream".
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= words.length; j++) if (sameWord(words.slice(i, j).join(''), target)) return true;
  }
  return false;
}

/** guess: counted; when its words name the word, the round closes as on won. A miss counts no clue: a clue counts
 *  when its picture is shown (pictionaryClueShown). */
function judgeGuess(state: PictionaryState, guess: string | undefined): PictionaryState | GameStateRefusal {
  if (state.word === null) return 'no_word';
  const counted = { ...state, guesses: state.guesses + 1 };
  if (guess === undefined || !guessMatches(guess, state.word)) return counted;
  return { ...counted, word: null, recent_words: [...state.recent_words, state.word].slice(-RECENT_WORDS) };
}

/** The next state once a clue picture is on screen (I-42.2-a9: clues count what is shown), or null: no word in play,
 *  or every clue already counted. */
export function pictionaryClueShown(raw: unknown): PictionaryState | null {
  const parsed = pictionaryStateSchema.safeParse(raw);
  if (!parsed.success || parsed.data.word === null || parsed.data.clues_shown >= MAX_CLUES) return null;
  return { ...parsed.data, clues_shown: parsed.data.clues_shown + 1 };
}

/** A stop is a plain, friendly request (I-42.2-fix7: prod haiku met "stop the game" with a refusal). */
const STOP_LINE = 'If they want to stop or are done, that is fine: call stop_game and say a warm goodbye and that it was fun.';
/** The next clue hints at the secret word, never the miss (I-42.2-fix7: a clue described the wrong guess). */
const NEXT_CLUE = 'a thing related to your secret word, never their guess';

/**
 * The turn's verdict (I-42.2-a6), judged on the committed transcript before the model runs: the next state and the
 * line for the context, or null with no word in play. A miss records the guess only (clues count when shown, see
 * pictionaryClueShown); with every clue shown, the line says reveal.
 */
export function pictionaryJudge(raw: unknown, transcript: string): { state: PictionaryState; line: string; outcome: 'correct' | 'wrong' } | null {
  const parsed = pictionaryStateSchema.safeParse(raw);
  if (!parsed.success || parsed.data.word === null) return null;
  const state = parsed.data;
  const next = judgeGuess(state, transcript);
  if (typeof next === 'string') return null;
  if (next.word === null) return { state: next, outcome: 'correct', line: `Verdict: the player guessed it: cheer and say the word ${state.word}. The server already closed the round: call no tool this turn.` };
  if (state.clues_shown >= MAX_CLUES) {
    return { state: next, outcome: 'wrong', line: `Not a match, and every clue is shown. ${STOP_LINE} Otherwise call game_state reveal, say the word kindly and offer another round.` };
  }
  return { state: next, outcome: 'wrong', line: `Not a match. ${STOP_LINE} If they gave up, call game_state reveal; otherwise show the next clue with show_picture purpose clue (${NEXT_CLUE}) and a short try-again. Never say the word.` };
}

/** set_word's next step (I-42.2-fix5: prod haiku's first clue named the word 5 times in 5 start turns). One or two
 *  words: a sentence-like query finds no picture (prod 2026-12-05, 3/3 no_results). */
const CLUE_NEXT = 'Now show_picture purpose clue: its query is ONE OR TWO WORDS for a RELATED thing, never a sentence, never the word or any part of it (cat: "yarn").';

/** What the model hears after a committed action: the word once on a close, the verdict on a judged guess. */
function okResult(input: GameStateInput, state: PictionaryState, next: PictionaryState): GameStateResult {
  const closed = state.word !== null && next.word === null;
  const shown = closed ? { ...next, word: state.word } : next;
  // A new word: the clue rule rides with it, so the first clue (the start turn has no round note) never names the word.
  if (input.action === 'set_word') return { ok: true, state: shown, next: CLUE_NEXT };
  if (input.action !== 'guess' || input.guess === undefined) return { ok: true, state: shown };
  if (closed) return { ok: true, right: true, state: shown };
  // clues_left: 0 means every clue is shown: reveal.
  return { ok: true, right: false, clues_left: MAX_CLUES - next.clues_shown, state: shown };
}

/**
 * set_word: a new round with no clue counted yet (its clue picture counts when shown), or the refusal. A leftover word (the last round's right guess
 * never reached guess) is closed quietly into recent_words first: a start turn never needs an extra step.
 */
function setWord(state: PictionaryState, raw: string | undefined, band: Band): PictionaryState | GameStateRefusal {
  if (raw === undefined) return 'need_word';
  const verdict = wordFilter(raw, band);
  // Under 3 letters, a whole-word match is too easy to hit by chance.
  if (!verdict.ok || squash(verdict.word).length < 3) return 'bad_word';
  // A leading article is not the word (set_word "a rainbow" would never match the guess "rainbow").
  const word = verdict.word.toLowerCase().replace(/^(?:a|an|the)\s+/u, '');
  if (squash(word).length < 3) return 'bad_word';
  const recent = state.word === null ? state.recent_words : [...state.recent_words, state.word].slice(-RECENT_WORDS);
  if (recent.includes(word)) return 'repeat';
  return { ...state, word, clues_shown: 0, guesses: 0, round: state.round + 1, recent_words: recent, hints_given: [] };
}

/** The next state for an action, or the refusal; pure, so tests drive it without a store. */
export function nextPictionaryState(state: PictionaryState, input: GameStateInput, band: Band): PictionaryState | GameStateRefusal {
  switch (input.action) {
    case 'read': return state;
    case 'set_word': return setWord(state, input.word, band);
    case 'guess': return judgeGuess(state, input.guess);
    case 'clue':
      if (state.word === null) return 'no_word';
      if (input.angle === undefined) return 'need_angle';
      if (state.hints_given.includes(input.angle)) return state;
      return { ...state, hints_given: [...state.hints_given, input.angle] };
    case 'won':
    case 'reveal':
      if (state.word === null) return 'no_word';
      return { ...state, word: null, recent_words: [...state.recent_words, state.word].slice(-RECENT_WORDS) };
  }
}

/** The next state, but a guess on a turn the server judge already counted (I-42.2-a8) is refused, never counted
 *  twice. */
function nextUnlessJudged(state: PictionaryState, input: GameStateInput, cb: GameStateCallbacks): PictionaryState | GameStateRefusal {
  if (input.action === 'guess' && cb.judged?.() === true) return 'judged';
  return nextPictionaryState(state, input, cb.band());
}

/** The game_state tool (plan 42.2): read and set the preset's round state. Its output reaches the model only. */
export function createGameStateTool(cb: GameStateCallbacks): Tool {
  return tool({
    description: `Pictionary round state, never shown. Always pass action. set_word (with word: a concrete, drawable, age-fit thing) starts a round; refused if not kid-safe or recent: pick again. Each show_picture clue counts itself (at most ${MAX_CLUES}). guess (with guess: the player's words) counts and judges a guess: right:true ends the round and gives the word, right:false keeps it open (clues_left 0: reveal). clue (with angle: looks, where, does, sound or feel) records the angle of the hint you give now, picture or spoken; each hint of a round takes an unused angle. won ends the round on a right guess. reveal ends it on a give-up or when no clue is left. Never say or show the word before won or reveal; a clue picture shows a hint, never the word itself.`,
    inputSchema: gameStateInputSchema,
    outputSchema: gameStateResultSchema,
    execute: async (input): Promise<GameStateResult> => {
      const parsed = pictionaryStateSchema.safeParse(await cb.read().catch(() => undefined));
      if (!parsed.success) return { ok: false, reason: 'error', note: NOTES.error };
      const state = parsed.data;
      const next = nextUnlessJudged(state, input, cb);
      if (typeof next === 'string') return { ok: false, reason: next, note: next === 'repeat' ? `${NOTES.repeat}${usedWords(state)}` : NOTES[next] };
      try {
        if (next !== state) await cb.write(next);
      } catch (error) {
        const reason = error instanceof GameStaleError ? 'stale' : 'error';
        return { ok: false, reason, note: NOTES[reason] };
      }
      // On a win (won, or a guess judged right) or a reveal the word is given once, so the model can say it; the
      // stored state has cleared it.
      return okResult(input, state, next);
    },
  });
}
