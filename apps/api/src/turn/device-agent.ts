/**
 * Device agent build: one paired device turn's offered tools and agent, on its prep (turn/device-prep.ts).
 * Trigger: voice/turn/generate.ts generateReply, once the memory block is read.
 * Steps: 1. the capabilities and the game (turn/game-turn.ts). 2. the Google, app and timeline tools after them, the late
 *   group and the memory tools, each closed once a game opens. 3. the Space and one-step game context. 4. the policy
 *   (gated on the anchor write for an early turn), then the agent. A guest's turn (turn/guest.ts) is decided here, once:
 *   its policy ends in the guest allow-list, and the guest note stands in for the memory block and the Space.
 * Outcome: the agent and what it offers; any setup error falls back to the no-tools agent, and the turn still replies.
 * Journal: v2.agent_tools_degraded (interface cardputer).
 */
import { BOB_AGENT_INSTRUCTIONS, assistantTools } from '@bob/ai';
import type { Tool } from 'ai';
import { createTimelineTools } from '../timeline/tools.ts';
import type { GameTurnState } from '../voice/game-tools.ts';
import type { SessionDto } from '../voice/protocol.ts';
import { sessionBoard } from '../voice/session-board.ts';
import type { AgentImpl } from '../voice/agent-port.ts';
import { agentSectionSizes, type AgentSectionSizes } from '../voice/turn-core.ts';
import { abortable } from '../voice/turn/abort.ts';
import { personalMemoryTurn, type TurnMemoryContext } from '../voice/turn/context.ts';
import type { TurnDeps } from '../voice/turn/deps.ts';
import type { TurnCapabilities } from '../voice/turn/tools.ts';
import type { TurnPrep } from './device-prep.ts';
import { deviceGameTurn } from './game-turn.ts';
import { cameraOffNote } from './camera.ts';
import { GUEST_NOTE, guestTools, guestTurn } from './guest.ts';
import { voiceAgent } from './policy.ts';
import { gatedTools, waitedFor } from './prep-kit.ts';
import { personalityStyle } from './personality.ts';
import { turnMemoryTools } from './tool-wiring.ts';
import type { SafetySetting } from '../safety/rails.ts';

type Journal = (event: string, fields: Record<string, string | number | boolean | undefined>) => void;

export interface DeviceAgentInput {
  deps: TurnDeps; session: SessionDto; turnRef: string; memory: TurnMemoryContext; prep: TurnPrep;
  block: string | null; toolGate: Promise<void> | undefined; signal: AbortSignal | undefined;
  waits: Record<string, number>; speculative: { speculative?: boolean }; journal: Journal;
  /** The committed transcript, for an active preset's judge (I-42.2-a6); never set on a speculative run. */
  transcript?: string;
  /** The space's safety rails setting; present only when the rails are on. */
  safetySetting?: SafetySetting;
}

/** The built agent; the game fields keep what was read even when a later step degraded the tools. */
export interface DeviceAgent {
  agent: AgentImpl; offeredToolMap: Record<string, Tool>; sections: AgentSectionSizes; toolScope: 'private' | 'space';
  gameTurn: GameTurnState | null; gameActive: boolean; spaceMs?: number; gameMs?: number;
  /** The Pictionary word still in play once the turn's tools ran, or null (turn/speech-guard.ts); undefined: no such game. */
  secret?: (() => string | null | Promise<string | null>) | undefined;
}

type OneStep = NonNullable<TurnCapabilities['game']>['oneStep'];

/** A one-step game's stop and step hooks; none outside one. */
function oneStepOptions(oneStep: OneStep): { stopWhen?: NonNullable<OneStep>['stopWhen']; prepareStep?: NonNullable<OneStep>['prepareStep'] } {
  return oneStep ? { stopWhen: oneStep.stopWhen, prepareStep: oneStep.prepareStep } : {};
}

