/**
 * Chat-model resolution for a specific model id, plus the eval spend cap.
 *
 * Delegates provider selection to provider.ts (Gateway by default; Google,
 * Vertex, NIM/vLLM/TensorRT-LLM and local Ollama when BOB_CHAT_PROVIDER says
 * so) so a named eval model uses the same provider rules as production.
 * BOB_EVAL_SPEND_CAP_USD is an eval-only guard: when set, every call through
 * this seam is metered and calls stop once the cap is reached; a Gateway call
 * that reports no cost fails closed instead of running uncapped.
 */
import type { LanguageModel } from 'ai';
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

/** Returns the chat model for `modelId` under the configured provider, honouring the eval spend cap. */
export function chatModelFor(modelId: string, env: NodeJS.ProcessEnv = process.env): LanguageModel {
  const validation = validateChatProvider({ ...env, BOB_CHAT_MODEL: modelId });
  if (!validation.ok) throw new Error(validation.error);
  const base = createChatModel(validation.setup);
  const capUsd = parseSpendCap(env);
  return capUsd === undefined ? base : withSpendCap(base, spendStateForCap(capUsd));
}
