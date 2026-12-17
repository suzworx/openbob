/**
 * Bob OS silent and personality in the device turn. A box whose settings say `silent` gets reply_text (and its scene
 * and feelings as usual) but no audio and no TTS call at all, then status idle. A box's personality adds one short
 * style sentence to the turn's per-turn context (the dynamic part, after the cached prefix); a device without one
 * keeps its prompt. Fake speech deps, and the real-SDK harness agent (tests/support/agent-harness.ts) for the agent;
 * no database.
 */
import type { WebSocket } from 'ws';
import type { CreateBobAgentOptions } from '@bob/ai';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { MP3_16K_MONO_FORMAT, PCM16_16K_MONO_FORMAT } from '../../src/voice/protocol.ts';
import { createSession, type DeviceSession } from '../../src/voice/session-handlers.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import type { TurnPrep } from '../../src/turn/device-prep.ts';
import { runTurn } from '../../src/workflows/workflow-voice-turn.ts';
import { prewarmSpeech } from '../../src/turn/speech-prewarm.ts';
import { buildDeviceAgent } from '../../src/turn/device-agent.ts';
import { voiceAgent } from '../../src/turn/policy.ts';
import { DeviceSessions } from '../../src/voice/device-sessions.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { createAgentHarness, words, type AgentHarness } from '../support/agent-harness.ts';

vi.mock('@bob/ai', async (orig) => ({
  ...(await orig<typeof import('@bob/ai')>()),
  traceSpan: vi.fn(async (_name, _attrs, run) => run()),
}));

type Sent = { type: string; payload?: Record<string, unknown> };
function fakeSocket(): { socket: WebSocket; sent: Sent[] } {
  const sent: Sent[] = [];
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: vi.fn((data: string | Buffer) => { sent.push(typeof data === 'string' ? JSON.parse(data) as Sent : { type: 'audio_down' }); }),
  };
  return { socket: socket as unknown as WebSocket, sent };
}

const unexpected = (name: string) => vi.fn((): never => { throw new Error(`unexpected deps.${name}`); });

/** The agent port over a harness agent, every entry; `create` records the options each turn built its agent with. */
function harnessPort(harness: AgentHarness): { port: AgentPort; create: Mock<(options: CreateBobAgentOptions) => AgentImpl> } {
  const agent = harness.agent as unknown as AgentImpl;
  const create = vi.fn((_options: CreateBobAgentOptions) => agent);
  return { port: { kind: 'real', base: () => agent, create, createInvocation: () => agent as never, withOfferedTools: (given) => given }, create };
}

function turnDeps(text: string, harness: AgentHarness): TurnDeps {
  return {
    getDb: unexpected('getDb') as unknown as TurnDeps['getDb'],
    embedder: unexpected('embedder') as unknown as TurnDeps['embedder'],
    accountEvents: unexpected('accountEvents') as unknown as TurnDeps['accountEvents'],
    timersChanged: unexpected('timersChanged') as unknown as TurnDeps['timersChanged'],
    stt: vi.fn(async () => ({ text, model: 'test/batch-1', seconds: 1 })) as unknown as TurnDeps['stt'],
    ttsPcm: unexpected('ttsPcm') as unknown as TurnDeps['ttsPcm'],
    ttsMp3: unexpected('ttsMp3') as unknown as TurnDeps['ttsMp3'],
    agent: harnessPort(harness).port,
    deviceSessions: { flushPending: vi.fn() } as unknown as TurnDeps['deviceSessions'],
  };
}

function silentSession(formatId: number): DeviceSession {
  const session = createSession();
  session.formatId = formatId as DeviceSession['formatId'];
  session.stage = 'responding';
  session.turnRef = 'turn_quiet_0001';
  session.audioChunks = [Buffer.alloc(32_000, 3)];
  session.totalAudioBytes = 32_000;
  session.turnAbort = new AbortController();
  session.deviceState = { volume: 5, muted: false, mode: 'ptt', dnd: false, silent: true };
  return session;
}

let lines: Array<Record<string, unknown>>;
beforeEach(() => {
  lines = [];
  setJournalSink((line) => lines.push(JSON.parse(line)));
});
afterEach(() => setJournalSink(null));

