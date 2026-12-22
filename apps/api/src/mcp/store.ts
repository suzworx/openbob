import { jsonbParam } from '../platform/db/jsonb.ts';
import { withUser, type Db } from '../platform/db/db.ts';
import { McpError } from './errors.ts';
import { mcpToolId, requiresConfirmation, toolContentHash } from './hash.ts';
import type { DiscoveredTool } from './client.ts';
import type { ApprovedMcpTool } from './tools.ts';

export interface McpConnectionRow {
  id: string;
  name: string;
  url: string;
  authHeaderName: string | null;
  credentialCiphertext: string | null;
  revokedAt: number | null;
  createdAt: number;
}

export interface McpToolRow {
  connectionId: string;
  toolName: string;
  toolId: string;
  description: string;
  inputSchema: Record<string, unknown>;
  requiresConfirmation: boolean;
  contentHash: string;
  approvalHash: string | null;
  approvedAt: number | null;
  discoveredAt: number;
}

export interface ApprovedMcpToolRow extends ApprovedMcpTool {
  connectionId: string;
}

export interface McpExecutionRow extends McpToolRow {
  url: string;
  authHeaderName: string | null;
  credentialCiphertext: string | null;
}

type ConnectionDbRow = {
  id: string;
  name: string;
  url: string;
  auth_header_name: string | null;
  credential_ciphertext: string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
};

type ToolDbRow = {
  connection_id: string;
  tool_name: string;
  tool_id: string;
  description: string;
  input_schema: Record<string, unknown>;
  requires_confirmation: boolean;
  content_hash: string;
  approval_hash: string | null;
  approved_at: Date | string | null;
  discovered_at: Date | string;
};

const CONNECTION_COLUMNS = 'id, name, url, auth_header_name, credential_ciphertext, revoked_at, created_at';
const TOOL_COLUMNS = 'connection_id, tool_name, tool_id, description, input_schema, requires_confirmation, content_hash, approval_hash, approved_at, discovered_at';

function ms(value: Date | string | null): number | null {
  return value === null ? null : new Date(value).getTime();
}

function mapConnection(row: ConnectionDbRow): McpConnectionRow {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    authHeaderName: row.auth_header_name,
    credentialCiphertext: row.credential_ciphertext,
    revokedAt: ms(row.revoked_at),
    createdAt: new Date(row.created_at).getTime(),
  };
}

function mapTool(row: ToolDbRow): McpToolRow {
  return {
    connectionId: row.connection_id,
    toolName: row.tool_name,
    toolId: row.tool_id,
    description: row.description,
    inputSchema: row.input_schema,
    requiresConfirmation: row.requires_confirmation,
    contentHash: row.content_hash,
    approvalHash: row.approval_hash,
    approvedAt: ms(row.approved_at),
    discoveredAt: new Date(row.discovered_at).getTime(),
  };
}

function duplicateConnection(error: unknown): boolean {
  return error instanceof Error && (error.message.includes('mcp_connections_active_name') || error.message.includes('duplicate key'));
}

export async function addMcpConnection(
  db: Db,
  userId: string,
  input: { name: string; url: string; authHeaderName: string | null; credentialCiphertext: string | null },
): Promise<McpConnectionRow> {
  return withUser(db, userId, async (tx) => {
    const [count] = await tx.query<{ total: number }>('select count(*)::int as total from bob.mcp_connections where revoked_at is null');
    if ((count?.total ?? 0) >= 20) throw new McpError('mcp_conflict');
    try {
      const rows = await tx.query<ConnectionDbRow>(
        `insert into bob.mcp_connections (user_id, name, url, auth_header_name, credential_ciphertext)
         values ($1, $2, $3, $4, $5) returning ${CONNECTION_COLUMNS}`,
        [userId, input.name, input.url, input.authHeaderName, input.credentialCiphertext],
      );
      const row = rows[0];
      if (!row) throw new McpError('mcp_conflict');
      return mapConnection(row);
    } catch (error) {
      if (duplicateConnection(error)) throw new McpError('mcp_conflict');
      throw error;
    }
  });
}

export async function listMcpConnections(db: Db, userId: string): Promise<McpConnectionRow[]> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ConnectionDbRow>(`select ${CONNECTION_COLUMNS} from bob.mcp_connections order by created_at asc`);
    return rows.map(mapConnection);
  });
}

