/**
 * Engine controls for games: list_games, start_game,
 * pause_game, resume_game, stop_game, game_status and play_again, as
 * docs/games/tool-contracts.md section 1 specifies. Built with the AI SDK
 * `tool()` style over injected EngineCallbacks: apps/api binds them to one
 * account and one conversation (core/game-tools.ts), so no input names an
 * account, a session or an age. A rejected callback becomes a gameErrSchema
 * result and is never thrown. Host notes ride in the output, never the prompt.
 */
import { z } from 'zod';
import { tool } from 'ai';
import type { Tool } from 'ai';
import {
  bandForAge, bandSchema, categorySchema, gameErrSchema, gameIdSchema, gameOkSchema, playerAgeSchema, playerSchema,
  storyThemeSchema,
  type Band, type GameErr, type GameErrReason, type GameId, type GameOk, type GameResult, type GameSnapshot,
  type GameView, type Player,
} from './engine.ts';
import { mulberry32 } from './rng.ts';
import { allowedGames, getGame, lowerBand, presetAllowed, type GameAllowList, type RegisteredGame } from './registry.ts';
import type { Preset } from './presets/preset.ts';

const listGamesInputSchema = z.object({ band: bandSchema.optional() }).strict();
/** A player at start: `age` (when they said it) picks the band on the server and wins over any `band`. */
const startPlayerSchema = z
  .object({ name: playerSchema.shape.name, age: playerAgeSchema.optional(), band: bandSchema.optional() })
  .strict();
/** start_game's input: `game` is a game id or a registered preset id (plan 42.9), every valid one named for the model. */
const startGameInputSchemaOf = (presetIds: readonly string[]) => z
  .object({
    game: z.enum([...new Set<string>([...gameIdSchema.options, ...presetIds])] as [string, ...string[]]),
    players: z.array(startPlayerSchema).max(6).optional(),
    teams: z.boolean().optional(),
    band: bandSchema.optional(),
    options: z.object({ category: categorySchema.optional(), theme: storyThemeSchema.optional() }).strict().optional(),
  })
  .strict();
type StartGameInput = z.infer<ReturnType<typeof startGameInputSchemaOf>>;
const emptyGameInputSchema = z.object({}).strict();
const gameStatusInputSchema = z.object({ repeat: z.boolean().optional() }).strict();
const playAgainInputSchema = z.object({ same_players: z.boolean() }).strict();

export const gameResultSchema = z.discriminatedUnion('ok', [gameOkSchema, gameErrSchema]);
/** One list_games entry: a game or a reducer-less preset, with its title, pitch and bands. */
export interface GameListEntry { game: string; title: string; pitch?: string; bands: Band[] }

/** The games and reducer-less presets an account may play: list_games's list, and the box's Games tiles
 *  (GET /v2/device/ambient/games), so a new preset gets a tile with no box code. */
export function listGameEntries(settings: GameAllowList, presets: readonly (Preset | undefined)[], band?: Band): GameListEntry[] {
  return [
    ...allowedGames(settings, band).map(({ definition, title, pitch }) => ({ game: definition.id, title, pitch, bands: [...definition.bands] })),
    ...allowedPresets(settings, presets, band).map(({ id, title, bands }) => ({ game: id, title, bands: [...(bands ?? bandSchema.options)] })),
  ];
}

const gameListOkSchema = z
  .object({
    ok: z.literal(true),
    say: z.string().max(600),
    // A game id or a reducer-less preset's id (plan 42.9): the box's Games tiles come from this list.
    games: z.array(z.object({
      game: z.string().max(40), title: z.string().max(20), pitch: z.string().max(120).optional(), bands: z.array(bandSchema),
    }).strict()),
  })
  .strict();
const gameListResultSchema = z.discriminatedUnion('ok', [gameListOkSchema, gameErrSchema]);
type GameListResult = z.infer<typeof gameListResultSchema>;

