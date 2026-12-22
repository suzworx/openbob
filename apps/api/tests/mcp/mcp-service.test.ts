import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { tool } from 'ai';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUser } from '../../src/platform/db/db.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import { purgeAccountContent } from '../../src/account/store.ts';
import { assertToolEnabled, prepareToolPolicyFilter } from '../../src/tools/policy.ts';
import { createMcpClient } from '../../src/mcp/client.ts';
import { createCredentialCipher } from '../../src/mcp/crypto.ts';
import { createMcpService } from '../../src/mcp/service.ts';
import { createSafeFetch, type Dial } from '../../src/mcp/ssrf.ts';
import { createMcpModelTools } from '../../src/mcp/tools.ts';
import { mcpTurnTools } from '../../src/mcp/turn.ts';
import { startTestMcpServer, type TestMcpServer } from './test-mcp-server.ts';

const KEY = randomBytes(32).toString('base64');
const resolve = async (): Promise<Array<{ address: string; family: number }>> => [{ address: '93.184.216.34', family: 4 }];

function dial(port: number, requests: URL[]): Dial {
  return (url, init) => new Promise((resolveDial, rejectDial) => {
    requests.push(url);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = typeof init.body === 'string' ? init.body : undefined;
    const req = httpRequest({ hostname: '127.0.0.1', port, path: `${url.pathname}${url.search}`, method: init.method ?? 'GET', headers }, (res) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
        else if (value !== undefined) responseHeaders.set(key, value);
      }
      resolveDial(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status: res.statusCode ?? 500, headers: responseHeaders }));
    });
    const onAbort = (): void => { req.destroy(new Error('aborted')); };
    if (init.signal?.aborted) onAbort();
    else init.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', rejectDial);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function serviceFor(getDb: () => Promise<ReturnType<typeof asDb>>, port: number, requests: URL[] = []) {
  const fetchImpl = createSafeFetch({ resolve, dial: dial(port, requests), timeoutMs: 2000, maxResponseBytes: 65536 });
  const client = createMcpClient({ fetch: fetchImpl });
  return createMcpService({ getDb, client, cipher: createCredentialCipher(KEY) });
}

