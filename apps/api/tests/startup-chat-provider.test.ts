/**
 * Bad or partial chat-provider configuration refuses to boot with a clear
 * message naming only variables, journaled as v2.chat_provider_error. A valid
 * direct configuration passes that gate to the next boot refusal (the missing
 * database) and never prints or journals its key.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_URL_REQUIRED } from '../src/platform/db/db.ts';

const SERVER = resolve(import.meta.dirname, '../src/server.ts');
// The logger's own envelope (journalEntry in apps/ai/src/journal.ts); everything else on a line is a caller field.
const ENVELOPE = new Set(['ts', 'level', 'event', 'message', 'source', 'module', 'user_id', 'conversation_id', 'conversation_source', 'session_id', 'trace_id', 'span_id']);

interface BootResult {
  status: number | null;
  stderr: string;
  stdout: string;
  events: Array<{ event: string; [field: string]: unknown }>;
}

function boot(env: Record<string, string>): BootResult {
  const dir = mkdtempSync(join(tmpdir(), 'bob-boot-'));
  const journalPath = join(dir, 'journal.log');
  const tsxCli = fileURLToPath(import.meta.resolve('tsx/cli'));
  try {
    const result = spawnSync(process.execPath, [tsxCli, SERVER], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        // Empty, not deleted: dotenv never overrides a variable that is set.
        BOB_DATABASE_URL: '',
        BOB_PRODUCTION: '',
        BOB_TRACE_PAYLOAD: '',
        BOB_DEBUG: '',
        BOB_DEBUG_PAYLOAD: '',
        BOB_PROD_KEY_FINGERPRINT: '',
        BOB_DEV_KEY_FINGERPRINT: '',
        BOB_ALLOW_PROD_KEY: '',
        BOB_CHAT_PROVIDER: '',
        BOB_CHAT_MODEL: '',
        GEMINI_API_KEY: '',
        GOOGLE_VERTEX_PROJECT: '',
        GOOGLE_VERTEX_LOCATION: '',
        GOOGLE_VERTEX_API_KEY: '',
        GOOGLE_APPLICATION_CREDENTIALS: '',
        BOB_SELF_HOSTED_BASE_URL: '',
        BOB_SELF_HOSTED_API_KEY: '',
        BOB_V2_PORT: '0',
        BOB_V2_JOURNAL: journalPath,
        BOB_DEBUG_LOG: join(dir, 'debug.log'),
        ...env,
      },
    });
    const raw = existsSync(journalPath) ? readFileSync(journalPath, 'utf8').trim() : '';
    const events = raw ? raw.split('\n').map((line) => JSON.parse(line) as BootResult['events'][number]) : [];
    return { status: result.status, stderr: result.stderr, stdout: result.stdout, events };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('chat provider boot gate', () => {
  it('refuses google without GEMINI_API_KEY, naming the variable and journaling only the provider', () => {
    const result = boot({ BOB_CHAT_PROVIDER: 'google', BOB_CHAT_MODEL: 'gemini-2.5-flash' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GEMINI_API_KEY');
    const refused = result.events.filter((entry) => entry.event === 'v2.chat_provider_error');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ provider: 'google' });
    expect(Object.keys(refused[0] ?? {}).filter((key) => !ENVELOPE.has(key))).toEqual(['provider']);
    expect(result.events.map((entry) => entry.event)).not.toContain('v2.listening');
  }, 90_000);

  it('refuses vertex without GOOGLE_VERTEX_LOCATION', () => {
    const result = boot({ BOB_CHAT_PROVIDER: 'vertex', BOB_CHAT_MODEL: 'gemini-2.5-flash', GOOGLE_VERTEX_PROJECT: 'demo-project' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GOOGLE_VERTEX_LOCATION');
    expect(result.events.find((entry) => entry.event === 'v2.chat_provider_error')).toMatchObject({ provider: 'vertex' });
    expect(result.events.map((entry) => entry.event)).not.toContain('v2.listening');
  }, 90_000);

  it('refuses vertex with GOOGLE_VERTEX_API_KEY set and never echoes the key', () => {
    const key = 'synthetic-express-key-not-real';
    const result = boot({
      BOB_CHAT_PROVIDER: 'vertex',
      BOB_CHAT_MODEL: 'gemini-2.5-flash',
      GOOGLE_VERTEX_PROJECT: 'demo-project',
      GOOGLE_VERTEX_LOCATION: 'us-central1',
      GOOGLE_VERTEX_API_KEY: key,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GOOGLE_VERTEX_API_KEY');
    for (const output of [result.stderr, result.stdout, JSON.stringify(result.events)]) expect(output).not.toContain(key);
    expect(result.events.find((entry) => entry.event === 'v2.chat_provider_error')).toMatchObject({ provider: 'vertex' });
  }, 90_000);

  it('accepts a complete google config and reaches the next boot refusal without leaking the key', () => {
    const key = 'synthetic-gemini-key-not-real';
    const result = boot({ BOB_CHAT_PROVIDER: 'google', BOB_CHAT_MODEL: 'gemini-2.5-flash', GEMINI_API_KEY: key });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(DATABASE_URL_REQUIRED);
    expect(result.events.map((entry) => entry.event)).not.toContain('v2.chat_provider_error');
    for (const output of [result.stderr, result.stdout, JSON.stringify(result.events)]) expect(output).not.toContain(key);
  }, 90_000);

  it('refuses a self-hosted provider whose base URL has credentials, never echoing URL or key', () => {
    const key = 'synthetic-self-hosted-key-not-real';
    const result = boot({
      BOB_CHAT_PROVIDER: 'vllm',
      BOB_CHAT_MODEL: 'Qwen/Qwen3-8B',
      BOB_SELF_HOSTED_BASE_URL: ['https://user:not-a-real-password', 'example.test/v1'].join('@'),
      BOB_SELF_HOSTED_API_KEY: key,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('BOB_SELF_HOSTED_BASE_URL');
    for (const output of [result.stderr, result.stdout, JSON.stringify(result.events)]) {
      expect(output).not.toContain('not-a-real-password');
      expect(output).not.toContain('example.test');
      expect(output).not.toContain(key);
    }
    const refused = result.events.filter((entry) => entry.event === 'v2.chat_provider_error');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ provider: 'vllm' });
    expect(Object.keys(refused[0] ?? {}).filter((name) => !ENVELOPE.has(name))).toEqual(['provider']);
  }, 90_000);

  it('refuses a self-hosted provider without BOB_CHAT_MODEL', () => {
    const result = boot({
      BOB_CHAT_PROVIDER: 'trtllm',
      BOB_SELF_HOSTED_BASE_URL: 'http://localhost:8000/v1',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('BOB_CHAT_MODEL');
    expect(result.events.find((entry) => entry.event === 'v2.chat_provider_error')).toMatchObject({ provider: 'trtllm' });
  }, 90_000);

  it('accepts a complete self-hosted config, reaches the missing-database refusal and leaks nothing', () => {
    const key = 'synthetic-self-hosted-key-real-not';
    const result = boot({
      BOB_CHAT_PROVIDER: 'nim',
      BOB_CHAT_MODEL: 'Qwen/Qwen3-8B',
      BOB_SELF_HOSTED_BASE_URL: 'http://192.0.2.10:8000/v1',
      BOB_SELF_HOSTED_API_KEY: key,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(DATABASE_URL_REQUIRED);
    expect(result.events.map((entry) => entry.event)).not.toContain('v2.chat_provider_error');
    for (const output of [result.stderr, result.stdout, JSON.stringify(result.events)]) {
      expect(output).not.toContain('192.0.2.10');
      expect(output).not.toContain(key);
    }
  }, 90_000);
});

describe('journalChatProvider', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('journals the provider, model and which roles stay on the Gateway', async () => {
    vi.stubEnv('BOB_CHAT_PROVIDER', '');
    vi.stubEnv('BOB_CHAT_MODEL', '');
    vi.resetModules();
    const { setJournalSink } = await import('../src/platform/logger.ts');
    const { journalChatProvider } = await import('../src/startup.ts');
    const lines: Array<Record<string, unknown>> = [];
    setJournalSink((line) => lines.push(JSON.parse(line)));
    try {
      journalChatProvider();
    } finally {
      setJournalSink(null);
    }
    expect(lines).toEqual([expect.objectContaining({
      event: 'v2.chat_provider',
      provider: 'gateway',
      model: 'openai/gpt-4o',
      gateway_roles: 'speech,embeddings,eval_judge,memory_gate,picture_vet',
      follow_chat_roles: 'memory_extract,memory_judge,routine_summary',
    })]);
  });

  it('journals a self-hosted provider and model without its URL or key', async () => {
    const key = 'synthetic-self-hosted-key-not-real';
    vi.stubEnv('BOB_CHAT_PROVIDER', 'vllm');
    vi.stubEnv('BOB_CHAT_MODEL', 'Qwen/Qwen3-8B');
    vi.stubEnv('BOB_SELF_HOSTED_BASE_URL', 'http://192.0.2.10:8000/v1');
    vi.stubEnv('BOB_SELF_HOSTED_API_KEY', key);
    vi.resetModules();
    const { setJournalSink } = await import('../src/platform/logger.ts');
    const { journalChatProvider } = await import('../src/startup.ts');
    const lines: Array<Record<string, unknown>> = [];
    setJournalSink((line) => lines.push(JSON.parse(line)));
    try {
      journalChatProvider();
    } finally {
      setJournalSink(null);
    }
    expect(lines).toEqual([expect.objectContaining({
      event: 'v2.chat_provider',
      provider: 'vllm',
      model: 'Qwen/Qwen3-8B',
      gateway_roles: 'speech,embeddings,eval_judge,memory_gate,picture_vet',
      follow_chat_roles: 'memory_extract,memory_judge,routine_summary',
    })]);
    expect(JSON.stringify(lines)).not.toContain('192.0.2.10');
    expect(JSON.stringify(lines)).not.toContain(key);
  });
});
