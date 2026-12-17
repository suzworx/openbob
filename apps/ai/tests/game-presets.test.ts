import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getPreset, PRESETS, presetIds, presetSchema } from '../src/games/presets/index.ts';
import { createEngineTools, ENGINE_TOOL_NAMES, type EngineCallbacks } from '../src/games/engine-tools.ts';
import { gameIdSchema } from '../src/games/engine.ts';
import { getGame } from '../src/games/registry.ts';
import { createDeviceTools, type DeviceCallbacks } from '../src/device-tools.ts';

/** A Bob box's device tools, every optional one bound: the tools a reducer-less preset may name. */
const BOX_TOOLS = Object.keys(createDeviceTools(
  { setVolume: vi.fn(), setMode: vi.fn(), express: vi.fn(), ui: vi.fn(), photoFolder: vi.fn(), showPicture: vi.fn() } as unknown as DeviceCallbacks,
  { uiTargets: [{ id: 'home', label: 'Home' }] },
));

describe('game presets', () => {
  it('registers today\'s games as presets', () => {
    expect(PRESETS.map((preset) => preset.id)).toEqual(['animal_riddles', 'simon_says', 'slideshow', 'stories', 'pictionary']);
    expect(getPreset('simon_says')?.reducer).toBe('simon_says');
    expect(getPreset('nope')).toBeUndefined();
  });

  it.each(PRESETS.map((preset) => [preset.id, preset] as const))('%s validates', (_id, preset) => {
    expect(presetSchema.safeParse(preset).success).toBe(true);
  });

  it('has unique ids', () => {
    const ids = PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names a registered reducer when it has one', () => {
    for (const preset of PRESETS.filter((p) => p.reducer !== undefined)) {
      expect(getGame(preset.reducer!), preset.id).toBeDefined();
    }
  });

  it('names only tools of its game or the engine', () => {
    for (const preset of PRESETS) {
      const game = preset.reducer === undefined ? undefined : getGame(preset.reducer);
      const own = game === undefined ? [] : Object.keys(game.definition.tools({} as never));
      // A reducer-less preset may also name the engine controls and game_state, the preset state tool (plan 42.2).
      const known = new Set(game === undefined ? [...BOX_TOOLS, ...ENGINE_TOOL_NAMES, 'game_state'] : [...own, ...ENGINE_TOOL_NAMES]);
      for (const name of preset.tools) expect(known.has(name), `${preset.id}: ${name}`).toBe(true);
      // and every one of its game's own tools, so the game's registered set is the preset's.
      for (const name of own) expect(preset.tools, `${preset.id}: ${name}`).toContain(name);
    }
  });

  it('takes its title and bands from the game, and keeps the Simon says honour rule', () => {
    for (const preset of PRESETS.filter((p) => p.reducer !== undefined)) {
      const game = getGame(preset.reducer!)!;
      expect(preset.title).toBe(game.title);
      expect(preset.bands).toEqual(game.definition.bands);
    }
    expect(getPreset('simon_says')?.instructions).toContain('call simon_caught only for players who say they moved');
  });

  it('rejects a preset that breaks the contract', () => {
    const bad = { ...PRESETS[0], title: 'A title far too long for the tile' };
    expect(presetSchema.safeParse(bad).success).toBe(false);
  });

  it('keeps slideshow and stories as data: no reducer, their plan tools, layouts and state', () => {
    const slideshow = getPreset('slideshow')!;
    expect(slideshow).toMatchObject({ tools: ['photo_folder'], layout: 'slideshow' });
    expect(slideshow.reducer).toBeUndefined();
    expect(slideshow.instructions).toContain('Keep answers short while the slideshow runs');
    expect(slideshow.state.safeParse({}).success).toBe(true);
    const stories = getPreset('stories')!;
    expect(stories).toMatchObject({ tools: ['show_picture'], layout: 'picture', bands: ['little', 'kid', 'grown'] });
    expect(stories.reducer).toBeUndefined();
    expect(stories.instructions).toContain('show_picture with purpose "story"');
    expect(stories.state.safeParse({ theme: 'trucks', page: 0 }).success).toBe(true);
    expect(stories.state.safeParse({ theme: 'trucks' }).success).toBe(false);
  });

  it("names every built-in game and preset in start_game's game enum", () => {
    const tools = createEngineTools({ preset: getPreset, presetIds } as unknown as EngineCallbacks);
    const game = (tools.start_game!.inputSchema as z.ZodObject<{ game: z.ZodEnum }>).shape.game;
    expect([...game.options].sort()).toEqual([...new Set([...gameIdSchema.options, ...PRESETS.map((p) => p.id)])].sort());
  });

  it("keeps every preset's instructions to one short per-turn line", () => {
    for (const preset of PRESETS) expect(preset.instructions.length, preset.id).toBeLessThanOrEqual(200);
  });
});