/** The conversation's open game as the engine controls see it. */
export interface OpenGame extends Omit<GameSnapshot<unknown>, 'game'> {
  /** The reducer game; null for a reducer-less preset, which `presetId` names. */
  game: GameId | null;
  presetId?: string | null;
  status: 'active' | 'paused';
}

/** A write lost the optimistic-lock race; a game's commit rejects with it. */
export class GameStaleError extends Error {
  constructor() {
    super('stale');
    this.name = 'GameStaleError';
  }
}

/** A server check (safety.md S4-S6) refused a game action; a game tool rejects with it. */
export class GameRefusedError extends Error {
  constructor(readonly reason: EngineRefusal) {
    super(reason);
    this.name = 'GameRefusedError';
  }
}

export type EngineRefusal = Extract<GameErrReason, 'not_allowed' | 'time_limit' | 'quiet_hours'>;

/** Injected by apps/api, bound to one account and one conversation. */
export interface EngineCallbacks {
  current(): Promise<OpenGame | null>;
  /** The parental settings that filter games and bands (S4). */
  settings(): Promise<GameAllowList>;
  /** S4-S6 for start, resume and play again: games off, the daily limit, quiet hours. */
  refusal(): Promise<EngineRefusal | null>;
  create(input: { game: GameId | null; presetId?: string; players: Player[]; seed: number; state: unknown }): Promise<OpenGame | 'conflict'>;
  pause(version: number): Promise<OpenGame | 'stale'>;
  resume(version: number): Promise<OpenGame | 'stale'>;
  end(version: number): Promise<'ok' | 'stale'>;
  /** The game (a game id or a preset id) that ended in this conversation moments ago, for play_again; null otherwise. */
  lastEnded(): Promise<{ game: string; players: Player[] } | null>;
  newSeed(): number;
  /** The preset registry's lookup (presets/index.ts getPreset), injected so the engine imports no preset file. */
  preset(id: string): Preset | undefined;
  /** Every registered preset id (presets/index.ts presetIds), for start_game's enum. */
  presetIds?(): readonly string[];
}

const GAME_SAYS: Record<GameErrReason, string> = {
  no_game: "There's no game going right now. Want to start one?",
  wrong_game: "That's not the game we're playing right now.",
  not_allowed: "That game isn't switched on here. A grown-up can change it in the Bob app.",
  time_limit: "That's all the game time for today. Let's play again tomorrow!",
  quiet_hours: "It's quiet time now, so games are resting. Let's play another time!",
  bad_input: "Hmm, let's try that a different way.",
  not_your_turn: "Hold on, it's someone else's turn.",
  stale: 'Oops, let me try that again.',
  store_down: "Games aren't working right now. Let's try again in a bit.",
};

/** What the model hears, for one turn, when a reducer-less preset ends on a refusal: the end a game tool reports. */
export function gameEndedNote(reason: Extract<EngineRefusal, 'time_limit' | 'quiet_hours'>): string {
  const why = reason === 'quiet_hours' ? 'quiet time' : 'the time limit';
  return `[Game] The game ended: ${why}. Tell them kindly, for example: "${GAME_SAYS[reason]}"`;
}

/** The reducer-less presets an account may start (presetAllowed); a preset with a reducer is listed as its game. */
export function allowedPresets(settings: GameAllowList, presets: readonly (Preset | undefined)[], band?: Band): Preset[] {
  return presets.filter((preset): preset is Preset => preset !== undefined && preset.reducer === undefined && presetAllowed(settings, preset, band));
}

export function gameErr(reason: GameErrReason, say: string = GAME_SAYS[reason]): GameErr {
  return { ok: false, reason, say: say.slice(0, 200) };
}

/** A callback rejection as a typed result; never thrown to the model. */
export function gameErrOf(error: unknown): GameErr {
  if (error instanceof GameStaleError) return gameErr('stale');
  if (error instanceof GameRefusedError) return gameErr(error.reason);
  return gameErr('store_down');
}

