import { z } from 'zod';
import { McpError } from './errors.ts';
import type { ToolAnnotationsLike } from './hash.ts';

const MCP_PROTOCOL_VERSION = '2025-06-18';

export interface DiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotationsLike;
}

export interface McpCallResult {
  content: string;
  isError: boolean;
}

export interface McpClient {
  listTools(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<DiscoveredTool[]>;
  callTool(url: string, name: string, args: Record<string, unknown>, headers?: Record<string, string>, signal?: AbortSignal): Promise<McpCallResult>;
}

export type McpFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const InitializeResultSchema = z.object({
  protocolVersion: z.string().min(1).max(40),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  serverInfo: z.object({ name: z.string(), version: z.string().optional() }).optional(),
}).passthrough();

const ToolsListResultSchema = z.object({
  tools: z.array(z.object({
    name: z.string().min(1).max(128),
    description: z.string().max(2000).optional(),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    annotations: z.record(z.string(), z.unknown()).optional(),
  }).passthrough()),
  nextCursor: z.string().max(1024).optional(),
}).passthrough();

const CallToolResultSchema = z.object({
  content: z.array(z.unknown()).default([]),
  isError: z.boolean().optional(),
}).passthrough();

type RpcResponse = { id?: unknown; result?: unknown; error?: unknown };

function normalizeAnnotations(source: Record<string, unknown> | undefined): ToolAnnotationsLike | undefined {
  if (!source) return undefined;
  const annotations: ToolAnnotationsLike = {
    ...(typeof source.readOnlyHint === 'boolean' ? { readOnlyHint: source.readOnlyHint } : {}),
    ...(typeof source.destructiveHint === 'boolean' ? { destructiveHint: source.destructiveHint } : {}),
  };
  return Object.keys(annotations).length > 0 ? annotations : undefined;
}

function normalizeTool(tool: z.infer<typeof ToolsListResultSchema>['tools'][number]): DiscoveredTool {
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
    ? tool.inputSchema
    : { type: 'object' };
  const annotations = normalizeAnnotations(tool.annotations);
  return {
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: schema,
    ...(annotations ? { annotations } : {}),
  };
}

function normalizeCallResult(raw: unknown): McpCallResult {
  const parsed = CallToolResultSchema.safeParse(raw);
  if (!parsed.success) throw new McpError('mcp_protocol_error');
  const parts = parsed.data.content.map((part) => {
    if (part && typeof part === 'object') {
      const block = part as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') return block.text;
    }
    return '[non-text content]';
  });
  return { content: parts.join('\n'), isError: parsed.data.isError === true };
}

function parseSse(text: string): unknown[] {
  const messages: unknown[] = [];
  for (const block of text.split(/\r?\n\r?\n/u)) {
    const data = block.split(/\r?\n/u)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (data === '') continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      throw new McpError('mcp_protocol_error');
    }
  }
  return messages;
}

function parseJsonOrSse(contentType: string, text: string): unknown[] {
  if (contentType.includes('text/event-stream')) return parseSse(text);
  if (contentType.includes('application/json')) {
    try {
      const body: unknown = JSON.parse(text);
      return Array.isArray(body) ? body : [body];
    } catch {
      throw new McpError('mcp_protocol_error');
    }
  }
  throw new McpError('mcp_protocol_error');
}

function pickResponse(messages: unknown[], id: number): RpcResponse {
  const response = messages.find((message): message is RpcResponse =>
    Boolean(message) && typeof message === 'object' && (message as RpcResponse).id === id);
  if (!response) {
    const failure = messages.find((message): message is RpcResponse =>
      Boolean(message) && typeof message === 'object' && (message as RpcResponse).error !== undefined && (message as RpcResponse).id === null);
    if (failure) throw new McpError('mcp_protocol_error');
    throw new McpError('mcp_protocol_error');
  }
  if (response.error !== undefined) throw new McpError('mcp_protocol_error');
  return response;
}

interface SessionState {
  fetchImpl: McpFetch;
  url: string;
  headers: Headers;
  signal?: AbortSignal;
  nextId: number;
  sessionId: string | null;
  protocolVersion: string | null;
}

