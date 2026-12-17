import { SIMON_SAYS_META, simonSays, simonStateSchema } from '../simon-says.ts';
import type { Preset } from './preset.ts';

export const simonSaysPreset: Preset = {
  id: 'simon_says',
  title: SIMON_SAYS_META.title,
  instructions: 'Play Simon Says: every command comes from simon_next, spoken exactly; call simon_caught only for players who say they moved.',
  tools: ['simon_next', 'simon_caught', 'stop_game'],
  state: simonStateSchema,
  reducer: 'simon_says',
  layout: 'bob',
  bands: simonSays.bands,
};
