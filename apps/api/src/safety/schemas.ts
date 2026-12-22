import { z } from 'zod';
import { SAFETY_MODE_VALUES, type SafetyMode } from './rails.ts';

const SafetyModeSchema = z.enum(SAFETY_MODE_VALUES);
export const SpaceIdParamsSchema = z.object({ id: z.uuid() }).strict();

export const SetSpaceSafetyRailsSchema = z.object({
  mode: SafetyModeSchema,
  custom_terms: z.array(
    z.string().trim().min(1).max(40).refine((term) => !/[\r\n\t]/u.test(term), { message: 'Keep each term on one plain line.' }),
  ).max(20).default([]),
}).strict();

export const SpaceSafetyRailsViewSchema = z.object({
  space_id: z.uuid(),
  mode: SafetyModeSchema,
  custom_terms: z.array(z.string()),
  can_edit: z.boolean(),
}).strict();

export type SpaceSafetyRailsView = {
  space_id: string;
  mode: SafetyMode;
  custom_terms: string[];
  can_edit: boolean;
};
