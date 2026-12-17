/**
 * Game settings route (I-42.9-e, plan docs/plans/evidence/42.9/games-setting-plan.md).
 *
 * Trigger: the signed-in web settings page reads or saves the account's parental game settings.
 * Steps: requireActiveSession, then the shared route() helper validates the body; the user comes
 *   only from the session, and the store runs under withUser so RLS scopes the row.
 * Outcome: GET answers { settings, games } (games are the registry's choices, so the UI never
 *   hard-codes ids); PATCH merges a strict partial over the saved settings and answers them.
 * Journal: v2.game_settings_read / v2.game_settings_saved with counts and the band only.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { bandSchema, gameIdSchema, getPreset, listGameEntries, presetIds } from '@bob/ai';
import { moduleJournal } from '../platform/logger.ts';
import { route, sendError } from '../platform/http/route.ts';
import { StoreError, type Db } from '../platform/db/db.ts';
import { gameSettingsPatchSchema, gameSettingsSchema, getGameSettings, upsertGameSettings } from './games-store.ts';

const journal = moduleJournal('voice');

export interface GameSettingsRouterDeps {
  getDb: () => Promise<Db>;
  requireActiveSession: (request: Request, response: Response, next: NextFunction) => Promise<void>;
}

export const GameSettingsSavedResponseSchema = z.object({ settings: gameSettingsSchema }).strict();
export const GameSettingsResponseSchema = GameSettingsSavedResponseSchema.extend({
  games: z.array(z.object({ id: z.string(), title: z.string(), bands: z.array(bandSchema) }).strict()),
}).strict();

/** Every game and preset an account may allow, with its title and bands. */
function gameChoices(): z.infer<typeof GameSettingsResponseSchema>['games'] {
  const ids = presetIds();
  return listGameEntries({ allowedGames: [...new Set([...gameIdSchema.options, ...ids])], maxBand: 'grown' }, ids.map(getPreset))
    .map(({ game, title, bands }) => ({ id: game, title, bands }));
}

function mapError(response: Response, error: unknown): void {
  if (error instanceof StoreError) {
    sendError(response, 400, 'invalid_request');
    return;
  }
  throw error;
}

export function createGameSettingsRouter({ getDb, requireActiveSession }: GameSettingsRouterDeps): Router {
  const router = Router();

  router.get('/game-settings', requireActiveSession, route({ mapError }, async ({ userId }, _request, response) => {
    const settings = await getGameSettings(await getDb(), userId);
    journal('v2.game_settings_read', { allowed_count: settings.allowedGames.length, max_band: settings.maxBand });
    response.status(200).json(GameSettingsResponseSchema.parse({ settings, games: gameChoices() }));
  }));

  router.patch('/game-settings', requireActiveSession, route({ body: gameSettingsPatchSchema, mapError },
    async ({ body, userId }, _request, response) => {
      const settings = await upsertGameSettings(await getDb(), userId, body);
      journal('v2.game_settings_saved', { allowed_count: settings.allowedGames.length, max_band: settings.maxBand });
      response.status(200).json(GameSettingsSavedResponseSchema.parse({ settings }));
    }));

  return router;
}
