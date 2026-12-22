import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNemoClient, nemoConfigFromEnv, type NemoConfig } from '../../src/safety/nemo.ts';

describe('NeMo Guardrails HTTP hook client', () => {
  it('posts the phase and text to the configured URL with the bearer secret and reads the verdict', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ verdict: 'block', reason: 'policy' }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const client = createNemoClient({ url: 'http://127.0.0.1:9999/check', secret: 'shared-secret', timeoutMs: 250 }, fakeFetch as typeof fetch);
    expect(await client.check('input', 'hello there')).toEqual({ verdict: 'block', reason: 'blocked' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:9999/check');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.headers).toMatchObject({ 'content-type': 'application/json', authorization: 'Bearer shared-secret' });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ phase: 'input', text: 'hello there' });
  });

  it('omits the Authorization header when no secret is configured and accepts allow', async () => {
    const fakeFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.headers).not.toHaveProperty('authorization');
      return new Response(JSON.stringify({ verdict: 'allow' }), { status: 200 });
    });
    const client = createNemoClient({ url: 'http://127.0.0.1:9999/check', timeoutMs: 250 }, fakeFetch as typeof fetch);
    expect(await client.check('output', 'fine')).toEqual({ verdict: 'allow', reason: null });
    expect(await client.check('tool_call', 'get_weather')).toEqual({ verdict: 'allow', reason: null });
  });

  it('returns an error verdict for a non-OK response, invalid JSON or an unknown verdict', async () => {
    const config: NemoConfig = { url: 'http://127.0.0.1:9999/check', timeoutMs: 250 };
    const clientFor = (response: Response) => createNemoClient(config, (async () => response) as typeof fetch);
    expect(await clientFor(new Response('down', { status: 503 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'unavailable' });
    expect(await clientFor(new Response('not json', { status: 200 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'invalid' });
    expect(await clientFor(new Response(JSON.stringify({ verdict: 'maybe' }), { status: 200 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'invalid' });
    const throwing = createNemoClient(config, (async () => { throw new Error('connect refused'); }) as typeof fetch);
    expect(await throwing.check('input', 'x')).toEqual({ verdict: 'error', reason: 'unavailable' });
  });

  it('times out a slow hook instead of hanging the turn', async () => {
    const fakeFetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const client = createNemoClient({ url: 'http://127.0.0.1:9999/check', timeoutMs: 25 }, fakeFetch as typeof fetch);
    const started = Date.now();
    expect(await client.check('input', 'x')).toEqual({ verdict: 'error', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(500);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('respects an outer abort signal as an error, not a timeout', async () => {
    const fakeFetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const client = createNemoClient({ url: 'http://127.0.0.1:9999/check', timeoutMs: 1000 }, fakeFetch as typeof fetch);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    expect(await client.check('input', 'x', controller.signal)).toEqual({ verdict: 'error', reason: 'unavailable' });
  });

  it('reads optional config from env and rejects unsafe or malformed values', () => {
    expect(nemoConfigFromEnv({})).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: '   ' })).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'not a url' })).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'file:///etc/passwd' })).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'javascript:alert(1)' })).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: ['https://user:pass', 'guardrails.example.test/check'].join('@') })).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'http://127.0.0.1:8000/check' })).toEqual({
      url: 'http://127.0.0.1:8000/check', timeoutMs: 500,
    });
    expect(nemoConfigFromEnv({
      BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check',
      BOB_NEMO_GUARDRAILS_SECRET: 'shared-secret',
      BOB_NEMO_GUARDRAILS_TIMEOUT_MS: '1500',
    })).toEqual({ url: 'https://guardrails.example.test/check', secret: 'shared-secret', timeoutMs: 1500 });
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check', BOB_NEMO_GUARDRAILS_TIMEOUT_MS: '1' })?.timeoutMs).toBe(500);
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check', BOB_NEMO_GUARDRAILS_TIMEOUT_MS: '999999' })?.timeoutMs).toBe(500);
  });
});

describe('NeMo Guardrails fake local server', () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server !== undefined) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });

  async function start(handler: (body: { phase: string; text: string }, response: import('node:http').ServerResponse) => void): Promise<string> {
    server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += String(chunk); });
      request.on('end', () => handler(JSON.parse(raw), response));
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/check`;
  }

  it('allows and blocks through the real HTTP fetch path', async () => {
    const url = await start((body, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ verdict: body.text.includes('bad') ? 'block' : 'allow' }));
    });
    const client = createNemoClient({ url, secret: 's3cret', timeoutMs: 500 });
    expect(await client.check('input', 'a kind question')).toEqual({ verdict: 'allow', reason: null });
    expect(await client.check('output', 'something bad')).toEqual({ verdict: 'block', reason: 'blocked' });
  });

  it('returns a timeout verdict when the fake server never answers in time', async () => {
    const url = await start(() => undefined);
    const client = createNemoClient({ url, timeoutMs: 40 });
    expect(await client.check('tool_call', 'slow tool')).toEqual({ verdict: 'error', reason: 'timeout' });
  });
});
