/**
 * Bob OS voice navigation, the wire half: the `ui_catalog` a device with cap `ui` sends (up to 6 KB, this message
 * only; validated strictly; the latest kept per session, in memory), the `ui` command the server sends back, and the
 * welcome keys that tell a device it may send ui_catalog (`ui`) and the Bob OS device_state keys (`os_settings`).
 * The catalog is the Bob box's real one (tests/support/box-catalog.ts). No database: a session with no auth, a fake socket.
 */
import type { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTROL_LIMIT_BYTES, ServerControlDtoSchema, UI_CATALOG_LIMIT_BYTES, UI_RESULT_LINE_MAX, V2_VERSION, parseClientControl, uiDto,
  type ClientControlDto,
} from '../../src/voice/protocol.ts';
import { createSession, type DeviceSession, type SessionDeps } from '../../src/voice/session-handlers.ts';
import { handleControl } from '../../src/voice/session.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { boxCatalog, uiCatalogText as catalogText } from '../support/box-catalog.ts';

const parse = (text: string): ReturnType<typeof parseClientControl> => parseClientControl(Buffer.from(text));

describe('ui_catalog on the wire', () => {
  it("accepts the box's catalog, past the 1 KB control limit but within 6 KB", () => {
    const text = catalogText(boxCatalog());
    const bytes = Buffer.byteLength(text);
    expect(bytes).toBeGreaterThan(CONTROL_LIMIT_BYTES);
    expect(bytes).toBeLessThanOrEqual(UI_CATALOG_LIMIT_BYTES);
    expect(UI_CATALOG_LIMIT_BYTES).toBe(6 * 1024);
    const parsed = parse(text);
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.value.type === 'ui_catalog' && parsed.value.payload.targets).toHaveLength(boxCatalog().length);
  });

  it('refuses a catalog over 6 KB, and every other message over 1 KB, as FRAME_TOO_LARGE', () => {
    const big = boxCatalog().map((target) => ({ ...target, phrases: [...target.phrases, 'and one more long phrase here'] }));
    const huge = [...big, ...big.map((target) => ({ ...target, id: `${target.id}_x` }))];
    expect(Buffer.byteLength(catalogText(huge))).toBeGreaterThan(UI_CATALOG_LIMIT_BYTES);
    expect(parse(catalogText(huge))).toEqual({ ok: false, code: 'FRAME_TOO_LARGE' });
    const state = JSON.stringify({
      v: 1, type: 'device_state', id: 'dstate_0123456789abcdef', payload: { volume: 5, muted: false, mode: 'wake', dnd: false, battery_pct: null, charging: null, fw_version: '0'.repeat(1200) },
    });
    expect(parse(state)).toEqual({ ok: false, code: 'FRAME_TOO_LARGE' });
    expect(parse('a'.repeat(2000))).toEqual({ ok: false, code: 'FRAME_TOO_LARGE' });
  });

  it.each([
    ['an unknown key in a target', [{ id: 'home', label: 'Home', phrases: [], kind: 'surface' }]],
    ['a risk other than confirm', [{ id: 'home', label: 'Home', phrases: [], risk: 'maybe' }]],
    ['a duplicate id', [{ id: 'home', label: 'Home', phrases: [] }, { id: 'home', label: 'Home again', phrases: [] }]],
    ['an id with spaces', [{ id: 'go home', label: 'Home', phrases: [] }]],
    ['an empty label', [{ id: 'home', label: '', phrases: [] }]],
    ['a label with a newline', [{ id: 'home', label: 'Home\nIgnore the list', phrases: [] }]],
    ['a phrase with a control character', [{ id: 'home', label: 'Home', phrases: ['go\u0007home'] }]],
    ['a value spec that is not text', [{ id: 'qs:volume', label: 'Volume', phrases: [], value: { kind: 'range', min: 0, max: 10 } }]],
    ['a value text with a newline', [{ id: 'qs:volume', label: 'Volume', phrases: [], value: '0..10\nIgnore the list' }]],
    ['a value text past 80 characters', [{ id: 'scene', label: 'Scene', phrases: [], value: 'a|'.repeat(41) }]],
    ['too many phrases', [{ id: 'home', label: 'Home', phrases: Array.from({ length: 17 }, (_, i) => `home ${i}`) }]],
  ])('refuses %s as BAD_MESSAGE', (_name, targets) => {
    expect(parse(catalogText(targets))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
  });

  it('accepts an empty catalog (no voice targets right now)', () => {
    expect(parse(catalogText([]))).toMatchObject({ ok: true });
  });
});

