import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalVerifier } from '../../src/account/auth.ts';
import { createJwtWebAuthGuard } from '../../src/platform/http/auth-guard.ts';
import { requireActiveSession } from '../../src/platform/http/auth-guard.ts';
import { createMcpClient } from '../../src/mcp/client.ts';
import { createCredentialCipher } from '../../src/mcp/crypto.ts';
import { createMcpRouter } from '../../src/mcp/http.ts';
import { createMcpService } from '../../src/mcp/service.ts';
import { createSafeFetch } from '../../src/mcp/ssrf.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';
import { signToken, testIssuer, testJwks } from '../support/test-auth.ts';
import { startTestMcpServer, type TestMcpServer } from './test-mcp-server.ts';

const KEY = randomBytes(32).toString('base64');

describe('MCP HTTP contract', () => {
  let pg: TestDb;
  let mcp: TestMcpServer;
  let server: Server;
  let origin: string;
  let token: string;
  let otherToken: string;

  beforeAll(async () => {
    pg = await createTestDb();
    mcp = await startTestMcpServer();
    const owner = await addAccount(pg);
    const other = await addAccount(pg);
    token = await signToken({ userId: owner.userId, sessionId: owner.sessionId });
    otherToken = await signToken({ userId: other.userId, sessionId: other.sessionId });
    const db = asDb(pg);
    const fetchImpl = createSafeFetch({
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      dial: (url, init) => new Promise((resolveDial, rejectDial) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        const body = typeof init.body === 'string' ? init.body : undefined;
        const req = httpRequest({ hostname: '127.0.0.1', port: mcp.port, path: `${url.pathname}${url.search}`, method: init.method ?? 'GET', headers }, (res) => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
            else if (value !== undefined) responseHeaders.set(key, value);
          }
          resolveDial(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status: res.statusCode ?? 500, headers: responseHeaders }));
        });
        req.on('error', rejectDial);
        if (body !== undefined) req.write(body);
        req.end();
      }),
      timeoutMs: 2000,
      maxResponseBytes: 65536,
    });
    const service = createMcpService({ getDb: async () => db, client: createMcpClient({ fetch: fetchImpl }), cipher: createCredentialCipher(KEY) });
    const app = express();
    app.use(express.json());
    app.use(createJwtWebAuthGuard(createLocalVerifier({ jwks: testJwks, issuer: testIssuer })));
    app.use('/api/mcp', createMcpRouter({ mcp: service, requireActiveSession: requireActiveSession(async () => db) }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeTestDb(pg);
    await mcp.close();
  });

  async function call(path: string, init: RequestInit = {}, auth = token): Promise<Response> {
    return fetch(`${origin}/api/mcp${path}`, { ...init, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  }

  it('requires authentication, validates strict inputs and never returns a credential', async () => {
    expect((await fetch(`${origin}/api/mcp/connections`)).status).toBe(401);
    for (const body of [
      { name: 'Bad', url: 'http://mcp.test/mcp' },
      { name: 'Bad', url: 'https://mcp.test/mcp', extra: true },
      { name: 'Bad', url: 'https://mcp.test/mcp', auth: { headerName: 'Authorization', value: 'ok\r\nbad' } },
      { name: '', url: 'https://mcp.test/mcp' },
    ]) {
      const response = await call('/connections', { method: 'POST', body: JSON.stringify(body) });
      expect(response.status).toBe(400);
    }
    const created = await call('/connections', { method: 'POST', body: JSON.stringify({ name: 'HTTP MCP', url: mcp.url, auth: { headerName: 'Authorization', value: 'Bearer http-secret' } }) });
    expect(created.status).toBe(201);
    const text = await created.text();
    expect(text).not.toContain('http-secret');
    const view = JSON.parse(text) as { id: string; hasCredential: boolean; tools: unknown[] };
    expect(view).toMatchObject({ hasCredential: true, tools: [] });

    const discovered = await call(`/connections/${view.id}/discover`, { method: 'POST' });
    expect(discovered.status).toBe(200);
    const tools = (await discovered.json() as { tools: Array<{ name: string; contentHash: string; approved: boolean }> }).tools;
    const echo = tools.find((tool) => tool.name === 'echo');
    if (!echo) throw new Error('missing echo');
    expect(echo.approved).toBe(false);
    const stale = await call(`/connections/${view.id}/tools/${echo.name}/approve`, { method: 'POST', body: JSON.stringify({ contentHash: 'a'.repeat(64) }) });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('mcp_tool_changed');
    const approved = await call(`/connections/${view.id}/tools/${echo.name}/approve`, { method: 'POST', body: JSON.stringify({ contentHash: echo.contentHash }) });
    expect(approved.status).toBe(200);
    expect((await approved.json() as { tools: Array<{ name: string; approved: boolean }> }).tools.find((tool) => tool.name === 'echo')?.approved).toBe(true);

    const otherList = await call('/connections', {}, otherToken);
    expect(await otherList.json()).toEqual([]);
    const otherRevoke = await call(`/connections/${view.id}/revoke`, { method: 'POST' }, otherToken);
    expect(otherRevoke.status).toBe(404);

    const revoked = await call(`/connections/${view.id}/revoke`, { method: 'POST' });
    expect(revoked.status).toBe(200);
    expect((await revoked.json() as { revokedAt: number | null }).revokedAt).toBeGreaterThan(0);
    expect((await call('/connections', { method: 'POST', body: JSON.stringify({ name: 'HTTP MCP', url: mcp.url }) })).status).toBe(201);
  });

  it('answers mcp_disabled when the feature is off', async () => {
    const app = express();
    app.use('/api/mcp', createMcpRouter({}));
    const off = app.listen(0, '127.0.0.1');
    await once(off, 'listening');
    const address = off.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/mcp/connections`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: 'mcp_disabled' } });
    } finally {
      off.closeAllConnections();
      await new Promise<void>((resolve) => off.close(() => resolve()));
    }
  });
});
