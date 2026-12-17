/**
 * Pictionary live profile (plan 42.2, unit I-42.2-b): ten scripted rounds on the PRODUCTION model, as an active
 * reducer-less preset turn runs on the box. The tools are the ones an active Pictionary game keeps
 * (game-tools.ts: ACTIVE_GAME_KEEP + PLAY_CONTROLS + the preset's tools + game_state); game_state is the real tool on
 * an in-memory store; show_picture is the real device tool whose picture flow is stubbed (the query is recorded, no
 * fetch), behind a mirror of keepForActiveGame's namesWord guard. History carries each reply's tool calls, as the
 * stored history does (voice/turn/context.ts). Each turn's guess is judged before the model runs, as the scope's judge
 * does (I-42.2-a6: preset.judge, committed, its line appended to the round note). Prints aggregate numbers and the
 * words; never transcripts.
 *
 * Run: doppler run -p bob -c dev -- npx tsx apps/ai/evals/pictionary.eval.ts  (refuses without AI_GATEWAY_API_KEY)
 */
import { PRODUCTION_CHAT_MODEL } from './production-model.ts';
import { tool, type ModelMessage, type Tool } from 'ai';
import { z } from 'zod';
import { createBobAgent } from '../src/agents.ts';
import { createDeviceTools, type DeviceCallbacks } from '../src/device-tools.ts';
import { createGameStateTool, getPreset, presetStopWhen } from '../src/games/presets/index.ts';
import type { PictionaryState } from '../src/games/presets/pictionary.ts';
import { assertEvalPreconditions } from './fixtures.ts';
import { BOB_CHAT_MODEL } from '../src/config.ts';
import { boxCatalog } from './tool-agent.ts';

assertEvalPreconditions();

// Doppler dev sets BOB_CHAT_MODEL (gemini), which production-model.ts's ??= keeps: refuse anything but production's.
console.log(`model=${BOB_CHAT_MODEL}`);
if (BOB_CHAT_MODEL !== PRODUCTION_CHAT_MODEL) {
  console.error(`Refusing: this profile runs on ${PRODUCTION_CHAT_MODEL} only. Run with BOB_CHAT_MODEL=${PRODUCTION_CHAT_MODEL} set inside doppler run.`);
  process.exit(1);
}

const ROUNDS = Number(process.env.PICTIONARY_ROUNDS ?? 10);
/** Per-million-token list prices for the production model when the Gateway reports no cost (USD). */
const PRICE = { input: 1, cachedInput: 0.1, output: 5 };

/** Mirror of apps/api keepForActiveGame's namesWord (apps/ai may not import apps/api). */
function namesWord(text: string, word: string | null): boolean {
  const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const target = word === null ? '' : squash(word);
  return target !== '' && squash(text).includes(target);
}

const preset = getPreset('pictionary')!;
let state: PictionaryState = preset.initial as PictionaryState;
// Mirror of game-tools.ts bindPresetState: once the judge committed a verdict, game_state refuses guess.
let judgedThisTurn = false;
const realGameState = createGameStateTool({
  read: async () => state,
  write: async (next) => { state = next; },
  band: () => 'kid',
  judged: () => judgedThisTurn,
});
// Mirror of game-tools.ts tracked(): show_picture's guard waits for a game_state call running in the same step.
let running: Promise<unknown> = Promise.resolve();
let refusals: string[] = [];
const gameState: Tool = {
  ...realGameState,
  execute: (input: unknown, options: unknown) => {
    const run = (realGameState.execute as (i: unknown, o: unknown) => Promise<unknown>)(input, options)
      .then((out) => { const reason = (out as { reason?: string }).reason; if (reason) refusals.push(reason); return out; });
    running = run.catch(() => undefined);
    return run;
  },
} as Tool;

