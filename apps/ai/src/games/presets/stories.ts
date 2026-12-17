import { z } from 'zod';
import type { Preset } from './preset.ts';

/** The Stories app (plan 42.9, row 39.10) as data: no reducer; its state is the theme and the page. */
export const storiesPreset: Preset = {
  id: 'stories',
  title: 'Stories',
  instructions: 'Tell a short, kind, kid-safe story fit for the listener\'s age, a few sentences a page; you may call show_picture with purpose "story" for a page.',
  tools: ['show_picture'],
  state: z.object({ theme: z.string().trim().min(1).max(40), page: z.number().int().min(0) }).strict(),
  initial: { theme: 'animals', page: 0 },
  layout: 'picture',
  bands: ['little', 'kid', 'grown'],
};