export async function getMcpConnection(db: Db, userId: string, id: string): Promise<McpConnectionRow | null> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ConnectionDbRow>(`select ${CONNECTION_COLUMNS} from bob.mcp_connections where id = $1`, [id]);
    return rows[0] ? mapConnection(rows[0]) : null;
  });
}

export async function revokeMcpConnection(db: Db, userId: string, id: string): Promise<McpConnectionRow> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ConnectionDbRow>(
      `update bob.mcp_connections set revoked_at = coalesce(revoked_at, now()), updated_at = now()
       where id = $1 returning ${CONNECTION_COLUMNS}`,
      [id],
    );
    if (!rows[0]) throw new McpError('mcp_not_found');
    return mapConnection(rows[0]);
  });
}

function validateDiscovery(connection: McpConnectionRow, tools: readonly DiscoveredTool[]): Array<{
  name: string; toolId: string; description: string; inputSchema: Record<string, unknown>; requiresConfirmation: boolean; contentHash: string;
}> {
  if (tools.length > 200) throw new McpError('mcp_protocol_error');
  const out = [];
  for (const tool of tools) {
    const description = tool.description.slice(0, 2000);
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema) ? tool.inputSchema : { type: 'object' };
    if (JSON.stringify(schema).length > 32768) throw new McpError('mcp_protocol_error');
    const contentHash = toolContentHash({ name: tool.name, description, inputSchema: schema });
    out.push({
      name: tool.name,
      toolId: mcpToolId(connection.id, connection.name, tool.name),
      description,
      inputSchema: schema,
      requiresConfirmation: requiresConfirmation(tool.annotations),
      contentHash,
    });
  }
  return out;
}

async function ownedConnection(tx: Db, id: string): Promise<ConnectionDbRow> {
  const rows = await tx.query<ConnectionDbRow>(`select ${CONNECTION_COLUMNS} from bob.mcp_connections where id = $1 for update`, [id]);
  const row = rows[0];
  if (!row) throw new McpError('mcp_not_found');
  if (row.revoked_at !== null) throw new McpError('mcp_server_revoked');
  return row;
}

async function upsertTool(tx: Db, connectionId: string, tool: ReturnType<typeof validateDiscovery>[number]): Promise<void> {
  await tx.query(
    `insert into bob.mcp_tools as t
       (connection_id, tool_name, tool_id, description, input_schema, requires_confirmation, content_hash, discovered_at)
     values ($1, $2, $3, $4, ${jsonbParam('$5')}, $6, $7, now())
     on conflict (connection_id, tool_name) do update set
       tool_id = excluded.tool_id,
       description = excluded.description,
       input_schema = excluded.input_schema,
       requires_confirmation = excluded.requires_confirmation,
       content_hash = excluded.content_hash,
       approval_hash = case when t.content_hash = excluded.content_hash and t.requires_confirmation = excluded.requires_confirmation then t.approval_hash else null end,
       approved_at = case when t.content_hash = excluded.content_hash and t.requires_confirmation = excluded.requires_confirmation then t.approved_at else null end,
       discovered_at = now()`,
    [connectionId, tool.name, tool.toolId, tool.description, JSON.stringify(tool.inputSchema), tool.requiresConfirmation, tool.contentHash],
  );
}

export async function listMcpTools(db: Db, userId: string, connectionId: string): Promise<McpToolRow[]> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ToolDbRow>(`select ${TOOL_COLUMNS} from bob.mcp_tools where connection_id = $1 order by tool_name asc`, [connectionId]);
    return rows.map(mapTool);
  });
}

/** Replaces the connection's discovered snapshot. A changed name, description or schema clears approval. */
export async function saveMcpTools(
  db: Db,
  userId: string,
  connectionId: string,
  tools: readonly DiscoveredTool[],
): Promise<McpToolRow[]> {
  return withUser(db, userId, async (tx) => {
    const connectionRow = await ownedConnection(tx, connectionId);
    const connection = mapConnection(connectionRow);
    const prepared = validateDiscovery(connection, tools);
    for (const tool of prepared) await upsertTool(tx, connectionId, tool);
    const names = prepared.map((tool) => tool.name);
    if (names.length === 0) await tx.query('delete from bob.mcp_tools where connection_id = $1', [connectionId]);
    else await tx.query('delete from bob.mcp_tools where connection_id = $1 and not (tool_name = any($2::text[]))', [connectionId, names]);
    const rows = await tx.query<ToolDbRow>(`select ${TOOL_COLUMNS} from bob.mcp_tools where connection_id = $1 order by tool_name asc`, [connectionId]);
    return rows.map(mapTool);
  });
}

