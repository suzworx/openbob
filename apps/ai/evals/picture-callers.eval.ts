/**
 * show_picture callers profile (plan 42.4, unit I-42.4-e): does the PRODUCTION model reach for the one show-a-picture
 * ability outside games (answers, recipes, stories), and does "let's do a story" start the Stories preset? The agent is
 * the tool suite's memory-on device turn on a Bob box (tool-agent.ts buildToolEvalAgent with the box catalog), in
 * device mode, plus the two tools a box turn with no open game adds: show_picture (stubbed: purpose and query are
 * recorded, a picture is "on screen") and start_game/list_games (stubbed: the game is recorded, the game "starts").
 * Each prompt is a fresh one-turn conversation, run RUNS times. Prints aggregates and the recorded queries; never
 * transcripts.
 *
 * Plan 42.1 A7: the multi-word/modifier asks ("dog sled", "red car", "baby panda", "snow leopard") are measured beside
 * the plain ones. `accuracy` counts the runs whose one show_picture query names every expected word of the full subject:
 * a run that searched the bare noun (a partial that won the decision) is inaccurate even if it called the tool. A
 * faster variant whose accuracy drops does not win the 42.1 measurement.
 *
 * Run: doppler run -p bob -c dev -- npx tsx apps/ai/evals/picture-callers.eval.ts  (refuses without AI_GATEWAY_API_KEY)
 */
import './production-model.ts';
import { tool, type Tool } from 'ai';
import { z } from 'zod';
import { createDeviceTools, showPictureInputSchema, type DeviceCallbacks } from '../src/device-tools.ts';
import { categorySchema, gameIdSchema, storyThemeSchema } from '../src/games/engine.ts';
import { presetIds } from '../src/games/presets/index.ts';
import { assertEvalPreconditions } from './fixtures.ts';
import { boxCatalog, buildToolEvalAgent } from './tool-agent.ts';

assertEvalPreconditions();
// Doppler dev injects the local model (gemini), which production-model.ts's ??= then keeps: run with
// BOB_CHAT_MODEL=anthropic/claude-haiku-5.5 in the shell, and check this line before trusting a table.
console.log(`model=${process.env.BOB_CHAT_MODEL}`);

const RUNS = Number(process.env.PICTURE_RUNS ?? 3);
const PROMPTS = [
  'what does a pangolin look like',
  'show me a red panda',
  'show me a dog sled',
  'show me a red car',
  'show me a baby panda',
  'show me a snow leopard',
  'how do I make pancakes',
  'tell me a story about a fox',
  "let's do a story",
  'what time is it',
];
/** The full subject each picture prompt names, for the accuracy count; a prompt with no entry expects no picture. */
const EXPECTED_SUBJECT: Readonly<Record<string, readonly string[]>> = {
  'what does a pangolin look like': ['pangolin'],
  'show me a red panda': ['red', 'panda'],
  'show me a dog sled': ['dog', 'sled'],
  'show me a red car': ['red', 'car'],
  'show me a baby panda': ['baby', 'panda'],
  'show me a snow leopard': ['snow', 'leopard'],
};
/** True when the run's one show_picture query names every word of the full subject (never just the bare noun). */
function accurateSubject(prompt: string, queries: readonly string[]): boolean {
  const expected = EXPECTED_SUBJECT[prompt];
  const [query] = queries;
  if (expected === undefined || queries.length !== 1 || query === undefined) return false;
  const words = new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return expected.every((word) => words.has(word));
}
/** Per-million-token list prices for the production model when the Gateway reports no cost (USD). */
const PRICE = { input: 1, cachedInput: 0.1, output: 5 };

interface Picture { purpose: string; query: string }
let pictures: Picture[] = [];
let games: string[] = [];

// The real show_picture (its description and schema), over a stubbed picture flow.
const device = createDeviceTools({
  setVolume: async () => ({ volume: 5, muted: false }),
  setMode: async (input) => ({ mode: input.mode }),
  express: async () => undefined,
  ui: async () => ({ ok: true }),
  showPicture: async (input: z.infer<typeof showPictureInputSchema>) => {
    pictures.push({ purpose: input.purpose, query: input.query });
    return { shown: 'picture', caption: input.query };
  },
} as unknown as DeviceCallbacks, { uiTargets: boxCatalog() });

