/**
 * Prompt-cache options under the direct chat providers: the model family is
 * Google even for a bare Gemini model id, the Gateway provider order is not
 * sent, and the Gemini thinking budget still applies.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cacheProviderOptions, providerFamily, withThinkingBudget } from '../src/prompt-cache.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

const digest = (key: string): string => `d:${key}`;
const GOOGLE_NO_THINKING = { thinkingConfig: { thinkingBudget: 0 } };

describe.each(['google', 'vertex'] as const)('direct chat provider %s', (provider) => {
  it('treats bare Gemini ids as the google family and keeps the budget for 2.5 models', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    expect(providerFamily('gemini-2.5-flash-lite')).toBe('google');
    expect(withThinkingBudget(undefined, 'gemini-2.5-flash-lite')).toEqual({ google: GOOGLE_NO_THINKING });
  });

  it('uses the lowest thinking level for Gemini 3.5 Flash-Lite and Gemini 3.8 Flash', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    expect(withThinkingBudget(undefined, 'gemini-3.5-flash-lite')).toEqual({
      google: { thinkingConfig: { thinkingLevel: 'minimal' } },
    });
    expect(withThinkingBudget({ gateway: { order: ['vertex'] } }, 'gemini-3.1-flash-lite')).toEqual({
      gateway: { order: ['vertex'] },
      google: { thinkingConfig: { thinkingLevel: 'minimal' } },
    });
    expect(withThinkingBudget(undefined, 'gemini-3.8-flash')).toEqual({
      google: { thinkingConfig: { thinkingLevel: 'low' } },
    });
    expect(withThinkingBudget(undefined, 'gemini-4-carbon')).toEqual({
      google: { thinkingConfig: { thinkingLevel: 'low' } },
    });
  });

  it('uses low for unversioned aliases and minimal for gemini-helium', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    expect(withThinkingBudget(undefined, 'gemini-flash-latest')).toEqual({
      google: { thinkingConfig: { thinkingLevel: 'low' } },
    });
    expect(withThinkingBudget(undefined, 'gemini-helium')).toEqual({
      google: { thinkingConfig: { thinkingLevel: 'minimal' } },
    });
    expect(withThinkingBudget(undefined, 'gemini-2.0-flash')).toBeUndefined();
  });

  it('omits the Gateway order and the OpenAI cache key', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    vi.stubEnv('BOB_GATEWAY_ORDER', 'vertex');
    expect(cacheProviderOptions('conv-1', digest, 'gemini-3.5-flash-lite')).toBeUndefined();
    expect(cacheProviderOptions('conv-1', digest, 'openai/gpt-4o')).toBeUndefined();
  });

  it('leaves a thinking-only pro model unchanged', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    const base = { gateway: { order: ['vertex'] } };
    expect(withThinkingBudget(undefined, 'gemini-2.5-pro')).toBeUndefined();
    expect(withThinkingBudget(base, 'gemini-2.5-pro')).toBe(base);
    expect(withThinkingBudget(undefined, 'gemini-3.1-pro-preview')).toBeUndefined();
  });
});

describe('self-hosted providers', () => {
  it('send no Gateway cache key, provider order or Gemini thinking options', () => {
    for (const provider of ['nim', 'vllm', 'trtllm'] as const) {
      vi.stubEnv('BOB_CHAT_PROVIDER', provider);
      vi.stubEnv('BOB_GATEWAY_ORDER', 'vertex');
      expect(providerFamily('openai/gpt-4o')).toBe('other');
      expect(providerFamily('Qwen/Qwen3-8B')).toBe('other');
      expect(cacheProviderOptions('conv-1', digest, 'openai/gpt-4o')).toBeUndefined();
      expect(withThinkingBudget(undefined, 'google/gemini-3.5-flash-lite')).toBeUndefined();
    }
  });
});

describe('explicit gateway keeps its cache behaviour', () => {
  it('keeps the Gateway order and the provider prefix family', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', 'gateway');
    vi.stubEnv('BOB_GATEWAY_ORDER', 'vertex');
    expect(providerFamily('openai/gpt-4o')).toBe('openai');
    expect(cacheProviderOptions(undefined, digest, 'google/gemini-2.5-flash')).toEqual({ gateway: { order: ['vertex'] } });
  });
});
