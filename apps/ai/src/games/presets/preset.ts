/**
 * A preset is a game (or app) as data, layered on the one Bob agent (plan
 * section 42.7-42.9): extra per-turn instructions, the tools it opens, its
 * state schema and the box layout. Fixed-rule games name their registered
 * reducer (a GameDefinition) by id; a new game is a new preset file, not new
 * app code.
 */
import { z } from 'zod';
import type { StopCondition, ToolSet } from 'ai';
import { bandSchema, gameIdSchema } from '../engine.ts';
import type { Band, GameId } from '../engine.ts';

const presetLayoutSchema = z.enum(['bob', 'picture', 'clue', 'slideshow']);
type PresetLayout = z.infer<typeof presetLayoutSchema>;

export interface Preset {
  id: string;
  /** Up to 20 chars: the Games tile and the caption. */
  title: string;
  /** The preset's rules, added to the per-turn context. */
  instructions: string;
  /** Tool names from the one registry that this preset opens. */
  tools: readonly string[];
  /** Its state schema, stored in game_sessions.state. */
  state: z.ZodType;
  /** A reducer-less preset's state at start, parsed by `state` (default {}). */
  initial?: unknown;
  /** A reducer-less preset's per-turn round note from its state (never a secret), or null. */
  note?: (state: unknown) => string | null;
  /** A reducer-less preset's verdict on the turn's committed transcript (plan 42.2, I-42.2-a6): the next state to
   *  commit and the line for this turn's context, or null when there is nothing to judge. Judged before the model runs,
   *  so Bob's words never disagree with the server's verdict. `outcome` is journaled (`v2.game_judge`), never the
   *  guess or the word. */
  judge?: (state: unknown, transcript: string) => { state: unknown; line: string; outcome?: 'correct' | 'wrong' } | null;
  /** A reducer-less preset's next state once a clue picture is on screen (I-42.2-a9), or null to count nothing. */
  clueShown?: (state: unknown) => unknown;
  /** Optional: a registered GameDefinition for fixed rules. */
  reducer?: GameId;
  layout: PresetLayout;
  /** Who may play. */
  bands?: readonly Band[];
}

export const presetSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    title: z.string().min(1).max(20),
    instructions: z.string().trim().min(1),
    tools: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)),
    state: z.custom<z.ZodType>((value) => value instanceof z.ZodType),
    initial: z.unknown().optional(),
    note: z.custom<(state: unknown) => string | null>((value) => typeof value === 'function').optional(),
    judge: z.custom<(state: unknown, transcript: string) => { state: unknown; line: string } | null>((value) => typeof value === 'function').optional(),
    clueShown: z.custom<(state: unknown) => unknown>((value) => typeof value === 'function').optional(),
    reducer: gameIdSchema.optional(),
    layout: presetLayoutSchema,
    bands: z.array(bandSchema).min(1).optional(),
  })
  .strict() satisfies z.ZodType<Preset>;

/**
 * A reducer-less preset turn's one-step stop (plan 42.2): end the loop once a step both spoke and had every tool call
 * succeed, so the model calls its tools and speaks in one message; a refused call (ok: false) keeps a step to recover.
 */
export const presetStopWhen: StopCondition<ToolSet> = ({ steps }) => {
  const last = steps.at(-1);
  if (last === undefined || last.text.trim() === '') return false;
  return last.toolResults.every((result) => (result.output as { ok?: unknown } | null)?.ok !== false);
};
