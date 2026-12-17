/**
 * Binds the game engine to one account and conversation and picks the tool
 * scope a turn offers:
 *   no game  -> start_game, list_games (beside every normal tool)
 *   paused   -> also resume_game, stop_game
 *   active   -> ONLY the engine controls, that game's tools, currentDateTime and
 *               set_volume: no memory, notes, search, inbox, reminders or
 *               productivity tool exists in the turn, by construction.
 * Refusals (games off, quiet hours, daily limit) are server checks the model
 * cannot talk around. Journal fields are enums and counts only.
 */
import { randomInt } from 'node:crypto';
import type { PrepareStepFunction, StopCondition, Tool, ToolSet } from 'ai';
import { type GameCallbacks, type GameId, type GameSnapshot, type Player, kidSafeText, createEngineTools, GameRefusedError, GameStaleError, guardOffScript, offScriptGameReply, type EngineCallbacks, type EngineRefusal, type OpenGame, allowedGames, allowedPresets, createGameStateTool, gameEndedNote, lowerBand, type Band, type GameStateCallbacks, getGame, getPreset, presetIds, presetStopWhen, registeredGames, resolveTimeZone } from '@bob/ai';
import type { Db } from '../platform/db/db.ts';
import { moduleJournal } from '../platform/logger.ts';
import { GamePayloadSchema, type GamePayload } from './protocol.ts';
import {
  addGameUsage, commitGame, createGameSession, currentGame, endGame, GameConflictError, gameUsageToday,
  getGameSettings, hasEndedGame, pauseGame, resumeGame, startPresetSession, streamParent, type GameSession, type GameSettings,
} from './games-store.ts';

const journal = moduleJournal('voice');

/** The other tools an ACTIVE game keeps. */
export const ACTIVE_GAME_KEEP: readonly string[] = ['currentDateTime', 'set_volume'];
const NO_GAME_TOOLS: readonly string[] = ['start_game', 'list_games'];
const PAUSED_GAME_TOOLS: readonly string[] = ['start_game', 'list_games', 'resume_game', 'stop_game'];
/** The engine controls a play turn's first model call may use beside the game's own moves; CONTROLS_LINE names them. */
const PLAY_CONTROLS: readonly string[] = ['pause_game', 'stop_game', 'game_status'];

/** Gaps between game turns longer than this are not played time. */
const USAGE_GAP_MS = 2 * 60 * 1000;
/** play_again works only this soon after the end. */
export const PLAY_AGAIN_WINDOW_MS = 10 * 60 * 1000;

/** What one turn learned about games, read after the agent ran. */
export interface GameTurnState {
  /** A game was open at the start or one was started or ended during the turn. */
  gameTurn: boolean;
  /** Some player is 'little' or 'kid' (the kid-safe check applies). */
  kids: boolean;
  /** The last game tool's `say`, the kid-safe fallback. */
  lastSay: string | null;
  /** Every game tool `say` of this turn, in order (the off-script guard's allowance). */
  says: string[];
  /** The open (or just started) game's prompt cues; empty means no off-script check. */
  cues: readonly string[];
  /** Runs the active game's next-prompt tool and returns its say; null when none or it failed. */
  advance: (() => Promise<string | null>) | null;
  /** An active game's previewed lines, by tool name: what each tool returns if called now (null: spoken for the model). */
  preview: Readonly<Record<string, string | null>>;
  /** The say of a previewed tool that ran this turn; a one-step reply must carry it. */
  previewedSay: string | null;
  /** Runs one of the active game's tools with no input and returns its say; null when none or it failed. */
  run: ((name: string) => Promise<string | null>) | null;
  /** Where the box goes after this turn (plan 42.8): a preset's new child conversation, or the parent its stream
   *  returns to once its game ended (stop_game or the timeout). Null: stay. */
  switchTo: string | null;
  /** The session start_game or play_again opened in this turn, or null (I-42.2-fix3: the lazy game_state's session). */
  started: GameSession | null;
  /** A tool closedOnceGameOpens would close that the game opened in this turn keeps instead (a reducer-less preset's
   *  own tools, show_picture guarded); null: closed. */
  reopen: ((name: string, tool: Tool) => Tool | null) | null;
  /** The start_game or play_again running in this turn, settled or not (I-42.2-fix8: a set_word in the same step as
   *  start_game ran first and was refused); null: none started. */
  starting: Promise<unknown> | null;
}

export function newGameTurnState(): GameTurnState {
  return { gameTurn: false, kids: false, lastSay: null, says: [], cues: [], advance: null, preview: {}, previewedSay: null, run: null, switchTo: null, started: null, reopen: null, starting: null };
}

/**
 * The session row as the box's `game` payload (E-9.1-e4), or null when it must not be sent: the row names no game at
 * all, or it would not satisfy the wire bounds. The wire has its own status words (the row's `active` goes out as
 * `playing`, never as `active`), the scores and the turn position are the row's own (`turn_index` is null once the
 * game is over -- there is no turn left to name), and the id is `game ?? preset_id`, because a reducer-less preset
 * stores its id in `preset_id`.
 */
function gamePayloadOf(session: GameSession): GamePayload | null {
  const game = session.game ?? session.presetId;
  if (game === null) return null;
  const parsed = GamePayloadSchema.safeParse({
    status: session.status === 'active' ? 'playing' : session.status,
    scores: session.scores,
    turn_index: session.status === 'ended' ? null : session.turnIndex,
    game,
  });
  return parsed.success ? parsed.data : null;
}

/** Pushes the row through the turn's bound `game` push (a device turn only; absent on the web), unless it names no
 *  game. The caller owns the cap check and the unchanged-payload dedup (`DeviceSessions.sendGame`). */
function pushGameState(opts: GameScopeOptions, session: GameSession, force = false): void {
  const payload = gamePayloadOf(session);
  if (payload !== null) opts.pushGame?.(payload, force);
}

/**
 * `game_status` is a read, so no commit follows it -- yet it is exactly the moment the person asked for the score, so
 * the box gets the row then too (E-9.1-e4), pushed with `force` so an unchanged scoreboard is still drawn. The row is
 * read back once, only after the tool returned; the tool keeps its exact shape (spread), and without a `pushGame` (the
 * web turn) the engine is returned untouched.
 */
function withGameStatusPush(
  engine: Record<string, Tool>, db: Db, userId: string, opts: GameScopeOptions,
): Record<string, Tool> {
  const status = engine.game_status;
  if (opts.pushGame === undefined || status?.execute === undefined) return engine;
  const execute = status.execute as (input: unknown, options: unknown) => Promise<unknown>;
  return {
    ...engine,
    game_status: {
      ...status,
      execute: async (input: unknown, options: unknown): Promise<unknown> => {
        const result = await execute(input, options);
        const row = await currentGame(db, userId, opts.conversationId, (opts.now ?? Date.now)()).catch(() => null);
        if (row !== null) pushGameState(opts, row, true);
        return result;
      },
    } as Tool,
  };
}

