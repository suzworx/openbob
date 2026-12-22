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
  it('treats bare Gemini ids as the google family and still adds the thinking budget', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    expect(providerFamily('gemini-2.5-flash')).toBe('google');
    expect(withThinkingBudget(undefined, 'gemini-2.5-flash')).toEqual({ google: GOOGLE_NO_THINKING });
  });

  it('omits the Gateway order and the OpenAI cache key', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    vi.stubEnv('BOB_GATEWAY_ORDER', 'vertex');
    expect(cacheProviderOptions('conv-1', digest, 'gemini-2.5-flash')).toBeUndefined();
    expect(cacheProviderOptions('conv-1', digest, 'openai/gpt-4o')).toBeUndefined();
  });

  it('leaves a thinking-only pro model unchanged', () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', provider);
    const base = { gateway: { order: ['vertex'] } };
    expect(withThinkingBudget(undefined, 'gemini-2.5-pro')).toBeUndefined();
    expect(withThinkingBudget(base, 'gemini-2.5-pro')).toBe(base);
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
