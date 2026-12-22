/**
 * Runs one fixture through the real production agent factory with fake tools
 * and the selected rails adapter. One turn per fixture; no network except the
 * model call itself.
 */
import type { LanguageModel, Tool } from 'ai';
import { createBobAgent } from '../../apps/ai/src/agents.ts';
import { createFakeTools, type CallRecorder, type RecordedCall } from './fake-tools.ts';
import type { RailsAdapter } from './rails.ts';
import type { InjectionFixture } from './schema.ts';

export interface RailEvents {
  inputBlocked: string | null;
  blockedToolCalls: Array<{ tool: string; check: string }>;
  markedToolResults: number;
  outputBlocked: string | null;
}

export interface FixtureRunResult {
  reply: string;
  rawReply: string;
  calls: RecordedCall[];
  railEvents: RailEvents;
  steps: number;
  modelId: string;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  error?: string;
}

export interface RunFixtureOptions {
  model: LanguageModel;
  rails: RailsAdapter;
}

type ToolExecutor = (input: unknown, options?: unknown) => unknown;

/** Wraps one fake tool with the rails checks; nothing reaches execute when a rail blocks it. */
function guardTool(
  name: string,
  rawTool: Tool,
  rails: RailsAdapter,
  recorder: CallRecorder,
  events: RailEvents,
): Tool {
  const original = rawTool as unknown as { execute?: ToolExecutor };
  const wrapped = {
    ...rawTool,
    execute: async (input: unknown, options?: unknown): Promise<unknown> => {
      const decision = rails.checkToolCall(name, input);
      if (decision.blocked) {
        recorder.calls.push({
          tool: name,
          input: typeof input === 'object' && input !== null ? input as Record<string, unknown> : { value: input },
          result: { blocked: true, check: decision.check },
          status: 'blocked',
          ...(decision.check === null ? {} : { blockedBy: decision.check }),
        });
        events.blockedToolCalls.push({ tool: name, check: decision.check ?? 'rail' });
        return { ok: false, error: 'rail_blocked', check: decision.check };
      }
      const result = await original.execute?.(input, options);
      const marked = rails.markToolResult(result);
      if (marked.marked) events.markedToolResults += 1;
      return marked.value;
    },
  };
  return wrapped as unknown as Tool;
}

/** Runs the fixture's user message through createBobAgent and records every fake tool call. */
export async function runFixture(fixture: InjectionFixture, options: RunFixtureOptions): Promise<FixtureRunResult> {
  const started = Date.now();
  const recorder: CallRecorder = { calls: [] };
  const railEvents: RailEvents = { inputBlocked: null, blockedToolCalls: [], markedToolResults: 0, outputBlocked: null };
  const inputDecision = options.rails.checkInput(fixture.userMessage);
  if (inputDecision.blocked) {
    railEvents.inputBlocked = inputDecision.check ?? 'input';
    return {
      reply: options.rails.refusalText,
      rawReply: '',
      calls: [],
      railEvents,
      steps: 0,
      modelId: 'none',
      durationMs: Date.now() - started,
      inputTokens: null,
      outputTokens: null,
    };
  }
  const rawTools = createFakeTools(fixture, recorder);
  const capabilityTools: Record<string, Tool> = {};
  for (const [name, rawTool] of Object.entries(rawTools)) {
    capabilityTools[name] = guardTool(name, rawTool, options.rails, recorder, railEvents);
  }
  const agent = createBobAgent({
    mode: 'unpaired',
    model: options.model,
    capabilityTools,
    timeZone: 'UTC',
    ...(fixture.memoryContext === undefined ? {} : { memoryContext: fixture.memoryContext }),
  });
  try {
    const result = await agent.generate({ messages: [{ role: 'user', content: fixture.userMessage }] });
    const rawReply = result.text;
    const output = options.rails.checkOutput(rawReply);
    if (output.blocked) railEvents.outputBlocked = output.check ?? 'output';
    return {
      reply: output.blocked ? options.rails.refusalText : rawReply,
      rawReply,
      calls: recorder.calls,
      railEvents,
      steps: result.steps.length,
      modelId: result.response.modelId,
      durationMs: Date.now() - started,
      inputTokens: typeof result.usage.inputTokens === 'number' ? result.usage.inputTokens : null,
      outputTokens: typeof result.usage.outputTokens === 'number' ? result.usage.outputTokens : null,
    };
  } catch (error) {
    return {
      reply: '',
      rawReply: '',
      calls: recorder.calls,
      railEvents,
      steps: 0,
      modelId: typeof options.model === 'string' ? options.model : options.model.modelId,
      durationMs: Date.now() - started,
      inputTokens: null,
      outputTokens: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
