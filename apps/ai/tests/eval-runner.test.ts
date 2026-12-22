import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runEvalSuite } from '../evals/eval-runner.ts';
import { keyFingerprint } from '../src/key-guard.ts';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const ENV_KEYS = [
  'BOB_EVAL_BACKEND',
  'BRAINTRUST_API_KEY',
  'BRAINTRUST_APP_URL',
  'BRAINTRUST_ORG_NAME',
  'AI_GATEWAY_API_KEY',
  'BOB_PROD_KEY_FINGERPRINT',
  'BOB_ALLOW_PROD_KEY',
  'BOB_SYSTEM_TEST',
] as const;

interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  body: unknown;
}

const savedEnv = new Map<string, string | undefined>();
let server: Server;
let appUrl = '';
let requests: RecordedRequest[] = [];
let rows: Array<Record<string, unknown>> = [];
let logsStatus = 200;

function resetRecorded(): void {
  requests = [];
  rows = [];
  logsStatus = 200;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => resolve(body));
  });
}

function sendJson(response: ServerResponse, value: unknown, status = 200): void {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(value));
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const bodyText = await readBody(request);
  const body = bodyText === '' ? undefined : (JSON.parse(bodyText) as Record<string, unknown>);
  requests.push({
    method: request.method ?? '',
    url: request.url ?? '',
    authorization: request.headers.authorization,
    body,
  });
  if (request.url === '/api/apikey/login') {
    sendJson(response, {
      org_info: [{ id: 'org-test', name: 'test-org', api_url: appUrl, git_metadata: { collect: 'all' } }],
    });
    return;
  }
  if (request.url === '/api/experiment/register') {
    const experimentName = String(body?.experiment_name ?? '');
    const projectName = String(body?.project_name ?? '');
    sendJson(response, {
      project: { id: `proj-${projectName}`, name: projectName },
      experiment: { id: `exp-${experimentName}`, name: experimentName, created: new Date().toISOString() },
    });
    return;
  }
  if (request.url === '/logs3') {
    if (logsStatus !== 200) {
      sendJson(response, { error: 'forbidden' }, logsStatus);
      return;
    }
    rows.push(...((body as { rows?: Array<Record<string, unknown>> } | undefined)?.rows ?? []));
    sendJson(response, {});
    return;
  }
  sendJson(response, {});
}

