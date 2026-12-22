/**
 * Chat-model provider seam. The AI Gateway is the default and stays the only
 * provider for speech, embeddings and picture vetting
 * (`GATEWAY_ONLY_ROLES`); the eval judge follows the chat provider only for a
 * local Ollama run (see eval-judge.ts). The chat model can instead go directly to the Gemini
 * API (API key) or Vertex AI (Application Default Credentials, project,
 * location). Validation refuses partial or mixed settings so boot fails with a
 * clear message instead of calling a different provider silently.
 */
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createVertex } from '@ai-sdk/google-vertex';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { readFileSync, statSync } from 'node:fs';
import { gateway } from './gateway.ts';
import { createOllamaModel } from './ollama-model.ts';

type V4LanguageModel = Extract<LanguageModel, { specificationVersion: 'v4' }>;

const CHAT_PROVIDERS = ['gateway', 'google', 'vertex', 'nim', 'vllm', 'trtllm', 'ollama'] as const;
type ChatProviderId = (typeof CHAT_PROVIDERS)[number];
const SELF_HOSTED_IDS = ['nim', 'vllm', 'trtllm'] as const;
type SelfHostedPresetId = (typeof SELF_HOSTED_IDS)[number];

interface SelfHostedPreset {
  readonly name: string;
  /** Health/readiness path from the server origin. */
  readonly healthPath: string;
  /** Send stream_options.include_usage for streaming usage. */
  readonly includeUsage: boolean;
  /** response_format json_schema (true) or json_object (false). */
  readonly supportsStructuredOutputs: boolean;
  /** Tool-call flags for the serve command (documented in the self-hosted guide). */
  readonly toolCallSetup: string;
}

/** Real per-server differences the presets apply; commands are from each project's official docs. */
export const SELF_HOSTED_PRESETS: Readonly<Record<SelfHostedPresetId, SelfHostedPreset>> = Object.freeze({
  nim: Object.freeze({
    name: 'NVIDIA NIM',
    healthPath: '/v1/health/ready',
    // NIM stream_options.include_usage defaults to true and its JSON mode uses response_format json_object.
    includeUsage: false,
    supportsStructuredOutputs: false,
    toolCallSetup: 'nim-serve --enable-auto-tool-choice --tool-call-parser qwen3_coder (vLLM backend; NIM_PASSTHROUGH_ARGS in orchestrated deployments; SGLang also accepts --tool-call-parser <parser>)',
  }),
  vllm: Object.freeze({
    name: 'vLLM',
    healthPath: '/health',
    includeUsage: true,
    supportsStructuredOutputs: true,
    toolCallSetup: '--enable-auto-tool-choice --tool-call-parser hermes',
  }),
  trtllm: Object.freeze({
    name: 'TensorRT-LLM trtllm-serve',
    healthPath: '/health',
    includeUsage: true,
    supportsStructuredOutputs: true,
    toolCallSetup: '--tool_parser qwen3 (or --tool_parser auto)',
  }),
});

function isSelfHosted(provider: ChatProviderId): provider is SelfHostedPresetId {
  return (SELF_HOSTED_IDS as readonly string[]).includes(provider);
}

function isSelfHostedName(name: string): name is SelfHostedPresetId {
  return (SELF_HOSTED_IDS as readonly string[]).includes(name);
}

/** Health/readiness URL for a self-hosted server, from the server origin (not under /v1). */
export function selfHostedHealthUrl(baseURL: string, preset: SelfHostedPresetId): string {
  return new URL(SELF_HOSTED_PRESETS[preset].healthPath, new URL(baseURL).origin).href;
}

/** Roles that always use the AI Gateway, whichever chat provider is selected. */
export const GATEWAY_ONLY_ROLES = ['speech', 'embeddings', 'eval_judge', 'memory_gate', 'picture_vet'] as const;
/** Roles that follow the chat model unless their own Gateway model override is set. */
export const FOLLOW_CHAT_ROLES = ['memory_extract', 'memory_judge', 'routine_summary'] as const;

const DEFAULT_CHAT_MODEL = 'openai/gpt-4o';
const GOOGLE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SELF_HOSTED_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const LOCATION = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BASE_URL_ERROR = 'BOB_SELF_HOSTED_BASE_URL must be an http(s) URL ending in /v1 such as http://localhost:8000/v1 (no credentials, query or fragment)';

