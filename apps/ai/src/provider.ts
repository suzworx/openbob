/**
 * Chat-model provider seam. The AI Gateway is the default and stays the only
 * provider for speech, embeddings, judges and picture vetting
 * (`GATEWAY_ONLY_ROLES`); the chat model can instead go directly to the Gemini
 * API (API key) or Vertex AI (Application Default Credentials, project,
 * location). Validation refuses partial or mixed settings so boot fails with a
 * clear message instead of calling a different provider silently.
 */
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createVertex } from '@ai-sdk/google-vertex';
import type { LanguageModel } from 'ai';
import { readFileSync, statSync } from 'node:fs';
import { gateway } from './gateway.ts';

type V4LanguageModel = Extract<LanguageModel, { specificationVersion: 'v4' }>;

const CHAT_PROVIDERS = ['gateway', 'google', 'vertex'] as const;
type ChatProviderId = (typeof CHAT_PROVIDERS)[number];

/** Roles that always use the AI Gateway, whichever chat provider is selected. */
export const GATEWAY_ONLY_ROLES = ['speech', 'embeddings', 'eval_judge', 'memory_gate', 'picture_vet'] as const;
/** Roles that follow the chat model unless their own Gateway model override is set. */
export const FOLLOW_CHAT_ROLES = ['memory_extract', 'memory_judge', 'routine_summary'] as const;

const DEFAULT_CHAT_MODEL = 'openai/gpt-4o';
const GOOGLE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const LOCATION = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface ChatProviderSetup {
  provider: ChatProviderId;
  /** Gateway model id (provider/model) or the bare Google model id for direct providers. */
  modelId: string;
  apiKey?: string;
  project?: string;
  location?: string;
  baseURL?: string;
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

/** Validates the provider environment; messages name variables only, never their values. */
export function validateChatProvider(env: Env = process.env): ChatProviderValidation {
  const raw = env.BOB_CHAT_PROVIDER;
  const provider = raw === undefined || raw.trim() === '' ? 'gateway' : raw.trim();
  if (provider === 'gateway') return validateGateway(env);
  if (provider === 'google') return validateGoogle(env);
  if (provider === 'vertex') return validateVertex(env);
  return { ok: false, provider: 'invalid', error: 'BOB_CHAT_PROVIDER must be one of gateway, google or vertex' };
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