/** A no-game turn's lazy tools kept off the model's steps until a game opens (I-42.2-fix3); none otherwise. */
function hiddenToolsOption(hiddenTools: (() => readonly string[]) | undefined): { hiddenTools?: () => readonly string[] } {
  return hiddenTools ? { hiddenTools } : {};
}

/** The judge's line for this turn, or null: no judge, a speculative run, no transcript or a closed tool gate. A skip
 *  after a judge exists is journaled (`v2.game_judge`, a closed reason only), so a prod turn whose guess was not counted
 *  can be read from the log instead of guessed at; a turn with no judge at all (no game, or a reducer game) is silent. */
export async function judgedTurn(judge: ((transcript: string, signal?: AbortSignal) => Promise<string | null>) | undefined, input: DeviceAgentInput): Promise<string | null> {
  if (judge === undefined) return null;
  const skip = (reason: string): null => {
    input.journal('v2.game_judge', { outcome: 'skipped', reason });
    return null;
  };
  if (input.transcript === undefined) return skip('no_transcript');
  if (input.speculative.speculative === true) return skip('speculative');
  try {
    await input.toolGate;
  } catch {
    return skip('gate_failed');
  }
  return judge(input.transcript, input.signal);
}

type BuildState = Omit<DeviceAgent, 'agent' | 'offeredToolMap' | 'sections'>;

/** The capability, late and memory groups, closed once a game opens; `out` keeps the game and Space read so far. */
async function deviceToolSet(input: DeviceAgentInput, out: BuildState) {
  const { deps, session, turnRef, memory, prep, signal, waits, journal } = input;
  let { block } = input;
  // Memory tools only when memory is on; the capability tools and the
  // Space context ride on every paired turn, so the tool set (the head of
  // the cached prefix) does not flip with memory availability.
  const capabilities = await prep.capabilities;
  // An active game gets neither memory tools nor the memory block.
  const { gameTurn, gameActive, close, secret } = deviceGameTurn(deps, session, turnRef, capabilities, signal);
  out.gameTurn = gameTurn; out.gameActive = gameActive; out.secret = secret;
  // Google tools go last in the capability tools, after the game tools.
  const timeline = !gameActive && capabilities.scope === 'private' && session.activeConversationId
    ? createTimelineTools(memory.db, memory.userId, session.activeConversationId) : {};
  // The app extension's tools sit after Google, before the timeline.
  const googleTools = await waitedFor(waits, 'google_wait_ms', prep.google);
  const appTools = gameActive ? {} : await waitedFor(waits, 'app_tools_wait_ms', abortable(prep.appTools, signal));
  const capabilityTools = close({ ...capabilities.capabilityTools, ...googleTools, ...appTools, ...timeline });
  const lateTools = capabilities.lateTools ? close(capabilities.lateTools) : undefined;
  const guest = guestTurn(session);
  if (gameActive || guest) block = null;
  // A preset's stream (a child conversation) writes no memory (O56): no memory tools there, paused or not.
  const memoryTools = personalMemoryTurn(session, memory) && !gameActive && memory.streamChild !== true
    ? close(turnMemoryTools({
      db: memory.db, userId: memory.userId,
      turn: { conversationId: session.activeConversationId ?? null, messageId: null, surface: 'device' },
      spaceId: memory.conversation?.spaceId ?? undefined,
      deps,
      journal,
    }))
    : undefined;
  out.spaceMs = capabilities.spaceMs;
  out.gameMs = capabilities.gameMs;
  out.toolScope = capabilities.scope;
  // A guest hears nothing of the household's Space: the guest note takes its place.
  const spaceContext = guest ? GUEST_NOTE : capabilities.spaceContext;
  // An active preset's verdict on the committed transcript, judged once before the model runs (I-42.2-a6), after the
  // tool gate (the anchor write) so a cancelled or moved turn never commits it.
  const verdict = await judgedTurn(capabilities.game?.judge, input);
  // The one-step game context, a Bob OS box's camera held off, an active preset's instructions and its personality ride
  // with the Space context, sized with it: the cached prefix (instructions, tools) never carries them.
  const turnContext = [
    spaceContext, capabilities.game?.oneStep?.context ?? null, verdict, cameraOffNote(session),
    capabilities.game?.presetInstructions ?? null, capabilities.game?.parentSummary ?? null, personalityStyle(session),
  ]
    .filter((part): part is string => part !== null).join('\n\n') || null;
  const context = [block, turnContext].filter((part): part is string => part !== null).join('\n\n');
  return { capabilities, capabilityTools, lateTools, memoryTools, block, turnContext, context };
}

