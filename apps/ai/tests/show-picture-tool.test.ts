/** show_picture (I-42.4-a): Bob-box only like photo_folder, a strict schema, and a result that never carries a URL. */
import { describe, expect, it, vi } from 'vitest';
import { createDeviceTools, showPictureInputSchema, type DeviceCallbacks } from '../src/device-tools.ts';

const TARGETS = [{ id: 'home', label: 'Home' }];
const base = {
  setVolume: vi.fn(),
  setMode: vi.fn(),
  express: vi.fn(),
  ui: vi.fn(),
} as unknown as DeviceCallbacks;

async function call(cb: DeviceCallbacks, input: unknown): Promise<unknown> {
  const tool = createDeviceTools(cb, { uiTargets: TARGETS }).show_picture!;
  return tool.execute!(input as never, { toolCallId: 't', messages: [] });
}

describe('show_picture schema', () => {
  it('takes a short query and one of the four purposes', () => {
    for (const purpose of ['answer', 'clue', 'recipe', 'story']) {
      expect(showPictureInputSchema.safeParse({ query: 'red panda', purpose }).success).toBe(true);
    }
  });

  it('refuses an empty or long query, an unknown purpose and extra keys', () => {
    expect(showPictureInputSchema.safeParse({ query: '  ', purpose: 'answer' }).success).toBe(false);
    expect(showPictureInputSchema.safeParse({ query: 'x'.repeat(61), purpose: 'answer' }).success).toBe(false);
    expect(showPictureInputSchema.safeParse({ query: 'cat', purpose: 'game' }).success).toBe(false);
    expect(showPictureInputSchema.safeParse({ query: 'cat', purpose: 'answer', url: 'https://x' }).success).toBe(false);
  });
});

describe('show_picture tool', () => {
  it('is offered only with a box catalog and a bound callback', () => {
    const showPicture = vi.fn();
    expect(createDeviceTools({ ...base, showPicture }).show_picture).toBeUndefined();
    expect(createDeviceTools(base, { uiTargets: TARGETS }).show_picture).toBeUndefined();
    expect(createDeviceTools({ ...base, showPicture }, { uiTargets: TARGETS }).show_picture).toBeDefined();
  });

  it('tells the model the caption when a picture is up, and nothing more', async () => {
    const showPicture = vi.fn().mockResolvedValue({ shown: 'picture', caption: 'Red panda', pictureId: 'p1', source: 'A, CC0' });
    const out = await call({ ...base, showPicture }, { query: 'red panda', purpose: 'answer' });
    expect(out).toEqual({ ok: true, message: 'A picture is on screen: Red panda.' });
    expect(showPicture).toHaveBeenCalledWith({ query: 'red panda', purpose: 'answer' }, undefined);
  });

  it('tells the model a saved picture stands in, so Bob says the search did not work', async () => {
    const showPicture = vi.fn().mockResolvedValue({ shown: 'saved', caption: 'a giraffe' });
    expect(await call({ ...base, showPicture }, { query: 'okapi', purpose: 'answer' })).toEqual({
      ok: true,
      message: 'The picture search did not work, so a saved picture of a giraffe is on screen: say so.',
    });
  });

  it('says a saved clue picture is up, never "a saved picture of Clue"', async () => {
    const showPicture = vi.fn().mockResolvedValue({ shown: 'saved', caption: 'Clue' });
    expect(await call({ ...base, showPicture }, { query: 'stripes', purpose: 'clue' })).toEqual({
      ok: true,
      message: 'The picture search did not work, so a saved clue picture is on screen: say so.',
    });
  });

  it('says no picture kindly when none cleared, and on a throw', async () => {
    const none = vi.fn().mockResolvedValue({ shown: 'none', reason: 'unsure' });
    expect(await call({ ...base, showPicture: none }, { query: 'cat', purpose: 'clue' })).toMatchObject({ ok: false });
    const boom = vi.fn().mockRejectedValue(new Error('down'));
    expect(await call({ ...base, showPicture: boom }, { query: 'cat', purpose: 'clue' })).toEqual({ ok: false, reason: 'down' });
  });
});