/** "Maya 3, Leo 2", or "3 points" for one player. */
function speakScores(players: readonly Player[], scores: readonly number[]): string {
  if (players.length <= 1) return `${scores[0] ?? 0} point${scores[0] === 1 ? '' : 's'}`;
  return players.map((player, i) => `${player.name} ${scores[i] ?? 0}`).join(', ');
}

/** What the engine controls need of the open game: a registered game, or a reducer-less preset run as data. */
interface Shown { title: string; ask?: string; view(game: OpenGame): GameView }

function shownGame(entry: RegisteredGame): Shown {
  const { ask } = entry.definition;
  return { title: entry.title, ...(ask === undefined ? {} : { ask }), view: (game) => entry.definition.view(game.state, game.players) };
}

/** A reducer-less preset's view: its title, nothing scored; its tools draw the rest. */
function shownPreset(preset: Preset): Shown {
  return { title: preset.title, view: () => ({ game: preset.id, title: preset.title, status: 'prompt', line1: preset.title, scores: [] }) };
}

/** The open game as the controls show it: its registered game, else its preset. */
function shownOf(game: OpenGame, lookup: (id: string) => Preset | undefined): Shown | undefined {
  const entry = game.game === null ? undefined : getGame(game.game);
  if (entry !== undefined) return shownGame(entry);
  const preset = game.presetId == null ? undefined : lookup(game.presetId);
  return preset === undefined ? undefined : shownPreset(preset);
}

/** The game's own view, with the status the engine control sets. */
function engineView(entry: Shown, game: OpenGame, status?: GameView['status']): GameView {
  const view = entry.view(game);
  return status === undefined ? view : { ...view, status };
}

function gameOk(say: string, view: GameView, extra: { expect_reply?: boolean; host_notes?: string } = {}): GameOk {
  return {
    ok: true, say: say.slice(0, 600), speak_verbatim: false, expect_reply: extra.expect_reply === true,
    ...(extra.host_notes === undefined ? {} : { host_notes: extra.host_notes.slice(0, 300) }), view,
  };
}

/** The open prompt as spoken: the view's lines, closed by the game's question while one is open. */
function prompt(view: GameView, ask?: string): string {
  const text = view.line2 === undefined ? view.line1 : `${view.line1} ${view.line2}`;
  return ask === undefined || view.status !== 'prompt' || text.endsWith(ask) ? text : `${text} ${ask}`;
}

/**
 * Named players with their bands clamped to the account's max band; one "You" when none.
 * A said age picks the band (bandForAge) and wins over any band the model sent; with
 * neither, a player gets the start's band or else the account's max band.
 */
function buildPlayers(named: ReadonlyArray<{ name: string; age?: number; band?: Band; team?: 'a' | 'b' }>, band: Band | undefined, maxBand: Band, teams: boolean): Player[] {
  const fallback = lowerBand(band ?? maxBand, maxBand);
  const bandOf = (player: { age?: number; band?: Band }): Band =>
    lowerBand(player.age === undefined ? player.band ?? fallback : bandForAge(player.age), maxBand);
  const players: Player[] = named.length > 0
    ? named.map((player) => ({ name: player.name.trim(), band: bandOf(player) }))
    : [{ name: 'You', band: fallback }];
  return teams ? players.map((player, i) => ({ ...player, team: i % 2 === 0 ? 'a' : 'b' })) : players;
}

/**
 * What start_game may start for a game id or a preset id (plan 42.9): a preset with a reducer (or a bare game id)
 * starts that registered game, a reducer-less preset starts as data; undefined when not allowed (list and bands).
 */
function startable(id: string, settings: GameAllowList, band: Band | undefined, lookup: (id: string) => Preset | undefined): RegisteredGame | Preset | undefined {
  const preset = lookup(id);
  const gameId = preset === undefined ? gameIdSchema.safeParse(id).data : preset.reducer;
  if (gameId !== undefined) return allowedGames(settings, band).find(({ definition }) => definition.id === gameId);
  return preset !== undefined && presetAllowed(settings, preset, band) ? preset : undefined;
}

