import { createHash } from 'node:crypto';

/** Deterministic JSON with object keys sorted at every level, for hashing and argument comparison. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface ToolIdentity {
  name: string;
  description: string;
  inputSchema: unknown;
}

/** The approval hash: tool name, description and input schema, and nothing else. */
export function toolContentHash(tool: ToolIdentity): string {
  return createHash('sha256')
    .update(canonicalJson({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
    .digest('hex');
}

function slug(value: string, max: number): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
  return (cleaned || 'tool').slice(0, max);
}

/** Stable, unique model-facing tool ID: mcp__<server>__<tool>__<connection hash>, at most 64 characters. */
export function mcpToolId(connectionId: string, serverName: string, toolName: string): string {
  const digest = createHash('sha256').update(`${connectionId}\u0000${toolName}`).digest('hex').slice(0, 8);
  return `mcp__${slug(serverName, 20)}__${slug(toolName, 24)}__${digest}`;
}

export interface ToolAnnotationsLike {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/** Only an explicitly read-only tool runs without asking; unknown or destructive tools ask before each call. */
export function requiresConfirmation(annotations: ToolAnnotationsLike | undefined): boolean {
  if (annotations?.destructiveHint === true) return true;
  return annotations?.readOnlyHint !== true;
}
