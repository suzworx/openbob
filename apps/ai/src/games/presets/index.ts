/**
 * The preset registry: every preset, in registration order. Presets are data;
 * adding a game means adding one file here and one line below, or one
 * registerPreset call.
 */
import { animalRiddlesPreset } from './animal-riddles.ts';
import { pictionaryPreset } from './pictionary.ts';
import { simonSaysPreset } from './simon-says.ts';
import { slideshowPreset } from './slideshow.ts';
import { storiesPreset } from './stories.ts';
import { presetSchema, type Preset } from './preset.ts';

export type { Preset } from './preset.ts';
export { presetSchema, presetStopWhen } from './preset.ts';
export { createGameStateTool, guessMatches, type GameStateCallbacks } from './pictionary.ts';

export const PRESETS: readonly Preset[] = [animalRiddlesPreset, simonSaysPreset, slideshowPreset, storiesPreset, pictionaryPreset];

const added = new Map<string, Preset>();

/** Adds (or replaces) a preset; it must pass presetSchema. */
export function registerPreset(preset: Preset): void {
  added.set(presetSchema.parse(preset).id, preset);
}

/** Removes a registered preset; tests use it to reset the registry. */
export function unregisterPreset(id: string): void {
  added.delete(id);
}

/** Every preset id, built-in then added, once each. */
export function presetIds(): string[] {
  return [...new Set([...PRESETS.map((preset) => preset.id), ...added.keys()])];
}

export function getPreset(id: string): Preset | undefined {
  return added.get(id) ?? PRESETS.find((preset) => preset.id === id);
}