export async function approveMcpTool(
  db: Db,
  userId: string,
  connectionId: string,
  toolName: string,
  contentHash: string,
): Promise<McpToolRow> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ToolDbRow & { revoked_at: Date | string | null }>(
      `select t.${TOOL_COLUMNS.split(', ').join(', t.')}, c.revoked_at
       from bob.mcp_tools t join bob.mcp_connections c on c.id = t.connection_id
       where t.connection_id = $1 and t.tool_name = $2 for update of t`,
      [connectionId, toolName],
    );
    const row = rows[0];
    if (!row) throw new McpError('mcp_not_found');
    if (row.revoked_at !== null) throw new McpError('mcp_server_revoked');
    if (row.content_hash !== contentHash) throw new McpError('mcp_tool_changed');
    const updated = await tx.query<ToolDbRow>(
      `update bob.mcp_tools set approval_hash = content_hash, approved_at = now()
       where connection_id = $1 and tool_name = $2 returning ${TOOL_COLUMNS}`,
      [connectionId, toolName],
    );
    if (!updated[0]) throw new McpError('mcp_not_found');
    return mapTool(updated[0]);
  });
}

export async function revokeMcpToolApproval(db: Db, userId: string, connectionId: string, toolName: string): Promise<McpToolRow> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ToolDbRow>(
      `update bob.mcp_tools set approval_hash = null, approved_at = null
       where connection_id = $1 and tool_name = $2 returning ${TOOL_COLUMNS}`,
      [connectionId, toolName],
    );
    if (!rows[0]) throw new McpError('mcp_not_found');
    return mapTool(rows[0]);
  });
}

export async function listApprovedMcpTools(db: Db, userId: string): Promise<ApprovedMcpToolRow[]> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ToolDbRow & { server_name: string }>(
      `select t.${TOOL_COLUMNS.split(', ').join(', t.')}, c.name as server_name
       from bob.mcp_tools t join bob.mcp_connections c on c.id = t.connection_id
       where c.revoked_at is null and t.approved_at is not null and t.approval_hash = t.content_hash
       order by t.tool_id asc`,
    );
    return rows.map((row) => ({
      connectionId: row.connection_id,
      toolId: row.tool_id,
      serverName: row.server_name,
      toolName: row.tool_name,
      description: row.description,
      inputSchema: row.input_schema,
      contentHash: row.content_hash,
      requiresConfirmation: row.requires_confirmation,
    }));
  });
}

export async function getApprovedMcpToolForExecution(db: Db, userId: string, toolId: string): Promise<McpExecutionRow> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ToolDbRow & { url: string; auth_header_name: string | null; credential_ciphertext: string | null; revoked_at: Date | string | null }>(
      `select t.${TOOL_COLUMNS.split(', ').join(', t.')}, c.url, c.auth_header_name, c.credential_ciphertext, c.revoked_at
       from bob.mcp_tools t join bob.mcp_connections c on c.id = t.connection_id
       where t.tool_id = $1`,
      [toolId],
    );
    const row = rows[0];
    if (!row) throw new McpError('mcp_tool_not_approved');
    if (row.revoked_at !== null) throw new McpError('mcp_server_revoked');
    if (row.approved_at === null || row.approval_hash !== row.content_hash) throw new McpError('mcp_tool_not_approved');
    const currentHash = toolContentHash({ name: row.tool_name, description: row.description, inputSchema: row.input_schema });
    if (currentHash !== row.content_hash) throw new McpError('mcp_tool_changed');
    return {
      ...mapTool(row),
      url: row.url,
      authHeaderName: row.auth_header_name,
      credentialCiphertext: row.credential_ciphertext,
    };
  });
}

export async function isMcpToolApproved(db: Db, userId: string, toolId: string): Promise<boolean> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<{ ok: boolean }>(
      `select true as ok from bob.mcp_tools t join bob.mcp_connections c on c.id = t.connection_id
       where t.tool_id = $1 and c.revoked_at is null and t.approved_at is not null and t.approval_hash = t.content_hash
       limit 1`,
      [toolId],
    );
    return rows.length === 1;
  });
}
