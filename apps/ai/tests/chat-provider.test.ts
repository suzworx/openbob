/**
 * The chat-model provider seam: gateway is the default, direct Google Gemini
 * (API key) and Vertex AI (ADC, project, location) are opt-in. The SDK tests
 * run the real @ai-sdk/google and @ai-sdk/google-vertex packages against a
 * local HTTP fake of the Google endpoints; no request leaves the machine.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Output, generateText, stepCountIs, streamText, tool } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { isProviderError, providerErrorStatus } from '../src/errors.ts';
import { createChatModel, validateChatProvider, type VertexAuthClient } from '../src/provider.ts';

const ENV_KEYS = [
  'BOB_CHAT_PROVIDER',
  'BOB_CHAT_MODEL',
  'GEMINI_API_KEY',
  'GOOGLE_VERTEX_PROJECT',
  'GOOGLE_VERTEX_LOCATION',
  'GOOGLE_VERTEX_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'BOB_GOOGLE_BASE_URL',
  'BOB_VERTEX_BASE_URL',
  'BOB_GATEWAY_ORDER',
  'BOB_PROVIDER_CACHE',
] as const;

function clearEnv(): void {
  for (const key of ENV_KEYS) vi.stubEnv(key, '');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

type Env = Record<string, string | undefined>;

const GOOGLE_MODEL = 'gemini-3.5-flash-lite';
const SECRET_KEY = 'synthetic-gemini-key-not-real';
const VERTEX_TOKEN = 'synthetic-vertex-token-not-real';
const VERTEX_PROJECT = 'demo-project';
const VERTEX_LOCATION = 'global';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function hasFunctionResponse(body: Record<string, unknown>): boolean {
  return array(body.contents).some((content) =>
    array(record(content).parts).some((part) => Object.hasOwn(record(part), 'functionResponse')));
}

describe('validateChatProvider', () => {
  it('defaults to the gateway with today\'s default model', () => {
    const result = validateChatProvider({});
    expect(result).toMatchObject({
      ok: true,
      provider: 'gateway',
      modelId: 'openai/gpt-4o',
      setup: { provider: 'gateway', modelId: 'openai/gpt-4o' },
    });
  });

  it('keeps gateway model ids arbitrary when the provider is gateway or unset', () => {
    expect(validateChatProvider({ BOB_CHAT_PROVIDER: 'gateway', BOB_CHAT_MODEL: 'anthropic/claude-x' }))
      .toMatchObject({ ok: true, provider: 'gateway', modelId: 'anthropic/claude-x' });
  });

  it('refuses an unknown provider name without echoing its value', () => {
    const result = validateChatProvider({ BOB_CHAT_PROVIDER: 'bogus-provider-value' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.provider).toBe('invalid');
    expect(result.error).toContain('BOB_CHAT_PROVIDER');
    expect(result.error).toContain('gateway, google, vertex, nim, vllm, trtllm or ollama');
    expect(result.error).not.toContain('bogus-provider-value');
  });

  it('google: requires GEMINI_API_KEY and a Gemini model id', () => {
    const missingKey = validateChatProvider({ BOB_CHAT_PROVIDER: 'google', BOB_CHAT_MODEL: GOOGLE_MODEL });
    expect(missingKey).toMatchObject({ ok: false, provider: 'google' });
    if (!missingKey.ok) expect(missingKey.error).toContain('GEMINI_API_KEY');

    const missingModel = validateChatProvider({ BOB_CHAT_PROVIDER: 'google', GEMINI_API_KEY: SECRET_KEY });
    expect(missingModel).toMatchObject({ ok: false, provider: 'google' });
    if (!missingModel.ok) {
      expect(missingModel.error).toContain('BOB_CHAT_MODEL');
      expect(missingModel.error).toContain('gemini-');
      expect(missingModel.error).not.toContain(SECRET_KEY);
    }

    const otherProviderModel = validateChatProvider({
      BOB_CHAT_PROVIDER: 'google', GEMINI_API_KEY: SECRET_KEY, BOB_CHAT_MODEL: 'openai/gpt-4o',
    });
    expect(otherProviderModel).toMatchObject({ ok: false, provider: 'google' });
    if (!otherProviderModel.ok) expect(otherProviderModel.error).toContain('BOB_CHAT_MODEL');

    const bare = validateChatProvider({
      BOB_CHAT_PROVIDER: 'google', GEMINI_API_KEY: SECRET_KEY, BOB_CHAT_MODEL: GOOGLE_MODEL,
    });
    expect(bare).toMatchObject({ ok: true, provider: 'google', modelId: GOOGLE_MODEL });

    const prefixed = validateChatProvider({
      BOB_CHAT_PROVIDER: 'google', GEMINI_API_KEY: SECRET_KEY, BOB_CHAT_MODEL: `google/${GOOGLE_MODEL}`,
    });
    expect(prefixed).toMatchObject({ ok: true, provider: 'google', modelId: GOOGLE_MODEL });

    const withBaseUrl = validateChatProvider({
      BOB_CHAT_PROVIDER: 'google',
      GEMINI_API_KEY: SECRET_KEY,
      BOB_CHAT_MODEL: GOOGLE_MODEL,
      BOB_GOOGLE_BASE_URL: 'http://127.0.0.1:9/v1beta',
    });
    expect(withBaseUrl).toMatchObject({ ok: true, setup: { baseURL: 'http://127.0.0.1:9/v1beta' } });
  });

  it('vertex: requires project and location, refuses an API key, and validates ADC file shape', () => {
    const base: Env = { BOB_CHAT_PROVIDER: 'vertex', BOB_CHAT_MODEL: GOOGLE_MODEL };
    expect(validateChatProvider(base)).toMatchObject({ ok: false, provider: 'vertex' });
    const noProject = validateChatProvider(base);
    if (!noProject.ok) expect(noProject.error).toContain('GOOGLE_VERTEX_PROJECT');

    const noLocation = validateChatProvider({ ...base, GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT });
    expect(noLocation).toMatchObject({ ok: false, provider: 'vertex' });
    if (!noLocation.ok) expect(noLocation.error).toContain('GOOGLE_VERTEX_LOCATION');

    const badLocation = validateChatProvider({
      ...base, GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT, GOOGLE_VERTEX_LOCATION: 'us central1',
    });
    expect(badLocation).toMatchObject({ ok: false, provider: 'vertex' });

    const apiKeyMix = validateChatProvider({
      ...base,
      GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
      GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
      GOOGLE_VERTEX_API_KEY: 'synthetic-express-key',
    });
    expect(apiKeyMix).toMatchObject({ ok: false, provider: 'vertex' });
    if (!apiKeyMix.ok) {
      expect(apiKeyMix.error).toContain('GOOGLE_VERTEX_API_KEY');
      expect(apiKeyMix.error).not.toContain('synthetic-express-key');
    }

    const badCredentials = validateChatProvider({
      ...base,
      GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
      GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
      GOOGLE_APPLICATION_CREDENTIALS: join(tmpdir(), 'bob-no-such-credentials-file.json'),
    });
    expect(badCredentials).toMatchObject({ ok: false, provider: 'vertex' });

    const valid = validateChatProvider({
      ...base,
      GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
      GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
      BOB_CHAT_MODEL: `google/${GOOGLE_MODEL}`,
      BOB_VERTEX_BASE_URL: 'http://127.0.0.1:9/v1beta1/projects/demo/locations/us-central1/publishers/google',
    });
    expect(valid).toMatchObject({ ok: true, provider: 'vertex', modelId: GOOGLE_MODEL });
  });

  it('vertex: accepts a readable JSON credentials file and an ambient ADC path when unset', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-adc-'));
    try {
      const good = join(dir, 'credentials.json');
      writeFileSync(good, JSON.stringify({ type: 'service_account', project_id: VERTEX_PROJECT }));
      const withFile = validateChatProvider({
        BOB_CHAT_PROVIDER: 'vertex',
        BOB_CHAT_MODEL: GOOGLE_MODEL,
        GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
        GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
        GOOGLE_APPLICATION_CREDENTIALS: good,
      });
      expect(withFile).toMatchObject({ ok: true, provider: 'vertex' });

      const malformed = join(dir, 'bad.json');
      writeFileSync(malformed, '{ not json');
      expect(validateChatProvider({
        BOB_CHAT_PROVIDER: 'vertex',
        BOB_CHAT_MODEL: GOOGLE_MODEL,
        GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
        GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
        GOOGLE_APPLICATION_CREDENTIALS: malformed,
      })).toMatchObject({ ok: false, provider: 'vertex' });

      const ambient = validateChatProvider({
        BOB_CHAT_PROVIDER: 'vertex',
        BOB_CHAT_MODEL: GOOGLE_MODEL,
        GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
        GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
      });
      expect(ambient).toMatchObject({ ok: true, provider: 'vertex' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

type Reply = { status?: number; json?: unknown; sse?: unknown[]; delayMs?: number };
interface FakeRequest { url: string; headers: IncomingHttpHeaders; body: Record<string, unknown> | undefined }
type FakeHandler = (request: FakeRequest) => Reply;
interface Fake { url: string; requests: FakeRequest[]; close(): Promise<void> }

async function startFake(handler: FakeHandler): Promise<Fake> {
  const requests: FakeRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> | undefined;
      if (raw.length > 0) {
        try {
          body = record(JSON.parse(raw));
        } catch {
          body = undefined;
        }
      }
      const request: FakeRequest = { url: req.url ?? '', headers: req.headers, body };
      requests.push(request);
      const reply = handler(request);
      const send = (): void => {
        if (res.destroyed) return;
        if (reply.sse !== undefined) {
          res.writeHead(reply.status ?? 200, { 'content-type': 'text/event-stream' });
          for (const chunk of reply.sse) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          res.end();
          return;
        }
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.json ?? {}));
      };
      if (reply.delayMs === undefined) send();
      else setTimeout(send, reply.delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    async close(): Promise<void> {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const USAGE = { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 };

function textChunk(text: string, finish = false): unknown {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, ...(finish ? { finishReason: 'STOP' } : {}) }],
    usageMetadata: USAGE,
  };
}

function textJson(text: string): unknown {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: USAGE,
  };
}

function toolJson(name: string, args: Record<string, unknown>): unknown {
  return {
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: USAGE,
  };
}

type ProviderKind = 'google' | 'vertex';

function vertexAuth(): VertexAuthClient {
  return { getAccessToken: async () => ({ token: VERTEX_TOKEN }) };
}

function setupFor(kind: ProviderKind, fake: Fake): ReturnType<typeof validateChatProvider> {
  const env: Env = kind === 'google'
    ? {
      BOB_CHAT_PROVIDER: 'google',
      BOB_CHAT_MODEL: GOOGLE_MODEL,
      GEMINI_API_KEY: SECRET_KEY,
      BOB_GOOGLE_BASE_URL: `${fake.url}/v1beta`,
    }
    : {
      BOB_CHAT_PROVIDER: 'vertex',
      BOB_CHAT_MODEL: GOOGLE_MODEL,
      GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
      GOOGLE_VERTEX_LOCATION: VERTEX_LOCATION,
      BOB_VERTEX_BASE_URL: `${fake.url}/v1beta1/projects/${VERTEX_PROJECT}/locations/${VERTEX_LOCATION}/publishers/google`,
    };
  return validateChatProvider(env);
}

function modelFor(kind: ProviderKind, fake: Fake) {
  const validation = setupFor(kind, fake);
  if (!validation.ok) throw new Error(validation.error);
  return createChatModel(validation.setup, kind === 'vertex' ? { vertexAuthClient: vertexAuth() } : {});
}

describe.each(['google', 'vertex'] as const)('%s chat provider against a local Google fake', (kind) => {
  it('streams text through the real SDK', async () => {
    const fake = await startFake(() => ({ sse: [textChunk('Hel'), textChunk('lo', true)] }));
    try {
      const model = modelFor(kind, fake);
      const result = streamText({ model, prompt: 'say hello' });
      let text = '';
      for await (const delta of result.textStream) text += delta;
      expect(text).toBe('Hello');
      const request = fake.requests[0];
      expect(request).toBeDefined();
      expect(request?.url).toContain(`/models/${GOOGLE_MODEL}:streamGenerateContent?alt=sse`);
      if (kind === 'google') {
        expect(request?.headers['x-goog-api-key']).toBe(SECRET_KEY);
        expect(request?.url.startsWith('/v1beta/models/')).toBe(true);
      } else {
        expect(request?.headers.authorization).toBe(`Bearer ${VERTEX_TOKEN}`);
        expect(request?.url.startsWith(`/v1beta1/projects/${VERTEX_PROJECT}/locations/${VERTEX_LOCATION}/publishers/google/models/`)).toBe(true);
      }
    } finally {
      await fake.close();
    }
  });

  it('runs a tool round trip: model calls the tool, the tool result returns, final text answers', async () => {
    const fake = await startFake((request) => {
      if (request.body !== undefined && hasFunctionResponse(request.body)) {
        return { json: textJson('It is sunny in Paris, 21 C.') };
      }
      return { json: toolJson('lookup_weather', { city: 'Paris' }) };
    });
    try {
      const model = modelFor(kind, fake);
      let executed: unknown;
      const result = await generateText({
        model,
        prompt: 'What is the weather in Paris?',
        maxRetries: 0,
        stopWhen: stepCountIs(2),
        tools: {
          lookup_weather: tool({
            description: 'Look up the weather for a city.',
            inputSchema: z.object({ city: z.string() }),
            execute: async ({ city }): Promise<string> => {
              executed = city;
              return 'sunny, 21 C';
            },
          }),
        },
      });
      expect(executed).toBe('Paris');
      expect(result.text).toBe('It is sunny in Paris, 21 C.');
      expect(fake.requests).toHaveLength(2);
      const second = fake.requests[1]?.body ?? {};
      const contents = array(second.contents).map(record);
      const responsePart = contents.flatMap((content) => array(content.parts).map(record))
        .find((part) => Object.hasOwn(part, 'functionResponse'));
      expect(record(record(responsePart?.functionResponse).response).result ?? record(responsePart?.functionResponse).response).toBeDefined();
      expect(JSON.stringify(second)).toContain('sunny, 21 C');
    } finally {
      await fake.close();
    }
  });

  it('returns structured output through Output.object', async () => {
    const fake = await startFake(() => ({ json: textJson('{"answer":"42"}') }));
    try {
      const model = modelFor(kind, fake);
      const result = await generateText({
        model,
        prompt: 'Answer in JSON.',
        maxRetries: 0,
        output: Output.object({ schema: z.object({ answer: z.string() }) }),
      });
      expect(result.output).toEqual({ answer: '42' });
      const body = fake.requests[0]?.body ?? {};
      const generationConfig = record(body.generationConfig);
      expect(generationConfig.responseMimeType).toBe('application/json');
    } finally {
      await fake.close();
    }
  });

  it('surfaces 401 as a provider error with status 401', async () => {
    const fake = await startFake(() => ({
      status: 401,
      json: { error: { code: 401, message: 'API key not valid', status: 'UNAUTHENTICATED' } },
    }));
    try {
      const model = modelFor(kind, fake);
      let caught: unknown;
      try {
        await generateText({ model, prompt: 'hi', maxRetries: 0 });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect(isProviderError(caught)).toBe(true);
      expect(providerErrorStatus(caught)).toBe(401);
    } finally {
      await fake.close();
    }
  });

  it('surfaces 429 as a provider error with status 429', async () => {
    const fake = await startFake(() => ({
      status: 429,
      json: { error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } },
    }));
    try {
      const model = modelFor(kind, fake);
      let caught: unknown;
      try {
        await generateText({ model, prompt: 'hi', maxRetries: 0 });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect(isProviderError(caught)).toBe(true);
      expect(providerErrorStatus(caught)).toBe(429);
    } finally {
      await fake.close();
    }
  });

  it('classifies an aborted slow request as a provider error', async () => {
    const fake = await startFake(() => ({ delayMs: 300, json: textJson('too late') }));
    try {
      const model = modelFor(kind, fake);
      let caught: unknown;
      try {
        await generateText({ model, prompt: 'slow', maxRetries: 0, abortSignal: AbortSignal.timeout(40) });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect(isProviderError(caught)).toBe(true);
    } finally {
      await fake.close();
    }
  });
});

describe('provider module wiring through environment', () => {
  it('builds the google chat model from env, sends the thinking budget, and keeps the prompt-cache layout', async () => {
    const fake = await startFake(() => ({ json: textJson('hello from gemini') }));
    try {
      clearEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'google');
      vi.stubEnv('BOB_CHAT_MODEL', GOOGLE_MODEL);
      vi.stubEnv('GEMINI_API_KEY', SECRET_KEY);
      vi.stubEnv('BOB_GOOGLE_BASE_URL', `${fake.url}/v1beta`);
      vi.stubEnv('BOB_GATEWAY_ORDER', 'vertex');
      vi.resetModules();
      const { createBobAgent } = await import('../src/agents.ts');
      const { BOB_AGENT_INSTRUCTIONS } = await import('../src/prompts.ts');
      const agent = createBobAgent({ mode: 'unpaired', timeZone: 'UTC' });
      const result = await agent.generate({ prompt: 'hello' });
      expect(result.text).toBe('hello from gemini');
      const request = fake.requests[0];
      expect(request?.url).toContain(`/models/${GOOGLE_MODEL}:generateContent`);
      expect(request?.headers['x-goog-api-key']).toBe(SECRET_KEY);
      const body = request?.body ?? {};
      const generationConfig = record(body.generationConfig);
      const thinkingConfig = record(generationConfig.thinkingConfig);
      expect(thinkingConfig.thinkingLevel).toBe('minimal');
      expect(thinkingConfig.thinkingBudget).toBeUndefined();
      expect(JSON.stringify(generationConfig)).not.toContain('order');
      expect(Object.keys(body)).not.toContain('gateway');
      const systemParts = array(record(body.systemInstruction).parts).map(record);
      expect(systemParts[0]?.text).toBe(BOB_AGENT_INSTRUCTIONS);
      expect(String(systemParts[1]?.text ?? '')).toContain('Current date and time:');
      expect(array(body.tools).length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  });

  it('sends the legacy thinkingBudget zero for a Gemini 2.5 Flash-Lite chat model', async () => {
    const fake = await startFake(() => ({ json: textJson('ok') }));
    try {
      clearEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'google');
      vi.stubEnv('BOB_CHAT_MODEL', 'gemini-2.5-flash-lite');
      vi.stubEnv('GEMINI_API_KEY', SECRET_KEY);
      vi.stubEnv('BOB_GOOGLE_BASE_URL', `${fake.url}/v1beta`);
      vi.resetModules();
      const { createBobAgent } = await import('../src/agents.ts');
      await createBobAgent({ mode: 'unpaired', timeZone: 'UTC' }).generate({ prompt: 'hello' });
      const generationConfig = record(fake.requests[0]?.body?.generationConfig);
      expect(record(generationConfig.thinkingConfig).thinkingBudget).toBe(0);
      expect(record(generationConfig.thinkingConfig).thinkingLevel).toBeUndefined();
    } finally {
      await fake.close();
    }
  });

  it('builds the Vertex host for global, us, eu and regional locations', async () => {
    const cases: Array<[string, string]> = [
      ['global', 'https://aiplatform.googleapis.com/v1beta1/projects/demo-project/locations/global/publishers/google/models/'],
      ['us', 'https://aiplatform.us.rep.googleapis.com/v1beta1/projects/demo-project/locations/us/publishers/google/models/'],
      ['eu', 'https://aiplatform.eu.rep.googleapis.com/v1beta1/projects/demo-project/locations/eu/publishers/google/models/'],
      ['asia-south1', 'https://asia-south1-aiplatform.googleapis.com/v1beta1/projects/demo-project/locations/asia-south1/publishers/google/models/'],
    ];
    for (const [location, expectedPrefix] of cases) {
      const urls: string[] = [];
      const fakeFetch = (async (input: string | URL | Request): Promise<Response> => {
        urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return new Response(JSON.stringify(textJson('ok')), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as unknown as typeof globalThis.fetch;
      clearEnv();
      const validation = validateChatProvider({
        BOB_CHAT_PROVIDER: 'vertex',
        BOB_CHAT_MODEL: GOOGLE_MODEL,
        GOOGLE_VERTEX_PROJECT: VERTEX_PROJECT,
        GOOGLE_VERTEX_LOCATION: location,
      });
      if (!validation.ok) throw new Error(validation.error);
      const model = createChatModel(validation.setup, { fetch: fakeFetch, vertexAuthClient: vertexAuth() });
      const result = await generateText({ model, prompt: 'hi', maxRetries: 0 });
      expect(result.text).toBe('ok');
      expect(urls).toEqual([`${expectedPrefix}${GOOGLE_MODEL}:generateContent`]);
    }
  });

  it('keeps the gateway as the default chat model', async () => {
    clearEnv();
    vi.resetModules();
    const provider = await import('../src/provider.ts');
    expect(provider.chatProviderStatus({})).toEqual({ valid: true, provider: 'gateway', model: 'openai/gpt-4o' });
    expect(provider.chatModel.provider).not.toBe('google.vertex.chat');
  });

  it('a refused configuration gives a failing model with the clear message and a status error', async () => {
    clearEnv();
    vi.stubEnv('BOB_CHAT_PROVIDER', 'vertex');
    vi.stubEnv('BOB_CHAT_MODEL', GOOGLE_MODEL);
    vi.resetModules();
    const provider = await import('../src/provider.ts');
    const status = provider.chatProviderStatus();
    expect(status).toMatchObject({ valid: false, provider: 'vertex' });
    if (!status.valid) expect(status.error).toContain('GOOGLE_VERTEX_PROJECT');
    let caught: unknown;
    try {
      await generateText({ model: provider.chatModel, prompt: 'hello', maxRetries: 0 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('GOOGLE_VERTEX_PROJECT');
  });
});