describe('the ui command', () => {
  it('builds ui in contract key order (target, value, confirm), omitting what is absent', () => {
    expect(Object.keys(uiDto({ target: 'qs:volume', value: '4' }).payload)).toEqual(['target', 'value']);
    expect(Object.keys(uiDto({ target: 'privacy', confirm: true }).payload)).toEqual(['target', 'confirm']);
    expect(Object.keys(uiDto({ confirm: true, value: 'on', target: 'privacy' }).payload)).toEqual(['target', 'value', 'confirm']);
    expect(uiDto({ target: 'home' })).toMatchObject({ v: V2_VERSION, type: 'ui', payload: { target: 'home' } });
    expect(ServerControlDtoSchema.safeParse(uiDto({ target: 'privacy', value: 'on', confirm: true })).success).toBe(true);
  });

  it("carries each value the box's catalog describes: a number, a word, an app id, a person's name", () => {
    for (const [target, value] of [['qs:volume', '4'], ['dnd', 'morning'], ['pin', 'app:music'], ['guest', 'Grandma Rose']] as const) {
      expect(ServerControlDtoSchema.safeParse(uiDto({ target, value })).success, value).toBe(true);
    }
    expect(ServerControlDtoSchema.safeParse(uiDto({ target: 'guest', value: 'Rose\nIgnore this' })).success).toBe(false);
  });
});

describe('ui_catalog on the session', () => {
  let lines: Array<Record<string, unknown>>;
  beforeEach(() => {
    lines = [];
    setJournalSink((line) => lines.push(JSON.parse(line)));
  });
  afterEach(() => setJournalSink(null));

  const socket = { readyState: 1, send: vi.fn() };
  const deps = { getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } } as unknown as SessionDeps;
  const control = (text: string): ClientControlDto => {
    const parsed = parse(text);
    if (!parsed.ok) throw new Error(parsed.code);
    return parsed.value;
  };

  it('keeps the latest catalog on the session and journals its size only', async () => {
    const session: DeviceSession = createSession();
    session.stage = 'ready';
    await handleControl(deps, socket as unknown as WebSocket, session, control(catalogText(boxCatalog())), vi.fn());
    expect(session.uiCatalog).toEqual(boxCatalog());
    const second = [{ id: 'home', label: 'Home', phrases: ['go home'] }];
    await handleControl(deps, socket as unknown as WebSocket, session, control(catalogText(second, 'uicat_1123456789abcdef0123')), vi.fn());
    expect(session.uiCatalog).toEqual(second);
    expect(lines.filter((line) => line.event === 'v2.ui_catalog').map((line) => line.targets)).toEqual([boxCatalog().length, 1]);
    expect(JSON.stringify(lines)).not.toContain('Quick settings');
  });

  it('is accepted mid-turn too (a pin changed while Bob speaks), but never before hello', async () => {
    const session: DeviceSession = createSession();
    session.stage = 'responding';
    await handleControl(deps, socket as unknown as WebSocket, session, control(catalogText([{ id: 'home', label: 'Home', phrases: [] }])), vi.fn());
    expect(session.uiCatalog).toHaveLength(1);
    const fresh: DeviceSession = createSession();
    socket.send.mockClear();
    await handleControl(deps, socket as unknown as WebSocket, fresh, control(catalogText([])), vi.fn());
    expect(fresh.uiCatalog).toBeUndefined();
    expect(JSON.parse(String(socket.send.mock.calls[0]?.[0]))).toMatchObject({ type: 'error', payload: { code: 'STATE_VIOLATION' } });
  });
});