function requestInit(state: SessionState, headers: Headers, body: string): RequestInit {
  return {
    method: 'POST',
    headers,
    body,
    ...(state.signal ? { signal: state.signal } : {}),
  };
}

async function sendJson(state: SessionState, headers: Headers, body: string): Promise<Response> {
  try {
    return await state.fetchImpl(state.url, requestInit(state, headers, body));
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError('mcp_unreachable');
  }
}

function checkRpcStatus(response: Response, notification: boolean): void {
  if (response.status === 401 || response.status === 403) throw new McpError('mcp_unauthorized');
  if (notification) {
    if (!response.ok && response.status !== 202) throw new McpError('mcp_protocol_error');
    return;
  }
  if (!response.ok) throw new McpError('mcp_protocol_error');
}

function parseRpcResult(response: Response, id: number | undefined): Promise<unknown> {
  return response.text().then((text) => {
    const messages = parseJsonOrSse(response.headers.get('content-type') ?? '', text);
    if (id === undefined) return undefined;
    return pickResponse(messages, id).result;
  });
}

async function post(state: SessionState, method: string, params: unknown, notification: boolean): Promise<unknown> {
  const headers = new Headers(state.headers);
  headers.set('accept', 'application/json, text/event-stream');
  headers.set('content-type', 'application/json');
  if (state.sessionId) headers.set('mcp-session-id', state.sessionId);
  if (state.protocolVersion) headers.set('mcp-protocol-version', state.protocolVersion);
  const id = notification ? undefined : state.nextId++;
  const body = JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id }), method, ...(params === undefined ? {} : { params }) });
  const response = await sendJson(state, headers, body);
  const sessionId = response.headers.get('mcp-session-id');
  if (sessionId) state.sessionId = sessionId;
  const invalid = (response.status === 401 || response.status === 403) || (notification ? !response.ok && response.status !== 202 : !response.ok);
  if (invalid) {
    await response.body?.cancel().catch(() => undefined);
    checkRpcStatus(response, notification);
  }
  if (notification) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  return parseRpcResult(response, id);
}

async function withSession<T>(
  fetchImpl: McpFetch,
  url: string,
  callerHeaders: Record<string, string>,
  signal: AbortSignal | undefined,
  work: (state: SessionState) => Promise<T>,
): Promise<T> {
  const state: SessionState = {
    fetchImpl,
    url,
    headers: new Headers(callerHeaders),
    ...(signal ? { signal } : {}),
    nextId: 1,
    sessionId: null,
    protocolVersion: null,
  };
  try {
    const initRaw = await post(state, 'initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'openbob', version: '0.1.0' },
    }, false);
    const init = InitializeResultSchema.safeParse(initRaw);
    if (!init.success) throw new McpError('mcp_protocol_error');
    state.protocolVersion = init.data.protocolVersion;
    await post(state, 'notifications/initialized', undefined, true);
    return await work(state);
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new McpError('mcp_unreachable');
  }
}

async function listAllTools(state: SessionState): Promise<DiscoveredTool[]> {
  const tools: DiscoveredTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const raw = await post(state, 'tools/list', cursor === undefined ? {} : { cursor }, false);
    const parsed = ToolsListResultSchema.safeParse(raw);
    if (!parsed.success) throw new McpError('mcp_protocol_error');
    for (const tool of parsed.data.tools) tools.push(normalizeTool(tool));
    if (tools.length > 200) throw new McpError('mcp_protocol_error');
    cursor = parsed.data.nextCursor;
    if (cursor === undefined) break;
  }
  return tools;
}

async function callOneTool(state: SessionState, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
  const raw = await post(state, 'tools/call', { name, arguments: args }, false);
  return normalizeCallResult(raw);
}

/** Streamable HTTP MCP client over the injected safe fetch. One short session per operation. */
export function createMcpClient(options: { fetch: McpFetch }): McpClient {
  return {
    listTools(url, headers = {}, signal) {
      return withSession(options.fetch, url, headers, signal, listAllTools);
    },
    callTool(url, name, args, headers = {}, signal) {
      return withSession(options.fetch, url, headers, signal, (state) => callOneTool(state, name, args));
    },
  };
}
