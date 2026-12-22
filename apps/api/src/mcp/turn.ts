import type { Tool } from 'ai';
import type { McpService } from './service.ts';
import { createMcpModelTools } from './tools.ts';

/** The approved MCP tools of one private turn, built on the shared ToolRegistry provider. Empty when off or none. */
export async function mcpTurnTools(input: {
  mcp?: McpService;
  userId: string;
  conversationId: string | null;
  turnId?: string | null;
  surface: 'web' | 'device';
  signal?: AbortSignal;
}): Promise<Record<string, Tool>> {
  const mcp = input.mcp;
  if (!mcp || !input.conversationId) return {};
  try {
    const tools = await mcp.listApprovedTools(input.userId);
    if (tools.length === 0) return {};
    return createMcpModelTools({
      tools,
      scope: {
        userId: input.userId,
        conversationId: input.conversationId,
        ...(input.turnId ? { turnId: input.turnId } : {}),
        surface: input.surface,
      },
      execute: (execution) => mcp.executeTool(execution.userId, execution.toolId, execution.arguments, execution.signal),
    });
  } catch {
    return {};
  }
}
