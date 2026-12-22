/**
 * Model-aware prompt-cache options for the cache-v1 layout. The layout
 * already gives every provider a byte-stable prefix; what differs per provider
 * is how a cache hit is requested:
 *
 *  - openai/*    `promptCacheKey` (conversation digest), always sent when a key exists.
 *  - anthropic/* explicit `cacheControl` breakpoints on the instructions (which
 *                also covers the tools) and on the last history message.
 *                Off unless BOB_PROVIDER_CACHE=on.
 *  - google/*    implicit caching only: nothing to send, but it hits only on one
 *                backend, so BOB_GATEWAY_ORDER (e.g. "vertex") pins the order.
 *
 * With a direct chat provider (BOB_CHAT_PROVIDER=google or vertex) the model
 * family is always google, the Gateway order is not sent, and the Gemini
 * thinking budget still applies. Self-hosted OpenAI-compatible providers
 * (nim, vllm, trtllm) are family other: no cache key, Gateway order or
 * thinking override is sent. Every function reads its env on each call so a
 * test can flip it.
 */
import type { ToolLoopAgent } from 'ai';
import { BOB_CHAT_MODEL } from './config.ts';

/** The agent's own providerOptions type, so no undeclared @ai-sdk/provider import is needed. */
type AgentProviderOptions = NonNullable<NonNullable<ConstructorParameters<typeof ToolLoopAgent>[0]>['providerOptions']>;

export type ProviderFamily = 'openai' | 'anthropic' | 'google' | 'other';

function selectedChatProvider(): string {
  return (process.env.BOB_CHAT_PROVIDER ?? '').trim();
}

function directChatProvider(): boolean {
  const provider = selectedChatProvider();
  return provider === 'google' || provider === 'vertex';
}

function selfHostedChatProvider(): boolean {
  const provider = selectedChatProvider();
  return provider === 'nim' || provider === 'vllm' || provider === 'trtllm';
}

function gatewayChatProvider(): boolean {
  const provider = selectedChatProvider();
  return provider === '' || provider === 'gateway';
}

export function providerFamily(modelId: string = BOB_CHAT_MODEL): ProviderFamily {
  if (directChatProvider()) return 'google';
  if (selfHostedChatProvider()) return 'other';
  const prefix = modelId.split('/')[0];
  return prefix === 'openai' || prefix === 'anthropic' || prefix === 'google' ? prefix : 'other';
}

/** BOB_PROVIDER_CACHE=on (default off) turns on the Anthropic breakpoints. */
function providerCacheEnabled(): boolean {
  return process.env.BOB_PROVIDER_CACHE === 'on';
}

const EPHEMERAL = { anthropic: { cacheControl: { type: 'ephemeral' as const } } };

/** The instructions, as a cache-marked system message for Anthropic when enabled, else unchanged. */
export function cacheableInstructions(
  instructions: string,
  modelId: string = BOB_CHAT_MODEL,
): string | { role: 'system'; content: string; providerOptions: typeof EPHEMERAL } {
  if (!providerCacheEnabled() || providerFamily(modelId) !== 'anthropic') return instructions;
  return { role: 'system', content: instructions, providerOptions: EPHEMERAL };
}

/**
 * `providerOptions` for the agent: the OpenAI cache key, and the Gateway
 * provider order when BOB_GATEWAY_ORDER is set. Undefined when there is nothing to send.
 */
export function cacheProviderOptions(
  cacheKey: string | undefined,
  digest: (key: string) => string,
  modelId: string = BOB_CHAT_MODEL,
): AgentProviderOptions | undefined {
  const options: AgentProviderOptions = {};
  if (cacheKey && providerFamily(modelId) === 'openai') options.openai = { promptCacheKey: digest(cacheKey) };
  const order = gatewayChatProvider() ? (process.env.BOB_GATEWAY_ORDER ?? '').split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (order.length > 0) options.gateway = { order };
  return Object.keys(options).length > 0 ? options : undefined;
}

/**
 * The lowest Google thinking setting for a model that spends thinking tokens
 * by default: Gemini 3/4 use `thinkingLevel` (`minimal` through Gemini 3.6,
 * `low` from Gemini 3.7 and Gemini 4); older models use `thinkingBudget: 0`.
 * Pro models are left unchanged (their minimum is not off).
 */
function lowestGoogleThinking(modelId: string): { thinkingBudget: number } | { thinkingLevel: 'minimal' | 'low' } | undefined {
  const name = modelId.split('/').at(-1)?.toLowerCase() ?? '';
  if (name === 'gemini-helium') return { thinkingLevel: 'minimal' };
  const version = /^gemini-(\d+)(?:\.(\d+))?/.exec(name);
  // Unversioned ids and aliases (gemini-flash-latest) use low: every Gemini 3/4 Flash model accepts it.
  if (version === null) return { thinkingLevel: 'low' };
  const major = Number(version[1]);
  const minor = Number(version[2] ?? '0');
  if (major === 2 && minor === 5) return { thinkingBudget: 0 };
  if (major < 3) return undefined;
  if (major === 3 && minor < 7) return { thinkingLevel: 'minimal' };
  return { thinkingLevel: 'low' };
}

/**
 * Lowest-thinking override for a model that spends reasoning tokens by default, merged into `base`
 * without dropping it. Gemini 2.5 gets `google.thinkingConfig.thinkingBudget = 0`; Gemini 3/4 gets
 * the lowest supported `thinkingLevel` (`minimal` through Gemini 3.6, `low` from 3.7, Gemini 4,
 * unversioned aliases and `gemini-helium`); other older ids, `-pro` models and every other provider
 * get `base` unchanged.
 */
export function withThinkingBudget(
  base?: AgentProviderOptions,
  modelId: string = BOB_CHAT_MODEL,
): AgentProviderOptions | undefined {
  if (providerFamily(modelId) === 'anthropic') return { ...base, anthropic: { ...base?.anthropic, thinking: { type: 'disabled' } } };
  if (providerFamily(modelId) !== 'google' || modelId.includes('-pro')) return base;
  const thinking = lowestGoogleThinking(modelId);
  return thinking === undefined ? base : { ...base, google: { thinkingConfig: thinking } };
}

/**
 * Marks the last history message (the one before the per-turn context message
 * and the final user message) as an Anthropic cache breakpoint. A no-op unless
 * enabled for an Anthropic model, or when there is no history to mark.
 */
export function markHistoryBreakpoint<T extends { role: string; providerOptions?: unknown }>(
  messages: T[],
  modelId: string = BOB_CHAT_MODEL,
): T[] {
  if (!providerCacheEnabled() || providerFamily(modelId) !== 'anthropic') return messages;
  const index = messages.length - 3;
  if (messages[index]?.role === undefined || messages[index]?.role === 'system') return messages;
  return messages.map((m, i) => (i === index ? { ...m, providerOptions: { ...(m.providerOptions as object | undefined), ...EPHEMERAL } } : m));
}
