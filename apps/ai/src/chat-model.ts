/**
 * Chat-model resolution for a specific model id, plus the eval spend cap.
 *
 * Delegates provider selection to provider.ts (Gateway by default; Google,
 * Vertex, NIM/vLLM/TensorRT-LLM and local Ollama when BOB_CHAT_PROVIDER says
 * so) so a named eval model uses the same provider rules as production.
 * BOB_EVAL_SPEND_CAP_USD is an eval-only guard: when set, every call through
 * this seam is metered and calls stop once the cap is reached; a Gateway call
 * that reports no cost fails closed instead of running uncapped.
 *
 * Roles that name their own model id (the eval judge, the memory extraction
 * override) follow a different rule, matching main before the Ollama seam:
 * their ids are AI Gateway model ids and always go to the Gateway, except
 * when BOB_CHAT_PROVIDER=ollama, where the id is a local Ollama model id.
 * Routing a Gateway id such as openai/gpt-4o to a NIM/Google chat provider
 * would send it to the wrong host or fail validation.
 */
import type { LanguageModel } from 'ai';
import { gateway } from './gateway.ts';
import { createChatModel, validateChatProvider } from './provider.ts';
import { spendStateForCap, withSpendCap } from './spend-cap.ts';

function parseSpendCap(env: NodeJS.ProcessEnv): number | undefined {
  const raw = (env.BOB_EVAL_SPEND_CAP_USD ?? '').trim();
  if (raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error('BOB_EVAL_SPEND_CAP_USD must be a non-negative number of US dollars');
  }
  return value;
}

/** True when the chat provider is selected as local Ollama. */
export function ollamaProviderConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.BOB_CHAT_PROVIDER ?? '').trim().toLowerCase() === 'ollama';
}

/**
 * Wraps `model` with the eval spend cap when BOB_EVAL_SPEND_CAP_USD is set;
 * otherwise returns the model itself unchanged. Never validates the provider
 * configuration, so wrapping a model at import time cannot throw on a bad
 * provider config.
 */
export function withEvalSpendCap(model: LanguageModel, env: NodeJS.ProcessEnv = process.env): LanguageModel {
  const capUsd = parseSpendCap(env);
  return capUsd === undefined ? model : withSpendCap(model, spendStateForCap(capUsd));
}

/**
 * Model for a role that names its own model id (eval judge, memory extraction
 * override): the AI Gateway for every chat provider except local Ollama,
 * which uses the named local model through the chat provider seam. The eval
 * spend cap covers the Gateway calls when BOB_EVAL_SPEND_CAP_USD is set.
 */
export function gatewayUnlessOllamaModel(modelId: string, env: NodeJS.ProcessEnv = process.env): LanguageModel {
  if (ollamaProviderConfigured(env)) return chatModelFor(modelId, env);
  return withEvalSpendCap(gateway(modelId), env);
}

/** Returns the chat model for `modelId` under the configured provider, honouring the eval spend cap. */
export function chatModelFor(modelId: string, env: NodeJS.ProcessEnv = process.env): LanguageModel {
  const validation = validateChatProvider({ ...env, BOB_CHAT_MODEL: modelId });
  if (!validation.ok) throw new Error(validation.error);
  const base = createChatModel(validation.setup);
  return withEvalSpendCap(base, env);
}
