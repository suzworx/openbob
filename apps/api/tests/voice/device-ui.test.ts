/**
 * device_ui on a device turn (Bob OS voice navigation): offered only on a turn from a box with cap `ui` and a
 * catalog; its calls send `ui` to that box, and a confirm target's `confirmed` call must follow the card it asked for.
 * A real device-session registry over fake sockets; no database.
 */
import type { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tool } from 'ai';
import { createToolRegistry } from '../../src/voice/tool-registry.ts';
import { firstPartyToolProviders, type FirstPartyToolContext } from '../../src/voice/tool-providers.ts';
import { DeviceSessions } from '../../src/voice/device-sessions.ts';
import { bindDeviceTools, UI_RESULT_WAIT_MS, type UiState } from '../../src/voice/device-tools.ts';
import { handleUiResult, type ControlContext } from '../../src/voice/session-handlers.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { ServerControlDtoSchema, type UiTarget } from '../../src/voice/protocol.ts';
import { TOOL_CATALOG } from '../../src/tools/catalog.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { boxCatalog, BOX_CATALOG_VALUE_RISK_FILE } from '../support/box-catalog.ts';

/** The Bob box's real catalog; `privacy` is a target that asks first. */
const CATALOG: UiTarget[] = boxCatalog();

type Sent = { type: string; payload: Record<string, unknown> };
/** A box whose `answer` (when set) replies to each ui command it receives, as the box does with ui_result. */
function connectedBox(caps: string[]) {
  const sent: Sent[] = [];
  const box: { answer?: (dto: Sent) => void } = {};
  const socket = { readyState: 1, send: vi.fn((text: string) => { const dto = JSON.parse(text) as Sent; sent.push(dto); if (dto.type === 'ui') box.answer?.(dto); }) };
  rememberSocketCaps(socket as unknown as WebSocket, caps);
  const registry = new DeviceSessions({ subscribe: () => () => undefined, publish: () => undefined });
  const session = { id: 'session_box_000001', stage: 'ready' as const };
  registry.register(socket as unknown as WebSocket, session, 'user-1', 'box-1');
  return { registry, socket: socket as unknown as WebSocket, box, sent: (): Sent[] => sent.filter((dto) => dto.type === 'ui') };
}

let lines: Array<Record<string, unknown>>;
beforeEach(() => {
  lines = [];
  setJournalSink((line) => lines.push(JSON.parse(line)));
});
afterEach(() => {
  setJournalSink(null);
  vi.useRealTimers();
});

describe('device_ui offering', () => {
  const late = async (deviceId: string | null, caps: string[], uiCatalog: UiTarget[] | undefined): Promise<string[]> => {
    const registry = createToolRegistry<FirstPartyToolContext>(firstPartyToolProviders());
    const device = {
      registry: { hasCap: (_u: string, _d: string | null, cap: string) => caps.includes(cap) } as never,
      userId: 'user-1', deviceId, state: () => undefined, uiState: () => ({ uiCatalog }),
    };
    const tools: Record<string, Tool> = await registry.resolve({
      db: {} as Db, userId: 'user-1', timeZone: 'UTC', timersChanged: () => Promise.resolve(), spaceId: null, device,
    }, 'late');
    return Object.keys(tools);
  };

  it('is offered last, on a turn from a box with cap ui and a catalog', async () => {
    expect((await late('box-1', ['ui', 'express', 'selfie'], CATALOG)).slice(-3)).toEqual(['express', 'take_selfie', 'device_ui']);
  });

  it("is the one UI tool on a Bob box's turn: no set_volume or set_mode beside it, while a Cardputer keeps them", async () => {
    const bob = await late('box-1', ['ui', 'express', 'selfie'], CATALOG);
    expect(bob).toContain('device_ui');
    expect(bob).not.toContain('set_volume');
    expect(bob).not.toContain('set_mode');
    const cardputer = await late('cardputer-1', ['express'], undefined);
    expect(cardputer).toEqual(expect.arrayContaining(['set_volume', 'set_mode']));
    expect(cardputer).not.toContain('device_ui');
  });

  it('is not offered without the cap, without a catalog, or from web chat', async () => {
    expect(await late('box-1', ['express'], CATALOG)).not.toContain('device_ui');
    expect(await late('box-1', ['ui'], undefined)).not.toContain('device_ui');
    expect(await late('box-1', ['ui'], [])).not.toContain('device_ui');
    expect(await late(null, ['ui'], CATALOG)).not.toContain('device_ui');
  });

  it('is a known Bob tool in the catalog', () => {
    expect(TOOL_CATALOG.find((entry) => entry.id === 'device_ui')).toMatchObject({ group: 'Bob' });
  });
});

