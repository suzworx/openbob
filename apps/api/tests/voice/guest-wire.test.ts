/**
 * Bob OS guest mode on the wire and the session (no database). A box with cap `os_settings` may report `guest` in
 * device_state: it parses, is kept on the session and journaled as a boolean, and is dropped from any other device.
 * turn_start pins whether the turn is a guest's, so a turn never changes sides halfway. While a guest is at the box the
 * household's reminders and notices wait; timers and alarms still ring, and what waited is delivered when the guest leaves.
 */
import type { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { V2_VERSION, parseClientControl, type ClientControlDto } from '../../src/voice/protocol.ts';
import { DeviceSessions, type Announcement } from '../../src/voice/device-sessions.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { createSession, type DeviceSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleControl } from '../../src/voice/session.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const PAYLOAD = { volume: 5, muted: false, mode: 'wake', dnd: false, battery_pct: null, charging: null, fw_version: '0.2.0' };
const deviceState = (payload: Record<string, unknown>): ClientControlDto => ({
  v: V2_VERSION, type: 'device_state', id: 'dstate_0123456789abcdef', payload: { ...PAYLOAD, ...payload },
}) as unknown as ClientControlDto;
const turnStart = (turnRef: string): ClientControlDto => ({
  v: V2_VERSION, type: 'turn_start', id: 'tstart_0123456789abcdef', turn_ref: turnRef, payload: {},
}) as unknown as ClientControlDto;

type Sent = { type: string; payload: Record<string, unknown> };
function box(caps: string[]): { socket: WebSocket; session: DeviceSession; sent: Sent[] } {
  const sent: Sent[] = [];
  const socket = { readyState: 1, send: vi.fn((text: string) => { sent.push(JSON.parse(text) as Sent); }) } as unknown as WebSocket;
  rememberSocketCaps(socket, caps);
  const session = createSession();
  session.stage = 'ready';
  return { socket, session, sent };
}
const deps = (deviceSessions: Partial<DeviceSessions> = { flushPending: vi.fn() }): SessionDeps =>
  ({ getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions }) as unknown as SessionDeps;

let lines: Array<Record<string, unknown>>;
beforeEach(() => {
  lines = [];
  setJournalSink((line) => lines.push(JSON.parse(line)));
});
afterEach(() => setJournalSink(null));

describe('guest on the wire', () => {
  const raw = (payload: Record<string, unknown>): Buffer => Buffer.from(JSON.stringify(deviceState(payload)));

  it('device_state parses with guest true or false, and without it', () => {
    for (const guest of [true, false]) {
      const parsed = parseClientControl(raw({ guest }));
      expect(parsed.ok && parsed.value.type === 'device_state' && parsed.value.payload.guest).toBe(guest);
    }
    const plain = parseClientControl(raw({}));
    expect(plain.ok && plain.value.type === 'device_state' && 'guest' in plain.value.payload).toBe(false);
  });

  it('refuses a guest that is not a boolean', () => {
    expect(parseClientControl(raw({ guest: 'Grandma' }))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
  });
});

describe('guest on the session', () => {
  it('keeps what a Bob OS box reports, and journals the boolean only', async () => {
    const { socket, session } = box(['os_settings']);
    await handleControl(deps(), socket, session, deviceState({ guest: true }), vi.fn());
    expect(session.deviceState?.guest).toBe(true);
    expect(lines.find((line) => line.event === 'v2.device_state')).toMatchObject({ guest: true });
    await handleControl(deps(), socket, session, deviceState({ guest: false }), vi.fn());
    expect(session.deviceState?.guest).toBe(false);
    expect(lines.filter((line) => line.event === 'v2.device_state').at(-1)).toMatchObject({ guest: false });
  });

  it('keeps the guest through a report without the key: only an explicit false ends the visit', async () => {
    const { socket, session } = box(['os_settings']);
    await handleControl(deps(), socket, session, deviceState({ guest: true }), vi.fn());
    await handleControl(deps(), socket, session, deviceState({ volume: 7 }), vi.fn());
    expect(session.deviceState?.guest).toBe(true);
    expect(lines.filter((line) => line.event === 'v2.device_state').at(-1)).toMatchObject({ guest: true });
    await handleControl(deps(), socket, session, deviceState({ guest: false }), vi.fn());
    expect(session.deviceState?.guest).toBe(false);
  });

  it('a box that never reported a guest stays without the key', async () => {
    const { socket, session } = box(['os_settings']);
    await handleControl(deps(), socket, session, deviceState({}), vi.fn());
    expect(session.deviceState).not.toHaveProperty('guest');
    expect(lines.filter((line) => line.event === 'v2.device_state').at(-1)).not.toHaveProperty('guest');
  });

  it('drops it from a device that did not advertise os_settings', async () => {
    const { socket, session } = box(['reply_text']);
    await handleControl(deps(), socket, session, deviceState({ guest: true }), vi.fn());
    expect(session.deviceState).toMatchObject({ volume: 5, mode: 'wake' });
    expect(session.deviceState).not.toHaveProperty('guest');
    expect(lines.find((line) => line.event === 'v2.device_state')).not.toHaveProperty('guest');
  });
});

describe('whose turn it is', () => {
  it('is pinned at turn_start from the last report, and a report during the turn changes only the next one', async () => {
    const { socket, session } = box(['os_settings']);
    await handleControl(deps(), socket, session, deviceState({}), vi.fn());
    await handleControl(deps(), socket, session, turnStart('turn_owner_000001'), vi.fn());
    expect(session.guestTurn).toBe(false);
    // The household's "yes, guest mode" turn is still theirs when the box switches halfway through it.
    await handleControl(deps(), socket, session, deviceState({ guest: true }), vi.fn());
    expect(session.guestTurn).toBe(false);
    session.stage = 'ready';
    await handleControl(deps(), socket, session, turnStart('turn_guest_000002'), vi.fn());
    expect(session.guestTurn).toBe(true);
    // And a guest's turn stays a guest's when the household ends guest mode on the screen.
    await handleControl(deps(), socket, session, deviceState({ guest: false }), vi.fn());
    expect(session.guestTurn).toBe(true);
    session.stage = 'ready';
    await handleControl(deps(), socket, session, turnStart('turn_owner_000003'), vi.fn());
    expect(session.guestTurn).toBe(false);
  });

  it('is a guest\'s until a Bob OS box has reported its settings (a reconnect mid-visit), and never on another device', async () => {
    const fresh = box(['os_settings']);
    await handleControl(deps(), fresh.socket, fresh.session, turnStart('turn_early_000001'), vi.fn());
    expect(fresh.session.guestTurn).toBe(true);
    const other = box(['reply_text']);
    await handleControl(deps(), other.socket, other.session, turnStart('turn_early_000002'), vi.fn());
    expect(other.session.guestTurn).toBe(false);
  });

  it("forgets a guest's chat when guest mode starts and when it ends", async () => {
    const { socket, session } = box(['os_settings']);
    session.guestMessages = [{ role: 'user', content: 'left over from an earlier visit' }];
    await handleControl(deps(), socket, session, deviceState({ guest: true }), vi.fn());
    expect(session.guestMessages).toBeUndefined();
    session.guestMessages = [{ role: 'user', content: 'tell me a joke' }];
    // Another report in the same visit (a volume key) keeps the chat.
    await handleControl(deps(), socket, session, deviceState({ guest: true, volume: 7 }), vi.fn());
    expect(session.guestMessages).toHaveLength(1);
    await handleControl(deps(), socket, session, deviceState({ guest: false }), vi.fn());
    expect(session.guestMessages).toBeUndefined();
  });
});

describe('announcements while a guest is at the box', () => {
  const announcement = (kind: Announcement['kind'], id: string): Announcement => ({
    announce_id: id, kind, title: kind === 'timer' ? 'Pasta' : 'Dentist at four', body: '', ring: kind === 'timer' || kind === 'alarm',
    expires_at: Date.now() + 60_000,
  });

  function guestBox(): { registry: DeviceSessions; socket: WebSocket; session: DeviceSession; announced: () => string[] } {
    const registry = new DeviceSessions({ subscribe: () => () => undefined });
    const { socket, session, sent } = box(['os_settings']);
    session.deviceState = { volume: 5, muted: false, mode: 'wake', dnd: false, guest: true };
    session.settingsReported = true;
    registry.register(socket, session, 'user-guest', 'box-guest');
    return { registry, socket, session, announced: () => sent.filter((dto) => dto.type === 'announce').map((dto) => String(dto.payload.kind)) };
  }

  it("holds the household's reminders and notices, and still rings timers and alarms", () => {
    const { registry, announced } = guestBox();
    registry.announce('user-guest', announcement('reminder', 'rem_0123456789'));
    registry.announce('user-guest', announcement('notice', 'not_0123456789'));
    registry.announce('user-guest', announcement('timer', 'tim_0123456789'));
    registry.announce('user-guest', announcement('alarm', 'alm_0123456789'));
    expect(announced()).toEqual(['timer', 'alarm']);
    // Each held item is journaled once, not again on every later flush.
    const held = lines.filter((line) => line.event === 'v2.announce_held' && line.reason === 'guest');
    expect(held.reduce((total, line) => total + Number(line.count), 0)).toBe(2);
    expect(JSON.stringify(lines)).not.toContain('Dentist');
  });

  /** A Bob OS box just reconnected: seeded from its stored settings (which never hold guest), nothing reported yet. */
  function reconnectedBox(): ReturnType<typeof guestBox> {
    const made = guestBox();
    made.session.deviceState = { volume: 5, muted: false, mode: 'wake', dnd: false };
    made.session.settingsReported = undefined;
    return made;
  }

  it('holds them on a reconnect until the box has said who is there, and keeps holding for a guest', async () => {
    const { registry, socket, session, announced } = reconnectedBox();
    registry.announce('user-guest', announcement('reminder', 'rem_0123456789'));
    registry.announce('user-guest', announcement('timer', 'tim_0123456789'));
    // The replay right after welcome (workflow-device-hello.ts).
    registry.flushPending(session);
    expect(announced()).toEqual(['timer']);
    await handleControl(deps(registry), socket, session, deviceState({ guest: true }), vi.fn());
    expect(announced()).toEqual(['timer']);
  });

  it('delivers them on the first report when no guest is there', async () => {
    const { registry, socket, session, announced } = reconnectedBox();
    registry.announce('user-guest', announcement('reminder', 'rem_0123456789'));
    registry.flushPending(session);
    expect(announced()).toEqual([]);
    await handleControl(deps(registry), socket, session, deviceState({}), vi.fn());
    expect(announced()).toEqual(['reminder']);
  });

  it('a device without os_settings gets its replay at once, as before', () => {
    const registry = new DeviceSessions({ subscribe: () => () => undefined });
    const { socket, session, sent } = box(['reply_text']);
    registry.register(socket, session, 'user-plain', 'box-plain');
    registry.announce('user-plain', announcement('reminder', 'rem_0123456789'));
    expect(sent.filter((dto) => dto.type === 'announce')).toHaveLength(1);
  });

  it('delivers what it held once the box reports the guest has left', async () => {
    const { registry, socket, session, announced } = guestBox();
    registry.announce('user-guest', announcement('reminder', 'rem_0123456789'));
    expect(announced()).toEqual([]);
    await handleControl(deps(registry), socket, session, deviceState({ guest: false }), vi.fn());
    expect(announced()).toEqual(['reminder']);
  });
});
