import { Router, type NextFunction, type Request, type Response } from 'express';
import { StoreError, StoreNotFoundError } from '../platform/db/db.ts';
import { route, sendError } from '../platform/http/route.ts';
import { SetSpaceSafetyRailsSchema, SpaceIdParamsSchema, SpaceSafetyRailsViewSchema } from './schemas.ts';
import type { SafetyService } from './service.ts';
import { SafetyForbiddenError, SafetyValidationError } from './store.ts';

type ActiveSession = (request: Request, response: Response, next: NextFunction) => Promise<void>;

function mapError(response: Response, error: unknown): void {
  if (error instanceof StoreNotFoundError) {
    sendError(response, 404, 'not_found');
    return;
  }
  if (error instanceof SafetyForbiddenError) {
    sendError(response, 403, 'forbidden');
    return;
  }
  if (error instanceof SafetyValidationError) {
    sendError(response, 400, 'invalid_request');
    return;
  }
  if (error instanceof StoreError) {
    sendError(response, 500, 'store_error');
    return;
  }
  throw error;
}

export function createSafetyRouter(deps: { safety?: SafetyService; requireActiveSession?: ActiveSession }): Router {
  const router = Router();
  const safety = deps.safety;
  const active: ActiveSession = deps.requireActiveSession ?? (async (_request, _response, next) => { next(); });
  const requireService = (response: Response): SafetyService | null => {
    if (!safety) {
      sendError(response, 503, 'safety_unavailable');
      return null;
    }
    return safety;
  };
  router.get('/spaces/:id/safety-rails', route({ params: SpaceIdParamsSchema, mapError }, async ({ params, userId }, _request, response) => {
    const service = requireService(response);
    if (!service) return;
    response.status(200).json(SpaceSafetyRailsViewSchema.parse(await service.getSettings(userId, params.id)));
  }));
  router.put('/spaces/:id/safety-rails', active, route({ params: SpaceIdParamsSchema, body: SetSpaceSafetyRailsSchema, mapError }, async ({ params, body, userId }, _request, response) => {
    const service = requireService(response);
    if (!service) return;
    response.status(200).json(SpaceSafetyRailsViewSchema.parse(await service.saveSettings(userId, params.id, body)));
  }));
  return router;
}
