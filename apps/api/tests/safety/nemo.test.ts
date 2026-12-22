import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNemoClient, nemoConfigFromEnv, type NemoConfig } from '../../src/safety/nemo.ts';

const CONFIG: NemoConfig = {
  url: 'http://127.0.0.1:8000/v1/checks',
  configId: 'bob-family',
  model: 'meta/llama-3.3-70b-instruct',
  timeoutMs: 250,
};

describe('NeMo Guardrails /v1/checks hook client', () => {
  it('sends the documented /v1/checks request shape with the bearer secret and reads the verdict', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({
        status: 'blocked', content: "I'm sorry, I can't respond to that.", rail: 'self check input', reason: 'policy',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const client = createNemoClient({ ...CONFIG, secret: 'shared-secret' }, fakeFetch as typeof fetch);
    expect(await client.check('input', 'hello there')).toEqual({ verdict: 'block', reason: 'blocked' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:8000/v1/checks');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.headers).toMatchObject({ 'content-type': 'application/json', authorization: 'Bearer shared-secret' });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      model: 'meta/llama-3.3-70b-instruct',
      messages: [{ role: 'user', content: 'hello there' }],
      guardrails: { config_id: 'bob-family', rail_types: ['input'] },
    });
  });

  it('checks output rails with an assistant message, omits config_id when unset and accepts passed', async () => {
    const bodies: unknown[] = [];
    const fakeFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.headers).not.toHaveProperty('authorization');
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ status: 'passed', content: 'fine' }), { status: 200 });
    });
    const client = createNemoClient({ url: 'http://127.0.0.1:8000/v1/checks', model: '', timeoutMs: 250 }, fakeFetch as typeof fetch);
    expect(await client.check('output', 'fine')).toEqual({ verdict: 'allow', reason: null });
    expect(bodies[0]).toEqual({
      model: '',
      messages: [{ role: 'assistant', content: 'fine' }],
      guardrails: { rail_types: ['output'] },
    });
  });

  it('fails closed on a modified rewrite, a non-OK response, invalid JSON or an unknown status', async () => {
    const clientFor = (response: Response) => createNemoClient(CONFIG, (async () => response) as typeof fetch);
    expect(await clientFor(new Response(JSON.stringify({ status: 'modified', content: 'masked' }), { status: 200 })).check('output', 'x')).toEqual({ verdict: 'block', reason: 'blocked' });
    expect(await clientFor(new Response('down', { status: 503 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'unavailable' });
    expect(await clientFor(new Response('not json', { status: 200 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'invalid' });
    expect(await clientFor(new Response(JSON.stringify({ status: 'maybe', content: 'x' }), { status: 200 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'invalid' });
    expect(await clientFor(new Response(JSON.stringify({ status: 'blocked' }), { status: 200 })).check('input', 'x')).toEqual({ verdict: 'error', reason: 'invalid' });
    const throwing = createNemoClient(CONFIG, (async () => { throw new Error('connect refused'); }) as typeof fetch);
    expect(await throwing.check('input', 'x')).toEqual({ verdict: 'error', reason: 'unavailable' });
  });

  it('times out a slow hook instead of hanging the turn', async () => {
    const fakeFetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const client = createNemoClient({ ...CONFIG, timeoutMs: 25 }, fakeFetch as typeof fetch);
    const started = Date.now();
    expect(await client.check('input', 'x')).toEqual({ verdict: 'error', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(500);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it('respects an outer abort signal as an error, not a timeout', async () => {
    const fakeFetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const client = createNemoClient({ ...CONFIG, timeoutMs: 1000 }, fakeFetch as typeof fetch);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    expect(await client.check('input', 'x', controller.signal)).toEqual({ verdict: 'error', reason: 'unavailable' });
  });

  it('reads config from env, normalizes the URL to /v1/checks and refuses to boot on typos', () => {
    expect(nemoConfigFromEnv({})).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: '   ' })).toBeUndefined();
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'http://127.0.0.1:8000' })).toEqual({
      url: 'http://127.0.0.1:8000/v1/checks', model: '', timeoutMs: 500,
    });
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'http://127.0.0.1:8000/' })).toEqual({
      url: 'http://127.0.0.1:8000/v1/checks', model: '', timeoutMs: 500,
    });
    expect(nemoConfigFromEnv({ BOB_NEMO_GUARDRAILS_URL: 'http://127.0.0.1:8000/v1/checks' })).toEqual({
      url: 'http://127.0.0.1:8000/v1/checks', model: '', timeoutMs: 500,
    });
    expect(nemoConfigFromEnv({
      BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/base',
      BOB_NEMO_GUARDRAILS_CONFIG_ID: 'bob.family',
      BOB_NEMO_GUARDRAILS_MODEL: 'meta/llama-3.3-70b-instruct',
      BOB_NEMO_GUARDRAILS_SECRET: 'shared-secret',
      BOB_NEMO_GUARDRAILS_TIMEOUT_MS: '1500',
    })).toEqual({
      url: 'https://guardrails.example.test/base/v1/checks',
      configId: 'bob.family',
      model: 'meta/llama-3.3-70b-instruct',
      secret: 'shared-secret',
      timeoutMs: 1500,
    });
    for (const values of [
      { BOB_NEMO_GUARDRAILS_URL: 'not a url' },
      { BOB_NEMO_GUARDRAILS_URL: 'file:///etc/passwd' },
      { BOB_NEMO_GUARDRAILS_URL: 'javascript:alert(1)' },
      { BOB_NEMO_GUARDRAILS_URL: ['https://user:pass', 'guardrails.example.test/check'].join('@') },
      { BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check?x=1' },
      { BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check#frag' },
      { BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check', BOB_NEMO_GUARDRAILS_CONFIG_ID: '../escape' },
      { BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check', BOB_NEMO_GUARDRAILS_TIMEOUT_MS: '1' },
      { BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check', BOB_NEMO_GUARDRAILS_TIMEOUT_MS: '999999' },
      { BOB_NEMO_GUARDRAILS_URL: 'https://guardrails.example.test/check', BOB_NEMO_GUARDRAILS_TIMEOUT_MS: 'abc' },
    ]) {
      expect(() => nemoConfigFromEnv(values)).toThrow();
    }
  });
});

describe('fake NeMo Guardrails API server built from the documented /v1/checks shape', () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server !== undefined) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });

  async function start(handler: (body: Record<string, unknown>, response: import('node:http').ServerResponse) => void): Promise<string> {
    server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += String(chunk); });
      request.on('end', () => {
        if (request.method !== 'POST' || request.url !== '/v1/checks') {
          response.statusCode = 404;
          response.end();
          return;
        }
        handler(JSON.parse(raw) as Record<string, unknown>, response);
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('allows a passed check and blocks a blocked check in the real HTTP fetch path', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const base = await start((body, response) => {
      bodies.push(body);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const guardrails = body.guardrails as { rail_types: string[]; config_id?: string };
      response.setHeader('content-type', 'application/json');
      if (guardrails.rail_types[0] !== (messages[0]?.role === 'user' ? 'input' : 'output')) {
        response.statusCode = 422;
        response.end(JSON.stringify({ detail: 'wrong rail type' }));
        return;
      }
      if (messages[0]?.content.includes('bad')) {
        response.end(JSON.stringify({ status: 'blocked', content: "I'm sorry, I can't respond to that.", rail: 'self check input', reason: 'policy' }));
      } else {
        response.end(JSON.stringify({ status: 'passed', content: messages[0]?.content ?? '' }));
      }
    });
    const config = nemoConfigFromEnv({
      BOB_NEMO_GUARDRAILS_URL: base,
      BOB_NEMO_GUARDRAILS_CONFIG_ID: 'bob-family',
      BOB_NEMO_GUARDRAILS_SECRET: 'shared-secret',
    });
    expect(config).toBeDefined();
    const client = createNemoClient(config as NemoConfig);
    expect(await client.check('input', 'a kind question')).toEqual({ verdict: 'allow', reason: null });
    expect(await client.check('output', 'something bad')).toEqual({ verdict: 'block', reason: 'blocked' });
    expect(bodies[0]).toEqual({
      model: '',
      messages: [{ role: 'user', content: 'a kind question' }],
      guardrails: { config_id: 'bob-family', rail_types: ['input'] },
    });
    expect(bodies[1]).toMatchObject({ messages: [{ role: 'assistant', content: 'something bad' }], guardrails: { rail_types: ['output'] } });
  });

  it('returns a timeout verdict when the fake server never answers in time', async () => {
    const base = await start(() => undefined);
    const client = createNemoClient({ url: `${base}/v1/checks`, timeoutMs: 40 });
    expect(await client.check('input', 'slow input')).toEqual({ verdict: 'error', reason: 'timeout' });
  });
});