describe('a silent Bob box', () => {
  it.each([['MP3', MP3_16K_MONO_FORMAT], ['PCM', PCM16_16K_MONO_FORMAT]])('gets reply_text and status idle, and no %s audio or TTS call', async (_name, format) => {
    const harness = createAgentHarness([words('Timer set for ten minutes.')]);
    const deps = turnDeps('set a timer for ten minutes', harness);
    const { socket, sent } = fakeSocket();
    await runTurn(deps, socket, silentSession(format), 'turn_quiet_0001');
    expect(sent.map((dto) => dto.type)).toEqual(['status', 'reply_text', 'status']);
    expect(sent[1]?.payload).toEqual({ heard: 'set a timer for ten minutes', reply: 'Timer set for ten minutes.' });
    expect(sent.at(-1)?.payload).toEqual({ stage: 'idle' });
    expect(deps.ttsMp3).not.toHaveBeenCalled();
    expect(deps.ttsPcm).not.toHaveBeenCalled();
    // The reply is generated whole, never streamed toward speech.
    expect(harness.model.doStreamCalls).toHaveLength(0);
    expect(lines.find((line) => line.event === 'v2.turn_completed')).toMatchObject({ silent: true, down_frames: 0, reply_bytes: 0 });
  });

  it('shows the did-not-hear card without speaking it when nothing was heard', async () => {
    const harness = createAgentHarness([]);
    const deps = turnDeps('  ', harness);
    const { socket, sent } = fakeSocket();
    await runTurn(deps, socket, silentSession(MP3_16K_MONO_FORMAT), 'turn_quiet_0001');
    expect(sent.map((dto) => dto.type)).toEqual(['status', 'reply_text', 'status']);
    expect(String(sent[1]?.payload?.reply)).toContain('did not hear');
    expect(harness.calls()).toBe(0);
    expect(deps.ttsMp3).not.toHaveBeenCalled();
  });

  it('gets a spoken announcement as its card only, never its speech', () => {
    const registry = new DeviceSessions({ subscribe: () => () => undefined });
    const player = vi.fn(async () => undefined);
    registry.setAnnouncementPlayer(player);
    const connect = (silent: boolean): { sent: Sent[] } => {
      const { socket, sent } = fakeSocket();
      const session = { id: `session_ann_${silent ? 'quiet' : 'loud'}`, stage: 'ready' as const, deviceState: { volume: 5, muted: false, mode: 'wake' as const, dnd: false, silent } };
      registry.register(socket, session, 'user-ann', `box-${silent ? 'quiet' : 'loud'}`);
      return { sent };
    };
    const quiet = connect(true);
    const loud = connect(false);
    registry.announce('user-ann', {
      announce_id: 'rem_0123456789', kind: 'reminder', title: 'Water the plants', body: '', ring: false,
      expires_at: Date.now() + 60_000, speech: 'Time to water the plants.',
    });
    expect(quiet.sent.map((dto) => dto.type)).toEqual(['announce']);
    expect(loud.sent.map((dto) => dto.type)).toEqual(['announce']);
    expect(player).toHaveBeenCalledTimes(1);
    expect((player.mock.calls[0] as unknown as [unknown, { id: string }])[1].id).toBe('session_ann_loud');
  });

  it("never prewarms a game's speech", () => {
    const deps = { ttsMp3: vi.fn(async () => ({ mp3: Buffer.alloc(8) })) } as unknown as TurnDeps;
    const quiet = silentSession(MP3_16K_MONO_FORMAT);
    prewarmSpeech(deps, quiet, 'turn_quiet_0001', ['Your turn: guess the animal!']);
    expect(deps.ttsMp3).not.toHaveBeenCalled();
    const loud = silentSession(MP3_16K_MONO_FORMAT);
    loud.deviceState = { ...loud.deviceState!, silent: false };
    prewarmSpeech(deps, loud, 'turn_quiet_0001', ['Your turn: guess the animal!']);
    expect(deps.ttsMp3).toHaveBeenCalledTimes(1);
  });
});

describe("a Bob box's personality in the turn context", () => {
  function prep(): TurnPrep {
    return {
      source: 'inline', scopeKey: 'scope', startedAt: Date.now(),
      capabilities: Promise.resolve({ capabilityTools: {}, spaceContext: null, scope: 'private', spaceMs: 0, game: null }),
      policy: Promise.resolve((tools: Record<string, unknown>) => tools),
      history: { result: Promise.resolve([]) },
      pack: null, google: Promise.resolve({}), appTools: Promise.resolve({}), timings: {},
    } as unknown as TurnPrep;
  }
  const memory = { db: {} as Db, userId: 'user-1', memoryOn: false, timeZone: 'UTC', conversation: null } as TurnMemoryContext;

  async function contextFor(personality: 'cheerful' | 'calm' | 'playful' | 'gentle' | undefined): Promise<string | undefined> {
    const { port, create } = harnessPort(createAgentHarness([]));
    const deps = { agent: port } as unknown as TurnDeps;
    const session = createSession();
    session.deviceState = { volume: 5, muted: false, mode: 'wake', dnd: false, ...(personality === undefined ? {} : { personality }) };
    await buildDeviceAgent({
      deps, session, turnRef: 'turn_style_0001', memory, prep: prep(), block: null, toolGate: undefined, signal: undefined,
      waits: {}, speculative: {}, journal: vi.fn(),
    });
    return create.mock.calls[0]?.[0].memoryContext;
  }

  it('adds one short style sentence for each personality, a different one each', async () => {
    const lines = await Promise.all((['cheerful', 'calm', 'playful', 'gentle'] as const).map(async (personality) => {
      const context = await contextFor(personality);
      expect(context, personality).toContain(personality);
      expect(context?.length ?? 0, personality).toBeLessThan(160);
      return context;
    }));
    expect(new Set(lines).size).toBe(4);
  });

  it("leaves a device without a personality (a Cardputer) unchanged", async () => {
    expect(await contextFor(undefined)).toBeUndefined();
  });

  it('keeps the style on the no-tools agent too', () => {
    const { port, create } = harnessPort(createAgentHarness([]));
    const session = createSession();
    session.deviceState = { volume: 5, muted: false, mode: 'wake', dnd: false, personality: 'playful' };
    voiceAgent({ agent: port } as unknown as TurnDeps, session);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      mode: 'device_degraded', memoryContext: expect.stringContaining('playful'),
    });
    const plain = createSession();
    voiceAgent({ agent: port } as unknown as TurnDeps, plain);
    expect(create.mock.calls[1]?.[0]).toEqual({ mode: 'device_degraded', assistantName: undefined });
  });
});