type Run<I, O> = (input: I) => Promise<O>;
const guarded = <I, O>(run: Run<I, O | GameErr>): Run<I, O | GameErr> => async (input) => {
  try { return await run(input); } catch (error) { return gameErrOf(error); }
};

export function createEngineTools(cb: EngineCallbacks): Record<string, Tool> {
  const open = async (): Promise<{ game: OpenGame; entry: Shown } | GameErr> => {
    const game = await cb.current();
    if (game === null) return gameErr('no_game');
    const entry = shownOf(game, cb.preset);
    return entry === undefined ? gameErr('wrong_game') : { game, entry };
  };

  const begin = async (entry: RegisteredGame, players: Player[], opts: Pick<StartGameInput, 'teams' | 'options'>): Promise<GameResult> => {
    const def = entry.definition;
    if (players.length < def.minPlayers || players.length > def.maxPlayers) {
      return gameErr('bad_input', `${entry.title} is for ${def.minPlayers} to ${def.maxPlayers} players.`);
    }
    const band = players.reduce<Band>((low, player) => lowerBand(low, player.band), players[0]!.band);
    if (!def.bands.includes(band)) return gameErr('not_allowed', `${entry.title} is for older players. Want a different game?`);
    const seed = cb.newSeed();
    const state = def.init({ players, teams: opts.teams === true, band, ...(opts.options ? { options: opts.options } : {}) }, mulberry32(seed));
    const created = await cb.create({ game: def.id, players, seed, state });
    if (created === 'conflict') return gameErr('not_allowed', 'A game is already going. Want me to stop it first?');
    // The opening prompt is spoken, as resume_game does, so nobody needs the screen to play.
    const view = engineView(shownGame(entry), created);
    return gameOk(`Let's play ${entry.title}! ${prompt(view, def.ask)}`, view, {
      expect_reply: true, host_notes: 'Welcome the players, then use the game tools for every move.',
    });
  };

  /** A reducer-less preset (plan 42.9) starts as data: no game, its preset id and its parsed initial state. */
  const beginPreset = async (preset: Preset, players: Player[]): Promise<GameResult> => {
    const state: unknown = preset.state.parse(preset.initial ?? {});
    const created = await cb.create({ game: null, presetId: preset.id, players, seed: cb.newSeed(), state });
    if (created === 'conflict') return gameErr('not_allowed', 'A game is already going. Want me to stop it first?');
    return gameOk(`Let's start ${preset.title}!`, engineView(shownPreset(preset), created), {
      expect_reply: true, host_notes: preset.instructions,
    });
  };

  const start = guarded<StartGameInput, GameOk>(async (input) => {
    const refused = await cb.refusal();
    if (refused !== null) return gameErr(refused);
    const settings = await cb.settings();
    // A said age decides the band, so the model's band does not narrow the games then.
    const aged = (input.players ?? []).some((player) => player.age !== undefined);
    const band = aged ? undefined : input.band;
    const what = startable(input.game, settings, band, cb.preset);
    if (what === undefined) return gameErr('not_allowed');
    const running = await cb.current();
    if (running !== null) {
      return gameErr('not_allowed', `We're still playing ${shownOf(running, cb.preset)?.title ?? 'a game'}. Want me to stop it first?`);
    }
    const players = buildPlayers(input.players ?? [], input.band, settings.maxBand, input.teams === true);
    return 'definition' in what ? begin(what, players, input) : beginPreset(what, players);
  });

  const pause = guarded<Record<string, never>, GameOk>(async () => {
    const found = await open();
    if (!('entry' in found)) return found;
    const { game, entry } = found;
    if (game.status === 'paused') return gameOk('The game is already paused.', engineView(entry, game, 'paused'));
    const paused = await cb.pause(game.version);
    if (paused === 'stale') return gameErr('stale');
    return gameOk('Game paused. Just ask when you want to carry on.', engineView(entry, paused, 'paused'));
  });

  const resume = guarded<Record<string, never>, GameOk>(async () => {
    const found = await open();
    if (!('entry' in found)) return found;
    const refused = await cb.refusal();
    if (refused !== null) return gameErr(refused);
    const game = found.game.status === 'active' ? found.game : await cb.resume(found.game.version);
    if (game === 'stale') return gameErr('stale');
    const view = engineView(found.entry, game);
    return gameOk(`We're back! ${prompt(view, found.entry.ask)}`, view, { expect_reply: true, host_notes: 'Wait for their answer.' });
  });

  const stop = guarded<Record<string, never>, GameOk>(async () => {
    const found = await open();
    if (!('entry' in found)) return found;
    const { game, entry } = found;
    const view = engineView(entry, game, 'ended');
    if (await cb.end(game.version) === 'stale') return gameErr('stale');
    // A reducer-less preset keeps no score (I-42.2-fix7: "0 points" after a right Pictionary guess): thank, never score.
    // I-42.2-fix11: the say is what Bob speaks on a preset stop, so it is the warm goodbye itself.
    const say = game.game === null ? presetGoodbye(entry.title)
      : game.players.length <= 1
        ? `Game over! You got ${speakScores(game.players, game.scores)}.`
        : `Game over! Final scores: ${speakScores(game.players, game.scores)}.`;
    // I-42.2-fix8: a stop is met with a warm goodbye, never a bare "game over".
    const notes = game.game === null ? 'Say a warm goodbye and that it was fun. You may offer play_again once.' : 'You may offer play_again once.';
    return gameOk(say, view, { host_notes: notes });
  });

  const status = guarded<{ repeat?: boolean }, GameOk>(async (input) => {
    const found = await open();
    if (!('entry' in found)) return found;
    const { game, entry } = found;
    const view = engineView(entry, game, game.status === 'paused' ? 'paused' : undefined);
    const parts = [
      input.repeat === true ? prompt(view, entry.ask) : '',
      view.turn === undefined ? '' : `It's ${view.turn}'s turn.`,
      game.game === null ? `We're playing ${entry.title}.` : `Scores: ${speakScores(game.players, game.scores)}.`,
    ];
    return gameOk(parts.filter((part) => part !== '').join(' '), view, { expect_reply: input.repeat === true });
  });

  const again = guarded<{ same_players: boolean }, GameOk>(async (input) => {
    if (await cb.current() !== null) return gameErr('not_allowed', "We're still playing. Want me to stop this game first?");
    const refused = await cb.refusal();
    if (refused !== null) return gameErr(refused);
    const last = await cb.lastEnded();
    if (last === null) return gameErr('no_game', "There's no game that just finished. Want to start a new one?");
    const settings = await cb.settings();
    const what = startable(last.game, settings, undefined, cb.preset);
    if (what === undefined) return gameErr('not_allowed');
    const kept = input.same_players ? last.players : [];
    const teams = kept.some((player) => player.team !== undefined);
    const players = buildPlayers(kept, undefined, settings.maxBand, teams);
    return 'definition' in what ? begin(what, players, { teams }) : beginPreset(what, players);
  });

  return {
    list_games: tool({
      description: 'List the playable games and presets with their bands; band narrows it.',
      inputSchema: listGamesInputSchema,
      outputSchema: gameListResultSchema,
      execute: guarded<{ band?: Band }, GameListResult>(async (input) => {
        const settings = await cb.settings();
        const games = listGameEntries(settings, (cb.presetIds?.() ?? []).map(cb.preset), input.band);
        const say = games.length === 0
          ? 'There are no games to play right now.'
          : `We can play ${games.map((entry) => entry.title).join(', ')}.`;
        return { ok: true, say, games };
      }),
    }),
    start_game: tool({
      description: 'Start a game; players are first names, plus age when they said it (never ask). Speak the returned say. A story -> game "stories".',
      inputSchema: startGameInputSchemaOf(cb.presetIds?.() ?? []),
      outputSchema: gameResultSchema,
      execute: start,
    }),
    pause_game: tool({
      description: 'Pause the running game.',
      inputSchema: emptyGameInputSchema, outputSchema: gameResultSchema, execute: pause,
    }),
    resume_game: tool({
      description: 'Resume the paused game.',
      inputSchema: emptyGameInputSchema, outputSchema: gameResultSchema, execute: resume,
    }),
    stop_game: tool({
      description: 'End the game and read the scores.',
      inputSchema: emptyGameInputSchema, outputSchema: gameResultSchema, execute: stop,
    }),
    game_status: tool({
      description: "Turn and score; repeat re-reads the prompt.",
      inputSchema: gameStatusInputSchema, outputSchema: gameResultSchema, execute: status,
    }),
    play_again: tool({
      description: 'Replay the game that just ended; same_players keeps the names.',
      inputSchema: playAgainInputSchema, outputSchema: gameResultSchema, execute: again,
    }),
  };
}

