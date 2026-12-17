/**
 * Live captions (Bob OS plan section 7): a device whose hello caps list `transcript` gets throttled partial
 * `transcript` messages while the person talks (streaming STT only, a changed hypothesis at most every 300 ms) and,
 * always, the final one right after speech-to-text returns and before the agent runs. Nothing changes for a device
 * without the cap. Fake sockets, a fake stream and fake speech deps; the turn's agent is the real-SDK harness agent
 * (tests/support/agent-harness.ts). No network, no database.
 */
import type { WebSocket } from 'ws';
import type { TranscriptStream } from '@bob/ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_HEADER_BYTES, V2_VERSION, type ClientControlDto } from '../../src/voice/protocol.ts';
import { createSession, type DeviceSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleBinary, handleControl } from '../../src/voice/session.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import { runTurn } from '../../src/workflows/workflow-voice-turn.ts';
import { createAgentHarness, words, type AgentHarness } from '../support/agent-harness.ts';

vi.mock('@bob/ai', async (orig) => ({
  ...(await orig<typeof import('@bob/ai')>()),
  traceSpan: vi.fn(async (_name, _attrs, run) => run()),
}));

type Sent = { type: string; turn_ref?: string; payload?: Record<string, unknown> };
type FakeSocket = { readyState: number; bufferedAmount: number; send: ReturnType<typeof vi.fn>; sent: Sent[]; order: string[] };

/** A socket that records each message sent, in `order` too, and tells `onSend` its type as it goes. */
function fakeSocket(order: string[] = [], onSend: (type: string) => void = () => undefined): FakeSocket {
  const sent: Sent[] = [];
  const socket: FakeSocket = {
    readyState: 1, bufferedAmount: 0, sent, order,
    send: vi.fn((data: string | Buffer) => {
      if (typeof data !== 'string') return;
      const dto = JSON.parse(data) as Sent;
      sent.push(dto);
      order.push(`send:${dto.type}`);
      onSend(dto.type);
    }),
  };
  return socket;
}
const asWs = (socket: FakeSocket): WebSocket => socket as unknown as WebSocket;
const transcripts = (socket: FakeSocket): Sent[] => socket.sent.filter((dto) => dto.type === 'transcript');

function fakeStream(): TranscriptStream & { hypothesis: string } {
  return {
    model: 'test/stream-1', setupMs: 40, stats: { finals: 1, partials: 0, bytesRead: 320 }, hypothesis: '',
    push: vi.fn(), finish: vi.fn(async () => ({ text: 'set a timer', model: 'test/stream-1' })), abort: vi.fn(),
  };
}

/** One 10 ms uplink frame of `fill` bytes, numbered `sequence`. */
function uplinkFrame(sequence: number, fill = 1): Buffer {
  const frame = Buffer.alloc(AUDIO_HEADER_BYTES + 320, fill);
  frame.write('OLX2', 0, 'ascii');
  frame.writeUInt8(V2_VERSION, 4);
  frame.writeUInt8(1, 5);
  frame.writeUInt8(1, 6);
  frame.writeUInt8(1, 7);
  frame.writeUInt32BE(1, 8);
  frame.writeUInt32BE(sequence, 12);
  frame.writeUInt32BE(320, 16);
  return frame;
}

const turnStart = (turnRef: string): ClientControlDto =>
  ({ v: V2_VERSION, type: 'turn_start', id: 'test_ctrl_000001', turn_ref: turnRef, payload: {} }) as unknown as ClientControlDto;

let journalLines: Array<Record<string, unknown>>;
beforeEach(() => {
  journalLines = [];
  setJournalSink((line) => journalLines.push(JSON.parse(line)));
});
afterEach(() => {
  setJournalSink(null);
  vi.useRealTimers();
});

describe('partial captions while the person talks', () => {
  function setup(caps: string[]) {
    const socket = fakeSocket();
    rememberSocketCaps(asWs(socket), caps);
    const session = createSession();
    session.stage = 'ready';
    const stream = fakeStream();
    const deps = {
      getDb: () => { throw new Error('unexpected getDb'); },
      deviceSessions: { flushPending: vi.fn() },
      turn: { sttStream: () => stream },
    } as unknown as SessionDeps;
    return { socket, session, stream, deps };
  }

  /** Moves the clock to `at` ms, sets the stream's hypothesis and feeds one frame. */
  function frameAt(ctx: ReturnType<typeof setup>, at: number, hypothesis: string, sequence: number): void {
    vi.setSystemTime(at);
    ctx.stream.hypothesis = hypothesis;
    handleBinary(ctx.deps, asWs(ctx.socket), ctx.session, uplinkFrame(sequence));
  }

  it('sends a changed hypothesis at most every 300 ms, with the turn_ref, never the same words twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000);
    const ctx = setup(['transcript', 'reply_text']);
    await handleControl(ctx.deps, asWs(ctx.socket), ctx.session, turnStart('turn_cap_0001'), vi.fn());
    frameAt(ctx, 1_000, '', 0);
    frameAt(ctx, 1_010, 'set a', 1);
    frameAt(ctx, 1_110, 'set a timer', 2);
    frameAt(ctx, 1_310, 'set a timer', 3);
    frameAt(ctx, 1_700, 'set a timer', 4);
    frameAt(ctx, 1_800, 'set a timer for ten', 5);
    expect(transcripts(ctx.socket)).toEqual([
      expect.objectContaining({ turn_ref: 'turn_cap_0001', payload: { text: 'set a', final: false } }),
      expect.objectContaining({ turn_ref: 'turn_cap_0001', payload: { text: 'set a timer', final: false } }),
      expect.objectContaining({ turn_ref: 'turn_cap_0001', payload: { text: 'set a timer for ten', final: false } }),
    ]);
  });

  it('keeps the last 200 characters of a long hypothesis (the words being said)', async () => {
    const ctx = setup(['transcript']);
    await handleControl(ctx.deps, asWs(ctx.socket), ctx.session, turnStart('turn_cap_0002'), vi.fn());
    const long = `${'a'.repeat(150)} ${'b'.repeat(100)}`;
    frameAt(ctx, Date.now(), long, 0);
    const [partial] = transcripts(ctx.socket);
    expect(partial?.payload).toEqual({ text: long.slice(-200), final: false });
  });

  it('sends nothing to a device without the transcript cap', async () => {
    const ctx = setup(['reply_text', 'end_of_turn']);
    await handleControl(ctx.deps, asWs(ctx.socket), ctx.session, turnStart('turn_cap_0003'), vi.fn());
    frameAt(ctx, Date.now(), 'set a timer', 0);
    expect(transcripts(ctx.socket)).toEqual([]);
  });
});

