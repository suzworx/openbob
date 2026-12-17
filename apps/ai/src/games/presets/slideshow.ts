import { z } from 'zod';
import type { Preset } from './preset.ts';

/** The box slideshow (plan 42.9): no reducer and no state; Bob only keeps it short while photos play. */
export const slideshowPreset: Preset = {
  id: 'slideshow',
  title: 'Slideshow',
  instructions: 'Keep answers short while the slideshow runs; photo_folder plays, adds to or makes a folder.',
  tools: ['photo_folder'],
  state: z.object({}).strict(),
  layout: 'slideshow',
};
