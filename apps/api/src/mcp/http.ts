import { Router, type NextFunction, type Request, type Response } from 'express';
import { sendError, route } from '../platform/http/route.ts';
import { McpError } from './errors.ts';
import {
  ApproveMcpToolSchema,
  AddMcpConnectionSchema,
  McpConnectionIdParamsSchema,
  McpConnectionListSchema,
  McpConnectionViewSchema,
  McpToolParamsSchema,
} from './schemas.ts';
import type { McpService } from './service.ts';

type ActiveSession = (request: Request, response: Response, next: NextFunction) => Promise<void>;

const STATUS: Partial<Record<McpError['code'], number>> = {
  mcp_disabled: 404,
  mcp_not_found: 404,
  mcp_invalid_request: 400,
  mcp_invalid_url: 400,
  mcp_https_required: 400,
  mcp_conflict: 409,
  mcp_tool_changed: 409,
  mcp_server_revoked: 409,
  mcp_tool_not_approved: 409,
  mcp_unauthorized: 403,
  mcp_ssrf_blocked: 422,
  mcp_redirect_blocked: 422,
  mcp_redirect_limit: 422,
  mcp_timeout: 502,
  mcp_unreachable: 502,
  mcp_protocol_error: 502,
  mcp_response_too_large: 502,
  mcp_credentials_unavailable: 503,
};

function mapError(response: Response, error: unknown): void {
  if (error instanceof McpError) {
    sendError(response, STATUS[error.code] ?? 503, error.code);
    return;
  }
  sendError(response, 503, 'mcp_unavailable');
}

export function createMcpRouter(deps: { mcp?: McpService; requireActiveSession?: ActiveSession }): Router {
  const router = Router();
  const mcp = deps.mcp;
  // Always register the routes (so the API inventory and docs stay stable); when the feature is off every
  // request that reaches the router answers 404 mcp_disabled. The /api JWT guard and active-session check
  // still run first in the mounted server, so an unauthenticated request answers 401 there.
  router.use((_request, response, next) => {
    if (!mcp) {
      sendError(response, 404, 'mcp_disabled');
      return;
    }
    next();
  });
  const service = (): McpService => {
    if (!mcp) throw new McpError('mcp_disabled');
    return mcp;
  };
  const active: ActiveSession = deps.requireActiveSession ?? (async (_request, _response, next) => { next(); });
  const respond = (response: Response, status: number, view: unknown): void => {
    response.status(status).json(McpConnectionViewSchema.parse(view));
  };
  router.get('/connections', route({ mapError }, async ({ userId }, _request, response) => {
    response.json(McpConnectionListSchema.parse(await service().listConnections(userId)));
  }));
  router.post('/connections', active, route({ body: AddMcpConnectionSchema, mapError }, async ({ userId, body }, _request, response) => {
    respond(response, 201, await service().addConnection(userId, body));
  }));
  router.post('/connections/:id/discover', active, route({ params: McpConnectionIdParamsSchema, mapError }, async ({ userId, params }, _request, response) => {
    respond(response, 200, await service().discoverConnection(userId, params.id));
  }));
  router.post('/connections/:id/revoke', active, route({ params: McpConnectionIdParamsSchema, mapError }, async ({ userId, params }, _request, response) => {
    respond(response, 200, await service().revokeConnection(userId, params.id));
  }));
  router.post('/connections/:id/tools/:toolName/approve', active, route({ params: McpToolParamsSchema, body: ApproveMcpToolSchema, mapError }, async ({ userId, params, body }, _request, response) => {
    respond(response, 200, await service().approveTool(userId, params.id, params.toolName, body.contentHash));
  }));
  router.post('/connections/:id/tools/:toolName/revoke', active, route({ params: McpToolParamsSchema, mapError }, async ({ userId, params }, _request, response) => {
    respond(response, 200, await service().revokeToolApproval(userId, params.id, params.toolName));
  }));
  return router;
}