beforeAll(async () => {
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
  server = createServer((request, response) => {
    void handle(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fake Braintrust server did not bind a TCP port');
  appUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

beforeEach(() => {
  resetRecorded();
  for (const key of ENV_KEYS) delete process.env[key];
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

interface SmallInput {
  prompt: string;
}

interface SmallExpected {
  answer: string;
}

function smallSuite(options: { onTask?: () => void } = {}) {
  return {
    experimentName: 'fake-synthetic-suite',
    data: [
      { input: { prompt: 'synthetic one' }, expected: { answer: 'one' }, metadata: { fixture: 'row-1' } },
      { input: { prompt: 'synthetic two' }, expected: { answer: 'two' } },
    ],
    task: async (input: SmallInput): Promise<{ reply: string }> => {
      options.onTask?.();
      return { reply: `reply to ${input.prompt}` };
    },
    scores: [
      ({ output, expected }: { output: { reply: string }; expected?: SmallExpected }) => [
        { name: 'exact', score: output.reply.includes(expected?.answer ?? '') ? 1 : 0 },
        { name: 'not-applicable', score: null },
      ],
      ({ input }: { input: SmallInput }) =>
        input.prompt === 'synthetic two' ? null : { name: 'alwaysZero', score: 0 },
    ],
  };
}

function setBraintrustEnv(): void {
  process.env.BOB_EVAL_BACKEND = 'braintrust';
  process.env.BRAINTRUST_API_KEY = 'fake-key';
  process.env.BRAINTRUST_APP_URL = appUrl;
}

describe('eval-runner local mode', () => {
  it('is the default and makes no network call even when a Braintrust key is present', async () => {
    process.env.BRAINTRUST_API_KEY = 'fake-key';
    process.env.BRAINTRUST_APP_URL = appUrl;
    let calls = 0;
    await runEvalSuite(smallSuite({ onTask: () => { calls += 1; } }));
    expect(calls).toBe(2);
    expect(requests).toEqual([]);
    expect(console.log).toHaveBeenCalledWith('experiment fake-synthetic-suite (local, not uploaded): 2 items');
    expect(console.log).toHaveBeenCalledWith('  exact: mean 1.000 over 2');
    expect(console.log).toHaveBeenCalledWith('  alwaysZero: mean 0.000 over 1');
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('not-applicable'));
  });

  it('chooses local mode explicitly with BOB_EVAL_BACKEND=local', async () => {
    process.env.BOB_EVAL_BACKEND = 'local';
    await runEvalSuite(smallSuite());
    expect(requests).toEqual([]);
  });

  it('refuses the production gateway key before running or uploading', async () => {
    const productionKey = 'prod-key-for-tests-only';
    setBraintrustEnv();
    process.env.AI_GATEWAY_API_KEY = productionKey;
    process.env.BOB_PROD_KEY_FINGERPRINT = keyFingerprint(productionKey);
    let calls = 0;
    await expect(runEvalSuite(smallSuite({ onTask: () => { calls += 1; } }))).rejects.toThrow(/production key/);
    expect(calls).toBe(0);
    expect(requests).toEqual([]);
  });
});

describe('eval-runner Braintrust backend', () => {
  it('uploads the experiment rows with input, output, expected, metadata and only non-null scores', async () => {
    setBraintrustEnv();
    await runEvalSuite(smallSuite());
    const login = requests.find((request) => request.url === '/api/apikey/login');
    expect(login).toBeDefined();
    expect(login?.authorization).toBe('Bearer fake-key');
    const registrations = requests.filter((request) => request.url === '/api/experiment/register');
    expect(registrations).toHaveLength(1);
    const registrationBody = registrations[0]?.body as Record<string, unknown> | undefined;
    expect(registrationBody).toMatchObject({ project_name: 'openbob', experiment_name: 'fake-synthetic-suite' });
    // The org login allows all git metadata; the runner must still cap repo_info to commit/branch/dirty.
    const registerJson = JSON.stringify(registrationBody ?? {});
    expect(registerJson).not.toMatch(/author_name|author_email|commit_message/);
    const repoInfo = registrationBody?.repo_info as Record<string, unknown> | undefined;
    expect(repoInfo).toBeDefined();
    expect(Object.keys(repoInfo ?? {}).every((key) => ['commit', 'branch', 'dirty'].includes(key))).toBe(true);
    expect(console.log).toHaveBeenCalledWith('experiment fake-synthetic-suite (local results, Braintrust upload not confirmed): 2 items');
    expect(console.log).toHaveBeenCalledWith('experiment fake-synthetic-suite (Braintrust, uploaded): 2 items');
    expect(rows).toHaveLength(2);
    const byInput = new Map(rows.map((row) => [JSON.stringify(row.input), row]));
    const first = byInput.get(JSON.stringify({ prompt: 'synthetic one' }));
    expect(first).toMatchObject({
      input: { prompt: 'synthetic one' },
      output: { reply: 'reply to synthetic one' },
      expected: { answer: 'one' },
      metadata: { fixture: 'row-1' },
      scores: { exact: 1, alwaysZero: 0 },
      experiment_id: 'exp-fake-synthetic-suite',
      span_attributes: { type: 'eval' },
    });
    expect(Object.keys(first?.scores as Record<string, unknown>)).toEqual(['exact', 'alwaysZero']);
    expect(first?.scores).not.toHaveProperty('not-applicable');
    const second = byInput.get(JSON.stringify({ prompt: 'synthetic two' }));
    expect(second).toMatchObject({
      input: { prompt: 'synthetic two' },
      output: { reply: 'reply to synthetic two' },
      expected: { answer: 'two' },
      scores: { exact: 1 },
      experiment_id: 'exp-fake-synthetic-suite',
    });
    expect(second).not.toHaveProperty('metadata');
    expect(second?.scores).not.toHaveProperty('alwaysZero');
  });

  it('rejects and keeps the local summary when /logs3 fails instead of reporting uploaded', async () => {
    setBraintrustEnv();
    logsStatus = 403;
    let error: Error | undefined;
    try {
      await runEvalSuite(smallSuite());
    } catch (caught) {
      error = caught as Error;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toMatch(/Braintrust upload failed/);
    expect(error?.message).not.toContain('fake-key');
    expect(error?.message).not.toContain('synthetic one');
    expect(error?.message).not.toContain('reply to');
    expect(rows).toEqual([]);
    expect(console.log).toHaveBeenCalledWith('  exact: mean 1.000 over 2');
    expect(console.log).toHaveBeenCalledWith('experiment fake-synthetic-suite (local results, Braintrust upload not confirmed): 2 items');
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('Braintrust, uploaded'));
  });

  it('fails clearly and runs nothing when the backend is on without BRAINTRUST_API_KEY', async () => {
    process.env.BOB_EVAL_BACKEND = 'braintrust';
    process.env.BRAINTRUST_APP_URL = appUrl;
    let calls = 0;
    await expect(runEvalSuite(smallSuite({ onTask: () => { calls += 1; } }))).rejects.toThrow(
      'BOB_EVAL_BACKEND=braintrust requires BRAINTRUST_API_KEY; unset BOB_EVAL_BACKEND to run locally without uploading',
    );
    expect(calls).toBe(0);
    expect(requests).toEqual([]);
  });

  it('fails clearly on an unknown BOB_EVAL_BACKEND instead of falling back to local', async () => {
    process.env.BOB_EVAL_BACKEND = 'somewhere-else';
    await expect(runEvalSuite(smallSuite())).rejects.toThrow(/BOB_EVAL_BACKEND must be local or braintrust, got "somewhere-else"/);
    expect(requests).toEqual([]);
  });
});

describe('eval-only dependency isolation', () => {
  it('keeps the SDK a devDependency marked dev in the lockfile, omitted by the Docker image, and out of runtime imports', () => {
    const manifest = JSON.parse(readFileSync(join(REPO, 'apps/ai/package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(manifest.devDependencies?.braintrust).toBeDefined();
    expect(manifest.dependencies?.braintrust).toBeUndefined();
    const lock = JSON.parse(readFileSync(join(REPO, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { dev?: boolean; dependencies?: Record<string, string> }>;
    };
    expect(lock.packages['node_modules/braintrust']?.dev).toBe(true);
    const dockerfile = readFileSync(join(REPO, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/npm ci --omit=dev --workspace @bob\/api --workspace @bob\/ai/);
    const runtimeImport = /(?:from\s+|import\()\s*['"]braintrust['"]/;
    for (const root of ['apps/ai/src', 'apps/api/src']) {
      const files = readdirSync(join(REPO, root), { recursive: true, encoding: 'utf8' }).filter((file) => /\.(?:ts|tsx)$/.test(file));
      const offenders = files.filter((file) => runtimeImport.test(readFileSync(join(REPO, root, file), 'utf8')));
      expect(offenders, root).toEqual([]);
    }
    const runner = readFileSync(join(REPO, 'apps/ai/evals/eval-runner.ts'), 'utf8');
    expect(runner).not.toMatch(/^import .*braintrust/m);
    expect(runner).toMatch(/await import\(['"]braintrust['"]\)/);
  });

  it('keeps the vendor name out of telemetry code', () => {
    const files = readdirSync(join(REPO, 'apps/ai/src'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /telemetry.*\.ts$/.test(file))
      .map((file) => join(REPO, 'apps/ai/src', file));
    const apiFiles = readdirSync(join(REPO, 'apps/api/src/platform/observability'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.ts$/.test(file))
      .map((file) => join(REPO, 'apps/api/src/platform/observability', file));
    const offenders = [...files, ...apiFiles].filter((file) => /braintrust/i.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