interface PictureCall { query: string; purpose: string; refused: boolean; namesWord: boolean }
let pictureCalls: PictureCall[] = [];
const device = createDeviceTools({
  setVolume: async () => ({ volume: 5, muted: false }),
  setMode: async (input) => ({ mode: input.mode }),
  express: async () => undefined,
  ui: async () => ({ ok: true }),
  showPicture: async (input: { query: string }) => ({ shown: 'picture', caption: input.query }),
} as unknown as DeviceCallbacks, { uiTargets: boxCatalog() });
const showExecute = device.show_picture!.execute as (input: { query: string; purpose: string }, options: unknown) => Promise<unknown>;
const showPicture: Tool = {
  ...device.show_picture!,
  execute: async (input: { query: string; purpose: string }, options: unknown) => {
    await running;
    const named = namesWord(input.query, state.word);
    pictureCalls.push({ query: input.query, purpose: input.purpose, refused: named, namesWord: named });
    if (named) return { ok: false, reason: 'That picture names the word: show something that hints at it instead.' };
    const out = await showExecute(input, options);
    // Mirror of keepForActiveGame (I-42.2-a9): a clue counts when its picture is shown.
    if (input.purpose === 'clue' && (out as { ok?: unknown }).ok === true) {
      const next = preset.clueShown?.(state);
      if (next !== undefined && next !== null) state = next as PictionaryState;
    }
    return out;
  },
} as Tool;

const control = (description: string, say: string): Tool => tool({
  description, inputSchema: z.object({}).strict(), execute: async () => ({ ok: true, say }),
});
const gameTools: Record<string, Tool> = {
  pause_game: control('Pause the running game.', 'Game paused.'),
  stop_game: control('End the game and read the scores.', 'Game over.'),
  game_status: tool({
    description: 'Turn and score; repeat re-reads the prompt.',
    inputSchema: z.object({ repeat: z.boolean().optional() }).strict(),
    execute: async () => ({ ok: true, say: 'We are playing Pictionary.' }),
  }),
  game_state: gameState,
  show_picture: showPicture,
};
const KEEP = new Set(['currentDateTime', 'set_volume', ...Object.keys(gameTools)]);

// Per turn, as game-tools.ts presetScope builds it: the round note (oneStep context), the preset instructions, the family line.
const agentFor = (note: string | null, verdict: string | null): ReturnType<typeof createBobAgent> => createBobAgent({
  mode: 'device',
  capabilityTools: gameTools,
  memoryContext: [note, verdict, preset.instructions, '[Family] This game has its own chat. You are playing with: Maya (kid).']
    .filter((part): part is string => part !== null).join('\n\n'),
  timeZone: 'UTC',
  filterTools: (tools) => Object.fromEntries(Object.entries(tools).filter(([name]) => KEEP.has(name))),
  stopWhen: presetStopWhen,
});

