/**
 * Bob OS's Camera switch on the wire, the session and the turn (no database). A box with cap `os_settings` reports
 * `camera_off` in device_state (its switch or privacy holds the camera off): it parses, is kept on the session and
 * journaled as a boolean, and is dropped from any other device. While it is true the device turn is not offered
 * take_selfie and its context says the camera is off, so Bob answers that naturally instead of promising a photo.
 */
import type { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { V2_VERSION, parseClientControl, type ClientControlDto, type SessionDto } from '../../src/voice/protocol.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { createSession, type DeviceSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleControl } from '../../src/voice/session.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { createToolRegistry } from '../../src/voice/tool-registry.ts';
import { firstPartyToolProviders, type FirstPartyToolContext } from '../../src/voice/tool-providers.ts';
import { CAMERA_OFF_NOTE, cameraOffNote } from '../../src/turn/camera.ts';
import type { Db } from '../../src/platform/db/db.ts';

const PAYLOAD = { volume: 5, muted: false, mode: 'wake', dnd: false, battery_pct: null, charging: null, fw_version: '0.2.0' };
const deviceState = (payload: Record<string, unknown>): ClientControlDto => ({
  v: V2_VERSION, type: 'device_state', id: 'dstate_0123456789abcdef', payload: { ...PAYLOAD, ...payload },
}) as unknown as ClientControlDto;

function box(caps: string[]): { socket: WebSocket; session: DeviceSession } {
  const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
  rememberSocketCaps(socket, caps);
  const session = createSession();
  session.stage = 'ready';
  return { socket, session };
}
const deps = (): SessionDeps =>
  ({ getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } }) as unknown as SessionDeps;

let lines: Array<Record<string, unknown>>;
beforeEach(() => {
  lines = [];
  setJournalSink((line) => lines.push(JSON.parse(line)));
});
afterEach(() => setJournalSink(null));

describe('camera_off on the wire and the session', () => {
  const raw = (payload: Record<string, unknown>): Buffer => Buffer.from(JSON.stringify(deviceState(payload)));

  it('device_state parses with camera_off true or false, and refuses one that is not a boolean', () => {
    for (const off of [true, false]) {
      const parsed = parseClientControl(raw({ camera_off: off }));
      expect(parsed.ok && parsed.value.type === 'device_state' && parsed.value.payload.camera_off).toBe(off);
    }
    expect(parseClientControl(raw({ camera_off: 'yes' }))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
  });

  it('keeps what a Bob OS box reports, and journals the boolean only', async () => {
    const { socket, session } = box(['os_settings']);
    await handleControl(deps(), socket, session, deviceState({ camera_off: true }), vi.fn());
    expect(session.deviceState?.camera_off).toBe(true);
    expect(lines.find((line) => line.event === 'v2.device_state')).toMatchObject({ camera_off: true });
    await handleControl(deps(), socket, session, deviceState({ camera_off: false }), vi.fn());
    expect(session.deviceState?.camera_off).toBe(false);
  });

  it('drops it from a device that did not advertise os_settings', async () => {
    const { socket, session } = box(['reply_text']);
    await handleControl(deps(), socket, session, deviceState({ camera_off: true }), vi.fn());
    expect(session.deviceState).not.toHaveProperty('camera_off');
    expect(lines.find((line) => line.event === 'v2.device_state')).not.toHaveProperty('camera_off');
  });
});

describe('the turn while the camera is off', () => {
  const registry = createToolRegistry<FirstPartyToolContext>(firstPartyToolProviders());
  const late = async (state: Record<string, unknown> | undefined): Promise<string[]> => Object.keys(await registry.resolve({
    db: {} as Db, userId: 'u', timeZone: 'UTC', spaceId: null, timersChanged: () => Promise.resolve(),
    device: { registry: { hasCap: () => true } as never, userId: 'u', deviceId: 'box', state: () => state as never },
  }, 'late'));

  it('is not offered take_selfie; with the camera on (or never reported) it is', async () => {
    expect(await late({ ...PAYLOAD, camera_off: true })).not.toContain('take_selfie');
    expect(await late({ ...PAYLOAD, camera_off: false })).toContain('take_selfie');
    expect(await late(undefined)).toContain('take_selfie');
  });

  it('tells the model the camera is off, and says nothing otherwise', () => {
    const session = (state: Record<string, unknown> | undefined): SessionDto => ({ ...createSession(), deviceState: state as never });
    expect(cameraOffNote(session({ ...PAYLOAD, camera_off: true }))).toBe(CAMERA_OFF_NOTE);
    expect(cameraOffNote(session({ ...PAYLOAD, camera_off: false }))).toBeNull();
    expect(cameraOffNote(session(undefined))).toBeNull();
  });
});