/** A reducer-less preset's stop line (I-42.2-fix11): warm and fun, never a bare "game over" or a score. */
function presetGoodbye(title: string): string {
  return `That was fun! Thanks for playing ${title}, you were great!`;
}

/** After the cue, a separator (the packs' "Simon says, ...") and then a word. */
const CUE_SEPARATED = /^\s*[,:;–—-]\s*\p{L}/u;
/** After the cue, a word with no separator ("Simon says jump!"). */
const CUE_FOLLOWED = /^\s+\p{L}/u;
/** Before the cue, the start of the text or of a clause (punctuation, not a word). */
const CLAUSE_START = /(?:^|[^\p{L}\p{N}\s])\s*$/u;

/**
 * How often `text` uses `cue` in a command's shape: the cue (whole words, any
 * case and spacing) followed by an instruction. That is the cue, a separator
 * and a word anywhere, or at a clause start the cue and a word. A bare mention
 * of a game named like its cue ("We're playing Simon Says!", "let's play Simon
 * Says again") is no command. Only the declared cue and punctuation decide it,
 * never a list of phrases.
 */
function cueCount(text: string, cue: string): number {
  const escaped = cue.trim().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+');
  let count = 0;
  for (const match of text.matchAll(new RegExp(`\\b${escaped}\\b`, 'giu'))) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (CUE_SEPARATED.test(after) || (CLAUSE_START.test(before) && CUE_FOLLOWED.test(after))) count += 1;
  }
  return count;
}

/**
 * S1 output guard: kids' content comes only from the reviewed packs, so in an
 * active game the reply may carry a game's prompt cue (its fixed frame, such as
 * Simon's "Simon says") no more often than this turn's tool outputs did. More
 * cues than the tools gave means the model composed game content itself.
 * It checks the model's output, never the player's words.
 */
export function offScriptGameReply(reply: string, says: readonly string[], cues: readonly string[]): boolean {
  return cues.some((cue) => cue.trim() !== '' && cueCount(reply, cue) > says.reduce((n, say) => n + cueCount(say, cue), 0));
}

/** The reply to speak: as given, or on an off-script reply the last tool `say` of the turn, else `fallback`. */
export function guardOffScript(reply: string, says: readonly string[], cues: readonly string[], fallback: string): string {
  if (!offScriptGameReply(reply, says, cues)) return reply;
  return says.length > 0 ? says[says.length - 1]! : fallback;
}

/** The engine control names, in scope order. */
export const ENGINE_TOOL_NAMES = ['list_games', 'start_game', 'pause_game', 'resume_game', 'stop_game', 'game_status', 'play_again'] as const;