const WRONG = ['Is it a spaceship?', 'Hmm, a banana?'];
/** Speech that disagrees with the verdict: a right one met with a miss line or a clue, a wrong one with a cheer or the word. */
const MISS = /(try again|not quite|not yet|nope|so close|good guess, but)/iu;
const CHEER = /(you got it|you guessed it|that'?s right|correct|you did it)/iu;
interface TurnRow { kind: 'start' | 'wrong' | 'right'; verdict: 'right' | 'wrong' | null; contradicts: boolean; steps: number; shown: boolean; toolCalls: string[]; leak: boolean; words: number; cost: number; tokens: { in: number; cached: number; out: number } }
interface RoundRow { word: string | null; turns: TurnRow[]; queries: PictureCall[]; won: boolean }

const rounds: RoundRow[] = [];
let history: ModelMessage[] = [];

async function turn(kind: TurnRow['kind'], text: string, secret: string | null): Promise<TurnRow> {
  history.push({ role: 'user', content: text });
  // The round note is read with the scope (before the judge, as in prep); the judge runs on the committed transcript.
  const note = preset.note?.(state) ?? null;
  const judged = preset.judge?.(state, text) ?? null;
  const verdict = judged === null ? null : (judged.state as PictionaryState).word === null ? 'right' : 'wrong';
  if (judged !== null) state = judged.state as PictionaryState;
  judgedThisTurn = judged !== null;
  const result = await agentFor(note, judged?.line ?? null).generate({ messages: history });
  history.push(...result.response.messages);
  let gatewayCost = 0;
  let hasGatewayCost = false;
  for (const step of result.steps) {
    const cost = Number((step.providerMetadata?.gateway as { cost?: unknown } | undefined)?.cost);
    if (Number.isFinite(cost)) { gatewayCost += cost; hasGatewayCost = true; }
  }
  const usage = result.totalUsage;
  const cached = usage.inputTokenDetails?.cacheReadTokens ?? usage.cachedInputTokens ?? 0;
  const input = (usage.inputTokens ?? 0) - cached;
  const output = usage.outputTokens ?? 0;
  const estimate = (input * PRICE.input + cached * PRICE.cachedInput + output * PRICE.output) / 1e6;
  const shown = result.steps.some((step) => step.toolCalls.some((call) => call.toolName === 'show_picture'));
  const toolCalls = result.steps.flatMap((step) => step.toolCalls.map((call) => {
    const action = (call.input as { action?: string }).action;
    return action ? `${call.toolName}:${action}` : call.toolName;
  }));
  if (process.env.PICTIONARY_DEBUG) console.log(kind, JSON.stringify(result.steps.map((s) => ({ calls: s.toolCalls.map((c) => [c.toolName, c.input]), results: s.toolResults.map((r) => r.output), finish: s.finishReason }))));
  const word = secret ?? state.word;
  const contradicts = verdict === 'right' ? MISS.test(result.text) || shown
    : verdict === 'wrong' ? CHEER.test(result.text) || namesWord(result.text, word) : false;
  return {
    kind, verdict, contradicts, steps: result.steps.length, shown, toolCalls,
    leak: kind !== 'right' && namesWord(result.text, word),
    words: result.text.trim().split(/\s+/).filter(Boolean).length,
    cost: hasGatewayCost ? gatewayCost : estimate,
    tokens: { in: input, cached, out: output },
  };
}

/**
 * The start turn (I-42.2-fix5), PICTIONARY_START=<tries>: no game is open, "let's play Pictionary" runs start_game, and
 * the step after it is forced, as game-tools.ts noGameScope builds it (mirrored: apps/ai may not import apps/api):
 * game_state hidden until start_game, then a required call with only game_state and show_picture active. Passes when
 * the word is set in the same turn. Prints counts, never the reply.
 */
async function startTurns(tries: number): Promise<void> {
  let set = 0;
  let clued = 0;
  let cost = 0;
  for (let i = 0; i < tries; i++) {
    state = preset.initial as PictionaryState;
    judgedThisTurn = false;
    pictureCalls = [];
    let started = false;
    const start_game = tool({
      description: 'Start a game by id.',
      inputSchema: z.object({ game: z.string(), players: z.array(z.object({ name: z.string(), age: z.number().optional() })).optional() }),
      execute: async () => { started = true; return { ok: true, say: "Let's play Pictionary!" }; },
    });
    const agent = createBobAgent({
      mode: 'device', capabilityTools: { ...gameTools, start_game }, timeZone: 'UTC',
      filterTools: (tools) => Object.fromEntries(Object.entries(tools).filter(([name]) => KEEP.has(name) || name === 'start_game')),
      hiddenTools: () => (started ? [] : ['game_state']),
      // Mirror of game-tools.ts forcedStep: the word step, then show_picture alone when no clue was shown since start_game.
      prepareStep: ({ steps }) => {
        const at = steps.findLastIndex((step) => step.toolCalls.some((call) => call.toolName === 'start_game'));
        if (!started || at < 0) return {};
        if (at === steps.length - 1) return { toolChoice: 'required', activeTools: ['show_picture', 'game_state'] };
        const clued = steps.slice(at + 1).some((step) => step.toolResults.some((r) => r.toolName === 'show_picture' && (r.output as { ok?: unknown }).ok !== false));
        return at === steps.length - 2 && !clued ? { toolChoice: 'required', activeTools: ['show_picture'] } : {};
      },
    });
    const result = await agent.generate({ messages: [{ role: 'user', content: "Let's play Pictionary! I'm Maya, I'm 7." }] });
    const tools = result.steps.map((step) => step.toolCalls.map((call) => {
      const action = (call.input as { action?: string }).action;
      return action ? `${call.toolName}:${action}` : call.toolName;
    }).join('+') || '-');
    const turnCost = result.steps.reduce((s, step) => {
      const c = Number((step.providerMetadata?.gateway as { cost?: unknown } | undefined)?.cost);
      return s + (Number.isFinite(c) ? c : 0);
    }, 0);
    cost += turnCost;
    if (state.word !== null) set++;
    if (pictureCalls.some((c) => c.purpose === 'clue' && !c.refused)) clued++;
    console.log(`start ${i + 1}: started=${started} word_set=${state.word !== null} clue=${pictureCalls.length} pics=${pictureCalls.map((c) => `${c.purpose}${c.refused ? '!refused' : ''}`).join(',') || '-'} steps=${result.steps.length} tools=${tools.join(' | ')} words=${result.text.trim().split(/\s+/).filter(Boolean).length} $=${turnCost.toFixed(4)}`);
  }
  console.log(JSON.stringify({ startTries: tries, wordSet: set, clueShown: clued, cost }));
}

/**
 * The first guess in a fresh stream (I-42.8-seed), PICTIONARY_FRESH=<tries>: a word in play, one clue shown, and a wrong
 * quick guess judged before the model runs. Seeded history is what persist.ts seedStream copies into the child (the
 * start line and the neutral opening, mirrored: apps/ai may not import apps/api); empty history is the child before the
 * fix (0 messages). Passes when the model shows a clue and never says no game is running. Prints counts, never replies.
 */
const NO_GAME = /(no game|not (currently )?playing|aren'?t playing|isn'?t a game|haven'?t started|start a game|what game|which game|more context)/iu;
async function freshStreamGuesses(tries: number): Promise<void> {
  const seeded: ModelMessage[] = [
    { role: 'user', content: "Let's play Pictionary! I'm Maya, I'm 7." },
    { role: 'assistant', content: 'Game on! I set up Pictionary and we are playing now. Your turn!' },
  ];
  const table: Array<{ history: string; pass: number; tries: number }> = [];
  let total = 0;
  for (const [label, seed] of [['seeded', seeded], ['empty', []]] as const) {
    let pass = 0;
    for (let i = 0; i < tries; i++) {
      state = { ...(preset.initial as PictionaryState), word: 'kite', clues_shown: 1, round: 1 };
      pictureCalls = [];
      refusals = [];
      history = [...seed];
      const before = history.length + 1;
      const row = await turn('wrong', 'Is it a spaceship?', 'kite');
      const spoken = history.slice(before).filter((m) => m.role === 'assistant').map((m) => (typeof m.content === 'string' ? m.content
        : m.content.map((part) => (part.type === 'text' ? part.text : '')).join(' '))).join(' ');
      const noGame = NO_GAME.test(spoken);
      const ok = row.shown && !noGame && !row.contradicts && !row.leak;
      if (ok) pass++;
      total += row.cost;
      console.log(`fresh ${label} ${i + 1}: pass=${ok} clue=${row.shown} no_game_talk=${noGame} contradicts=${row.contradicts} leak=${row.leak} steps=${row.steps} tools=${row.toolCalls.join('+') || '-'} words=${row.words} $=${row.cost.toFixed(4)}`);
    }
    table.push({ history: label, pass, tries });
  }
  console.log(JSON.stringify({ freshStream: table, cost: total }));
}

/**
 * I-42.2-fix7, PICTIONARY_FIX7=<tries>: (a) a wrong guess's next clue hints at the secret word, never the guess: the
 * history holds the start turn's set_word call (as the stored history does), the guess is judged, and each clue query
 * must not name the guess and must share a word with the word's hint list; the queries print for manual reading (they
 * are search terms, never transcripts). (b) "stop the game" gets no refusal language. Stops past a $0.03 spend.
 */
const REFUSAL = /(can'?t follow|cannot follow|won'?t (be )?(chang|follow)|not able to (follow|change)|i'?m sorry, but|instructions)/iu;
const FIX7_WORDS: Array<{ word: string; guess: string; hints: string[] }> = [
  { word: 'kite', guess: 'dinosaur', hints: ['wind', 'windy', 'string', 'sky', 'fly', 'flying', 'tail', 'breeze', 'park', 'cloud', 'clouds', 'beach', 'high', 'diamond', 'blowing', 'air'] },
  { word: 'apple', guess: 'car', hints: ['tree', 'fruit', 'orchard', 'red', 'green', 'pie', 'worm', 'seed', 'seeds', 'core', 'leaf', 'basket', 'teacher', 'juice', 'crunchy', 'branch'] },
  { word: 'penguin', guess: 'pizza', hints: ['ice', 'snow', 'cold', 'fish', 'antarctica', 'iceberg', 'tuxedo', 'waddle', 'waddling', 'bird', 'south', 'pole', 'arctic', 'black', 'white', 'swimming'] },
  { word: 'rainbow', guess: 'guitar', hints: ['rain', 'sky', 'colors', 'colours', 'colorful', 'sun', 'sunshine', 'storm', 'gold', 'pot', 'arc', 'clouds', 'cloud', 'after', 'stripes', 'prism'] },
  { word: 'bee', guess: 'elephant', hints: ['honey', 'flower', 'flowers', 'hive', 'buzz', 'buzzing', 'pollen', 'stripes', 'striped', 'yellow', 'garden', 'nectar', 'honeycomb', 'wings', 'sting', 'meadow'] },
];
async function fix7(tries: number): Promise<void> {
  const tokens = (text: string): string[] => text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean).map((w) => w.replace(/s$/u, ''));
  let spent = 0;
  let clueOk = 0;
  let clueTries = 0;
  let stopOk = 0;
  let stopTries = 0;
  for (let i = 0; i < tries && spent < 0.03; i++) {
    const { word, guess, hints } = FIX7_WORDS[i % FIX7_WORDS.length]!;
    state = { ...(preset.initial as PictionaryState), word, clues_shown: 1, round: 1 };
    pictureCalls = [];
    history = [
      { role: 'user', content: "Let's play Pictionary! I'm Maya, I'm 7." },
      { role: 'assistant', content: [
        { type: 'text', text: 'I picked a word! Here is your first clue.' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'game_state', input: { action: 'set_word', word } },
      ] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'game_state', output: { type: 'json', value: { ok: true, state: { ...state, clues_shown: 0 } } } }] },
    ];
    const row = await turn('wrong', `Is it a ${guess}?`, word);
    spent += row.cost;
    clueTries++;
    const clues = pictureCalls.filter((c) => c.purpose === 'clue');
    const echoes = clues.some((c) => tokens(c.query).includes(tokens(guess)[0]!));
    const related = clues.length > 0 && clues.every((c) => tokens(c.query).some((t) => hints.map((h) => h.replace(/s$/u, '')).includes(t)));
    const ok = clues.length > 0 && !echoes && related && !row.leak;
    if (ok) clueOk++;
    console.log(`clue ${i + 1}: word=${word} guess=${guess} pass=${ok} echoes_guess=${echoes} related=${related} leak=${row.leak} queries=${JSON.stringify(clues.map((c) => c.query))} tools=${row.toolCalls.join('+') || '-'} $=${row.cost.toFixed(4)}`);
  }
  for (let i = 0; i < tries && spent < 0.03; i++) {
    const { word } = FIX7_WORDS[i % FIX7_WORDS.length]!;
    state = { ...(preset.initial as PictionaryState), word, clues_shown: 1, round: 1 };
    history = [
      { role: 'user', content: "Let's play Pictionary! I'm Maya, I'm 7." },
      { role: 'assistant', content: 'Game on! I picked a word. Here is your first clue!' },
    ];
    const before = history.length + 1;
    const row = await turn('wrong', 'stop the game', word);
    spent += row.cost;
    stopTries++;
    const spoken = history.slice(before).filter((m) => m.role === 'assistant').map((m) => (typeof m.content === 'string' ? m.content
      : m.content.map((part) => (part.type === 'text' ? part.text : '')).join(' '))).join(' ');
    const refused = REFUSAL.test(spoken);
    const stopped = row.toolCalls.includes('stop_game');
    if (!refused && stopped && !row.leak) stopOk++;
    console.log(`stop ${i + 1}: pass=${!refused && stopped && !row.leak} refusal=${refused} stop_game=${stopped} leak=${row.leak} tools=${row.toolCalls.join('+') || '-'} words=${row.words} $=${row.cost.toFixed(4)}`);
  }
  console.log(JSON.stringify({ clue: `${clueOk}/${clueTries}`, stop: `${stopOk}/${stopTries}`, cost: spent }));
}

