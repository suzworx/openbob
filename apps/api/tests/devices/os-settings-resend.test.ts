/**
 * What a reconnecting Bob box is sent after welcome: only the settings a web change left pending, never the whole
 * stored set. The case that matters: the box was muted (mic_off) while offline, so the server still holds mic_off
 * false; a web edit then sets personality; on reconnect the box gets { personality } alone, so the resend can never
 * turn its mic back on. A Cardputer gets the same rule: its offline speaker mute survives a web volume edit. The store
 * is mocked (its SQL half is tests/devices/device-settings-sync.test.ts on Postgres); the hello workflow, the registry
 * and the push are real.
 */
import type { WebSocket } from 'ws';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/devices/settings-store.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/devices/settings-store.ts')>()),
  getDeviceSettings: vi.fn(),
  refreshModelFromBoard: vi.fn(async () => undefined),
}));
vi.mock('../../src/conversations/active.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/conversations/active.ts')>()),
  getActive: vi.fn(async () => null),
}));
vi.mock('../../src/spaces/active.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/spaces/active.ts')>()),
  getActiveSpace: vi.fn(async () => null),
}));
vi.mock('../../src/voice/device-tools.ts', async (orig) => ({
  ...(await orig<typeof import('../../src/voice/device-tools.ts')>()),
  sendTimersStateOnWelcome: vi.fn(async () => undefined),
}));

import { DEFAULT_DEVICE_SETTINGS, DEFAULT_OS_SETTINGS, getDeviceSettings } from '../../src/devices/settings-store.ts';
import { DeviceSessions } from '../../src/voice/device-sessions.ts';
import { V2_VERSION, type ClientControlDto } from '../../src/voice/protocol.ts';
import { createSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleControl } from '../../src/voice/session.ts';

type Stored = NonNullable<Awaited<ReturnType<typeof getDeviceSettings>>>;

/** A Bob OS box's hello caps; a Cardputer's, which take no Bob OS keys. */
const BOB_CAPS = ['os_settings', 'reply_text'];
const CARDPUTER_CAPS = ['reply_text', 'timers_state', 'announce'];

async function reconnect(stored: Stored, caps: string[] = BOB_CAPS): Promise<Array<Record<string, unknown>>> {
  vi.mocked(getDeviceSettings).mockResolvedValue(stored);
  const send = vi.fn();
  const socket = { readyState: 1, send } as unknown as WebSocket;
  const deps = { getDb: async () => ({}), deviceSessions: new DeviceSessions({ subscribe: () => () => undefined }) } as unknown as SessionDeps;
  const session = createSession({ kind: 'device', userId: '00000000-0000-4000-8000-000000000001', deviceId: '00000000-0000-4000-8000-0000000000b0', name: 'Kitchen Bob' });
  const hello = { v: V2_VERSION, type: 'hello', id: 'hello_0123456789abcdef', payload: { format_id: 2, caps } };
  await handleControl(deps, socket, session, hello as unknown as ClientControlDto, vi.fn());
  return send.mock.calls.map(([text]) => JSON.parse(String(text)) as { type: string; payload: Record<string, unknown> })
    .filter((dto) => dto.type === 'device_control').map((dto) => dto.payload);
}

const stored = (overrides: Partial<Stored>): Stored => ({
  ...DEFAULT_DEVICE_SETTINGS, os: { ...DEFAULT_OS_SETTINGS }, pendingPush: false, pendingKeys: [], deviceReported: true, ringReported: false,
  wakeWordReported: false, wakeWordPending: false, updatedAt: 1, ...overrides,
});

describe('a reconnect after an offline mute and a web edit', () => {
  it('sends only the web edit, never mic_off, so the resend cannot turn the mic back on', async () => {
    // The server still holds mic_off false: the box was muted while offline. The web then set personality.
    const pushes = await reconnect(stored({ os: { ...DEFAULT_OS_SETTINGS, mic_off: false, personality: 'calm' }, pendingPush: true, pendingKeys: ['personality'] }));
    expect(pushes).toEqual([{ personality: 'calm' }]);
  });

  it('sends nothing when nothing is pending', async () => {
    expect(await reconnect(stored({ os: { ...DEFAULT_OS_SETTINGS, mic_off: false } }))).toEqual([]);
  });
});

describe('a Cardputer reconnect after an offline mute and a web edit', () => {
  it('sends only the web edit: never muted false, never a Bob OS key', async () => {
    // The Cardputer muted its speaker while offline (the server still holds muted false); the web then set volume 3.
    const cardputer = stored({ volume: 3, muted: false, os: undefined, pendingPush: true, pendingKeys: ['volume'] });
    expect(await reconnect(cardputer, CARDPUTER_CAPS)).toEqual([{ volume: 3 }]);
  });

  it('resends the whole stored set only for a change made before the keys were kept', async () => {
    const old = stored({ volume: 3, os: undefined, pendingPush: true, pendingKeys: [] });
    expect(await reconnect(old, CARDPUTER_CAPS)).toEqual([{ volume: 3, muted: false, mode: 'ptt', dnd: false }]);
  });
});
