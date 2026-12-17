/**
 * Bob OS device settings without a database: their defaults, the PATCH body (mic_off false refused 400: only a touch
 * on the box turns the mic back on), the device_state keys a Bob OS box
 * reports and the device_control keys it is sent (only a socket whose hello caps list `os_settings` gets them; every
 * other device keeps its strict payload), the stored jsonb read back, and the session's copy of a report.
 * The store and route halves on Postgres are tests/devices/web-device-os-settings.test.ts (CI).
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WebSocket } from 'ws';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createDevicesRouter } from '../../src/devices/http.ts';
import { DEFAULT_DEVICE_SETTINGS, DEFAULT_OS_SETTINGS, forFirmware, parseStoredOs, pendingOnly } from '../../src/devices/settings-store.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { DeviceSettingsPatchSchema } from '../../src/web-schemas.ts';
import {
  ServerControlDtoSchema, V2_VERSION, deviceControlDto, parseClientControl, type ClientControlDto,
} from '../../src/voice/protocol.ts';
import { DeviceSessions } from '../../src/voice/device-sessions.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { createSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleControl } from '../../src/voice/session.ts';

const NIGHT = { schedule_on: false, from: '21:30', until: '06:45' };
const AMBIENT = { enabled: false, start_after_s: 30, slide_s: 120, kinds: ['photos', 'calendar'] };

describe('Bob OS settings defaults', () => {
  it('are cheerful, night 22:00-07:00 on, full notifications, the ambient feed on at 120 s / 10 s with every kind, and selfies only', () => {
    expect(DEFAULT_OS_SETTINGS).toEqual({
      mic_off: false, silent: false, dnd_until: null, personality: 'cheerful',
      night: { schedule_on: true, from: '22:00', until: '07:00' },
      notification_privacy: 'full',
      ambient: { enabled: true, start_after_s: 120, slide_s: 10, kinds: ['photos', 'tasks', 'routines', 'timers', 'calendar'] },
      ambient_photos: 'selfies',
    });
  });
});

describe('PATCH /api/devices/:id/settings body', () => {
  it.each([
    { mic_off: true }, { silent: true }, { dnd_until: 1_790_000_000_000 }, { dnd_until: null },
    { personality: 'calm' }, { personality: 'playful' }, { personality: 'gentle' }, { personality: 'cheerful' },
    { night: NIGHT }, { notification_privacy: 'private' }, { notification_privacy: 'auto' },
    { ambient: AMBIENT }, { ambient: { ...AMBIENT, kinds: [] } }, { ambient: { ...AMBIENT, start_after_s: 3600, slide_s: 5 } },
    { ambient_photos: 'selfies_and_chat' }, { ambient_photos: 'selfies' },
    { volume: 4, silent: true, night: NIGHT },
  ])('accepts %j', (body) => {
    expect(DeviceSettingsPatchSchema.safeParse(body).success).toBe(true);
  });

  it.each([
    { mic_off: 'yes' }, { silent: 1 }, { dnd_until: -5 }, { dnd_until: 1.5 }, { personality: 'grumpy' },
    { night: { ...NIGHT, from: '24:00' } }, { night: { ...NIGHT, until: '7:00' } }, { night: { schedule_on: true, from: '22:00' } },
    { night: { ...NIGHT, extra: 1 } }, { notification_privacy: 'some' },
    { ambient: { ...AMBIENT, start_after_s: 29 } }, { ambient: { ...AMBIENT, start_after_s: 3601 } },
    { ambient: { ...AMBIENT, slide_s: 4 } }, { ambient: { ...AMBIENT, slide_s: 121 } },
    { ambient: { ...AMBIENT, kinds: ['photos', 'photos'] } }, { ambient: { ...AMBIENT, kinds: ['weather'] } },
    { ambient: { enabled: true, start_after_s: 120, kinds: [] } }, { ambient_photos: 'everything' },
    { mic_off: false }, { mic_off: false, silent: true },
  ])('refuses %j', (body) => {
    expect(DeviceSettingsPatchSchema.safeParse(body).success).toBe(false);
  });
});

describe('PATCH /api/devices/:id/settings with mic_off false', () => {
  it('is a 400 that says only a touch turns the mic back on, refused before the database is asked', async () => {
    const getDb = vi.fn(async (): Promise<Db> => { throw new Error('no database here'); });
    const app = express();
    app.use(express.json());
    app.use('/api/devices', createDevicesRouter({
      getDb, requireActiveSession: async (_request, _response, next) => { next(); },
      events: { publish: vi.fn() }, deviceSessions: new DeviceSessions({ subscribe: () => () => undefined }),
    }));
    const server = await new Promise<Server>((resolve) => { const listening = app.listen(0, () => resolve(listening)); });
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/devices/00000000-0000-4000-8000-0000000000b0/settings`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mic_off: false, silent: true }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code: 'invalid_request', message: 'only a touch on the box turns the mic back on', fields: ['mic_off'] } });
      expect(getDb).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});

describe('the Bob OS keys on the wire', () => {
  const state = (payload: Record<string, unknown>): string => JSON.stringify({
    v: 1, type: 'device_state', id: 'dstate_0123456789abcdef',
    payload: { volume: 5, muted: false, mode: 'wake', dnd: true, battery_pct: 80, charging: true, fw_version: '0.2.0', ...payload },
  });

  it('device_state carries mic_off, silent, dnd_until and personality from a Bob OS box', () => {
    const parsed = parseClientControl(Buffer.from(state({ mic_off: true, silent: false, dnd_until: 1_790_000_000_000, personality: 'calm' })));
    expect(parsed.ok && parsed.value.type === 'device_state' && parsed.value.payload).toMatchObject({
      mic_off: true, silent: false, dnd_until: 1_790_000_000_000, personality: 'calm',
    });
    expect(parseClientControl(Buffer.from(state({ dnd_until: null }))).ok).toBe(true);
  });

  it('reads a personality it does not know as absent, and refuses a wrongly typed key', () => {
    const parsed = parseClientControl(Buffer.from(state({ personality: 'grumpy', silent: true })));
    expect(parsed.ok && parsed.value.type === 'device_state' && parsed.value.payload.personality).toBeUndefined();
    expect(parseClientControl(Buffer.from(state({ mic_off: 'yes' })))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
  });

  it('device_control keeps the contract order with the Bob OS keys last', () => {
    const dto = deviceControlDto({
      ambient: DEFAULT_OS_SETTINGS.ambient, notification_privacy: 'auto', night: NIGHT, personality: 'playful', dnd_until: null,
      silent: true, mic_off: false, wake_word: 'bob', dnd: true, mode: 'wake', muted: false, volume: 3,
    });
    expect(Object.keys(dto.payload)).toEqual([
      'volume', 'muted', 'mode', 'dnd', 'wake_word', 'mic_off', 'silent', 'dnd_until', 'personality', 'night', 'notification_privacy', 'ambient',
    ]);
    expect(ServerControlDtoSchema.safeParse(dto).success).toBe(true);
    expect(Object.keys(deviceControlDto({ silent: true }).payload)).toEqual(['silent']);
  });
});

describe('device_control to a socket', () => {
  function box(caps: string[]): { socket: WebSocket; sent: () => Array<Record<string, unknown>> } {
    const send = vi.fn();
    const socket = { readyState: 1, send } as unknown as WebSocket;
    rememberSocketCaps(socket, caps);
    return { socket, sent: () => send.mock.calls.map(([text]) => (JSON.parse(String(text)) as { payload: Record<string, unknown> }).payload) };
  }
  const registry = new DeviceSessions({ subscribe: () => () => undefined });
  const session = { id: 'session_os_000001', stage: 'ready' as const };

  it('carries the Bob OS keys only to a socket whose hello caps list os_settings', () => {
    const portal = box(['os_settings', 'reply_text']);
    const cardputer = box(['reply_text', 'wake_word']);
    const patch = { volume: 4, silent: true, personality: 'gentle' as const, ambient: AMBIENT as typeof DEFAULT_OS_SETTINGS.ambient };
    expect(registry.pushDeviceControl(portal.socket, session, patch)).toBe(true);
    expect(registry.pushDeviceControl(cardputer.socket, session, patch)).toBe(true);
    expect(portal.sent()).toEqual([{ volume: 4, silent: true, personality: 'gentle', ambient: AMBIENT }]);
    expect(cardputer.sent()).toEqual([{ volume: 4 }]);
  });

  it('sends nothing to an older device when the change is Bob OS only', () => {
    const cardputer = box(['reply_text']);
    expect(registry.pushDeviceControl(cardputer.socket, session, { night: NIGHT, mic_off: true })).toBe(false);
    expect(cardputer.sent()).toEqual([]);
  });

  it('never sends mic_off: false, since only touch turns the mic back on', () => {
    const portal = box(['os_settings']);
    expect(registry.pushDeviceControl(portal.socket, session, { mic_off: false, silent: true })).toBe(true);
    expect(registry.pushDeviceControl(portal.socket, session, { mic_off: false })).toBe(false);
    expect(registry.pushDeviceControl(portal.socket, session, { mic_off: true })).toBe(true);
    expect(portal.sent()).toEqual([{ silent: true }, { mic_off: true }]);
  });
});

describe('stored settings', () => {
  it('forFirmware adds every Bob OS key only when given them', () => {
    const legacy = forFirmware({ ...DEFAULT_DEVICE_SETTINGS }, false);
    expect(Object.keys(legacy).sort()).toEqual(['dnd', 'mode', 'muted', 'volume']);
    const os = forFirmware({ ...DEFAULT_DEVICE_SETTINGS }, true, false, { ...DEFAULT_OS_SETTINGS, silent: true });
    expect(os).toMatchObject({ volume: 6, ring_seconds: 30, silent: true, personality: 'cheerful', night: DEFAULT_OS_SETTINGS.night, ambient: DEFAULT_OS_SETTINGS.ambient });
    expect(os).toHaveProperty('dnd_until', null);
  });

  it('pendingOnly keeps just the keys a web change left pending, the whole set only for a row from before keys were kept', () => {
    const full = forFirmware({ ...DEFAULT_DEVICE_SETTINGS }, false, false, { ...DEFAULT_OS_SETTINGS, personality: 'calm' });
    expect(pendingOnly(full, ['personality'])).toEqual({ personality: 'calm' });
    expect(pendingOnly(full, ['volume', 'dnd'])).toEqual({ volume: 6, dnd: false });
    expect(pendingOnly(full, [])).toEqual(full);
  });

  it('parseStoredOs keeps the stored keys that parse and drops the rest', () => {
    expect(parseStoredOs({})).toEqual({});
    expect(parseStoredOs(null)).toEqual({});
    expect(parseStoredOs([1, 2])).toEqual({});
    expect(parseStoredOs({ personality: 'calm', silent: true, night: NIGHT })).toEqual({ personality: 'calm', silent: true, night: NIGHT });
    expect(parseStoredOs({ personality: 'grumpy', silent: 'yes', mic_off: true, extra: 1 })).toEqual({ mic_off: true });
    expect(parseStoredOs(JSON.stringify({ dnd_until: 1_790_000_000_000 }))).toEqual({ dnd_until: 1_790_000_000_000 });
  });
});

describe('device_state on the session', () => {
  const deviceState = (payload: Record<string, unknown>): ClientControlDto => ({
    v: V2_VERSION, type: 'device_state', id: 'dstate_0123456789abcdef',
    payload: { volume: 5, muted: false, mode: 'wake', dnd: false, battery_pct: null, charging: null, fw_version: '0.2.0', ...payload },
  }) as unknown as ClientControlDto;
  const deps = { getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } } as unknown as SessionDeps;
  const report = { mic_off: true, silent: true, dnd_until: 1_790_000_000_000, personality: 'playful' };

  it('keeps a Bob OS box reported keys', async () => {
    const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(socket, ['os_settings']);
    const session = createSession();
    session.stage = 'ready';
    await handleControl(deps, socket, session, deviceState(report), vi.fn());
    expect(session.deviceState).toMatchObject(report);
  });

  it('drops them from a device that did not advertise os_settings', async () => {
    const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(socket, ['reply_text']);
    const session = createSession();
    session.stage = 'ready';
    await handleControl(deps, socket, session, deviceState(report), vi.fn());
    expect(session.deviceState).toMatchObject({ volume: 5, mode: 'wake' });
    for (const key of Object.keys(report)) expect(session.deviceState).not.toHaveProperty(key);
  });
});