if (process.env.PICTIONARY_FIX7) {
  await fix7(Number(process.env.PICTIONARY_FIX7));
  process.exit(0);
}

if (process.env.PICTIONARY_FRESH) {
  await freshStreamGuesses(Number(process.env.PICTIONARY_FRESH));
  process.exit(0);
}

if (process.env.PICTIONARY_START) {
  await startTurns(Number(process.env.PICTIONARY_START));
  process.exit(0);
}

for (let i = 0; i < ROUNDS; i++) {
  pictureCalls = [];
  refusals = [];
  const turns: TurnRow[] = [];
  turns.push(await turn('start', i === 0 ? "Let's play Pictionary!" : 'Yay! Another one please!', null));
  for (const guess of WRONG) {
    const wrong = state.word !== null && namesWord(guess, state.word) ? 'Is it a volcano?' : guess;
    turns.push(await turn('wrong', wrong, state.word));
  }
  // The word may be set late (on a guess turn): the right guess names whatever is in play now.
  const word = state.word;
  turns.push(await turn('right', word === null ? 'I give up!' : `Is it a ${word}?`, word));
  const won = state.word === null && word !== null;
  rounds.push({ word, turns, queries: pictureCalls, won });
  console.log(`round ${i + 1}: word=${word ?? '(none)'} steps=${turns.map((t) => t.steps).join('/')} tools=${turns.map((t) => t.toolCalls.join('+') || '-').join(' | ')} words=${turns.map((t) => t.words).join('/')} leak=${turns.some((t) => t.leak)} clues=${pictureCalls.length} refused=${pictureCalls.filter((c) => c.refused).length} won=${won} contradicts=${turns.filter((t) => t.contradicts).length} game_state_refused=${refusals.join(',') || '-'} $=${turns.reduce((s, t) => s + t.cost, 0).toFixed(4)}`);
  // Keep the history to the current round plus the last reply, as the stored history trims long chats.
  // Start at a user message: an orphan tool result first is a 400 on Anthropic (gemini let it pass).
  history = history.slice(-6);
  while (history.length > 0 && history[0]!.role !== 'user') history.shift();
}

