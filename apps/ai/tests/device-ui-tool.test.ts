/**
 * device_ui (Bob OS voice navigation): one tool over the device's own catalog, here the Bob box's real one
 * (apps/android Catalog.wire(), committed by its JVM test). Its description lists the catalog's ids, labels and values
 * compactly and teaches the confirm flow; a target that asks first is asked ('ask') and acted on only with confirmed
 * true ('confirmed'). The box checks each value against its own spec, so the tool refuses only a value for a target
 * that takes none.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createDeviceTools, riskFor, type DeviceCallbacks, type UiToolTarget, type UiVerdict } from '../src/device-tools.ts';

type Output = { ok: true; message: string } | { ok: false; reason: string };
type UiTool = { description: string; execute: (input: { target: string; value?: string; confirmed?: boolean }) => Promise<Output> };

const TARGETS = JSON.parse(readFileSync(fileURLToPath(new URL('../../android/app/src/test/resources/os/ui_catalog.json', import.meta.url)), 'utf8')) as UiToolTarget[];

function callbacks(ui = vi.fn(async (): Promise<UiVerdict> => ({ ok: true }))): DeviceCallbacks & { ui: typeof ui } {
  return {
    setVolume: vi.fn(async () => ({ volume: 5, muted: false })),
    setMode: vi.fn(async () => ({ mode: 'wake' as const })),
    express: vi.fn(async () => undefined),
    ui,
  };
}

const HAPPENING_PRIVACY_ON = 'Happening now: Privacy on. Say it as starting ("Opening Photos", "Turning on push to talk"), never that it is done.';

const uiTool = (cb: DeviceCallbacks, targets: UiToolTarget[] = TARGETS): UiTool =>
  createDeviceTools(cb, { uiTargets: targets }).device_ui as unknown as UiTool;

describe('device_ui offering', () => {
  it('is offered only with a non-empty catalog and a ui callback', () => {
    expect(createDeviceTools(callbacks())).not.toHaveProperty('device_ui');
    expect(createDeviceTools(callbacks(), { uiTargets: [] })).not.toHaveProperty('device_ui');
    const { ui: _ui, ...noUi } = callbacks();
    expect(createDeviceTools(noUi, { uiTargets: TARGETS })).not.toHaveProperty('device_ui');
    expect(Object.keys(createDeviceTools(callbacks(), { uiTargets: TARGETS })).at(-1)).toBe('device_ui');
  });

  it("lists every id with its label, marks the targets that ask first and shows each value in the box's words", () => {
    const { description } = uiTool(callbacks());
    expect(description).toContain('home=Home;');
    expect(description).toContain('app:tasks=Tasks;');
    expect(description).toContain('qs:volume=Volume[0..10]');
    expect(description).toContain('dnd=Do not disturb[1..720 minutes|on|off|morning]');
    expect(description).toContain('privacy=Privacy![on|off]');
    expect(description).toContain('pin=Pin to dock[<app>]');
    expect(description).toContain('guest=Guest mode![<name>|on|off]');
    for (const words of ['go home', 'open Tasks', 'show recents', 'open quick settings', 'volume', 'brightness', 'mic', 'camera', 'do not disturb', 'privacy', 'mode', 'night', 'ambient', 'scene', 'pin']) {
      expect(description, words).toContain(words);
    }
    expect(description).toContain('confirmed');
    expect(description).toContain('clear yes');
  });

  it("stays small for the box's whole catalog", () => {
    expect(uiTool(callbacks()).description.length).toBeLessThan(2200);
  });
});

describe('device_ui calls', () => {
  it("a refused target is never reported done: the box's line goes to the model; silence is not done either", async () => {
    const refused = callbacks(vi.fn(async (): Promise<UiVerdict> => ({ ok: false, line: 'Volume is already at ten.' })));
    expect(await uiTool(refused).execute({ target: 'qs:volume', value: '10' })).toEqual({ ok: false, reason: 'Volume is already at ten.' });
    const silent = callbacks(vi.fn(async (): Promise<UiVerdict> => 'no_answer'));
    const result = await uiTool(silent).execute({ target: 'app:tasks' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/did not answer/);
  });

  it('acts at once on a target that does not ask first, with its value', async () => {
    const cb = callbacks();
    expect(await uiTool(cb).execute({ target: 'qs:volume', value: '4' })).toMatchObject({ ok: true });
    expect(cb.ui).toHaveBeenCalledWith({ target: 'qs:volume', value: '4', stage: 'direct' });
    expect(await uiTool(cb).execute({ target: 'app:tasks' })).toMatchObject({ ok: true });
    expect(cb.ui).toHaveBeenLastCalledWith({ target: 'app:tasks', stage: 'direct' });
    expect(await uiTool(cb).execute({ target: 'pin', value: 'app:music' })).toMatchObject({ ok: true });
    expect(cb.ui).toHaveBeenLastCalledWith({ target: 'pin', value: 'app:music', stage: 'direct' });
  });

  it('asks first for a confirm target, and acts only on confirmed true', async () => {
    const cb = callbacks();
    const asked = await uiTool(cb).execute({ target: 'privacy', value: 'on' });
    expect(cb.ui).toHaveBeenLastCalledWith({ target: 'privacy', value: 'on', stage: 'ask' });
    expect(asked).toMatchObject({ ok: true });
    expect(asked.ok && asked.message).toContain('confirmed true');
    expect(await uiTool(cb).execute({ target: 'guest', value: 'Grandma Rose', confirmed: true })).toMatchObject({ ok: true });
    expect(cb.ui).toHaveBeenLastCalledWith({ target: 'guest', value: 'Grandma Rose', stage: 'confirmed' });
  });

  it('refuses an unknown target or a value for a target that takes none, sending nothing', async () => {
    const cb = callbacks();
    const unknown = await uiTool(cb).execute({ target: 'app:radio' });
    expect(unknown).toMatchObject({ ok: false });
    expect(!unknown.ok && unknown.reason).toContain('app:radio');
    expect(await uiTool(cb).execute({ target: 'home', value: 'on' })).toEqual({ ok: false, reason: 'home takes no value' });
    expect(cb.ui).not.toHaveBeenCalled();
  });

  it('leaves the value to the box, which checks it against its own spec', async () => {
    const cb = callbacks();
    expect(await uiTool(cb).execute({ target: 'qs:volume', value: '11' })).toMatchObject({ ok: true });
    expect(cb.ui).toHaveBeenCalledWith({ target: 'qs:volume', value: '11', stage: 'direct' });
  });

  it("leaves a family note: who it is for and its words in one value, and Bob says who he left it for", async () => {
    const cb = callbacks();
    const value = `Dad: ${'d'.repeat(80)}`;
    const left = await uiTool(cb).execute({ target: 'setting:family:note', value });
    expect(left).toMatchObject({ ok: true });
    expect(cb.ui).toHaveBeenCalledWith({ target: 'setting:family:note', value, stage: 'direct' });
    const { description } = uiTool(cb);
    expect(description).toContain('setting:family:note=Leave a note[Everyone|Mum|Dad|Kids: <note>]');
    expect(description).toContain('I left Dad a note!');
  });

  it('reads value_risk per value: none acts, touch_only is refused with a tap line and nothing sent', async () => {
    const cb = callbacks();
    const targets: UiToolTarget[] = [{ id: 'privacy', label: 'Privacy', risk: 'confirm', value: 'on|off', value_risk: { on: 'none', off: 'touch_only' } }, { id: 'lock', label: 'Lock', value: 'on|off', value_risk: { off: 'touch_only' } }];
    expect(await uiTool(cb, targets).execute({ target: 'privacy', value: 'on' })).toEqual({ ok: true, message: HAPPENING_PRIVACY_ON });
    expect(cb.ui).toHaveBeenCalledWith({ target: 'privacy', value: 'on', stage: 'direct' });
    const off = await uiTool(cb, targets).execute({ target: 'privacy', value: 'off', confirmed: true });
    expect(!off.ok && off.reason).toContain('For privacy, turn me back on with a tap');
    const other = await uiTool(cb, targets).execute({ target: 'lock', value: 'off' });
    expect(!other.ok && other.reason).toContain('That one needs a tap on my screen');
    expect(cb.ui).toHaveBeenCalledTimes(1);
  });

  it('matches a value the way the box reads it: "Off" and " off " are off, so still a tap only', async () => {
    const privacy: UiToolTarget = { id: 'privacy', label: 'Privacy', risk: 'confirm', value: 'on|off', value_risk: { on: 'none', off: 'touch_only' } };
    expect(riskFor(privacy, 'Off')).toBe('touch_only');
    expect(riskFor(privacy, ' off ')).toBe('touch_only');
    expect(riskFor(privacy, ' ON')).toBe('none');
    expect(riskFor(privacy, 'constructor')).toBe('confirm');
    const cb = callbacks();
    const off = await uiTool(cb, [privacy]).execute({ target: 'privacy', value: 'Off', confirmed: true });
    expect(!off.ok && off.reason).toContain('For privacy, turn me back on with a tap');
    expect(cb.ui).not.toHaveBeenCalled();
  });

  it('marks each value by its own risk instead of a target-level ! when value_risk is sent', () => {
    const targets: UiToolTarget[] = [
      { id: 'privacy', label: 'Privacy', risk: 'confirm', value: 'on|off', value_risk: { on: 'none', off: 'touch_only' } },
      { id: 'guest', label: 'Guest mode', risk: 'confirm', value: '<name>|on|off', value_risk: { on: 'confirm', '<name>': 'confirm', off: 'touch_only' } },
    ];
    const { description } = uiTool(callbacks(), targets);
    expect(description).toContain('privacy=Privacy[on|off: tap only]');
    expect(description).toContain('guest=Guest mode[<name>!|on!|off: tap only]');
  });

  // D-37-h0: the box holds a voice action for a 2 s announce strip before acting and answers ok at once, so an ok
  // only means it is happening: Bob says so. No cancel hint (D-37-e2): the server cannot tell which moves the box holds.
  it('aDirectUiCallIsNeverSaidAsAlreadyDone', async () => {
    const cb = callbacks();
    for (const input of [{ target: 'app:tasks' }, { target: 'qs:volume', value: '4' }, { target: 'guest', value: 'Grandma Rose', confirmed: true }]) {
      const result = await uiTool(cb).execute(input);
      expect(result.ok, input.target).toBe(true);
      const message = result.ok ? result.message : '';
      expect(message, input.target).not.toMatch(/^Done/);
      expect(message, input.target).toMatch(/happening/i);
      expect(message, input.target).toContain('never that it is done');
      expect(message, input.target).not.toContain('cancel');
    }
    expect((await uiTool(cb).execute({ target: 'app:tasks' }) as { message: string }).message).toContain('Tasks');
  });

  it('passes the callback refusal on as the reason', async () => {
    const cb = callbacks(vi.fn(async () => { throw new Error('your Bob box is not connected'); }));
    expect(await uiTool(cb).execute({ target: 'home' })).toEqual({ ok: false, reason: 'your Bob box is not connected' });
  });
});