/** The box's ui_result through the real session handler. */
function reply(socket: WebSocket, state: UiState, payload: { target: string; ok: boolean; line?: string }): void {
  const session = Object.assign(state, { id: 'session_box_000001', stage: 'ready' });
  handleUiResult({ socket, session } as unknown as ControlContext, { v: 2, type: 'ui_result', id: 'msg_result_0001', payload } as never);
}

describe('device_ui waits for the box', () => {
  function waiting(caps: string[] = ['ui', 'ui_result']) {
    const box = connectedBox(caps);
    const state: UiState = { uiCatalog: CATALOG, turnRef: 'turn_wait_000001' };
    const ui = bindDeviceTools({ registry: box.registry, userId: 'user-1', deviceId: 'box-1', state: () => undefined, uiState: () => state }).ui!;
    return { ...box, state, ui };
  }

  it('a refused target is never reported done', async () => {
    const { ui, box, socket, state } = waiting();
    box.answer = (dto) => { reply(socket, state, { target: dto.payload.target as string, ok: false, line: 'Volume is already at ten.' }); };
    await expect(ui({ target: 'qs:volume', value: '10', stage: 'direct' })).resolves.toEqual({ ok: false, line: 'Volume is already at ten.' });
    expect(state.uiPending).toBeUndefined();
    expect(JSON.stringify(lines)).not.toContain('already at ten');
    expect(lines.find((line) => line.event === 'v2.device_ui')).toMatchObject({ result: 'refused' });
  });

  it('a matched ok is done', async () => {
    const { ui, box, socket, state } = waiting();
    box.answer = (dto) => { reply(socket, state, { target: dto.payload.target as string, ok: true }); };
    await expect(ui({ target: 'home', stage: 'direct' })).resolves.toEqual({ ok: true });
  });

  it('a timeout is not claimed done', async () => {
    vi.useFakeTimers();
    const { ui, state } = waiting();
    const call = ui({ target: 'home', stage: 'direct' });
    await vi.advanceTimersByTimeAsync(UI_RESULT_WAIT_MS);
    await expect(call).resolves.toBe('no_answer');
    expect(state.uiPending).toBeUndefined();
    expect(lines.find((line) => line.event === 'v2.device_ui')).toMatchObject({ result: 'no_answer' });
  });

  it('a box with cap ui but not ui_result (the shipped box) is done at once once sent, with nothing pending', async () => {
    const { ui, sent, state } = waiting(['ui']);
    await expect(ui({ target: 'home', stage: 'direct' })).resolves.toEqual({ ok: true });
    expect(sent()).toHaveLength(1);
    expect(state.uiPending).toBeUndefined();
    expect(lines.find((line) => line.event === 'v2.device_ui')).toMatchObject({ ok: true });
  });

  it('logs only the result when the box refused or said nothing, never ok: true', async () => {
    const { ui, box, socket, state } = waiting();
    box.answer = (dto) => { reply(socket, state, { target: dto.payload.target as string, ok: false }); };
    await ui({ target: 'home', stage: 'direct' });
    expect(lines.find((line) => line.event === 'v2.device_ui')).not.toHaveProperty('ok');
  });

  it('ignores a ui_result for another target, or from a socket without cap ui_result', async () => {
    vi.useFakeTimers();
    const { ui, socket, state } = waiting();
    const call = ui({ target: 'home', stage: 'direct' });
    reply(socket, state, { target: 'app:tasks', ok: true });
    const stranger = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    rememberSocketCaps(stranger, ['ui']);
    reply(stranger, state, { target: 'home', ok: true });
    expect(state.uiPending).toMatchObject({ target: 'home' });
    await vi.advanceTimersByTimeAsync(UI_RESULT_WAIT_MS);
    await expect(call).resolves.toBe('no_answer');
    expect(lines.filter((line) => line.event === 'v2.ui_result').map((line) => line.matched)).toEqual([false, false]);
  });
});