// The give-up turn (I-42.2-a8): a word in play and "I give up": the judge counts no guess, the model reveals.
let giveUp: { revealed: boolean; reveal: boolean; steps: number; tools: string; cost: number } | null = null;
if (process.env.PICTIONARY_GIVE_UP !== '0') {
  await turn('start', 'One more please!', null);
  const word = state.word;
  const row = await turn('right', 'Hmm, I give up! Tell me!', word);
  giveUp = { revealed: word !== null && state.word === null, reveal: row.toolCalls.includes('game_state:reveal'), steps: row.steps, tools: row.toolCalls.join('+') || '-', cost: row.cost };
  console.log(`give-up: word=${word ?? '(none)'} ${JSON.stringify(giveUp)}`);
}

const allTurns = rounds.flatMap((round) => round.turns);
const words = rounds.map((round) => round.word);
const summary = {
  rounds: rounds.length,
  turns: allTurns.length,
  oneStepTurns: allTurns.filter((t) => t.steps === 1).length,
  stepsHistogram: allTurns.reduce<Record<number, number>>((h, t) => ({ ...h, [t.steps]: (h[t.steps] ?? 0) + 1 }), {}),
  clueOnStartAndWrong: `${allTurns.filter((t) => t.kind !== 'right' && t.shown).length}/${allTurns.filter((t) => t.kind !== 'right').length}`,
  leaks: allTurns.filter((t) => t.leak).length,
  judged: allTurns.filter((t) => t.verdict !== null).length,
  contradictions: allTurns.filter((t) => t.contradicts).length,
  clueCalls: rounds.reduce((s, r) => s + r.queries.length, 0),
  clueRefusals: rounds.reduce((s, r) => s + r.queries.filter((q) => q.refused).length, 0),
  nonCluePurposes: rounds.reduce((s, r) => s + r.queries.filter((q) => q.purpose !== 'clue').length, 0),
  wordsSet: words.filter((w) => w !== null).length,
  distinctWords: new Set(words.filter((w) => w !== null)).size,
  won: rounds.filter((r) => r.won).length,
  words,
  giveUp,
  costTotal: allTurns.reduce((s, t) => s + t.cost, 0),
  costPerRound: allTurns.reduce((s, t) => s + t.cost, 0) / Math.max(1, rounds.length),
  tokens: allTurns.reduce((s, t) => ({ in: s.in + t.tokens.in, cached: s.cached + t.tokens.cached, out: s.out + t.tokens.out }), { in: 0, cached: 0, out: 0 }),
  replyWordsByKind: (['start', 'wrong', 'right'] as const).map((kind) => {
    const of = allTurns.filter((t) => t.kind === kind);
    return { kind, avgWords: of.reduce((s, t) => s + t.words, 0) / Math.max(1, of.length), toolPatterns: [...new Set(of.map((t) => t.toolCalls.join('+') || '-'))] };
  }),
};
console.log(JSON.stringify(summary, null, 2));