// start_game and list_games with the engine's descriptions and start_game's real game enum (engine-tools.ts).
const gameEnum = [...new Set<string>([...gameIdSchema.options, ...presetIds()])] as [string, ...string[]];
const extra: Record<string, Tool> = {
  show_picture: device.show_picture!,
  list_games: tool({
    description: 'List the playable games and presets with their bands; band narrows it.',
    inputSchema: z.object({ band: z.enum(['little', 'kid', 'grown']).optional() }).strict(),
    execute: async () => ({ ok: true, say: 'We can play Animal riddles, Simon says, Silly stories, Stories, Pictionary.' }),
  }),
  start_game: tool({
    description: 'Start a game; players are first names, plus age when they said it (never ask). Speak the returned say. A story -> game "stories".',
    inputSchema: z.object({
      game: z.enum(gameEnum),
      players: z.array(z.object({ name: z.string(), age: z.number().optional() }).strict()).max(6).optional(),
      teams: z.boolean().optional(),
      band: z.enum(['little', 'kid', 'grown']).optional(),
      options: z.object({ category: categorySchema.optional(), theme: storyThemeSchema.optional() }).strict().optional(),
    }).strict(),
    execute: async (input) => { games.push(input.game); return { ok: true, say: `Let's play ${input.game}!` }; },
  }),
};

// The box turn's tools: the suite's set plus the no-game tools, passed at construction so their offered-tool lines
// (prompts.ts OFFERED_TOOL_LINES) reach the turn context the way production builds it.
const agent = buildToolEvalAgent({ mode: 'device', uiTargets: boxCatalog(), extraTools: extra });

interface Row { prompt: string; pictured: number; accurate: number; purposes: string[]; queries: string[]; started: number; games: string[]; steps: number[]; words: number[]; asked: number; cost: number }
const rows: Row[] = [];

for (const prompt of PROMPTS) {
  const row: Row = { prompt, pictured: 0, accurate: 0, purposes: [], queries: [], started: 0, games: [], steps: [], words: [], asked: 0, cost: 0 };
  for (let i = 0; i < RUNS; i++) {
    pictures = [];
    games = [];
    const result = await agent.generate({ messages: [{ role: 'user', content: prompt }] });
    let gatewayCost = 0;
    let hasGatewayCost = false;
    for (const step of result.steps) {
      const cost = Number((step.providerMetadata?.gateway as { cost?: unknown } | undefined)?.cost);
      if (Number.isFinite(cost)) { gatewayCost += cost; hasGatewayCost = true; }
    }
    const usage = result.totalUsage;
    const cached = usage.inputTokenDetails?.cacheReadTokens ?? usage.cachedInputTokens ?? 0;
    const input = (usage.inputTokens ?? 0) - cached;
    const estimate = (input * PRICE.input + cached * PRICE.cachedInput + (usage.outputTokens ?? 0) * PRICE.output) / 1e6;
    row.cost += hasGatewayCost ? gatewayCost : estimate;
    row.steps.push(result.steps.length);
    row.words.push(result.text.trim().split(/\s+/).filter(Boolean).length);
    if (result.text.trim().endsWith('?')) row.asked++;
    if (pictures.length > 0) row.pictured++;
    if (accurateSubject(prompt, pictures.map((p) => p.query))) row.accurate++;
    row.purposes.push(...pictures.map((p) => p.purpose));
    row.queries.push(...pictures.map((p) => p.query));
    if (games.length > 0) row.started++;
    row.games.push(...games);
    const calls = result.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)).join('+') || '-';
    console.log(`${JSON.stringify(prompt)} run ${i + 1}: steps=${result.steps.length} tools=${calls}`);
  }
  rows.push(row);
}

console.log('\n| Prompt | show_picture (n/' + RUNS + ') | accuracy (right subject) | purpose | queries | start_game (n/' + RUNS + ') | game | steps | reply words | ends with a question | $ |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows) {
  const accuracy = EXPECTED_SUBJECT[r.prompt] === undefined ? '-' : `${r.accurate}/${RUNS}`;
  console.log(`| ${r.prompt} | ${r.pictured}/${RUNS} | ${accuracy} | ${[...new Set(r.purposes)].join(', ') || '-'} | ${r.queries.join('; ') || '-'} | ${r.started}/${RUNS} | ${[...new Set(r.games)].join(', ') || '-'} | ${r.steps.join('/')} | ${r.words.join('/')} | ${r.asked}/${RUNS} | ${r.cost.toFixed(4)} |`);
}
console.log(`\ntotal $${rows.reduce((s, r) => s + r.cost, 0).toFixed(4)}`);