export interface ChatProviderSetup {
  provider: ChatProviderId;
  /** Gateway model id (provider/model) or the bare Google model id for direct providers. */
  modelId: string;
  apiKey?: string;
  project?: string;
  location?: string;
  baseURL?: string;
  /** Ollama only: context window passed to the server. */
  ollamaNumCtx?: number;
  /** Ollama only: default output-token cap when the caller sets none. */
  ollamaMaxOutputTokens?: number;
}

export type ChatProviderValidation =
  | { ok: true; provider: ChatProviderId; modelId: string; setup: ChatProviderSetup }
  | { ok: false; provider: ChatProviderId | 'invalid'; error: string };

export type ChatProviderStatus =
  | { valid: true; provider: ChatProviderId; model: string }
  | { valid: false; provider: ChatProviderId | 'invalid'; model: ''; error: string };

/** The one method createVertex's ADC path calls on an injected auth client (tests use a fake token source). */
export interface VertexAuthClient {
  getAccessToken(): Promise<{ token?: string | null } | null>;
}

export interface ChatModelDeps {
  fetch?: typeof globalThis.fetch;
  vertexAuthClient?: VertexAuthClient;
}

type Env = Record<string, string | undefined>;

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? undefined : trimmed;
}

function validateGateway(env: Env): ChatProviderValidation {
  const modelId = nonEmpty(env.BOB_CHAT_MODEL) ?? DEFAULT_CHAT_MODEL;
  return { ok: true, provider: 'gateway', modelId, setup: { provider: 'gateway', modelId } };
}

function googleModelId(raw: string, provider: 'google' | 'vertex'): { ok: true; modelId: string } | { ok: false; error: string } {
  const bare = raw.startsWith('google/') ? raw.slice('google/'.length) : raw;
  if (!bare.includes('/') && GOOGLE_MODEL_ID.test(bare)) return { ok: true, modelId: bare };
  return {
    ok: false,
    error: `BOB_CHAT_PROVIDER=${provider} requires BOB_CHAT_MODEL to be a Gemini model id such as gemini-3.5-flash-lite (bare or google/ prefixed)`,
  };
}

function validateGoogle(env: Env): ChatProviderValidation {
  const apiKey = env.GEMINI_API_KEY ?? '';
  if (apiKey.trim() === '') {
    return { ok: false, provider: 'google', error: 'BOB_CHAT_PROVIDER=google requires GEMINI_API_KEY to be set (a direct Gemini API key)' };
  }
  const model = googleModelId(env.BOB_CHAT_MODEL ?? '', 'google');
  if (!model.ok) return { ok: false, provider: 'google', error: model.error };
  const baseURL = nonEmpty(env.BOB_GOOGLE_BASE_URL);
  return {
    ok: true,
    provider: 'google',
    modelId: model.modelId,
    setup: { provider: 'google', modelId: model.modelId, apiKey, ...(baseURL === undefined ? {} : { baseURL }) },
  };
}

function vertexError(error: string): ChatProviderValidation {
  return { ok: false, provider: 'vertex', error };
}

