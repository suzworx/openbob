import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMcpClient } from '../../src/mcp/client.ts';
import { McpError } from '../../src/mcp/errors.ts';
import { createSafeFetch, defaultDial, isBlockedAddress, resolvePublicAddress, validateMcpUrl, type Dial } from '../../src/mcp/ssrf.ts';
import { startTestMcpServer, type TestMcpServer } from './test-mcp-server.ts';

function findOpenssl(): string {
  const candidates = [
    process.env.OPENSSL_BIN,
    'openssl',
    ...(process.env.ProgramFiles ? [join(process.env.ProgramFiles, 'Git', 'usr', 'bin', 'openssl.exe')] : []),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (spawnSync(candidate, ['version'], { stdio: 'ignore' }).status === 0) return candidate;
  }
  throw new Error('openssl is required for the TLS dial test');
}

function selfSignedCert(): { key: string; cert: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'bob-mcp-tls-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  const result = spawnSync(findOpenssl(), [
    'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-nodes', '-subj', '/CN=mcp.test',
    '-addext', 'subjectAltName=DNS:mcp.test', '-addext', 'basicConstraints=critical,CA:TRUE',
  ], { stdio: 'ignore' });
  if (result.status !== 0) throw new Error('openssl certificate generation failed');
  return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8'), dir };
}

const PUBLIC_ADDRESS = '93.184.216.34';
const resolve = async (): Promise<Array<{ address: string; family: number }>> => [{ address: PUBLIC_ADDRESS, family: 4 }];

