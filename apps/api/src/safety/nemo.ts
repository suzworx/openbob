import { z } from 'zod';

export interface NemoConfig {
  url: string;
  secret?: string;
  timeoutMs: number;
}

interface NemoVerdict {
  verdict: 'allow' | 'block' | 'error';
  reason: 'blocked' | 'timeout' | 'unavailable' | 'invalid' | null;
}

export interface NemoClient {
  check(phase: 'input' | 'output' | 'tool_call', text: string, signal?: AbortSignal): Promise<NemoVerdict>;
}

const NemoResponseSchema = z.object({ verdict: z.enum(['allow', 'block']) }).passthrough();

const DEFAULT_NEMO_TIMEOUT_MS = 500;

function verdictFromBody(body: unknown): NemoVerdict {
  const parsed = NemoResponseSchema.safeParse(body);
  if (!parsed.success) return { verdict: 'error', reason: 'invalid' };
  return parsed.data.verdict === 'block'
    ? { verdict: 'block', reason: 'blocked' }
    : { verdict: 'allow', reason: null };
}

/** Reads one hook response without throwing: non-2xx and bad bodies become error verdicts. */
async function readHookResponse(response: Response): Promise<NemoVerdict> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { verdict: 'error', reason: 'unavailable' };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { verdict: 'error', reason: 'invalid' };
  }
  return verdictFromBody(body);
}

/** Optional HTTP hook to a self-hosted NeMo Guardrails bridge. Never logs the URL, secret or text. */
export function createNemoClient(config: NemoConfig, fetchImpl: typeof fetch = fetch): NemoClient {
  return {
    async check(phase, text, signal) {
      const timeoutController = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
      }, config.timeoutMs);
      const combined = signal === undefined ? timeoutController.signal : AbortSignal.any([signal, timeoutController.signal]);
      try {
        const response = await fetchImpl(config.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(config.secret ? { authorization: `Bearer ${config.secret}` } : {}),
          },
          body: JSON.stringify({ phase, text }),
          signal: combined,
        });
        return await readHookResponse(response);
      } catch {
        return timedOut ? { verdict: 'error', reason: 'timeout' } : { verdict: 'error', reason: 'unavailable' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Reads the optional NeMo hook config once at the composition root; invalid config leaves the hook unset. */
export function nemoConfigFromEnv(env: NodeJS.ProcessEnv): NemoConfig | undefined {
  const raw = env.BOB_NEMO_GUARDRAILS_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  const timeoutRaw = Number(env.BOB_NEMO_GUARDRAILS_TIMEOUT_MS);
  const timeoutMs = Number.isInteger(timeoutRaw) && timeoutRaw >= 50 && timeoutRaw <= 5000 ? timeoutRaw : DEFAULT_NEMO_TIMEOUT_MS;
  const secret = env.BOB_NEMO_GUARDRAILS_SECRET?.trim();
  return { url: url.toString(), ...(secret ? { secret } : {}), timeoutMs };
}
