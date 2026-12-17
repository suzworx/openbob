import { describe, expect, it, vi } from 'vitest';
import { createDeviceTools } from '../src/device-tools.ts';
import type { DeviceCallbacks } from '../src/device-tools.ts';

type SelfieTool = {
  execute: (input: unknown, options: unknown) => Promise<unknown>;
  inputSchema: { safeParse: (value: unknown) => { success: boolean } };
  description: string;
};

function selfieTool(selfie?: DeviceCallbacks['selfie']): SelfieTool {
  const cb: DeviceCallbacks = { setVolume: vi.fn(), setMode: vi.fn(), express: vi.fn(), ...(selfie === undefined ? {} : { selfie }) };
  return createDeviceTools(cb).take_selfie as unknown as SelfieTool;
}

describe('take_selfie tool', () => {
  it('asks the device for a selfie and tells the model to say one short line, not count down', async () => {
    const selfie = vi.fn(async () => undefined);
    const out = await selfieTool(selfie).execute({}, {}) as { ok: boolean; message: string };
    expect(selfie).toHaveBeenCalledOnce();
    expect(out.ok).toBe(true);
    expect(out.message).toMatch(/3-2-1/);
    expect(out.message).toMatch(/Smile!/);
    expect(out.message).toMatch(/never count down out loud/i);
    expect(out.message).toMatch(/chat/);
  });

  it('takes no input', () => {
    const tool = selfieTool(vi.fn());
    expect(tool.inputSchema.safeParse({}).success).toBe(true);
    expect(tool.inputSchema.safeParse({ countdown: 3 }).success).toBe(false);
  });

  it('returns { ok: false, reason } when the device cannot take it', async () => {
    const out = await selfieTool(async () => { throw new Error("this device can't take photos"); }).execute({}, {});
    expect(out).toEqual({ ok: false, reason: "this device can't take photos" });
  });

  it('fails kindly when no selfie callback is bound', async () => {
    expect(await selfieTool().execute({}, {})).toEqual({ ok: false, reason: "this device can't take photos" });
  });

  it('describes when to use it', () => {
    expect(selfieTool(vi.fn()).description).toMatch(/selfie/);
    expect(selfieTool(vi.fn()).description).toMatch(/photo|picture/);
  });
});
