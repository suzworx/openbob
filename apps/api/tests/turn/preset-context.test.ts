/**
 * A game preset (plan 42.7) on a device turn: its instructions ride the per-turn context next to the personality, its
 * tools are the game's, and the cached prefix (the agent's instructions and tools) is byte-identical with and without
 * it. The agent factory is spied at buildDeviceAgent; no database, no model.
 */
import { tool, type Tool } from 'ai';
import { z } from 'zod';
import type { CreateBobAgentOptions } from '@bob/ai';
import { getPreset } from '@bob/ai';
import { describe, expect, it, vi } from 'vitest';
import { buildDeviceAgent, type DeviceAgentInput } from '../../src/turn/device-agent.ts';
import { newGameTurnState, type GameScope } from '../../src/voice/game-tools.ts';
import { createSession } from '../../src/voice/session-handlers.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';

const simon = getPreset('simon_says')!;
const noop = (name: string): Tool => tool({ description: name, inputSchema: z.object({}).strict(), execute: async () => ({ ok: true }) });
const gameTools = Object.fromEntries(simon.tools.map((name) => [name, noop(name)]));

async function build(presetInstructions: string | undefined, extra: Partial<GameScope> = {}, journal = vi.fn()): Promise<CreateBobAgentOptions> {
  const game: GameScope = { mode: 'active', tools: gameTools, turn: newGameTurnState(), ...(presetInstructions ? { presetInstructions } : {}), ...extra };
  const create = vi.fn((_options: CreateBobAgentOptions) => ({}) as AgentImpl);
  const agent = { kind: 'real', base: () => ({}) as AgentImpl, create, createInvocation: () => ({}) as never, withOfferedTools: (given: unknown) => given } as unknown as AgentPort;
  const session = createSession();
  Object.assign(session, { deviceState: { personality: 'calm' } });
  const capabilities = { capabilityTools: gameTools, lateTools: {}, spaceContext: null, scope: 'private', spaceMs: 0, gameMs: 0, game };
  const input = {
    deps: { agent }, session, turnRef: 'turn_preset',
    memory: { db: {}, userId: 'u', memoryOn: false, timeZone: 'UTC', conversation: null },
    prep: { capabilities: Promise.resolve(capabilities), policy: Promise.resolve((tools: Record<string, Tool>) => tools), google: Promise.resolve({}), appTools: Promise.resolve({}) },
    block: null, toolGate: undefined, signal: undefined, waits: {}, speculative: {}, journal,
  } as unknown as DeviceAgentInput;
  const built = await buildDeviceAgent(input);
  expect(create).toHaveBeenCalledTimes(1);
  // What the turn keeps of the build for its metrics: section sizes only, never the context's text.
  expect(Object.values(built.sections).every((size) => typeof size === 'number')).toBe(true);
  return create.mock.calls[0]![0];
}

describe('a game preset on a device turn', () => {
  it("sends the preset's instructions in the per-turn context, before the personality, and offers its tools", async () => {
    const opts = await build(simon.instructions);
    const parts = opts.memoryContext!.split('\n\n');
    expect(parts).toContain(simon.instructions);
    expect(parts.indexOf(simon.instructions)).toBe(parts.findIndex((part) => part.startsWith('Personality set on this Bob box')) - 1);
    expect(Object.keys(opts.capabilityTools ?? {})).toEqual([...simon.tools]);
  });

  // I-42.2-fix8: Pictionary's round note carries the secret word to the model; it must go to the model only.
  it("sends Pictionary's secret word to the model in the per-turn context only, never to the journal", async () => {
    const pictionary = getPreset('pictionary')!;
    const note = pictionary.note!({ word: 'zebra', clues_shown: 1, guesses: 0, round: 1, recent_words: [] })!;
    const journal = vi.fn();
    const opts = await build(undefined, { oneStep: { context: note, stopWhen: () => false } }, journal);
    expect(opts.memoryContext).toContain('Secret word (never say it or put it in a picture query until they guess it): zebra.');
    expect(JSON.stringify(journal.mock.calls)).not.toContain('zebra');
    // Only the per-turn context carries it: no other option of the agent (the cached prefix) does.
    expect(JSON.stringify({ ...opts, memoryContext: undefined })).not.toContain('zebra');
  });

  it('keeps the cached prefix byte-identical with and without a preset', async () => {
    const withPreset = await build(simon.instructions);
    const without = await build(undefined);
    const prefix = (opts: CreateBobAgentOptions): string => JSON.stringify({
      instructions: (opts as { instructions?: unknown }).instructions ?? null,
      capability: Object.keys(opts.capabilityTools ?? {}), late: Object.keys(opts.lateTools ?? {}),
      memory: Object.keys(opts.memoryTools ?? {}), cacheKey: opts.cacheKey ?? null, mode: opts.mode,
    });
    expect(prefix(withPreset)).toBe(prefix(without));
    expect(withPreset).not.toHaveProperty('instructions');
    expect(without.memoryContext).not.toContain(simon.instructions);
    expect(withPreset.memoryContext).toBe(`${simon.instructions}\n\n${without.memoryContext}`);
  });
});