/** A test-only dial: sends the already-validated request to the in-process loopback server over plain HTTP. */
function loopbackDial(port: number, requests: URL[]): Dial {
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
      const stream = Readable.toWeb(res) as ReadableStream<Uint8Array>;
      resolveDial(new Response(stream, { status: res.statusCode ?? 500, headers: responseHeaders }));
    });
    const onAbort = (): void => { req.destroy(new Error('aborted')); };
    if (init.signal?.aborted) onAbort();
    else init.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', (error) => {
      if (init.signal?.aborted) rejectDial(new Error('aborted'));
      else rejectDial(error);
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe('MCP safe fetch and official SDK client', () => {
  let server: TestMcpServer;
  beforeAll(async () => { server = await startTestMcpServer(); });
  afterAll(async () => { await server.close(); });

  function client(options: { timeoutMs?: number; maxResponseBytes?: number; requests?: URL[]; fromPort?: number } = {}) {
    const requests = options.requests ?? [];
    const safeFetch = createSafeFetch({
      resolve,
      dial: loopbackDial(options.fromPort ?? server.port, requests),
      timeoutMs: options.timeoutMs ?? 2000,
      maxResponseBytes: options.maxResponseBytes ?? 65536,
    });
    return { mcp: createMcpClient({ fetch: safeFetch }), requests };
  }

  it('discovers tools from the official MCP SDK server over Streamable HTTP', async () => {
    const { mcp, requests } = client();
    const tools = await mcp.listTools(server.url);
    expect(tools.map((tool) => tool.name).sort()).toEqual(['echo', 'huge', 'inject', 'longdesc', 'slow', 'whoami', 'write_note']);
    const echo = tools.find((tool) => tool.name === 'echo');
    expect(echo?.description).toBe('Echo text back');
    expect(echo?.inputSchema).toMatchObject({ type: 'object' });
    expect(requests[0]?.protocol).toBe('https:');
  });

  it('calls a tool and sends the server credential header without exposing it to the caller', async () => {
    const { mcp } = client();
    const result = await mcp.callTool(server.url, 'whoami', {}, { authorization: 'Bearer test-secret' });
    expect(result.isError).toBe(false);
    expect(result.content).toBe('Bearer test-secret');
    const echo = await mcp.callTool(server.url, 'echo', { text: 'hi' }, { authorization: 'Bearer test-secret' });
    expect(echo.content).toBe('echo:hi');
  });

  it('rejects non-HTTPS URLs and URLs with embedded credentials before any request', async () => {
    const dial = vi.fn<Dial>();
    const fetchSafe = createSafeFetch({ resolve, dial });
    await expect(fetchSafe('http://mcp.test/mcp')).rejects.toMatchObject({ code: 'mcp_https_required' });
    const embedded = ['https://user:pass', 'mcp.test/mcp'].join('@');
    await expect(fetchSafe(embedded)).rejects.toMatchObject({ code: 'mcp_invalid_url' });
    expect(dial).not.toHaveBeenCalled();
    expect(() => validateMcpUrl('http://example.test/mcp')).toThrow(McpError);
    expect(validateMcpUrl('https://example.test/mcp').href).toBe('https://example.test/mcp');
  });

  it('blocks private, loopback, link-local, metadata and non-global addresses, including IPv4-mapped IPv6', async () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.2', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '2001:db8::1', 'ff02::1']) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    for (const address of [PUBLIC_ADDRESS, '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946']) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
    const dial = vi.fn<Dial>();
    const fetchSafe = createSafeFetch({ resolve, dial });
    await expect(fetchSafe('https://127.0.0.1/mcp')).rejects.toMatchObject({ code: 'mcp_ssrf_blocked' });
    await expect(fetchSafe('https://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ code: 'mcp_ssrf_blocked' });
    await expect(fetchSafe('https://[::1]/mcp')).rejects.toMatchObject({ code: 'mcp_ssrf_blocked' });
    await expect(resolvePublicAddress('localhost', async () => [{ address: '127.0.0.1', family: 4 }])).rejects.toMatchObject({ code: 'mcp_ssrf_blocked' });
    expect(dial).not.toHaveBeenCalled();
  });

  it('resolves once, passes the validated public address to the dial and blocks rebinding on a redirect', async () => {
    const targets: Array<{ address: string; family: number }> = [];
    const serially: Array<Array<{ address: string; family: number }>> = [
      [{ address: PUBLIC_ADDRESS, family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
    ];
    let resolved = 0;
    const dial: Dial = async (url, _init, target) => {
      targets.push(target);
      if (url.hostname === 'public.test') return new Response(null, { status: 302, headers: { location: 'https://rebind.test/private' } });
      return new Response('ok', { status: 200 });
    };
    const fetchSafe = createSafeFetch({ resolve: async () => serially[resolved++] ?? [{ address: '127.0.0.1', family: 4 }], dial });
    await expect(fetchSafe('https://public.test/start', { method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'mcp_ssrf_blocked' });
    expect(targets).toEqual([{ address: PUBLIC_ADDRESS, family: 4 }]);
    expect(resolved).toBe(2);
  });

  it('strips caller headers on a cross-origin redirect', async () => {
    const seen: Array<{ url: string; authorization: string | null }> = [];
    const dial: Dial = async (url, init) => {
      seen.push({ url: url.href, authorization: new Headers(init.headers).get('authorization') });
      if (url.hostname === 'a.test') return new Response(null, { status: 307, headers: { location: 'https://b.test/mcp' } });
      return new Response('ok', { status: 200 });
    };
    const fetchSafe = createSafeFetch({ resolve, dial });
    const response = await fetchSafe('https://a.test/mcp', { method: 'POST', headers: { authorization: 'Bearer secret', 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(200);
    expect(seen).toEqual([
      { url: 'https://a.test/mcp', authorization: 'Bearer secret' },
      { url: 'https://b.test/mcp', authorization: null },
    ]);
  });

  it('blocks a redirect to a private address before following it', async () => {
    const dial = vi.fn<Dial>(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }));
    const fetchSafe = createSafeFetch({ resolve, dial });
    await expect(fetchSafe('https://mcp.test/mcp')).rejects.toMatchObject({ code: 'mcp_https_required' });
    expect(dial).toHaveBeenCalledTimes(1);
    const redirects = vi.fn<Dial>(async () => new Response(null, { status: 307, headers: { location: 'https://internal.test/secret' } }));
    const blockedRedirect = createSafeFetch({
      resolve: async (host) => [{ address: host === 'mcp.test' ? PUBLIC_ADDRESS : '10.0.0.5', family: 4 }],
      dial: redirects,
    });
    await expect(blockedRedirect('https://mcp.test/mcp')).rejects.toMatchObject({ code: 'mcp_ssrf_blocked' });
    expect(redirects).toHaveBeenCalledTimes(1);
  });

  it('times out a slow server and aborts the request', async () => {
    const { mcp } = client({ timeoutMs: 40 });
    await expect(mcp.callTool(server.url, 'slow', {})).rejects.toMatchObject({ code: 'mcp_timeout' });
  });

  it('caps an oversized reply', async () => {
    const { mcp } = client({ maxResponseBytes: 512 });
    await expect(mcp.callTool(server.url, 'huge', {})).rejects.toMatchObject({ code: 'mcp_response_too_large' });
    await expect(createMcpClient({ fetch: loopbackUnaffected(server.port) }).callTool(server.url, 'echo', { text: 'ok' })).resolves.toMatchObject({ content: 'echo:ok' });
  });

  it('bounds a hung DNS lookup by the request deadline', async () => {
    const dial = vi.fn<Dial>();
    const fetchSafe = createSafeFetch({ resolve: () => new Promise(() => undefined), dial, timeoutMs: 40 });
    await expect(fetchSafe('https://mcp.test/mcp')).rejects.toMatchObject({ code: 'mcp_timeout' });
    expect(dial).not.toHaveBeenCalled();
  });

  it('aborts an oversized response stream instead of leaving it open', async () => {
    let aborted = false;
    const dial: Dial = async (_url, init) => {
      init.signal?.addEventListener('abort', () => { aborted = true; }, { once: true });
      const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(600)); } });
      return new Response(stream, { status: 200 });
    };
    const fetchSafe = createSafeFetch({ resolve, dial, maxResponseBytes: 512, timeoutMs: 5000 });
    const response = await fetchSafe('https://mcp.test/mcp');
    await expect(response.text()).rejects.toMatchObject({ code: 'mcp_response_too_large' });
    expect(aborted).toBe(true);
  });

  it('runs the real TLS dial pinned to the validated address with autoSelectFamily, URL SNI and Host', async () => {
    const tls = selfSignedCert();
    let seen: { servername?: string; host?: string } = {};
    const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
      seen = { servername: (req.socket as { servername?: string }).servername, host: req.headers.host };
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      res.end('{"ok":true}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing TLS server port');
    try {
      const url = new URL(`https://mcp.test:${address.port}/mcp`);
      const response = await defaultDial(
        url,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
        { address: '127.0.0.1', family: 4 },
        { ca: tls.cert },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(seen.servername).toBe('mcp.test');
      expect(seen.host).toBe(`mcp.test:${address.port}`);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tls.dir, { recursive: true, force: true });
    }
  });

  it('rejects an unsupported protocol version and exhausted pagination', async () => {
    const respond = (init: RequestInit | undefined, result: (method: string) => unknown): Response => {
      const message = JSON.parse(String(init?.body)) as { id?: number; method?: string };
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const value = result(message.method ?? '');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: value }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const mismatch = createMcpClient({
      fetch: async (_url, init) => respond(init, () => ({ protocolVersion: '1999-01-01', capabilities: {}, serverInfo: { name: 'x', version: '1' } })),
    });
    await expect(mismatch.listTools('https://mcp.test/mcp')).rejects.toMatchObject({ code: 'mcp_protocol_error' });
    const endless = createMcpClient({
      fetch: async (_url, init) => respond(init, (method) => method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'x', version: '1' } }
        : { tools: [{ name: 't', description: 't', inputSchema: { type: 'object' } }], nextCursor: 'more' }),
    });
    await expect(endless.listTools('https://mcp.test/mcp')).rejects.toMatchObject({ code: 'mcp_protocol_error' });
  });
});

function loopbackUnaffected(port: number): ReturnType<typeof createSafeFetch> {
  return createSafeFetch({ resolve, dial: loopbackDial(port, []), timeoutMs: 2000, maxResponseBytes: 4096 });
}