function hasKids(players: readonly Pick<Player, 'band'>[]): boolean {
  return players.some((player) => player.band !== 'grown');
}

/** Minutes since local midnight of `at` in `timeZone`. */
function localMinutes(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: resolveTimeZone(timeZone), hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(at));
  const value = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value('hour') * 60 + value('minute');
}

function clockMinutes(clock: string): number {
  const [hours, minutes] = clock.split(':').map(Number) as [number, number];
  return hours * 60 + minutes;
}

/** Whether `at` falls in the quiet window; a start after the end wraps midnight. */
function inQuietHours(quiet: GameSettings['quietHours'], timeZone: string, at: number): boolean {
  if (quiet === null) return false;
  const now = localMinutes(timeZone, at);
  const start = clockMinutes(quiet.start);
  const end = clockMinutes(quiet.end);
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** One server check: games off, quiet hours, then the daily limit (kids mode only). */
async function gameRefusal(
  db: Db, userId: string, settings: GameSettings, timeZone: string, now: number, game?: string,
): Promise<EngineRefusal | null> {
  if (!settings.enabled) return 'not_allowed';
  if (game !== undefined && !settings.allowedGames.includes(game)) return 'not_allowed';
  if (inQuietHours(settings.quietHours, timeZone, now)) return 'quiet_hours';
  if (!settings.kidsMode) return null;
  const used = await gameUsageToday(db, userId, { now, timeZone });
  return used >= settings.dailyLimitMinutes * 60 ? 'time_limit' : null;
}

/** The last finished game per conversation, in memory for play_again only; never stored. */
/** `game` is a game id or a preset id: play_again starts it again the way start_game would. */
const recentlyEnded = new Map<string, { game: string; players: Player[]; at: number }>();

export function rememberEnded(userId: string, conversationId: string, game: string, players: Player[], at: number): void {
  // Nothing outlives play_again's window: stale entries (and their player names) go on every write.
  for (const [key, ended] of recentlyEnded) if (at - ended.at > PLAY_AGAIN_WINDOW_MS) recentlyEnded.delete(key);
  recentlyEnded.set(`${userId}:${conversationId}`, { game, players, at });
}

/** How many ended games are remembered (tests read it). */
export function rememberedEndedCount(): number {
  return recentlyEnded.size;
}

/** Takes (and forgets) the game that ended moments ago in this conversation. */
export function takeEnded(userId: string, conversationId: string, now: number): { game: string; players: Player[] } | null {
  const key = `${userId}:${conversationId}`;
  const ended = recentlyEnded.get(key);
  recentlyEnded.delete(key);
  if (ended === undefined || now - ended.at > PLAY_AGAIN_WINDOW_MS) return null;
  return { game: ended.game, players: ended.players };
}

/**
 * One game move per turn: a second call of the game's own tools in the same turn
 * (the model calling simon_caught and simon_next together) gets the first move's
 * result instead of moving again. A move that failed (bad names, not your turn)
 * leaves the next call free.
 */
function oneMovePerTurn(tools: Record<string, Tool>): Record<string, Tool> {
  let moved: Promise<unknown> | null = null;
  return Object.fromEntries(Object.entries(tools).map(([name, entry]) => {
    const execute = entry.execute as ((input: unknown, options: unknown) => Promise<unknown>) | undefined;
    if (execute === undefined) return [name, entry];
    const once = async (input: unknown, options: unknown): Promise<unknown> => {
      const prior = moved;
      if (prior !== null) {
        const out = await prior.catch(() => null);
        if ((out as { ok?: unknown } | null)?.ok === true) return out;
      }
      const run = execute(input, options);
      moved = run;
      return run;
    };
    return [name, { ...entry, execute: once } as Tool];
  }));
}

/** Wraps tools so every result's `say` lands in the turn state. */
/** The tools that open a game in this turn: a lazy game_state waits for them. */
const STARTERS: ReadonlySet<string> = new Set(['start_game', 'play_again']);

function observeTools(tools: Record<string, Tool>, turn: GameTurnState): Record<string, Tool> {
  return Object.fromEntries(Object.entries(tools).map(([name, entry]) => {
    const execute = entry.execute;
    if (execute === undefined) return [name, entry];
    const observed = async (input: unknown, options: unknown): Promise<unknown> => {
      const running = (execute as (i: unknown, o: unknown) => Promise<unknown>)(input, options);
      if (STARTERS.has(name)) turn.starting = running.catch(() => undefined);
      const output: unknown = await running;
      const say = (output as { say?: unknown } | null)?.say;
      if (typeof say === 'string') {
        turn.lastSay = say;
        turn.says.push(say);
        if (Object.hasOwn(turn.preview, name)) turn.previewedSay = say;
      }
      return output;
    };
    return [name, { ...entry, execute: observed } as Tool];
  }));
}

export const GUARD_FALLBACK_SAY = "Let's keep playing!";

/** Letters and digits only, lower case: "Simon says, hop!" reads " simon says hop ". */
function words(text: string): string {
  return ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
}

function carries(reply: string, line: string): boolean {
  return words(reply).includes(words(line));
}

/** The previewed tool whose line the reply speaks; the longest wins (a catch's line ends with the next command). */
function spokenPreview(reply: string, preview: Readonly<Record<string, string | null>>): string | null {
  const spoken = Object.entries(preview).flatMap(([name, say]): Array<[string, string]> => (say !== null && carries(reply, say) ? [[name, say]] : [])).sort(([, a], [, b]) => b.length - a.length);
  return spoken[0]?.[0] ?? null;
}

type GuardJournal = (event: string, fields: Record<string, string | number>) => void;

/** A one-step turn's reply: a previewed line spoken with no tool runs that tool; a reply missing the tool's say becomes it
 *  (journaled only when the model said other words: a silent call is the path for a tool with no line). */
async function oneStepReply(text: string, turn: GameTurnState, journal: GuardJournal): Promise<string> {
  const run = turn.run;
  const spoken = turn.says.length === 0 && run !== null ? spokenPreview(text, turn.preview) : null;
  if (run !== null && spoken !== null) {
    const ran = await run(spoken);
    journal('v2.game_guard_replaced', { reason: 'no_tool', advanced: ran === null ? 0 : 1, count: 1 });
  }
  if (turn.previewedSay === null || carries(text, turn.previewedSay)) return text;
  if (words(text).trim() !== '') journal('v2.game_guard_replaced', { reason: 'one_step', count: 1 });
  return turn.previewedSay;
}

/** An off-script reply becomes the turn's last say, or with none the next prompt from the game's own tool. */
async function offScriptReply(reply: string, turn: GameTurnState, journal: GuardJournal): Promise<string> {
  if (!offScriptGameReply(reply, turn.says, turn.cues)) return reply;
  const given = [...turn.says];
  const advanced = given.length === 0 && turn.advance !== null ? await turn.advance() : null;
  journal('v2.game_guard_replaced', { reason: 'off_script', advanced: advanced === null ? 0 : 1, count: 1 });
  return advanced ?? guardOffScript(reply, given, turn.cues, GUARD_FALLBACK_SAY);
}

/**
 * The final reply of a game turn, checked before TTS and the save. In a
 * one-step turn the model speaks a previewed line beside its tool call: a
 * reply missing the tool's actual say (no words, or another line) becomes that
 * say, and a previewed line spoken with no tool call runs that tool, so the
 * round moves on exactly once. An
 * off-script reply (a prompt cue no tool gave this turn) is replaced by the
 * turn's last tool `say`; with none, the server runs the game's next-prompt tool
 * itself so the round moves on. In a kids' game a reply failing kidSafeText is
 * replaced by the last tool's `say`. The journal gets the reason class only.
 */
export async function guardGameReply(
  text: string, turn: GameTurnState, journal: GuardJournal,
): Promise<string> {
  const reply = await offScriptReply(await oneStepReply(text, turn, journal), turn, journal);
  if (!turn.kids) return reply;
  const verdict = kidSafeText(reply);
  if (verdict.ok) return reply;
  journal('v2.game_guard_replaced', { reason: verdict.reason, count: 1 });
  const fallback = turn.lastSay !== null && kidSafeText(turn.lastSay).ok ? turn.lastSay : GUARD_FALLBACK_SAY;
  return fallback;
}

interface GameScopeOptions {
  conversationId: string;
  /** The device's uuid on a device turn; null on web. */
  deviceId: string | null;
  timeZone: string;
  now?: () => number;
  /** Seed source for new games (tests pin it). */
  seed?: () => number;
  /** The `game` push (E-9.1-e4): the session row as the box's payload, after a write that moved the scoreboard and
   *  after `game_status` asked for it (`force`, which goes out even when the payload is unchanged). Bound on a device
   *  turn only; absent on the web, where nothing is sent. The caller owns the cap check and the send. */
  pushGame?: (payload: GamePayload, force: boolean) => void;
  /** A Games tile's game (turn_start.game): the turn's first model call is start_game, with this game. */
  start?: string;
  /** A game with a preset starts in its own child conversation (plan 42.8); the device turn moves the box along
   *  turn.switchTo. Off (web), every game plays in this conversation as before. */
  streams?: boolean;
}

export interface GameScope {
  mode: 'none' | 'paused' | 'active';
  /** The game tools in scope: engine controls and, when active, that game's own tools. */
  tools: Record<string, Tool>;
  turn: GameTurnState;
  /**
   * An active game whose tools preview their lines: `context` (a system section
   * for the turn) gives the model each line so it calls the tool and speaks the
   * line in one message (a tool with no line is spoken for it), and `stopWhen`
   * ends the loop once that tool returned a say (one model call,
   * voice-latency-rca root cause 2); a call that failed its input check gets
   * no say, so the model keeps a step to recover and the turn is never silent.
   * `prepareStep` makes the first model call call a move or a control: a reply
   * in words alone would be the model judging a guess or giving a command itself.
   * The context names the controls first, so stopping is never taken for a move.
   * A reducer-less preset's turn (plan 42.2) has its round note as `context`, presetStopWhen and no `prepareStep`.
   * A no-game turn that can open Pictionary has a null `context` and only the step forced after start_game (fix5).
   */
  oneStep?: { context: string | null;stopWhen: StopCondition<ToolSet>; prepareStep?: PrepareStepFunction<ToolSet> };
  /** An active game's preset instructions (plan 42.7), for the per-turn context next to the personality; or, the turn
   *  a reducer-less preset ended on quiet hours or the time limit, the one line that says so (gameEndedNote). */
  presetInstructions?: string;
  /** A stream's short parent summary (plan 42.8): the players' first names and age bands, nothing else. */
  parentSummary?: string;
  /** A reducer-less preset's tools (plan 42.9): of the normal tools, keepForActiveGame keeps exactly these too. */
  presetTools?: readonly string[];
  /** Pictionary's word in play (plan 42.2), or null: keepForActiveGame refuses a show_picture clue that names it. It
   *  may wait for a game_state call running in the same step, so a set_word beside a clue is seen. */
  secret?: () => string | null | Promise<string | null>;
  /** An active preset's verdict on the committed transcript (I-42.2-a6, Pictionary): commits it and returns the line
   *  for this turn's context, or null when nothing is in play. Called once per real turn before the model runs, never
   *  from speculative prep. */
  judge?: (transcript: string, signal?: AbortSignal) => Promise<string | null>;
  /** Counts a clue picture that is on screen in the preset's state (I-42.2-a9): keepForActiveGame calls it after a
   *  show_picture purpose clue succeeds. Never rejects. */
  clueShown?: () => Promise<void>;
  /** Tools registered for the turn but not offered to the model in its next step (I-42.2-fix3): a no-game turn's lazy
   *  game_state, until start_game opens a preset that plays with it. */
  hiddenTools?: () => readonly string[];
}

/** The first word of a name, punctuation stripped: "Maya-Rose Smith!" reads "Maya-Rose". */
function firstName(name: string): string {
  const [first = ''] = name.trim().split(/\s+/);
  return first.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/** Who Bob is playing with, for a stream's per-turn context: first names and bands only. */
function parentSummary(players: readonly Player[]): string {
  const who = players.map((player) => `${firstName(player.name)} (${player.band})`).join(', ');
  return `[Family] This game has its own chat. You are playing with: ${who || 'the family'}.`;
}

function openGameOf(session: GameSession): OpenGame {
  const { game, presetId, seed, players, turnIndex, scores, state, version } = session;
  return { game, presetId, status: session.status === 'paused' ? 'paused' : 'active', seed, players, turnIndex, scores, state, version };
}

function pick(tools: Record<string, Tool>, names: readonly string[]): Record<string, Tool> {
  return Object.fromEntries(names.filter((name) => tools[name] !== undefined).map((name) => [name, tools[name]!]));
}

/** Of the normal tools, an active game keeps only ACTIVE_GAME_KEEP, plus a reducer-less preset's own tools (plan 42.9). */
export function keepForActiveGame(tools: Record<string, Tool>, game?: Pick<GameScope, 'presetTools' | 'secret' | 'clueShown'> | null): Record<string, Tool> {
  const kept = pick(tools, [...ACTIVE_GAME_KEEP, ...(game?.presetTools ?? [])]);
  const secret = game?.secret;
  const show = kept.show_picture?.execute as ((input: { query: string; purpose: string }, options: unknown) => Promise<unknown>) | undefined;
  if (secret === undefined || show === undefined) return kept;
  const clueShown = game?.clueShown;
  const guarded = async (input: { query: string; purpose: string }, options: unknown): Promise<unknown> => {
    if (namesWord(input.query, await secret())) return { ok: false, reason: 'That picture names the word: show something that hints at it instead.' };
    const out = await show(input, options);
    // A clue counts when its picture is on screen (I-42.2-a9), never when it was only asked for.
    if (input.purpose === 'clue' && (out as { ok?: unknown } | null)?.ok === true) await clueShown?.();
    return out;
  };
  return { ...kept, show_picture: { ...kept.show_picture, execute: guarded } as Tool };
}

/** Whether `text` names `word`, any case, while it is in play: also as a simple plural ("boats") or inside a compound
 *  ("sailboat", "rain bow"). Both sides are compared with spaces and punctuation removed, so a near miss refuses a
 *  picture rather than show the word on screen. */
export function namesWord(text: string, word: string | null): boolean {
  const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const target = word === null ? '' : squash(word);
  return target !== '' && squash(text).includes(target);
}

/** A tool's answer once a game opened in this turn. */
export const CLOSED_IN_GAME = { refused: true, reason: 'game_active' } as const;

/** Tools offered before the model ran, that an active game would not offer,
 *  refuse once a game tool opens a game in the same turn. Keyed on
 *  `turn.gameTurn`, never on text. `open` names the tools an active game keeps. */
export function closedOnceGameOpens(
  tools: Record<string, Tool>, turn: GameTurnState | null, open: ReadonlySet<string> = new Set(),
): Record<string, Tool> {
  if (turn === null) return tools;
  let gatedAny = false;
  const gatedTools = Object.fromEntries(Object.entries(tools).map(([name, entry]) => {
    const execute = entry.execute;
    if (execute === undefined || open.has(name)) return [name, entry];
    gatedAny = true;
    const gated = async (input: unknown, options: unknown): Promise<unknown> => {
      if (!turn.gameTurn) return (execute as (i: unknown, o: unknown) => Promise<unknown>)(input, options);
      const kept = turn.reopen?.(name, entry)?.execute as ((i: unknown, o: unknown) => Promise<unknown>) | undefined;
      return kept === undefined ? CLOSED_IN_GAME : kept(input, options);
    };
    return [name, { ...entry, execute: gated } as Tool];
  }));
  // Nothing to close: the caller's own object, unchanged.
  return gatedAny ? gatedTools : tools;
}

/** Adds the time since the last game turn, unless the gap was a break. */
async function recordUsage(db: Db, userId: string, lastTurnAt: number, now: number, timeZone: string): Promise<void> {
  const gap = now - lastTurnAt;
  if (gap <= 0 || gap > USAGE_GAP_MS) return;
  await addGameUsage(db, userId, gap / 1000, { now, timeZone }).catch(() => undefined);
}

/** A game this turn plays (active, started, resumed or ended here): the reply guards apply. */
function openedHere(turn: GameTurnState, session: Pick<GameSession, 'game' | 'players'>): void {
  turn.gameTurn = true;
  turn.kids = hasKids(session.players);
  turn.cues = session.game === null ? [] : getGame(session.game)?.cues ?? [];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type NewSession = { deviceId: string | null; game: GameId | null; presetId?: string; players: Player[]; seed: number; state: unknown };

/** start_game's row: in this conversation, or with streams on a preset's game in a new child of it (plan 42.8). */
async function createSession(
  db: Db, userId: string, opts: GameScopeOptions, turn: GameTurnState, input: NewSession, at: number,
): Promise<GameSession> {
  const preset = opts.streams === true ? getPreset(input.presetId ?? input.game ?? '') : undefined;
  if (preset === undefined) return createGameSession(db, userId, { conversationId: opts.conversationId, ...input }, at);
  // A stream that just ended (stopped or timed out) hands its parent on: a new stream is never a grandchild.
  const parentConversationId = turn.switchTo ?? opts.conversationId;
  const started = await startPresetSession(db, userId, { parentConversationId, title: preset.title, ...input, presetId: preset.id }, at);
  // A shared space's conversation has no streams: the game plays in place, as a classic one.
  if (started === null) return createGameSession(db, userId, { conversationId: opts.conversationId, ...input }, at);
  turn.switchTo = started.childConversationId;
  return started.session;
}

/** Remembers an ended game for play_again; a stream's game is remembered under its parent too, where the box goes back. */
async function rememberStreamEnd(db: Db, userId: string, opts: GameScopeOptions, turn: GameTurnState, ending: GameSession, at: number): Promise<void> {
  // play_again replays it by its preset id when it has one (a reducer-less preset has nothing else), else its game.
  const replay = ending.presetId ?? ending.game;
  if (replay !== null) rememberEnded(userId, opts.conversationId, replay, ending.players, at);
  if (ending.presetId === null) return;
  turn.switchTo = await streamParent(db, userId, ending.conversationId);
  if (turn.switchTo !== null && replay !== null) rememberEnded(userId, turn.switchTo, replay, ending.players, at);
}

function bindEngine(db: Db, userId: string, opts: GameScopeOptions, turn: GameTurnState): EngineCallbacks {
  const now = opts.now ?? Date.now;
  let known: GameSession | null = null;
  return {
    current: async () => {
      known = await currentGame(db, userId, opts.conversationId, now());
      return known === null ? null : openGameOf(known);
    },
    settings: async () => {
      const settings = await getGameSettings(db, userId);
      return { allowedGames: settings.enabled ? settings.allowedGames : [], maxBand: settings.maxBand };
    },
    refusal: async () => gameRefusal(db, userId, await getGameSettings(db, userId), opts.timeZone, now()),
    create: async ({ game, presetId, players, seed, state }) => {
      try {
        const deviceId = opts.deviceId !== null && UUID.test(opts.deviceId) ? opts.deviceId : null;
        const preset = presetId === undefined ? {} : { presetId };
        known = await createSession(db, userId, opts, turn, { deviceId, game, ...preset, players, seed, state }, now());
        turn.started = known;
        openedHere(turn, known);
        pushGameState(opts, known);
        return openGameOf(known);
      } catch (error) {
        if (error instanceof GameConflictError) return 'conflict';
        throw error;
      }
    },
    pause: async (version) => {
      const write = known === null ? null : await pauseGame(db, userId, known.id, version);
      if (write?.ok !== true) return 'stale';
      pushGameState(opts, write.session);
      return openGameOf(write.session);
    },
    resume: async (version) => {
      const write = known === null ? null : await resumeGame(db, userId, known.id, version, now());
      if (write?.ok !== true) return 'stale';
      openedHere(turn, write.session);
      pushGameState(opts, write.session);
      return openGameOf(write.session);
    },
    end: async (version) => {
      if (known === null) return 'stale';
      const at = now();
      const ending = known;
      const write = await endGame(db, userId, ending.id, version, 'stopped', at);
      if (!write.ok) return 'stale';
      if (ending.status === 'active') await recordUsage(db, userId, ending.lastTurnAt, at, opts.timeZone);
      openedHere(turn, ending);
      // The ended row goes out before the parent lookup: the box draws the final score even if that read fails.
      pushGameState(opts, write.session);
      await rememberStreamEnd(db, userId, opts, turn, ending, at);
      return 'ok';
    },
    lastEnded: async () => takeEnded(userId, opts.conversationId, now()),
    newSeed: opts.seed ?? ((): number => randomInt(0, 2 ** 31 - 1)),
    preset: getPreset,
    presetIds,
  };
}

/** The running game's callbacks: every read re-checks the refusals and ends the game on one. */
function bindGame(
  db: Db, userId: string, opts: GameScopeOptions, session: GameSession & { game: GameId }, turn: GameTurnState,
): GameCallbacks<unknown> {
  const now = opts.now ?? Date.now;
  let known = session;
  const snapshot = (s: GameSession & { game: GameId }): GameSnapshot<unknown> => {
    const { game, seed, players, turnIndex, scores, state, version } = s;
    return { game, seed, players, turnIndex, scores, state, version };
  };
  return {
    current: async () => {
      const current = await currentGame(db, userId, opts.conversationId, now());
      if (current === null || current.id !== known.id || current.status !== 'active' || current.game === null) return null;
      known = { ...current, game: current.game };
      const refused = await gameRefusal(db, userId, await getGameSettings(db, userId), opts.timeZone, now(), current.presetId ?? current.game ?? undefined);
      if (refused !== null) {
        await endGame(db, userId, current.id, current.version, refused === 'not_allowed' ? 'stopped' : refused, now());
        throw new GameRefusedError(refused);
      }
      return snapshot(known);
    },
    commit: async (next) => {
      const at = now();
      const write = await commitGame(db, userId, known.id, next, at);
      if (!write.ok) throw new GameStaleError();
      await recordUsage(db, userId, known.lastTurnAt, at, opts.timeZone);
      // The ended RETURNING row has players: [], so the pre-write row is what play_again remembers. The push goes
      // first: a failed parent-conversation read must not keep the final score off the box (E-9.1-e4).
      const ending = known;
      known = { ...write.session, game: known.game };
      pushGameState(opts, known);
      if (next.ended === true) await rememberStreamEnd(db, userId, opts, turn, ending, at);
      return snapshot(known);
    },
    speaker: () => null,
  };
}

/** A no-game turn's line when the chat holds an ended game (I-42.2-fix10, prod haiku: "let's play Pictionary" in a
 *  thread with old rounds called no tool and reused an old hint): the state, not the thread, says what runs. */
export const NO_GAME_RUNNING = '[Games] No game is running right now: earlier games in this chat are over. To play, call start_game.';

/** No open game: start_game and list_games (play_again right after an end), or nothing when no game is playable. */
async function noGameScope(
  db: Db, userId: string, opts: GameScopeOptions, engine: Record<string, Tool>, turn: GameTurnState,
): Promise<GameScope> {
  // A stream whose game ended (the 24 h timeout, or stopped) sends the box back to its parent.
  if (opts.streams === true) turn.switchTo = await streamParent(db, userId, opts.conversationId);
  // With nothing this account could play (no game or preset registered,
  // games off, or none allowed that fits its bands) no game tool is offered,
  // so the turn's tool set stays exactly what it is without games. An allowed
  // reducer-less preset (slideshow, stories) is playable too (plan 42.9).
  if (registeredGames().length === 0 && presetIds().length === 0) return { mode: 'none', tools: {}, turn };
  // Read beside the settings; a failed read adds no line.
  const endedBefore = hasEndedGame(db, userId, opts.conversationId).catch(() => false);
  const settings = await getGameSettings(db, userId);
  if (!settings.enabled) return { mode: 'none', tools: {}, turn };
  const playable = allowedGames(settings).length > 0 || allowedPresets(settings, presetIds().map(getPreset)).length > 0;
  if (!playable) return { mode: 'none', tools: {}, turn };
  // play_again only right after the end: offered while the last game's players are still remembered.
  const ended = recentlyEnded.get(`${userId}:${opts.conversationId}`);
  const justEnded = ended !== undefined && (opts.now ?? Date.now)() - ended.at <= PLAY_AGAIN_WINDOW_MS;
  const names = justEnded ? [...NO_GAME_TOOLS, 'play_again'] : NO_GAME_TOOLS;
  const presets = allowedPresets(settings, presetIds().map(getPreset));
  const lazy = presets.some((preset) => preset.tools.includes('game_state')) ? lazyPresetState(db, userId, opts, turn) : undefined;
  const tools = { ...observeTools(pick(engine, names), turn), ...lazy?.tools };
  const hidden = lazy === undefined ? {} : { hiddenTools: lazy.hiddenTools, secret: lazy.secret };
  const over = await endedBefore ? { presetInstructions: NO_GAME_RUNNING } : {};
  const scope = tileStart({ mode: 'none', tools, turn, ...hidden, ...over }, opts.start, null, engine);
  if (lazy === undefined) return scope;
  const prepareStep = setsTheWordNext(turn, scope.oneStep?.prepareStep);
  // A spoken "let's play Pictionary": no context and no early stop, only the forced step after start_game.
  if (scope.oneStep === undefined) return { ...scope, oneStep: { context: null, stopWhen: () => false, prepareStep } };
  // A tile that opened a game_state preset (Pictionary) runs on after start_game until the word step and the first clue
  // ran, so both land in this turn; a reducer game's tile still ends on start_game's line.
  const ends = scope.oneStep.stopWhen;
  const stopWhen: StopCondition<ToolSet> = async (options) => (
    await ends(options) && (startedPreset(turn) === undefined || (options.steps.length >= 2 && forcedStep(turn, options.steps) === null))
  );
  return { ...scope, oneStep: { ...scope.oneStep, stopWhen, prepareStep } };
}

type StepCalls = ReadonlyArray<{ toolCalls: ReadonlyArray<{ toolName: string }>; toolResults?: ReadonlyArray<{ toolName: string; output?: unknown }> }>;

/**
 * The tools the next step is forced to after start_game opened a game_state preset (I-42.2-fix5, prod haiku: "let's
 * play Pictionary" ran start_game and stopped, promising a word it never set), or null. The step right after
 * start_game: the preset's tools (game_state, show_picture), so set_word lands. The step after that, when no clue
 * picture was shown since start_game (a refused one, naming the word, does not count): show_picture alone, so the first
 * clue lands too. Then Bob speaks.
 */
function forcedStep(turn: GameTurnState, steps: StepCalls): string[] | null {
  const started = startedPreset(turn);
  if (started === undefined) return null;
  const at = steps.findLastIndex((step) => step.toolCalls.some((call) => call.toolName === 'start_game'));
  if (at < 0) return null;
  if (at === steps.length - 1) return started.preset.tools.filter((name) => !PLAY_CONTROLS.includes(name));
  const clued = steps.slice(at + 1).some((step) => step.toolResults?.some((result) => (
    result.toolName === 'show_picture' && (result.output as { ok?: unknown } | undefined)?.ok !== false)) === true);
  return at === steps.length - 2 && !clued ? ['show_picture'] : null;
}

/** forcedStep as a required call with only those tools active; every other step is `inner`'s (a tile's start_game). */
function setsTheWordNext(turn: GameTurnState, inner: PrepareStepFunction<ToolSet> | undefined): PrepareStepFunction<ToolSet> {
  return (options) => {
    const forced = forcedStep(turn, options.steps);
    if (forced !== null) return { toolChoice: 'required', activeTools: forced };
    return inner?.(options) ?? {};
  };
}

/** The reducer-less preset start_game opened in this turn, when it plays with game_state; else undefined. */
function startedPreset(turn: GameTurnState): { session: GameSession; preset: NonNullable<ReturnType<typeof getPreset>> } | undefined {
  const session = turn.started;
  const preset = session === null || session.game !== null ? undefined : getPreset(session.presetId ?? '');
  return session === null || preset?.tools.includes('game_state') !== true ? undefined : { session, preset };
}

/**
 * A no-game turn's game_state (I-42.2-fix3): registered, so "let's play Pictionary" sets the word and shows the first
 * clue in the turn that starts it, but hidden from the model (hiddenTools) until start_game opens a preset that plays
 * with it. It binds at call time to the session start_game opened (a stream's child too); before that it refuses.
 * The preset's other tools (show_picture) stay open once the game opens, the clue guard on them (turn.reopen).
 */
function lazyPresetState(
  db: Db, userId: string, opts: GameScopeOptions, turn: GameTurnState,
): { tools: Record<string, Tool>; hiddenTools: () => readonly string[]; secret: GameScope['secret'] } {
  let bound: ReturnType<typeof bindPresetState> | undefined;
  let boundId: string | undefined;
  let stateTool: Tool | undefined;
  // Bound to the latest session start_game opened: a second start in the same turn rebinds.
  const binding = (): ReturnType<typeof bindPresetState> | undefined => {
    const started = startedPreset(turn);
    if (started !== undefined && started.session.id !== boundId) {
      boundId = started.session.id;
      bound = bindPresetState(db, userId, started.session, opts, started.preset.clueShown);
      stateTool = tracked(createGameStateTool(bound), bound.chain);
    }
    return bound;
  };
  const template = createGameStateTool({ read: async () => null, write: async () => undefined, band: () => 'little' });
  const game_state = {
    ...template,
    execute: async (input: unknown, options: unknown) => {
      // A set_word in the same step as start_game (c7): yield so every call of the step started, then wait for the start.
      if (binding() === undefined) {
        await new Promise<void>((resolve) => { setImmediate(resolve); });
        await turn.starting;
      }
      const execute = binding() === undefined ? undefined : stateTool?.execute as ((i: unknown, o: unknown) => Promise<unknown>) | undefined;
      if (execute === undefined) return { ok: false, reason: 'error', note: 'No picture game is running: call start_game first.' };
      return execute(input, options);
    },
  } as Tool;
  const guard: Pick<GameScope, 'secret' | 'clueShown'> = {
    secret: async () => binding()?.secret() ?? null,
    clueShown: async () => binding()?.clueShown(),
  };
  turn.reopen = (name, tool) => {
    const started = startedPreset(turn);
    if (started === undefined || name === 'game_state' || !started.preset.tools.includes(name)) return null;
    return keepForActiveGame({ [name]: tool }, { presetTools: [name], ...guard })[name] ?? null;
  };
  return { tools: observeTools({ game_state }, turn), hiddenTools: () => (startedPreset(turn) === undefined ? ['game_state'] : []), secret: guard.secret };
}

/**
 * Reads the conversation's non-ended game FIRST and returns the game tools in
 * scope. The caller composes the rest: every normal tool unless the mode is
 * 'active', and then only keepForActiveGame() of them.
 */
export async function resolveGameScope(db: Db, userId: string, opts: GameScopeOptions): Promise<GameScope> {
  const turn = newGameTurnState();
  const session = await currentGame(db, userId, opts.conversationId, (opts.now ?? Date.now)());
  const engine = withGameStatusPush(createEngineTools(bindEngine(db, userId, opts, turn)), db, userId, opts);
  if (session === null) return noGameScope(db, userId, opts, engine, turn);
  if (session.presetId === null) return openScope(db, userId, opts, session, engine, turn);
  return { ...await openScope(db, userId, opts, session, engine, turn), parentSummary: parentSummary(session.players) };
}

function openScope(
  db: Db, userId: string, opts: GameScopeOptions, session: GameSession, engine: Record<string, Tool>, turn: GameTurnState,
): GameScope | Promise<GameScope> {
  // A tile naming the running game just continues it; any other open game is switched in the tile's forced call.
  const tileSwitch = opts.start !== undefined && !(session.status === 'active' && session.game === opts.start);
  // A paused game guards nothing until resume_game or stop_game runs in this
  // turn: the turns between are normal conversation, never filtered as play.
  if (session.status === 'paused' || tileSwitch) {
    return tileStart({ mode: 'paused', tools: observeTools(pick(engine, PAUSED_GAME_TOOLS), turn), turn }, opts.start, session, engine);
  }
  if (session.game === null) return presetTurn(db, userId, opts, session, engine, turn);
  return activeScope(db, userId, opts, session, engine, turn);
}

/**
 * A reducer-less preset's turn (plan 42.9) has no game tool to commit, so the turn does what a reducer's tools do on
 * every move: the refusals are re-checked first (bindGame.current), ending the game on one, and then the turn is
 * committed unchanged, which moves last_turn_at (no auto-pause mid-story) and counts the time toward the daily limit.
 */
async function presetTurn(
  db: Db, userId: string, opts: GameScopeOptions, session: GameSession, engine: Record<string, Tool>, turn: GameTurnState,
): Promise<GameScope> {
  const at = (opts.now ?? Date.now)();
  const refused = await gameRefusal(db, userId, await getGameSettings(db, userId), opts.timeZone, at, session.presetId ?? undefined);
  if (refused !== null) {
    await endGame(db, userId, session.id, session.version, refused === 'not_allowed' ? 'stopped' : refused, at);
    const scope = await noGameScope(db, userId, opts, engine, turn);
    // A reducer game's tool says why it ended; here the model hears it once, in this turn's context.
    return refused === 'not_allowed' ? scope : { ...scope, presetInstructions: gameEndedNote(refused) };
  }
  const { version, state, turnIndex, scores } = session;
  const write = await commitGame(db, userId, session.id, { version, state, turnIndex, scores }, at);
  if (write.ok) {
    await recordUsage(db, userId, session.lastTurnAt, at, opts.timeZone);
    pushGameState(opts, write.session);
  }
  return activeScope(db, userId, opts, write.ok ? write.session : session, engine, turn);
}

/**
 * A Games tile's turn (live, prod model 2026-11-30: "Let's play Animal Riddles!" ran no tool and the model made up
 * riddles): still one model call, forced to start_game, whose game is always the tile's whatever the model passed;
 * the game's say is the reply (oneStepReply), so the reviewed pack speaks, never the model. A tile always ends with
 * its game running (live, row 39.4: Simon's tile over running riddles ran only stop_game): the forced call first ends
 * any other open game (its "Game over" unspoken), and the tile's own paused game is resumed instead.
 */
function tileStart(scope: GameScope, game: string | undefined, open: GameSession | null, engine: Record<string, Tool>): GameScope {
  const title = game === undefined ? undefined : getGame(game as GameId)?.title ?? getPreset(game)?.title;
  if (game === undefined || title === undefined) return scope;
  const resume = open?.status === 'paused' && open.game === game;
  const name = resume ? 'resume_game' : 'start_game';
  const tool = scope.tools[name];
  if (tool?.execute === undefined) return scope;
  const execute = tool.execute as (input: unknown, options: unknown) => Promise<unknown>;
  const stop = open === null || resume ? undefined : engine.stop_game?.execute as ((input: unknown, options: unknown) => Promise<unknown>) | undefined;
  const forced = resume ? tool : {
    ...tool,
    execute: async (input: unknown, options: unknown) => {
      if (stop !== undefined) await stop({}, options);
      return execute({ ...(input as object), game }, options);
    },
  } as Tool;
  scope.turn.preview = { [name]: null };
  return {
    ...scope,
    tools: { ...scope.tools, [name]: forced },
    oneStep: {
      context: [
        '[Game start]',
        `The player tapped the ${title} tile: call ${name}${resume ? '' : ` with game "${game}"`}. Its line is spoken for you: add no words.`,
      ].join('\n'),
      stopWhen: () => scope.turn.previewedSay !== null,
      prepareStep: ({ stepNumber }) => (stepNumber === 0 ? { toolChoice: { type: 'tool', toolName: name }, activeTools: [name] } : {}),
    },
  };
}

/**
 * game_state's store for one reducer-less preset session: reads the latest state and commits the next one at the
 * version it holds, through the same commitGame path presetTurn uses; a lost race rejects (GameStaleError).
 */
function bindPresetState(
  db: Db, userId: string, session: GameSession, opts: GameScopeOptions, clueShown: ((state: unknown) => unknown) | undefined,
): GameStateCallbacks & {
  secret(): Promise<string | null>; chain<T>(run: () => Promise<T>): Promise<T>; markJudged(): void; clueShown(): Promise<void>;
} {
  let current = session;
  // Set once the judge committed this turn's verdict: game_state then refuses guess (a7 round 6 counted twice).
  let judged = false;
  // The game_state calls of this turn, one after another (parallel calls in a step never race on the version), and the
  // tail a show_picture in the same step waits for before its check.
  let running: Promise<unknown> = Promise.resolve();
  const chain = <T>(run: () => Promise<T>): Promise<T> => {
    const next = running.then(run);
    running = next.catch(() => undefined);
    return next;
  };
  const write = async (next: unknown): Promise<void> => {
    const { version, turnIndex, scores } = current;
    const at = (opts.now ?? Date.now)();
    const written = await commitGame(db, userId, current.id, { version, state: next, turnIndex, scores }, at);
    if (written.ok) { current = written.session; return; }
    // Re-read, so a retry in the same turn writes at the newer version: by the session's own conversation (a stream's
    // child, where the lazy no-game path's opts.conversationId is the parent).
    current = await currentGame(db, userId, current.conversationId, at) ?? current;
    throw new GameStaleError();
  };
  return {
    chain,
    // On the chain, so a clue picture beside a set_word counts after it; a failed count is dropped (the picture shows).
    clueShown: () => chain(async () => {
      const next = clueShown?.(current.state);
      if (next !== undefined && next !== null) await write(next);
    }).catch(() => undefined),
    markJudged: () => { judged = true; },
    judged: () => judged,
    read: async () => current.state,
    write,
    secret: async () => {
      // Yield once, so every tool call of the step has started (a game_state set_word emitted after this show_picture
      // is chained by now), then wait for the chain. This relies on game turns using the non-streamed generate path,
      // where the SDK starts every tool call of a step in the same tick; a streamed step could start one later.
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      await running;
      const word = (current.state as { word?: unknown } | null)?.word;
      return typeof word === 'string' ? word : null;
    },
    band: () => current.players.reduce<Band>((low, player) => lowerBand(low, player.band), current.players[0]?.band ?? 'little'),
  };
}

/** The tool, its every run queued on `chain` behind the turn's earlier runs. */
function tracked(tool: Tool, chain: <T>(run: () => Promise<T>) => Promise<T>): Tool {
  const execute = tool.execute as (input: unknown, options: unknown) => Promise<unknown>;
  return { ...tool, execute: (input: unknown, options: unknown) => chain(() => execute(input, options)) } as Tool;
}

/** A reducer-less preset's active scope: the play controls, and game_state (plan 42.2) bound to this session when the
 *  preset names it; never one of the turn's normal tools. */
function presetScope(
  db: Db, userId: string, opts: GameScopeOptions, session: GameSession, engine: Record<string, Tool>, turn: GameTurnState,
  preset: ReturnType<typeof getPreset>,
): GameScope {
  const binding = preset?.tools.includes('game_state') === true ? bindPresetState(db, userId, session, opts, preset?.clueShown) : undefined;
  const own: Record<string, Tool> = binding === undefined ? {} : { game_state: tracked(createGameStateTool(binding), binding.chain) };
  const secret = binding === undefined ? {} : { secret: binding.secret, clueShown: binding.clueShown };
  const judge = binding === undefined || preset?.judge === undefined ? {} : { judge: judgeWith(binding, preset.judge) };
  // The round note (never the word) lets the model judge and act in one step (plan 42.2, eval 2026-12-02).
  const note = preset?.note?.(session.state) ?? null;
  const oneStep = note === null ? {} : { oneStep: { context: note, stopWhen: presetStopWhen } };
  // I-42.2-fix11: stop_game's say is the warm goodbye; Bob speaks it, not the model's own "stopping now" line.
  if (preset?.tools.includes('stop_game') === true) turn.preview = { stop_game: null };
  return { mode: 'active', tools: observeTools({ ...pick(engine, PLAY_CONTROLS), ...own }, turn), turn, presetTools: preset?.tools ?? [], ...secret, ...judge, ...oneStep };
}

/** What the model hears when the judge's read or commit failed: nothing was counted, so the guess is asked again. */
export const JUDGE_FAILED_LINE = 'Judge failed: ask them to guess again';

/** The scope's judge: on the binding's chain, reads the state, judges the transcript and commits the verdict, then
 *  marks the turn judged; a cancelled turn commits nothing, and a failed read or commit gives JUDGE_FAILED_LINE.
 *  Journals `v2.game_judge` (outcome correct/wrong/skipped and a closed reason only), never the guess or the word. */
function judgeWith(
  binding: ReturnType<typeof bindPresetState>, judge: NonNullable<NonNullable<ReturnType<typeof getPreset>>['judge']>,
): (transcript: string, signal?: AbortSignal) => Promise<string | null> {
  return (transcript, signal) => binding.chain(async () => {
    const state = await binding.read();
    const verdict = judge(state, transcript);
    if (verdict === null || signal?.aborted === true) {
      journal('v2.game_judge', { outcome: 'skipped', reason: verdict === null ? 'no_word' : 'aborted' });
      return null;
    }
    // A verdict always counts the guess, so it always writes.
    await binding.write(verdict.state as Parameters<typeof binding.write>[0]);
    binding.markJudged();
    journal('v2.game_judge', { outcome: verdict.outcome ?? 'wrong' });
    return verdict.line;
  }).catch((error) => {
    journal('v2.game_judge', { outcome: 'skipped', reason: error instanceof GameStaleError ? 'stale' : 'error' });
    return JUDGE_FAILED_LINE;
  });
}

/** An active game's scope: the engine controls, the game's tools and, when it previews them, the one-step context. */
function activeScope(
  db: Db, userId: string, opts: GameScopeOptions, session: GameSession, engine: Record<string, Tool>, turn: GameTurnState,
): GameScope {
  openedHere(turn, session);
  const game = session.game;
  const entry = game === null ? undefined : getGame(game);
  const own = entry === undefined || game === null ? {} : oneMovePerTurn(entry.definition.tools(bindGame(db, userId, opts, { ...session, game }, turn)));
  // The game's preset (plan 42.7) adds its instructions to the per-turn context; its tools are the registered game's
  // own plus the engine controls (apps/ai tests/game-presets.test.ts holds the preset's list to exactly that set).
  const preset = getPreset(session.presetId ?? game ?? '');
  const instructions = preset === undefined ? {} : { presetInstructions: preset.instructions };
  // A reducer-less preset (plan 42.9) plays with the engine controls and its own box tools, which keepForActiveGame
  // picks from the turn's normal tools by `presetTools`: nothing else.
  if (game === null) return { ...presetScope(db, userId, opts, session, engine, turn, preset), ...instructions };
  const tools = observeTools({ ...engine, ...own }, turn);
  const run = runWith(tools);
  turn.run = run;
  const advance = entry?.advance;
  turn.advance = advance === undefined || tools[advance] === undefined ? null : () => run(advance);
  const { seed, players, turnIndex, scores, state, version } = session;
  const snap = { game, seed, players, turnIndex, scores, state, version };
  const preview = entry?.definition.preview?.(snap) ?? {};
  turn.preview = Object.fromEntries(Object.entries(preview).filter(([name]) => own[name] !== undefined));
  if (Object.keys(turn.preview).length === 0) return { mode: 'active', tools, turn, ...instructions };
  return {
    mode: 'active', tools, turn, ...instructions,
    oneStep: {
      context: oneStepContext(turn.preview, entry?.definition.note?.(snap) ?? null), stopWhen: () => turn.previewedSay !== null,
      prepareStep: firstCallsAMove([...Object.keys(own), ...PLAY_CONTROLS, ...ACTIVE_GAME_KEEP]),
    },
  };
}

/**
 * A play turn's first model call must call a tool, and only a move or a control
 * (never start_game or play_again): words alone would be the model judging a
 * guess or giving a command itself. Later steps are free.
 */
function firstCallsAMove(names: readonly string[]): PrepareStepFunction<ToolSet> {
  return ({ stepNumber }) => (stepNumber === 0 ? { toolChoice: 'required', activeTools: [...names] } : {});
}

/**
 * The menu line for PLAY_CONTROLS, first: a menu of the moves alone made leaving the game a move (live, prod model:
 * "stop the game" ran riddle_hint, "I'm done" riddle_skip); listed after the moves it still lost to riddle_skip.
 */
const CONTROLS_LINE = '- stop_game, pause_game, game_status: when they are done playing, want a break or ask for the score; call it and add no words.';

/** The system section of a one-step game turn: the controls, then the tools' lines, known before the call. */
function oneStepContext(preview: Readonly<Record<string, string | null>>, note: string | null): string {
  return [
    '[Game turn]',
    'You already know what the game tools return. Reply in ONE message: call the tool that fits what the player just said and, in that same message, speak its line exactly as written below. Do not wait for the tool result. Call exactly one game tool. A tool marked "spoken for you" has its line read out by the game: call it and add no words.',
    CONTROLS_LINE,
    ...Object.entries(preview).map(([name, say]) => (say === null ? `- ${name}: spoken for you` : `- ${name} returns: ${say}`)),
    ...(note === null ? [] : [`Game note: ${note}`]),
  ].join('\n');
}

/** Runs one of a game's tools with no input (the guard's advance, or a previewed line spoken without its tool) and keeps its say when it succeeded. */
function runWith(tools: Record<string, Tool>): (name: string) => Promise<string | null> {
  return async (name) => {
    const execute = tools[name]?.execute as ((input: unknown, options: unknown) => Promise<unknown>) | undefined;
    if (execute === undefined) return null;
    try {
      const output = await execute({}, { toolCallId: 'game-guard-advance', messages: [] }) as { ok?: unknown; say?: unknown } | null;
      return output?.ok === true && typeof output.say === 'string' ? output.say : null;
    } catch {
      return null;
    }
  };
}
