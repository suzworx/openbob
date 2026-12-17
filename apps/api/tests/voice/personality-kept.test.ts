/**
 * A Bob OS box's personality survives a device_state that does not carry it (the box does not resend it on every
 * report), so the next turn's context still has the personality's style sentence. No database.
 */
import type { WebSocket } from 'ws';
import type { CreateBobAgentOptions } from '@bob/ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { V2_VERSION, type ClientControlDto } from '../../src/voice/protocol.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { createSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleControl } from '../../src/voice/session.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { voiceAgent } from '../../src/turn/policy.ts';
import type { AgentImpl, AgentPort } from '../../src/voice/agent-port.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';

const PAYLOAD = { volume: 5, muted: false, mode: 'wake', dnd: false, battery_pct: null, charging: null, fw_version: '0.2.0' };
const deviceState = (payload: Record<string, unknown>): ClientControlDto => ({
  v: V2_VERSION, type: 'device_state', id: 'dstate_0123456789abcdef', payload: { ...PAYLOAD, ...payload },
}) as unknown as ClientControlDto;
const deps = (): SessionDeps =>
  ({ getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } }) as unknown as SessionDeps;

beforeEach(() => setJournalSink(() => undefined));
afterEach(() => setJournalSink(null));

describe("a Bob box's personality across device_state reports", () => {
  it('keeps a stored personality when a report omits it, and the next turn still carries the style', async () => {
    const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(socket, ['os_settings']);
    const session = createSession();
    session.stage = 'ready';
    await handleControl(deps(), socket, session, deviceState({ personality: 'calm' }), vi.fn());
    await handleControl(deps(), socket, session, deviceState({ volume: 7 }), vi.fn());
    expect(session.deviceState).toMatchObject({ volume: 7, personality: 'calm' });

    const create = vi.fn((_options: CreateBobAgentOptions) => ({}) as AgentImpl);
    const port = { kind: 'real', base: () => ({}) as AgentImpl, create, createInvocation: () => ({}) as never, withOfferedTools: (given: unknown) => given } as unknown as AgentPort;
    voiceAgent({ agent: port } as unknown as TurnDeps, session);
    expect(create.mock.calls[0]?.[0].memoryContext).toContain('Personality set on this Bob box: calm.');
  });

  it('takes a new personality when a report carries one', async () => {
    const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(socket, ['os_settings']);
    const session = createSession();
    session.stage = 'ready';
    await handleControl(deps(), socket, session, deviceState({ personality: 'calm' }), vi.fn());
    await handleControl(deps(), socket, session, deviceState({ personality: 'playful' }), vi.fn());
    expect(session.deviceState?.personality).toBe('playful');
  });

  it('a later report with mic_off false, silent false and dnd_until null clears the earlier true and time', async () => {
    const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(socket, ['os_settings']);
    const session = createSession();
    session.stage = 'ready';
    await handleControl(deps(), socket, session, deviceState({ mic_off: true, silent: true, dnd_until: 1_790_000_000_000 }), vi.fn());
    expect(session.deviceState).toMatchObject({ mic_off: true, silent: true, dnd_until: 1_790_000_000_000 });
    await handleControl(deps(), socket, session, deviceState({ mic_off: false, silent: false, dnd_until: null }), vi.fn());
    expect(session.deviceState).toMatchObject({ mic_off: false, silent: false, dnd_until: null });
  });
});
