import { z } from 'zod';

export interface NemoConfig {
  /** The NeMo Guardrails API server /v1/checks endpoint. */
  url: string;
  secret?: string;
  /** The server-loaded guardrails configuration id (omitted lets the server use its default). */
  configId?: string;
  /** Sent as the required request `model` field; empty leaves the server's configured model unchanged. */
  model?: string;
  timeoutMs: number;
}

interface NemoVerdict {
  verdict: 'allow' | 'block' | 'error';
  reason: 'blocked' | 'timeout' | 'unavailable' | 'invalid' | null;
}

export interface NemoClient {
  check(phase: 'input' | 'output', text: string, signal?: AbortSignal): Promise<NemoVerdict>;
}

// The NeMo Guardrails API server's /v1/checks response (GuardrailCheckResponse).
const NemoResponseSchema = z.object({
  status: z.enum(['passed', 'modified', 'blocked']),
  content: z.string(),
  rail: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
}).passthrough();

const DEFAULT_NEMO_TIMEOUT_MS = 500;

function verdictFromBody(body: unknown): NemoVerdict {
  const parsed = NemoResponseSchema.safeParse(body);
  if (!parsed.success) return { verdict: 'error', reason: 'invalid' };
  if (parsed.data.status === 'passed') return { verdict: 'allow', reason: null };
  // Both blocked and modified fail closed: this integration shows a refusal,
  // it never silently accepts rewritten text.
  return { verdict: 'block', reason: 'blocked' };
}

/** Reads one check response without throwing: non-2xx and bad bodies become error verdicts. */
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

/** Optional HTTP hook to a self-hosted NeMo Guardrails API server's /v1/checks endpoint. Never logs the URL, secret or text. */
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
          body: JSON.stringify({
            model: config.model ?? '',
            messages: [{ role: phase === 'input' ? 'user' : 'assistant', content: text }],
            guardrails: {
              ...(config.configId ? { config_id: config.configId } : {}),
              rail_types: [phase],
            },
          }),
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

function normalizeCheckUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('BOB_NEMO_GUARDRAILS_URL must be a valid http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('BOB_NEMO_GUARDRAILS_URL must use http or https');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('BOB_NEMO_GUARDRAILS_URL must not contain credentials');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new Error('BOB_NEMO_GUARDRAILS_URL must not contain a query or fragment');
  }
  const path = url.pathname.replace(/\/+$/u, '');
  url.pathname = path.endsWith('/v1/checks') ? path : `${path}/v1/checks`;
  return url.toString();
}

/**
 * Reads the optional NeMo Guardrails hook config once at the composition root.
 * Unset or empty leaves the hook off; a typo in a configured value refuses to
 * boot instead of silently disabling the hook.
 */
export function nemoConfigFromEnv(env: NodeJS.ProcessEnv): NemoConfig | undefined {
  const raw = env.BOB_NEMO_GUARDRAILS_URL?.trim();
  if (!raw) return undefined;
  const url = normalizeCheckUrl(raw);
  const configId = env.BOB_NEMO_GUARDRAILS_CONFIG_ID?.trim();
  if (configId !== undefined && configId !== '' && !/^[A-Za-z0-9._-]{1,100}$/u.test(configId)) {
    throw new Error('BOB_NEMO_GUARDRAILS_CONFIG_ID must be 1-100 letters, digits, dots, underscores or hyphens');
  }
  const timeoutRaw = env.BOB_NEMO_GUARDRAILS_TIMEOUT_MS?.trim();
  let timeoutMs = DEFAULT_NEMO_TIMEOUT_MS;
  if (timeoutRaw !== undefined && timeoutRaw !== '') {
    const parsed = Number(timeoutRaw);
    if (!Number.isInteger(parsed) || parsed < 50 || parsed > 5000) {
      throw new Error('BOB_NEMO_GUARDRAILS_TIMEOUT_MS must be an integer between 50 and 5000');
    }
    timeoutMs = parsed;
  }
  const secret = env.BOB_NEMO_GUARDRAILS_SECRET?.trim();
  const model = env.BOB_NEMO_GUARDRAILS_MODEL?.trim() ?? '';
  return {
    url,
    ...(configId ? { configId } : {}),
    model,
    ...(secret ? { secret } : {}),
    timeoutMs,
  };
}