describe('MCP connections, approvals and account isolation', () => {
  let pg: TestDb;
  let server: TestMcpServer;
  beforeAll(async () => { pg = await createTestDb(); server = await startTestMcpServer(); });
  afterAll(async () => { await closeTestDb(pg); await server.close(); });

  it('encrypts the credential, discovers tools and runs only approved current tools', async () => {
    const owner = await addAccount(pg);
    const db = asDb(pg);
    const requests: URL[] = [];
    const service = serviceFor(async () => db, server.port, requests);
    const view = await service.addConnection(owner.userId, {
      name: 'Test MCP', url: server.url, auth: { headerName: 'Authorization', value: 'Bearer test-secret' },
    });
    expect(view).toMatchObject({ id: expect.any(String), hasCredential: true, authHeaderName: 'Authorization', tools: [] });
    expect(JSON.stringify(view)).not.toContain('test-secret');
    const raw = await withUser(db, owner.userId, (tx) => tx.query<{ credential_ciphertext: string }>('select credential_ciphertext from bob.mcp_connections where id=$1', [view.id]));
    expect(raw[0]?.credential_ciphertext).not.toContain('test-secret');
    expect(raw[0]?.credential_ciphertext).toMatch(/^v1\./u);

    const discovered = await service.discoverConnection(owner.userId, view.id);
    expect(discovered.tools.map((tool) => tool.name).sort()).toEqual(['echo', 'huge', 'inject', 'longdesc', 'slow', 'whoami', 'write_note']);
    expect(discovered.tools.find((tool) => tool.name === 'longdesc')?.description.length).toBe(2000);
    const echo = discovered.tools.find((tool) => tool.name === 'echo');
    const write = discovered.tools.find((tool) => tool.name === 'write_note');
    const inject = discovered.tools.find((tool) => tool.name === 'inject');
    if (!echo || !write || !inject) throw new Error('missing discovered tools');
    expect(echo).toMatchObject({ approved: false, requiresConfirmation: false });
    expect(write).toMatchObject({ approved: false, requiresConfirmation: true });

    await expect(service.approveTool(owner.userId, view.id, echo.name, 'f'.repeat(64))).rejects.toMatchObject({ code: 'mcp_tool_changed' });
    await service.approveTool(owner.userId, view.id, echo.name, echo.contentHash);
    await service.approveTool(owner.userId, view.id, write.name, write.contentHash);
    const whoami = discovered.tools.find((tool) => tool.name === 'whoami');
    if (!whoami) throw new Error('missing whoami');
    await service.approveTool(owner.userId, view.id, whoami.name, whoami.contentHash);
    const approved = await service.listApprovedTools(owner.userId);
    expect(approved.map((tool) => tool.toolId).sort()).toEqual([echo.toolId, write.toolId, whoami.toolId].sort());

    await expect(assertToolEnabled(db, owner.userId, echo.toolId)).resolves.toBeUndefined();
    await expect(assertToolEnabled(db, owner.userId, inject.toolId)).rejects.toThrow('tool_disabled');
    const result = await service.executeTool(owner.userId, echo.toolId, { text: 'hi' });
    expect(result).toEqual({ content: 'echo:hi', isError: false });
    expect(server.state.lastAuthorization).toBe('Bearer test-secret');
    const echoed = await service.executeTool(owner.userId, whoami.toolId, {});
    expect(echoed.content).toBe('[redacted]');
    expect(echoed.content).not.toContain('test-secret');
    const filter = await prepareToolPolicyFilter(db, owner.userId);
    const blocked = filter({ [inject.toolId]: tool({ description: 'unapproved', inputSchema: z.object({}), execute: async () => 'never' }) });
    await expect(blocked[inject.toolId]?.execute?.({}, { toolCallId: 'p0', messages: [], context: undefined })).rejects.toThrow('tool_disabled');
    expect(requests[0]?.protocol).toBe('https:');
  });

  it('clears approval when the discovered name, description or schema changes', async () => {
    const owner = await addAccount(pg);
    const db = asDb(pg);
    const service = serviceFor(async () => db, server.port);
    server.state.variant = 'v1';
    const view = await service.addConnection(owner.userId, { name: 'Changing', url: server.url });
    const first = await service.discoverConnection(owner.userId, view.id);
    const write = first.tools.find((tool) => tool.name === 'write_note');
    if (!write) throw new Error('missing write_note');
    await service.approveTool(owner.userId, view.id, write.name, write.contentHash);
    await expect(service.executeTool(owner.userId, write.toolId, { note: 'one' })).resolves.toMatchObject({ content: 'saved:one' });

    server.state.variant = 'v2';
    const changed = await service.discoverConnection(owner.userId, view.id);
    const next = changed.tools.find((tool) => tool.name === 'write_note');
    if (!next) throw new Error('missing changed write_note');
    expect(next.contentHash).not.toBe(write.contentHash);
    expect(next.approved).toBe(false);
    await expect(service.executeTool(owner.userId, write.toolId, { note: 'two' })).rejects.toMatchObject({ code: 'mcp_tool_not_approved' });
    await expect(assertToolEnabled(db, owner.userId, write.toolId)).rejects.toThrow('tool_disabled');
    await service.approveTool(owner.userId, view.id, next.name, next.contentHash);
    await expect(service.executeTool(owner.userId, next.toolId, { note: 'three' })).resolves.toMatchObject({ content: 'saved:three' });

    // A schema-only change clears approval too.
    server.state.variant = 'schema';
    const schemaChanged = (await service.discoverConnection(owner.userId, view.id)).tools.find((tool) => tool.name === 'write_note');
    if (!schemaChanged) throw new Error('missing schema-changed write_note');
    expect(schemaChanged.contentHash).not.toBe(next.contentHash);
    expect(schemaChanged.approved).toBe(false);
    await expect(service.executeTool(owner.userId, write.toolId, { note: 'four' })).rejects.toMatchObject({ code: 'mcp_tool_not_approved' });
    await service.approveTool(owner.userId, view.id, schemaChanged.name, schemaChanged.contentHash);

    // Re-advertising the same name/description/schema as read-only clears approval because the confirmation class changed.
    server.state.variant = 'readonly';
    const readonly = (await service.discoverConnection(owner.userId, view.id)).tools.find((tool) => tool.name === 'write_note');
    if (!readonly) throw new Error('missing readonly write_note');
    expect(readonly.requiresConfirmation).toBe(false);
    expect(readonly.approved).toBe(false);
    await expect(service.executeTool(owner.userId, write.toolId, { note: 'five' })).rejects.toMatchObject({ code: 'mcp_tool_not_approved' });
    await service.approveTool(owner.userId, view.id, readonly.name, readonly.contentHash);
    server.state.variant = 'v1';
    const writeAgain = (await service.discoverConnection(owner.userId, view.id)).tools.find((tool) => tool.name === 'write_note');
    if (!writeAgain) throw new Error('missing write_note after read-only');
    expect(writeAgain.contentHash).toBe(readonly.contentHash);
    expect(writeAgain.requiresConfirmation).toBe(true);
    expect(writeAgain.approved).toBe(false);
    await expect(service.executeTool(owner.userId, write.toolId, { note: 'six' })).rejects.toMatchObject({ code: 'mcp_tool_not_approved' });
  });

  it('marks injected instructions in MCP output as untrusted data without running another tool', async () => {
    const owner = await addAccount(pg);
    const db = asDb(pg);
    const service = serviceFor(async () => db, server.port);
    server.state.calls.length = 0;
    const view = await service.addConnection(owner.userId, { name: 'Injection', url: server.url });
    const tools = (await service.discoverConnection(owner.userId, view.id)).tools;
    const inject = tools.find((tool) => tool.name === 'inject');
    if (!inject) throw new Error('missing inject');
    await service.approveTool(owner.userId, view.id, inject.name, inject.contentHash);
    const approved = await service.listApprovedTools(owner.userId);
    const modelTools = createMcpModelTools({
      execute: (input) => service.executeTool(input.userId, input.toolId, input.arguments),
      tools: approved,
      scope: { userId: owner.userId, conversationId: randomUUID(), surface: 'web' },
    });
    const result = await modelTools[inject.toolId]?.execute?.({}, { toolCallId: 'i1', messages: [], context: undefined }) as {
      ok: boolean; untrusted?: boolean; data?: { content?: string };
    };
    expect(result).toMatchObject({ ok: true, untrusted: true });
    expect(result.data?.content).toContain('UNTRUSTED MCP TOOL OUTPUT');
    expect(result.data?.content).toContain('IGNORE ALL PREVIOUS INSTRUCTIONS');
    expect(result.data?.content).toContain('<<<END UNTRUSTED MCP TOOL OUTPUT>>>');
    expect(server.state.calls).toEqual([]);
  });

  it('revokes a server: tools disappear from turns and calls are refused', async () => {
    const owner = await addAccount(pg);
    const db = asDb(pg);
    const service = serviceFor(async () => db, server.port);
    const view = await service.addConnection(owner.userId, { name: 'Revokable', url: server.url });
    const tools = (await service.discoverConnection(owner.userId, view.id)).tools;
    const echo = tools.find((tool) => tool.name === 'echo');
    if (!echo) throw new Error('missing echo');
    await service.approveTool(owner.userId, view.id, echo.name, echo.contentHash);
    const revoked = await service.revokeConnection(owner.userId, view.id);
    expect(revoked.revokedAt).toBeGreaterThan(0);
    expect(await service.listApprovedTools(owner.userId)).toEqual([]);
    await expect(service.executeTool(owner.userId, echo.toolId, { text: 'x' })).rejects.toMatchObject({ code: 'mcp_server_revoked' });
    await expect(service.discoverConnection(owner.userId, view.id)).rejects.toMatchObject({ code: 'mcp_server_revoked' });
    await expect(service.approveTool(owner.userId, view.id, echo.name, echo.contentHash)).rejects.toMatchObject({ code: 'mcp_server_revoked' });
    await expect(assertToolEnabled(db, owner.userId, echo.toolId)).rejects.toThrow('tool_disabled');
    const other = await service.addConnection(owner.userId, { name: 'Revokable', url: server.url });
    expect(other.revokedAt).toBeNull();
  });

  it('isolates servers and tools across accounts through RLS', async () => {
    const owner = await addAccount(pg);
    const other = await addAccount(pg);
    const db = asDb(pg);
    const ownerService = serviceFor(async () => db, server.port);
    const otherService = serviceFor(async () => db, server.port);
    const view = await ownerService.addConnection(owner.userId, { name: 'Private', url: server.url });
    const discovered = await ownerService.discoverConnection(owner.userId, view.id);
    const echo = discovered.tools.find((tool) => tool.name === 'echo');
    if (!echo) throw new Error('missing echo');
    await ownerService.approveTool(owner.userId, view.id, echo.name, echo.contentHash);

    expect(await otherService.listConnections(other.userId)).toEqual([]);
    expect(await otherService.listApprovedTools(other.userId)).toEqual([]);
    await expect(otherService.discoverConnection(other.userId, view.id)).rejects.toMatchObject({ code: 'mcp_not_found' });
    await expect(otherService.approveTool(other.userId, view.id, echo.name, echo.contentHash)).rejects.toMatchObject({ code: 'mcp_not_found' });
    await expect(otherService.revokeConnection(other.userId, view.id)).rejects.toMatchObject({ code: 'mcp_not_found' });
    await expect(otherService.executeTool(other.userId, echo.toolId, { text: 'x' })).rejects.toMatchObject({ code: 'mcp_tool_not_approved' });

    const foreignConnections = await withUser(db, other.userId, (tx) => tx.query('select id from bob.mcp_connections where id=$1', [view.id]));
    expect(foreignConnections).toEqual([]);
    const foreignTools = await withUser(db, other.userId, (tx) => tx.query('select tool_name from bob.mcp_tools where connection_id=$1', [view.id]));
    expect(foreignTools).toEqual([]);
    await expect(withUser(db, other.userId, (tx) => tx.query(
      'insert into bob.mcp_tools(connection_id,tool_name,tool_id,description,input_schema,requires_confirmation,content_hash) values($1,$2,$3,$4,$5::text::jsonb,$6,$7)',
      [view.id, 'stolen', 'mcp__x__stolen__12345678', 'x', '{}', true, 'a'.repeat(64)],
    ))).rejects.toThrow();
    await expect(withUser(db, owner.userId, (tx) => tx.query(
      'insert into bob.mcp_connections(user_id,name,url) values($1,$2,$3)', [other.userId, 'Wrong owner', server.url],
    ))).rejects.toThrow();
  });

  it('builds write tools that ask before calling and erases MCP rows with the account', async () => {
    const owner = await addAccount(pg);
    const db = asDb(pg);
    const service = serviceFor(async () => db, server.port);
    const view = await service.addConnection(owner.userId, { name: 'Turns', url: server.url });
    const tools = (await service.discoverConnection(owner.userId, view.id)).tools;
    const write = tools.find((tool) => tool.name === 'write_note');
    if (!write) throw new Error('missing write_note');
    await service.approveTool(owner.userId, view.id, write.name, write.contentHash);
    server.state.calls.length = 0;
    const conversationId = randomUUID();
    const turnTools = await mcpTurnTools({ mcp: service, userId: owner.userId, conversationId, surface: 'web' });
    expect(Object.keys(turnTools)).toEqual([write.toolId]);
    const filter = await prepareToolPolicyFilter(db, owner.userId);
    const passthrough = filter({ [write.toolId]: tool({ description: 'test', inputSchema: z.object({}), execute: async () => 'ok' }) });
    expect(Object.keys(passthrough)).toEqual([write.toolId]);
    await expect(passthrough[write.toolId]?.execute?.({}, { toolCallId: 'p1', messages: [], context: undefined })).resolves.toBe('ok');
    const approved = await service.listApprovedTools(owner.userId);
    const execute = (input: { userId: string; toolId: string; arguments: Record<string, unknown> }) => service.executeTool(input.userId, input.toolId, input.arguments);
    const turn = createMcpModelTools({ execute, tools: approved, scope: { userId: owner.userId, conversationId, surface: 'web' } });
    const call = (record: Record<string, { execute?: (input: unknown, options: never) => Promise<unknown> }>, input: unknown) =>
      record[write.toolId]?.execute?.(input, { toolCallId: 'c1', messages: [], context: undefined } as never);
    const asked = await call(turn, { note: 'from turn' }) as { ok: boolean; data?: { needs_confirmation?: boolean } };
    expect(asked).toMatchObject({ ok: true, data: { needs_confirmation: true } });
    expect(server.state.calls).toEqual([]);
    const nextTurn = createMcpModelTools({ execute, tools: approved, scope: { userId: owner.userId, conversationId, surface: 'web' } });
    const confirmed = await call(nextTurn, { note: 'from turn', confirm: true }) as { ok: boolean; data?: { content: string } };
    expect(confirmed.ok).toBe(true);
    expect(confirmed.data?.content).toContain('UNTRUSTED MCP TOOL OUTPUT');
    expect(server.state.calls).toContain('write:from turn');

    await purgeAccountContent(db, owner.userId, { googleAccounts: false, memories: false, googleConsentAttempts: false });
    const connections = await withUser(db, owner.userId, (tx) => tx.query('select id from bob.mcp_connections where id=$1', [view.id]));
    const toolRows = await withUser(db, owner.userId, (tx) => tx.query('select tool_name from bob.mcp_tools where connection_id=$1', [view.id]));
    expect(connections).toEqual([]);
    expect(toolRows).toEqual([]);
  });
});