describe('the final transcript before the agent runs', () => {
  /** The turn's agent port: the harness agent behind every entry. */
  function harnessPort(agent: AgentImpl): AgentPort {
    return { kind: 'real', base: () => agent, create: () => agent, createInvocation: () => agent as never, withOfferedTools: (given) => given };
  }

  function turnDeps(order: string[], text: string, harness: AgentHarness): TurnDeps {
    const unexpected = (name: string) => (): never => { throw new Error(`unexpected deps.${name}`); };
    return {
      getDb: unexpected('getDb') as TurnDeps['getDb'],
      embedder: unexpected('embedder') as TurnDeps['embedder'],
      accountEvents: unexpected('accountEvents') as TurnDeps['accountEvents'],
      timersChanged: unexpected('timersChanged') as TurnDeps['timersChanged'],
      stt: vi.fn(async () => { order.push('stt'); return { text, model: 'test/batch-1', seconds: 1 }; }) as unknown as TurnDeps['stt'],
      ttsPcm: vi.fn(async () => ({ pcm: Buffer.alloc(640), sourceRateHz: 16_000 })) as unknown as TurnDeps['ttsPcm'],
      ttsMp3: unexpected('ttsMp3') as TurnDeps['ttsMp3'],
      agent: harnessPort(harness.agent as unknown as AgentImpl),
      deviceSessions: { flushPending: vi.fn() } as unknown as TurnDeps['deviceSessions'],
    };
  }

  /** One turn. `callsAt` holds how many model calls the agent had made when each message type was first sent. */
  async function turn(caps: string[], text: string): Promise<{ socket: FakeSocket; order: string[]; harness: AgentHarness; callsAt: Record<string, number> }> {
    const order: string[] = [];
    const harness = createAgentHarness([words('Timer set for ten minutes.')]);
    const callsAt: Record<string, number> = {};
    const socket = fakeSocket(order, (type) => { callsAt[type] ??= harness.calls(); });
    rememberSocketCaps(asWs(socket), caps);
    const session: DeviceSession = createSession();
    session.stage = 'responding';
    session.turnRef = 'turn_cap_0100';
    session.audioChunks = [Buffer.alloc(32_000, 3)];
    session.totalAudioBytes = 32_000;
    session.turnAbort = new AbortController();
    await runTurn(turnDeps(order, text, harness), asWs(socket), session, 'turn_cap_0100');
    return { socket, order, harness, callsAt };
  }

  it('sends transcript {final: true} right after speech-to-text, before the agent and the reply', async () => {
    const { socket, order, callsAt } = await turn(['transcript', 'reply_text'], 'set a timer for ten minutes');
    expect(transcripts(socket)).toEqual([
      expect.objectContaining({ turn_ref: 'turn_cap_0100', payload: { text: 'set a timer for ten minutes', final: true } }),
    ]);
    expect(order.indexOf('send:transcript')).toBeGreaterThan(order.indexOf('stt'));
    // Before the agent: it had made no model call when the transcript went out, and its one call came before the reply.
    expect(callsAt.transcript).toBe(0);
    expect(callsAt.reply_text).toBe(1);
    expect(order.indexOf('send:transcript')).toBeLessThan(order.indexOf('send:reply_text'));
    const final = journalLines.find((line) => line.event === 'v2.transcript_final');
    expect(final).toMatchObject({ turn_id: 'turn_cap_0100', partials: 0, empty: false });
    expect(typeof final?.ms).toBe('number');
    expect(JSON.stringify(journalLines)).not.toContain('ten minutes');
  });

  it('sends an empty final when speech-to-text heard nothing', async () => {
    const { socket } = await turn(['transcript'], '   ');
    expect(transcripts(socket).map((dto) => dto.payload)).toEqual([{ text: '', final: true }]);
    expect(journalLines.find((line) => line.event === 'v2.transcript_final')).toMatchObject({ empty: true });
  });

  it('sends no transcript to a device without the cap, and the turn is otherwise the same', async () => {
    const { socket, harness } = await turn(['reply_text'], 'set a timer for ten minutes');
    expect(transcripts(socket)).toEqual([]);
    expect(harness.calls()).toBe(1);
    expect(socket.sent.map((dto) => dto.type)).toEqual(['status', 'reply_text', 'status', 'playback_start', 'playback_end', 'status']);
  });
});