function readableJsonObject(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function validateVertex(env: Env): ChatProviderValidation {
  if (nonEmpty(env.GOOGLE_VERTEX_API_KEY) !== undefined) {
    return vertexError('BOB_CHAT_PROVIDER=vertex uses Application Default Credentials, so GOOGLE_VERTEX_API_KEY must be unset; use BOB_CHAT_PROVIDER=google with GEMINI_API_KEY for API-key auth');
  }
  const project = nonEmpty(env.GOOGLE_VERTEX_PROJECT);
  if (project === undefined) return vertexError('BOB_CHAT_PROVIDER=vertex requires GOOGLE_VERTEX_PROJECT to be set');
  if (!PROJECT_ID.test(project)) return vertexError('GOOGLE_VERTEX_PROJECT must be a Google Cloud project id (6-30 lowercase letters, digits or hyphens)');
  const location = nonEmpty(env.GOOGLE_VERTEX_LOCATION);
  if (location === undefined) return vertexError('BOB_CHAT_PROVIDER=vertex requires GOOGLE_VERTEX_LOCATION to be set (for example global)');
  if (!LOCATION.test(location)) return vertexError('GOOGLE_VERTEX_LOCATION must be one region name such as global (letters, digits and hyphens; check the model\'s Vertex AI page for supported locations)');
  const credentials = nonEmpty(env.GOOGLE_APPLICATION_CREDENTIALS);
  if (credentials !== undefined && !readableJsonObject(credentials)) {
    return vertexError('GOOGLE_APPLICATION_CREDENTIALS must point to a readable JSON credentials file for BOB_CHAT_PROVIDER=vertex');
  }
  const model = googleModelId(env.BOB_CHAT_MODEL ?? '', 'vertex');
  if (!model.ok) return { ok: false, provider: 'vertex', error: model.error };
  const baseURL = nonEmpty(env.BOB_VERTEX_BASE_URL);
  return {
    ok: true,
    provider: 'vertex',
    modelId: model.modelId,
    setup: { provider: 'vertex', modelId: model.modelId, project, location, ...(baseURL === undefined ? {} : { baseURL }) },
  };
}

function validateSelfHostedBaseUrl(raw: string | undefined, provider: SelfHostedPresetId): { ok: true; baseURL: string } | { ok: false; error: string } {
  const value = raw?.trim() ?? '';
  if (value === '') return { ok: false, error: `BOB_CHAT_PROVIDER=${provider} requires ${BASE_URL_ERROR}` };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: BASE_URL_ERROR };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: BASE_URL_ERROR };
  if (url.username !== '' || url.password !== '') return { ok: false, error: BASE_URL_ERROR };
  if (url.search !== '' || url.hash !== '' || url.hostname === '') return { ok: false, error: BASE_URL_ERROR };
  const path = url.pathname.replace(/\/+$/u, '');
  if (!path.endsWith('/v1')) return { ok: false, error: BASE_URL_ERROR };
  return { ok: true, baseURL: `${url.origin}${path}` };
}

