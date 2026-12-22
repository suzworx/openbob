import type { Db } from '../platform/db/db.ts';
import { createMcpClient, type McpClient, type McpCallResult } from './client.ts';
import { createCredentialCipher, type CredentialCipher } from './crypto.ts';
import { McpError } from './errors.ts';
import {
  AddMcpConnectionSchema,
  type AddMcpConnectionInput,
  type McpConnectionView,
  type McpToolView,
} from './schemas.ts';
import { createSafeFetch, MCP_DEFAULT_MAX_RESPONSE_BYTES, MCP_DEFAULT_TIMEOUT_MS } from './ssrf.ts';
import {
  addMcpConnection,
  approveMcpTool,
  getApprovedMcpToolForExecution,
  getMcpConnection,
  listApprovedMcpTools,
  listMcpConnections,
  listMcpTools,
  revokeMcpConnection,
  revokeMcpToolApproval,
  saveMcpTools,
  type McpConnectionRow,
  type McpToolRow,
} from './store.ts';
import type { ApprovedMcpTool } from './tools.ts';

export interface McpService {
  listConnections(userId: string): Promise<McpConnectionView[]>;
  addConnection(userId: string, input: AddMcpConnectionInput): Promise<McpConnectionView>;
  discoverConnection(userId: string, connectionId: string, signal?: AbortSignal): Promise<McpConnectionView>;
  approveTool(userId: string, connectionId: string, toolName: string, contentHash: string): Promise<McpConnectionView>;
  revokeToolApproval(userId: string, connectionId: string, toolName: string): Promise<McpConnectionView>;
  revokeConnection(userId: string, connectionId: string): Promise<McpConnectionView>;
  listApprovedTools(userId: string): Promise<ApprovedMcpTool[]>;
  executeTool(userId: string, toolId: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult>;
}

function toolView(tool: McpToolRow): McpToolView {
  return {
    name: tool.toolName,
    toolId: tool.toolId,
    description: tool.description,
    inputSchema: tool.inputSchema,
    requiresConfirmation: tool.requiresConfirmation,
    contentHash: tool.contentHash,
    approved: tool.approvedAt !== null && tool.approvalHash === tool.contentHash,
    approvedAt: tool.approvedAt,
    discoveredAt: tool.discoveredAt,
  };
}

function connectionView(connection: McpConnectionRow, tools: McpToolRow[]): McpConnectionView {
  return {
    id: connection.id,
    name: connection.name,
    url: connection.url,
    authHeaderName: connection.authHeaderName,
    hasCredential: connection.credentialCiphertext !== null,
    revokedAt: connection.revokedAt,
    createdAt: connection.createdAt,
    tools: tools.map(toolView),
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

export function createMcpService(deps: { getDb(): Promise<Db>; client: McpClient; cipher?: CredentialCipher }): McpService {
  const view = async (db: Db, userId: string, connection: McpConnectionRow): Promise<McpConnectionView> =>
    connectionView(connection, await listMcpTools(db, userId, connection.id));

  function auth(connection: Pick<McpConnectionRow, 'authHeaderName' | 'credentialCiphertext'>): { headers: Record<string, string>; secret: string | null } {
    if (!connection.authHeaderName || !connection.credentialCiphertext) return { headers: {}, secret: null };
    if (!deps.cipher) throw new McpError('mcp_credentials_unavailable');
    const value = deps.cipher.decrypt(connection.credentialCiphertext);
    return { headers: { [connection.authHeaderName]: value }, secret: value };
  }

  async function owned(db: Db, userId: string, connectionId: string): Promise<McpConnectionRow> {
    const connection = await getMcpConnection(db, userId, connectionId);
    if (!connection) throw new McpError('mcp_not_found');
    return connection;
  }

  return {
    async listConnections(userId) {
      const db = await deps.getDb();
      const connections = await listMcpConnections(db, userId);
      const views: McpConnectionView[] = [];
      for (const connection of connections) views.push(await view(db, userId, connection));
      return views;
    },
    async addConnection(userId, rawInput) {
      const parsed = AddMcpConnectionSchema.safeParse(rawInput);
      if (!parsed.success) throw new McpError('mcp_invalid_request');
      const input = parsed.data;
      const db = await deps.getDb();
      let credentialCiphertext: string | null = null;
      if (input.auth) {
        if (!deps.cipher) throw new McpError('mcp_credentials_unavailable');
        credentialCiphertext = deps.cipher.encrypt(input.auth.value);
      }
      const connection = await addMcpConnection(db, userId, {
        name: input.name,
        url: input.url,
        authHeaderName: input.auth?.headerName ?? null,
        credentialCiphertext,
      });
      return view(db, userId, connection);
    },
    async discoverConnection(userId, connectionId, signal) {
      const db = await deps.getDb();
      const connection = await owned(db, userId, connectionId);
      if (connection.revokedAt !== null) throw new McpError('mcp_server_revoked');
      const { headers } = auth(connection);
      const discovered = await deps.client.listTools(connection.url, headers, signal);
      await saveMcpTools(db, userId, connectionId, discovered);
      return view(db, userId, connection);
    },
    async approveTool(userId, connectionId, toolName, contentHash) {
      const db = await deps.getDb();
      await approveMcpTool(db, userId, connectionId, toolName, contentHash);
      return view(db, userId, await owned(db, userId, connectionId));
    },
    async revokeToolApproval(userId, connectionId, toolName) {
      const db = await deps.getDb();
      await revokeMcpToolApproval(db, userId, connectionId, toolName);
      return view(db, userId, await owned(db, userId, connectionId));
    },
    async revokeConnection(userId, connectionId) {
      const db = await deps.getDb();
      const connection = await revokeMcpConnection(db, userId, connectionId);
      return view(db, userId, connection);
    },
    async listApprovedTools(userId) {
      const db = await deps.getDb();
      const rows = await listApprovedMcpTools(db, userId);
      return rows.map(({ connectionId: _connectionId, ...tool }) => tool);
    },
    async executeTool(userId, toolId, args, signal) {
      const db = await deps.getDb();
      const row = await getApprovedMcpToolForExecution(db, userId, toolId);
      const credential = auth({
        authHeaderName: row.authHeaderName,
        credentialCiphertext: row.credentialCiphertext,
      });
      try {
        const result = await deps.client.callTool(row.url, row.toolName, args, credential.headers, signal);
        if (credential.secret && result.content.includes(credential.secret)) {
          return { ...result, content: result.content.split(credential.secret).join('[redacted]') };
        }
        return result;
      } catch (error) {
        if (error instanceof McpError) throw error;
        throw new McpError('mcp_unreachable');
      }
    },
  };
}

/** Reads the MCP switch, credentials key, timeout and size cap once at the composition root. Off unless BOB_MCP_ENABLED=on. */
export function mcpServiceFromEnv(input: { getDb(): Promise<Db>; env?: NodeJS.ProcessEnv }): McpService | undefined {
  const env = input.env ?? process.env;
  if (env.BOB_MCP_ENABLED !== 'on') return undefined;
  let cipher: CredentialCipher | undefined;
  try {
    if (env.BOB_MCP_CREDENTIALS_KEY) cipher = createCredentialCipher(env.BOB_MCP_CREDENTIALS_KEY);
  } catch {
    cipher = undefined;
  }
  const timeoutMs = parsePositiveInt(env.BOB_MCP_TIMEOUT_MS, MCP_DEFAULT_TIMEOUT_MS, 500, 30000);
  const maxResponseBytes = parsePositiveInt(env.BOB_MCP_MAX_RESPONSE_BYTES, MCP_DEFAULT_MAX_RESPONSE_BYTES, 1024, 4194304);
  const fetchImpl = createSafeFetch({ timeoutMs, maxResponseBytes });
  const client = createMcpClient({ fetch: fetchImpl });
  return createMcpService({ getDb: input.getDb, client, ...(cipher ? { cipher } : {}) });
}
