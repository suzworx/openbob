/**
 * Self-hosted chat providers: NVIDIA NIM, vLLM and TensorRT-LLM trtllm-serve
 * through the OpenAI-compatible AI SDK provider. The real SDK runs against a
 * local HTTP fake for each preset, checking its real differences: stream
 * usage option, structured output field, tool-call round trip, health path,
 * 401, 429 and timeout. URL validation never echoes a URL or key.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Output, generateText, stepCountIs, streamText, tool } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { isProviderError, providerErrorStatus } from '../src/errors.ts';
import {
  SELF_HOSTED_PRESETS,
  chatProviderStatus,
  createChatModel,
  selfHostedHealthUrl,
  validateChatProvider,
} from '../src/provider.ts';

const ENV_KEYS = [
  'BOB_CHAT_PROVIDER',
  'BOB_CHAT_MODEL',
  'BOB_SELF_HOSTED_BASE_URL',
  'BOB_SELF_HOSTED_API_KEY',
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

const MODEL = 'Qwen/Qwen3-8B';
const SECRET_KEY = 'synthetic-self-hosted-key-not-real';
const CREDENTIAL_URL = ['https://user:not-a-real-password', 'example.test/v1'].join('@');

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

describe('self-hosted provider validation', () => {
  it('requires a base URL ending in /v1 and a model id for each preset', () => {
    for (const provider of ['nim', 'vllm', 'trtllm'] as const) {
      const noUrl = validateChatProvider({ BOB_CHAT_PROVIDER: provider, BOB_CHAT_MODEL: MODEL });
      expect(noUrl).toMatchObject({ ok: false, provider });
      if (!noUrl.ok) expect(noUrl.error).toContain('BOB_SELF_HOSTED_BASE_URL');

      const noModel = validateChatProvider({
        BOB_CHAT_PROVIDER: provider, BOB_SELF_HOSTED_BASE_URL: 'http://localhost:8000/v1',
      });
      expect(noModel).toMatchObject({ ok: false, provider });
      if (!noModel.ok) expect(noModel.error).toContain('BOB_CHAT_MODEL');
    }
  });

  it('refuses bad URL schemes, paths, credentials, query and fragment without echoing the value', () => {
    const invalid = [
      'ftp://localhost:8000/v1',
      'ws://localhost:8000/v1',
      'http://localhost:8000',
      'http://localhost:8000/other',
      'http://localhost:8000/v1?token=secretquery',
      'http://localhost:8000/v1#secretfrag',
      CREDENTIAL_URL,
      'not a url',
    ];
    for (const baseURL of invalid) {
      const result = validateChatProvider({ BOB_CHAT_PROVIDER: 'vllm', BOB_CHAT_MODEL: MODEL, BOB_SELF_HOSTED_BASE_URL: baseURL });
      expect(result, baseURL).toMatchObject({ ok: false, provider: 'vllm' });
      if (!result.ok) {
        expect(result.error).toContain('BOB_SELF_HOSTED_BASE_URL');
        expect(result.error).not.toContain('not-a-real-password');
        expect(result.error).not.toContain('example.test');
        expect(result.error).not.toContain('secretquery');
        expect(result.error).not.toContain('secretfrag');
        expect(result.error).not.toContain('/other');
      }
    }
  });

  it('normalizes a trailing slash, accepts an optional key and keeps values out of status', () => {
    const result = validateChatProvider({
      BOB_CHAT_PROVIDER: 'vllm',
      BOB_CHAT_MODEL: MODEL,
      BOB_SELF_HOSTED_BASE_URL: 'http://localhost:8000/v1/',
      BOB_SELF_HOSTED_API_KEY: SECRET_KEY,
    });
    expect(result).toMatchObject({
      ok: true,
      provider: 'vllm',
      modelId: MODEL,
      setup: { provider: 'vllm', modelId: MODEL, baseURL: 'http://localhost:8000/v1', apiKey: SECRET_KEY },
    });
    const status = chatProviderStatus({
      BOB_CHAT_PROVIDER: 'vllm',
      BOB_CHAT_MODEL: MODEL,
      BOB_SELF_HOSTED_BASE_URL: 'http://localhost:8000/v1',
      BOB_SELF_HOSTED_API_KEY: SECRET_KEY,
    });
    expect(status).toEqual({ valid: true, provider: 'vllm', model: MODEL });
    expect(JSON.stringify(status)).not.toContain(SECRET_KEY);
    expect(JSON.stringify(status)).not.toContain('localhost');
  });

  it('validates the model id characters and exposes no secrets in an invalid-provider status', () => {
    const badModel = validateChatProvider({
      BOB_CHAT_PROVIDER: 'nim',
      BOB_CHAT_MODEL: 'model with spaces',
      BOB_SELF_HOSTED_BASE_URL: 'http://localhost:8000/v1',
    });
    expect(badModel).toMatchObject({ ok: false, provider: 'nim' });
    if (!badModel.ok) expect(badModel.error).toContain('BOB_CHAT_MODEL');

    const badProvider = chatProviderStatus({
      BOB_CHAT_PROVIDER: 'ollama-ish', BOB_SELF_HOSTED_BASE_URL: CREDENTIAL_URL, BOB_SELF_HOSTED_API_KEY: SECRET_KEY,
    });
    expect(badProvider).toMatchObject({ valid: false, provider: 'invalid' });
    if (!badProvider.valid) {
      expect(badProvider.error).toContain('gateway, google, vertex, nim, vllm, trtllm or ollama');
      expect(badProvider.error).not.toContain('ollama-ish');
      expect(badProvider.error).not.toContain('not-a-real-password');
      expect(badProvider.error).not.toContain(SECRET_KEY);
    }
  });

  it('documents the real server differences in each preset and builds the health URL', () => {
    expect(SELF_HOSTED_PRESETS.nim).toMatchObject({
      healthPath: '/v1/health/ready',
      includeUsage: false,
      supportsStructuredOutputs: false,
    });
    expect(SELF_HOSTED_PRESETS.vllm).toMatchObject({ healthPath: '/health', includeUsage: true, supportsStructuredOutputs: true });
    expect(SELF_HOSTED_PRESETS.trtllm).toMatchObject({ healthPath: '/health', includeUsage: true, supportsStructuredOutputs: true });
    expect(SELF_HOSTED_PRESETS.nim.toolCallSetup).toContain('--enable-auto-tool-choice');
    expect(SELF_HOSTED_PRESETS.nim.toolCallSetup).toContain('--tool-call-parser');
    expect(SELF_HOSTED_PRESETS.nim.toolCallSetup).toContain('NIM_PASSTHROUGH_ARGS');
    expect(SELF_HOSTED_PRESETS.vllm.toolCallSetup).toContain('--enable-auto-tool-choice');
    expect(SELF_HOSTED_PRESETS.vllm.toolCallSetup).toContain('--tool-call-parser');
    expect(SELF_HOSTED_PRESETS.vllm.toolCallSetup).toContain('hermes');
    expect(SELF_HOSTED_PRESETS.trtllm.toolCallSetup).toContain('--tool_parser');

    expect(selfHostedHealthUrl('http://localhost:8000/v1', 'nim')).toBe('http://localhost:8000/v1/health/ready');
    expect(selfHostedHealthUrl('http://localhost:8000/v1', 'vllm')).toBe('http://localhost:8000/health');
    expect(selfHostedHealthUrl('https://box.example:8443/v1', 'trtllm')).toBe('https://box.example:8443/health');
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
          res.write('data: [DONE]\n\n');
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

const USAGE = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };

function chatCompletion(message: Record<string, unknown>, finishReason = 'stop'): unknown {
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
    usage: USAGE,
  };
}

function chunk(delta: Record<string, unknown>, finishReason: string | null = null): unknown {
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function usageChunk(): unknown {
  return { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: MODEL, choices: [], usage: USAGE };
}

type PresetId = 'nim' | 'vllm' | 'trtllm';

function setupFor(preset: PresetId, baseURL: string, withKey = true): ReturnType<typeof validateChatProvider> {
  const env: Env = {
    BOB_CHAT_PROVIDER: preset,
    BOB_CHAT_MODEL: MODEL,
    BOB_SELF_HOSTED_BASE_URL: baseURL,
    ...(withKey ? { BOB_SELF_HOSTED_API_KEY: SECRET_KEY } : {}),
  };
  return validateChatProvider(env);
}

function modelFor(preset: PresetId, fake: Fake, withKey = true) {
  const validation = setupFor(preset, `${fake.url}/v1`, withKey);
  if (!validation.ok) throw new Error(validation.error);
  return createChatModel(validation.setup);
}

function hasToolResult(body: Record<string, unknown>): boolean {
  return array(body.messages).some((message) => record(message).role === 'tool');
}

describe.each(['nim', 'vllm', 'trtllm'] as const)('%s self-hosted preset via the OpenAI-compatible SDK', (preset) => {
  it('streams text, sends stream usage only when the preset needs it, and parses usage', async () => {
    const fake = await startFake((request) => {
      const body = request.body ?? {};
      const includeUsage = record(body.stream_options).include_usage === true;
      const wantsChunkUsage = SELF_HOSTED_PRESETS[preset].includeUsage;
      const sse = [chunk({ role: 'assistant', content: 'Hel' }), chunk({ content: 'lo' }, 'stop')];
      if (!wantsChunkUsage || includeUsage) sse.push(usageChunk());
      return { sse };
    });
    try {
      const model = modelFor(preset, fake);
      const result = streamText({ model, prompt: 'say hello' });
      let text = '';
      for await (const delta of result.textStream) text += delta;
      expect(text).toBe('Hello');
      const usage = await result.usage;
      expect(usage.inputTokens).toBe(10);
      expect(usage.outputTokens).toBe(2);
      expect(usage.totalTokens).toBe(12);
      const request = fake.requests[0];
      expect(request?.url).toBe('/v1/chat/completions');
      expect(request?.headers.authorization).toBe(`Bearer ${SECRET_KEY}`);
      const body = request?.body ?? {};
      expect(body.model).toBe(MODEL);
      expect(body.stream).toBe(true);
      if (SELF_HOSTED_PRESETS[preset].includeUsage) expect(body.stream_options).toEqual({ include_usage: true });
      else expect(body.stream_options).toBeUndefined();
    } finally {
      await fake.close();
    }
  });

  it('omits the Authorization header when no optional API key is configured', async () => {
    const fake = await startFake(() => ({ json: chatCompletion({ content: 'ok' }) }));
    try {
      const model = modelFor(preset, fake, false);
      expect((await generateText({ model, prompt: 'hi', maxRetries: 0 })).text).toBe('ok');
      expect(fake.requests[0]?.headers.authorization).toBeUndefined();
    } finally {
      await fake.close();
    }
  });

  it('runs a tool round trip through the preset', async () => {
    const fake = await startFake((request) => {
      if (request.body !== undefined && hasToolResult(request.body)) {
        return { json: chatCompletion({ content: 'It is sunny in Paris, 21 C.' }) };
      }
      return {
        json: chatCompletion({
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup_weather', arguments: '{"city":"Paris"}' } }],
        }, 'tool_calls'),
      };
    });
    try {
      const model = modelFor(preset, fake);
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
      expect(JSON.stringify(fake.requests[1]?.body)).toContain('sunny, 21 C');
    } finally {
      await fake.close();
    }
  });

  it('sends the preset structured-output field and parses Output.object', async () => {
    const fake = await startFake(() => ({ json: chatCompletion({ content: '{"answer":"42"}' }) }));
    try {
      const model = modelFor(preset, fake);
      const result = await generateText({
        model,
        prompt: 'Answer in JSON.',
        maxRetries: 0,
        output: Output.object({ schema: z.object({ answer: z.string() }) }),
      });
      expect(result.output).toEqual({ answer: '42' });
      const responseFormat = record(fake.requests[0]?.body?.response_format);
      if (SELF_HOSTED_PRESETS[preset].supportsStructuredOutputs) {
        expect(responseFormat.type).toBe('json_schema');
        expect(record(responseFormat.json_schema).schema).toBeTypeOf('object');
      } else {
        expect(responseFormat).toEqual({ type: 'json_object' });
      }
    } finally {
      await fake.close();
    }
  });

  it('surfaces 401 as a provider error with status 401', async () => {
    const fake = await startFake(() => ({
      status: 401,
      json: { error: { message: 'Invalid API key', type: 'invalid_request_error', code: 401 } },
    }));
    try {
      const model = modelFor(preset, fake);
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
      json: { error: { message: 'Too many requests', type: 'rate_limit_error', code: 429 } },
    }));
    try {
      const model = modelFor(preset, fake);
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
    const fake = await startFake(() => ({ delayMs: 300, json: chatCompletion({ content: 'too late' }) }));
    try {
      const model = modelFor(preset, fake);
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

describe('self-hosted provider module wiring', () => {
  it('builds the vllm chat model from env, keeps the prompt-cache layout, and sends no gateway or thinking options', async () => {
    const fake = await startFake(() => ({ json: chatCompletion({ content: 'hello from vllm' }) }));
    try {
      clearEnv();
      vi.stubEnv('BOB_CHAT_PROVIDER', 'vllm');
      vi.stubEnv('BOB_CHAT_MODEL', MODEL);
      vi.stubEnv('BOB_SELF_HOSTED_BASE_URL', `${fake.url}/v1`);
      vi.stubEnv('BOB_SELF_HOSTED_API_KEY', SECRET_KEY);
      vi.stubEnv('BOB_GATEWAY_ORDER', 'vertex');
      vi.resetModules();
      const { createBobAgent } = await import('../src/agents.ts');
      const { BOB_AGENT_INSTRUCTIONS } = await import('../src/prompts.ts');
      const result = await createBobAgent({ mode: 'unpaired', timeZone: 'UTC', cacheKey: 'conv-1' }).generate({ prompt: 'hello' });
      expect(result.text).toBe('hello from vllm');
      const request = fake.requests[0];
      expect(request?.url).toBe('/v1/chat/completions');
      expect(request?.headers.authorization).toBe(`Bearer ${SECRET_KEY}`);
      const body = request?.body ?? {};
      expect(body.model).toBe(MODEL);
      expect(body.prompt_cache_key).toBeUndefined();
      expect(body.thinkingConfig).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('thinkingBudget');
      expect(Object.keys(body)).not.toContain('gateway');
      const system = array(body.messages).map(record).filter((message) => message.role === 'system');
      expect(system[0]?.content).toBe(BOB_AGENT_INSTRUCTIONS);
      expect(String(system[1]?.content ?? '')).toContain('Current date and time:');
    } finally {
      await fake.close();
    }
  });
});