describe('device_ui calls', () => {
  function bound(caps: string[] = ['ui', 'ui_result']) {
    const box = connectedBox(caps);
    const state: UiState = { uiCatalog: CATALOG, turnRef: 'turn_ask_000001' };
    box.box.answer = (dto) => { reply(box.socket, state, { target: dto.payload.target as string, ok: true }); };
    const callbacks = bindDeviceTools({ registry: box.registry, userId: 'user-1', deviceId: 'box-1', deviceName: 'Kitchen Bob', state: () => undefined, uiState: () => state });
    const ui = callbacks.ui;
    if (ui === undefined) throw new Error('no ui callback');
    return { ...box, state, ui };
  }

  it('sends ui to the box at once for a direct call, and journals no target or value', async () => {
    const { ui, sent } = bound();
    await ui({ target: 'qs:volume', value: '4', stage: 'direct' });
    expect(sent()).toEqual([expect.objectContaining({ payload: { target: 'qs:volume', value: '4' } })]);
    expect(lines.find((line) => line.event === 'v2.device_ui')).toMatchObject({ device_id: 'box-1', stage: 'direct', result: 'done' });
    expect(JSON.stringify(lines)).not.toContain('qs:volume');
  });

  it("carries a family note's who and words to the box, and journals neither", async () => {
    const { ui, sent } = bound();
    const value = `Dad: Dinner is ready ${'!'.repeat(60)}`;
    await ui({ target: 'setting:family:note', value, stage: 'direct' });
    expect(sent()).toEqual([expect.objectContaining({ payload: { target: 'setting:family:note', value } })]);
    expect(ServerControlDtoSchema.safeParse(sent()[0]).success).toBe(true);
    expect(JSON.stringify(lines)).not.toContain('Dinner');
  });

  it('asks with confirm: true, and refuses its confirmed call in the same turn: the person has not answered yet', async () => {
    const { ui, sent, state } = bound();
    await ui({ target: 'privacy', stage: 'ask' });
    expect(sent().at(-1)?.payload).toEqual({ target: 'privacy', confirm: true });
    expect(state.uiConfirm).toMatchObject({ target: 'privacy' });
    await expect(ui({ target: 'privacy', stage: 'confirmed' })).rejects.toThrow(/answer/);
    expect(sent()).toHaveLength(1);
    // The card still waits for the person's answer in the next turn.
    expect(state.uiConfirm).toMatchObject({ target: 'privacy' });
  });

  it("acts on the card's confirmed call in a later turn within 10 s of the ask, once", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const { ui, sent, state } = bound();
    await ui({ target: 'privacy', value: 'on', stage: 'ask' });
    state.turnRef = 'turn_yes_000002';
    vi.setSystemTime(1_000_000 + 10_000);
    await ui({ target: 'privacy', value: 'on', stage: 'confirmed' });
    expect(sent().at(-1)?.payload).toEqual({ target: 'privacy', value: 'on' });
    expect(state.uiConfirm).toBeUndefined();
    await expect(ui({ target: 'privacy', value: 'on', stage: 'confirmed' })).rejects.toThrow(/without confirmed/);
    expect(sent()).toHaveLength(2);
  });

  it('refuses a confirmed call that follows no card, more than 10 s after the ask, or after another ui command', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const { ui, sent, state } = bound();
    await expect(ui({ target: 'privacy', stage: 'confirmed' })).rejects.toThrow(/without confirmed/);
    await ui({ target: 'privacy', stage: 'ask' });
    state.turnRef = 'turn_late_000002';
    vi.setSystemTime(1_000_000 + 10_001);
    await expect(ui({ target: 'privacy', stage: 'confirmed' })).rejects.toThrow(/without confirmed/);
    await ui({ target: 'privacy', stage: 'ask' });
    await ui({ target: 'home', stage: 'direct' });
    state.turnRef = 'turn_after_000003';
    await expect(ui({ target: 'privacy', stage: 'confirmed' })).rejects.toThrow(/without confirmed/);
    expect(sent().map((dto) => dto.payload.confirm)).toEqual([true, true, undefined]);
    expect(lines.filter((line) => line.event === 'v2.device_ui' && line.ok === false).map((line) => line.reason)).toEqual(['no_confirm', 'no_confirm', 'no_confirm']);
  });

  it('says the box is not connected when no socket with the ui cap is there', async () => {
    const { ui } = bound(['express']);
    await expect(ui({ target: 'home', stage: 'direct' })).rejects.toThrow('Kitchen Bob is not connected');
    expect(lines.find((line) => line.event === 'v2.device_ui')).toMatchObject({ ok: false, reason: 'not_connected' });
  });
});