function validateSelfHosted(env: Env, provider: SelfHostedPresetId): ChatProviderValidation {
  const base = validateSelfHostedBaseUrl(env.BOB_SELF_HOSTED_BASE_URL, provider);
  if (!base.ok) return { ok: false, provider, error: base.error };
  const modelId = nonEmpty(env.BOB_CHAT_MODEL);
  if (modelId === undefined) {
    return { ok: false, provider, error: `BOB_CHAT_PROVIDER=${provider} requires BOB_CHAT_MODEL to be set to the model id served by the endpoint (for example Qwen/Qwen3-8B)` };
  }
  if (!SELF_HOSTED_MODEL_ID.test(modelId)) return { ok: false, provider, error: 'BOB_CHAT_MODEL must be a model id (letters, digits, ., _, :, - and /)' };
  const apiKey = nonEmpty(env.BOB_SELF_HOSTED_API_KEY);
  return {
    ok: true,
    provider,
    modelId,
    setup: { provider, modelId, baseURL: base.baseURL, ...(apiKey === undefined ? {} : { apiKey }) },
  };
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const OLLAMA_BASE_URL_ERROR = 'BOB_OLLAMA_BASE_URL must be an http(s) URL such as http://127.0.0.1:11434 (no credentials, query or fragment)';

function validateOllama(env: Env): ChatProviderValidation {
  const modelId = nonEmpty(env.BOB_CHAT_MODEL);
  if (modelId === undefined) {
    return { ok: false, provider: 'ollama', error: 'BOB_CHAT_PROVIDER=ollama requires BOB_CHAT_MODEL to be set to the local model id (for example qwen3:8b)' };
  }
  const rawBase = nonEmpty(env.BOB_OLLAMA_BASE_URL) ?? 'http://127.0.0.1:11434';
  let url: URL;
  try {
    url = new URL(rawBase);
  } catch {
    return { ok: false, provider: 'ollama', error: OLLAMA_BASE_URL_ERROR };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, provider: 'ollama', error: OLLAMA_BASE_URL_ERROR };
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.hostname === '') {
    return { ok: false, provider: 'ollama', error: OLLAMA_BASE_URL_ERROR };
  }
  const baseURL = `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
  return {
    ok: true,
    provider: 'ollama',
    modelId,
    setup: {
      provider: 'ollama',
      modelId,
      baseURL,
      ollamaNumCtx: positiveInt(env.BOB_OLLAMA_NUM_CTX, 16_384),
      ollamaMaxOutputTokens: positiveInt(env.BOB_OLLAMA_MAX_TOKENS, 512),
    },
  };
}

/** Validates the provider environment; messages name variables only, never their values. */
export function validateChatProvider(env: Env = process.env): ChatProviderValidation {
  const raw = env.BOB_CHAT_PROVIDER;
  const provider = raw === undefined || raw.trim() === '' ? 'gateway' : raw.trim();
  if (provider === 'gateway') return validateGateway(env);
  if (provider === 'google') return validateGoogle(env);
  if (provider === 'vertex') return validateVertex(env);
  if (isSelfHostedName(provider)) return validateSelfHosted(env, provider);
  if (provider === 'ollama') return validateOllama(env);
  return { ok: false, provider: 'invalid', error: 'BOB_CHAT_PROVIDER must be one of gateway, google, vertex, nim, vllm, trtllm or ollama' };
}

/** What boot journals and checks: the resolved provider and model, or the refusal error. Never secret values. */
export function chatProviderStatus(env: Env = process.env): ChatProviderStatus {
  const result = validateChatProvider(env);
  if (!result.ok) return { valid: false, provider: result.provider, model: '', error: result.error };
  return { valid: true, provider: result.provider, model: result.modelId };
}

type VertexSettings = NonNullable<Parameters<typeof createVertex>[0]>;

function vertexAuthOptions(client: VertexAuthClient): NonNullable<VertexSettings['googleAuthOptions']> {
  return { authClient: client } as unknown as NonNullable<VertexSettings['googleAuthOptions']>;
}

function createLocalModel(setup: ChatProviderSetup, fetchOverride: { fetch?: typeof globalThis.fetch }): LanguageModel | undefined {
  if (setup.provider === 'ollama') {
    return createOllamaModel({
      modelId: setup.modelId,
      baseUrl: setup.baseURL ?? 'http://127.0.0.1:11434',
      ...(setup.ollamaNumCtx === undefined ? {} : { numCtx: setup.ollamaNumCtx }),
      ...(setup.ollamaMaxOutputTokens === undefined ? {} : { maxOutputTokens: setup.ollamaMaxOutputTokens }),
      ...fetchOverride,
    });
  }
  if (!isSelfHosted(setup.provider)) return undefined;
  const preset = SELF_HOSTED_PRESETS[setup.provider];
  const provider = createOpenAICompatible({
    name: setup.provider,
    baseURL: setup.baseURL ?? '',
    ...(setup.apiKey === undefined ? {} : { apiKey: setup.apiKey }),
    includeUsage: preset.includeUsage,
    supportsStructuredOutputs: preset.supportsStructuredOutputs,
    ...fetchOverride,
  });
  return provider(setup.modelId);
}

/** Creates the chat model for a validated setup; deps are for tests (local fake fetch, fake ADC token source). */
export function createChatModel(setup: ChatProviderSetup, deps: ChatModelDeps = {}): LanguageModel {
  const fetchOverride = deps.fetch === undefined ? {} : { fetch: deps.fetch };
  if (setup.provider === 'gateway') return gateway(setup.modelId);
  if (setup.provider === 'google') {
    const provider = createGoogleGenerativeAI({
      apiKey: setup.apiKey ?? '',
      ...(setup.baseURL === undefined ? {} : { baseURL: setup.baseURL }),
      ...fetchOverride,
    });
    return provider(setup.modelId);
  }
  const local = createLocalModel(setup, fetchOverride);
  if (local !== undefined) return local;
  const vertex = createVertex({
    project: setup.project ?? '',
    location: setup.location ?? '',
    ...(setup.baseURL === undefined ? {} : { baseURL: setup.baseURL }),
    ...(deps.vertexAuthClient === undefined ? {} : { googleAuthOptions: vertexAuthOptions(deps.vertexAuthClient) }),
    ...fetchOverride,
  });
  return vertex(setup.modelId);
}

class ChatProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatProviderConfigError';
  }
}

/** A model whose every call fails with the configuration error: boot refuses first, other entry points fail loudly. */
function failingChatModel(message: string): V4LanguageModel {
  const fail = async (): Promise<never> => {
    throw new ChatProviderConfigError(message);
  };
  return {
    specificationVersion: 'v4',
    provider: 'bob.chat-provider',
    modelId: 'invalid-config',
    supportedUrls: {},
    doGenerate: fail,
    doStream: fail,
  };
}

const resolved = validateChatProvider(process.env);

/** The chat model used by the agent, specialists and any role that follows it. */
export const chatModel: LanguageModel = resolved.ok ? createChatModel(resolved.setup) : failingChatModel(resolved.error);