function deviceToolFilter(deps: TurnDeps, session: SessionDto, input: DeviceAgentInput, gated: (tools: Record<string, Tool>) => Record<string, Tool>): (tools: Record<string, Tool>) => Record<string, Tool> {
  // The guest allow-list is the last word on what a guest's turn offers: whatever the groups above hold, now or later.
  const guestFilter = guestTurn(session) ? (tools: Record<string, Tool>) => guestTools(gated(tools)) : gated;
  // The space's rails wrap every offered tool again: arguments are checked
  // before execute and injection-bearing results are marked as untrusted data.
  return deps.safety && input.safetySetting
    ? deps.safety.applyToolFilter(input.safetySetting, 'device', guestFilter)
    : guestFilter;
}

export async function buildDeviceAgent(input: DeviceAgentInput): Promise<DeviceAgent> {
  const { deps, session, turnRef, memory, toolGate, signal, waits, journal } = input;
  const out: BuildState = { toolScope: 'private', gameTurn: null, gameActive: false };
  // Tool wiring must never cost the user their turn: any setup error falls
  // back to an agent with no tools, and the turn still replies and persists.
  try {
    const { capabilities, capabilityTools, lateTools, memoryTools, block, turnContext, context } = await deviceToolSet(input, out);
    const conversationId = memory.conversation?.conversationId ?? memory.prepared?.conversationId;
    if (session.activeConversationId && !conversationId) throw new Error('tool_policy_scope_unavailable');
    const policy = await waitedFor(waits, 'policy_ms', input.prep.policy);
    const gated = toolGate === undefined ? policy : gatedTools(policy, toolGate, signal);
    const filterTools = deviceToolFilter(deps, session, input, gated);
    const buildStartedAt = Date.now();
    const agent = deps.agent.create({
      mode: 'device',
      filterTools,
      memoryContext: context === '' ? undefined : context,
      ...(memoryTools ? { memoryTools } : {}),
      capabilityTools,
      ...(lateTools ? { lateTools } : {}),
      timeZone: memory.timeZone,
      ...(session.activeConversationId ? { cacheKey: session.activeConversationId } : {}),
      ...oneStepOptions(capabilities.game?.oneStep),
      ...hiddenToolsOption(capabilities.game?.hiddenTools),
    });
    const offeredToolMap = agent.tools ?? filterTools({ ...assistantTools, ...capabilityTools, ...(memoryTools ?? {}), ...(lateTools ?? {}) });
    const sections = agentSectionSizes({ tools: offeredToolMap, instructions: BOB_AGENT_INSTRUCTIONS, memory: block, context: turnContext });
    waits.build_ms = Date.now() - buildStartedAt;
    return { ...out, agent, offeredToolMap, sections };
  } catch (error) {
    signal?.throwIfAborted();
    const agent = voiceAgent(deps, session);
    const offeredToolMap = {};
    const sections = agentSectionSizes({ tools: offeredToolMap, instructions: BOB_AGENT_INSTRUCTIONS });
    journal('v2.agent_tools_degraded', {
      interface: 'cardputer',
      board: sessionBoard(session),
      turn_id: turnRef,
      error: error instanceof Error ? error.name : 'unknown',
      ...input.speculative,
    });
    return { ...out, toolScope: 'private', agent, offeredToolMap, sections };
  }
}