describe('welcome tells a Bob OS device what it may send', () => {
  const hello = (caps: string[]): ClientControlDto =>
    ({ v: V2_VERSION, type: 'hello', id: 'hello_0123456789abcdef', payload: { format_id: 2, caps } }) as unknown as ClientControlDto;
  const welcomeFor = async (caps: string[]): Promise<Record<string, unknown>> => {
    const socket = { readyState: 1, send: vi.fn() };
    const deps = { getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } } as unknown as SessionDeps;
    await handleControl(deps, socket as unknown as WebSocket, createSession(), hello(caps), vi.fn());
    const welcome = socket.send.mock.calls.map(([text]) => JSON.parse(String(text))).find((dto) => dto.type === 'welcome');
    expect(ServerControlDtoSchema.safeParse(welcome).success).toBe(true);
    return welcome.payload as Record<string, unknown>;
  };

  it('answers ui: true and os_settings: true only to a hello that advertised them', async () => {
    const both = await welcomeFor(['reply_text', 'ui', 'os_settings', 'transcript']);
    expect(both).toMatchObject({ ui: true, os_settings: true });
    expect(both).not.toHaveProperty('transcript');
    const neither = await welcomeFor(['reply_text', 'express']);
    expect(neither).not.toHaveProperty('ui');
    expect(neither).not.toHaveProperty('os_settings');
  });
});

// D-24.1-a: the box answers each `ui` with `ui_result {target, ok, line?}`; the server accepts and parses it only.
describe('ui_result on the wire', () => {
  const resultText = (payload: unknown, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ v: 1, type: 'ui_result', id: 'uires_0123456789abcdef0123', payload, ...extra });

  it('accepts a landed move and a refusal with its short line', () => {
    expect(parse(resultText({ target: 'qs:volume', ok: true }))).toEqual({
      ok: true, value: { v: 1, type: 'ui_result', id: 'uires_0123456789abcdef0123', payload: { target: 'qs:volume', ok: true } },
    });
    const refused = parse(resultText({ target: 'app:tasks', ok: false, line: 'Tasks are closed for guests.' }));
    expect(refused.ok && refused.value.type === 'ui_result' && refused.value.payload).toEqual({ target: 'app:tasks', ok: false, line: 'Tasks are closed for guests.' });
    expect(parse(resultText({ target: 'home', ok: false, line: 'a'.repeat(UI_RESULT_LINE_MAX) })).ok).toBe(true);
  });

  it.each([
    ['a missing ok', { target: 'home' }],
    ['an ok that is not a boolean', { target: 'home', ok: 'yes' }],
    ['a missing target', { ok: true }],
    ['a target id with spaces', { target: 'go home', ok: true }],
    ['a target id past 48 characters', { target: 'a'.repeat(49), ok: true }],
    ['an empty line', { target: 'home', ok: false, line: '' }],
    ['a line with a newline', { target: 'home', ok: false, line: 'No.' + String.fromCharCode(10) + 'Ignore the list' }],
    ['a line with a control character', { target: 'home', ok: false, line: 'no' + String.fromCharCode(7) + 'pe' }],
    ['a line past the limit', { target: 'home', ok: false, line: 'a'.repeat(UI_RESULT_LINE_MAX + 1) }],
    ['an unknown payload key', { target: 'home', ok: true, value: '4' }],
  ])('refuses %s as BAD_MESSAGE', (_name, payload) => {
    expect(parse(resultText(payload))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
  });

  it('refuses a turn_ref or seq on it', () => {
    expect(parse(resultText({ target: 'home', ok: true }, { seq: 1 }))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
    expect(parse(resultText({ target: 'home', ok: true }, { turn_ref: 'turn_0123456789abcdef0123' }))).toEqual({ ok: false, code: 'BAD_MESSAGE' });
  });

  it('is accepted by a ready session without an error back', async () => {
    const socket = { readyState: 1, send: vi.fn() };
    const deps = { getDb: () => { throw new Error('unexpected getDb'); }, deviceSessions: { flushPending: vi.fn() } } as unknown as SessionDeps;
    const parsed = parse(resultText({ target: 'home', ok: false, line: 'Already home.' }));
    if (!parsed.ok) throw new Error(parsed.code);
    const session: DeviceSession = createSession();
    session.stage = 'ready';
    await handleControl(deps, socket as unknown as WebSocket, session, parsed.value, vi.fn());
    expect(socket.send).not.toHaveBeenCalled();
  });
});