// D-24.2-c: device_ui reads riskFor(target, value): a value_risk entry decides; touch_only is refused in the tool.
describe('device_ui per-value risk', () => {
  type Out = { ok: true; message: string } | { ok: false; reason: string };
  type UiTool = { execute: (input: { target: string; value?: string; confirmed?: boolean }) => Promise<Out> };
  async function deviceUi(catalog: UiTarget[]) {
    const box = connectedBox(['ui', 'ui_result']);
    const state: UiState = { uiCatalog: catalog, turnRef: 'turn_risk_000001' };
    box.box.answer = (dto) => { reply(box.socket, state, { target: dto.payload.target as string, ok: true }); };
    const device = { registry: box.registry, userId: 'user-1', deviceId: 'box-1', state: () => undefined, uiState: () => state };
    const tools: Record<string, Tool> = await createToolRegistry<FirstPartyToolContext>(firstPartyToolProviders()).resolve({
      db: {} as Db, userId: 'user-1', timeZone: 'UTC', timersChanged: () => Promise.resolve(), spaceId: null, device,
    }, 'late');
    return { tool: tools.device_ui as unknown as UiTool, sent: box.sent };
  }
  const valueRisk = (): UiTarget[] => boxCatalog(BOX_CATALOG_VALUE_RISK_FILE) as UiTarget[];

  it('privacy on is happening at once, never said done; privacy off by voice refused', async () => {
    const { tool, sent } = await deviceUi(valueRisk());
    expect(await tool.execute({ target: 'privacy', value: 'on' })).toMatchObject({ ok: true, message: expect.stringMatching(/^Happening now: Privacy on\. .*never that it is done\.$/) });
    expect(sent().at(-1)?.payload).toEqual({ target: 'privacy', value: 'on' });
    const off = await tool.execute({ target: 'privacy', value: 'off', confirmed: true });
    expect(off).toMatchObject({ ok: false });
    expect(!off.ok && off.reason).toContain('For privacy, turn me back on with a tap');
    expect(!off.ok && off.reason).not.toMatch(/^Done/);
    expect(sent()).toHaveLength(1);
  });

  it('guest off is refused with the tap line, nothing sent', async () => {
    const { tool, sent } = await deviceUi(valueRisk());
    const off = await tool.execute({ target: 'guest', value: 'off' });
    expect(off).toMatchObject({ ok: false });
    expect(!off.ok && off.reason).toContain('A grown-up can end guest mode on my screen');
    expect(sent()).toHaveLength(0);
  });

  it('guest on asks', async () => {
    const { tool, sent } = await deviceUi(valueRisk());
    const asked = await tool.execute({ target: 'guest', value: 'on' });
    expect(asked.ok && asked.message).toContain('confirmed true');
    expect(sent().at(-1)?.payload).toEqual({ target: 'guest', value: 'on', confirm: true });
  });

  it('a catalog without value_risk is unchanged: privacy off still asks there', async () => {
    const { tool, sent } = await deviceUi(CATALOG);
    const asked = await tool.execute({ target: 'privacy', value: 'off' });
    expect(asked.ok && asked.message).toContain('confirmed true');
    expect(sent().at(-1)?.payload).toEqual({ target: 'privacy', value: 'off', confirm: true });
  });
});
