import { ANIMAL_RIDDLES_META, animalRiddles, riddlesStateSchema } from '../animal-riddles.ts';
import type { Preset } from './preset.ts';

export const animalRiddlesPreset: Preset = {
  id: 'animal_riddles',
  title: ANIMAL_RIDDLES_META.title,
  instructions: 'Play Animal Riddles: every clue, hint and answer comes from the riddle tools; never make one up or say the animal before the reveal.',
  tools: ['riddle_guess', 'riddle_hint', 'riddle_skip', 'stop_game'],
  state: riddlesStateSchema,
  reducer: 'animal_riddles',
  layout: 'bob',
  bands: animalRiddles.bands,
};
