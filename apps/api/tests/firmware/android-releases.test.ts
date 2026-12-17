/** The Bob box release source (firmware/android-releases.ts) against Supabase Storage REST, mocked at the fetch seam. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidReleaseError, androidReleasesFromEnv } from '../../src/firmware/android-releases.ts';

const SUPABASE = 'http://supabase.test';
const LAN = 'http://192.168.1.20:54321';
const KEY = 'test-only-service-key';
const RELEASE = { version_code: 4, version_name: '0.2.0', size: 1234, sha256: 'a'.repeat(64), path: '4/bob-box-0.2.0.apk', notes: 'Bob got faster.' };

interface Call { url: string; method: string; headers: Record<string, string>; body: string | undefined }

let calls: Call[] = [];
let reply: (call: Call) => Response | Promise<Response> = () => json(RELEASE);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const source = (env: Record<string, string> = {}): NonNullable<ReturnType<typeof androidReleasesFromEnv>> => {
  const releases = androidReleasesFromEnv({ SUPABASE_URL: SUPABASE, SUPABASE_SECRET_KEY: KEY, ...env });
  if (releases === null) throw new Error('expected a configured release source');
  return releases;
};

const failure = async (promise: Promise<unknown>): Promise<{ reason: string; status: number }> => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(AndroidReleaseError);
  const { reason, status } = error as AndroidReleaseError;
  return { reason, status };
};

beforeEach(() => {
  calls = [];
  reply = () => json(RELEASE);
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const call = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    return reply(call);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('android release source', () => {
  it('reads channels/<channel>.json from the private bucket with the server key', async () => {
    await expect(source().latest('stable')).resolves.toEqual(RELEASE);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: `${SUPABASE}/storage/v1/object/android-releases/channels/stable.json`, method: 'GET' });
    expect(calls[0]?.headers).toMatchObject({ apikey: KEY, authorization: `Bearer ${KEY}` });
  });

  it('caches each channel for 60 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const releases = source();
    await releases.latest('stable');
    await releases.latest('stable');
    expect(calls).toHaveLength(1);
    await releases.latest('beta');
    expect(calls.map((call) => call.url.split('/').pop())).toEqual(['stable.json', 'beta.json']);
    vi.setSystemTime(1_000_000 + 59_999);
    await releases.latest('stable');
    expect(calls).toHaveLength(2);
    vi.setSystemTime(1_000_000 + 60_000);
    await releases.latest('stable');
    expect(calls).toHaveLength(3);
  });

  it('answers null for a channel with no file (Storage NoSuchKey, as 400 or 404) and caches that too', async () => {
    reply = () => json({ statusCode: '404', error: 'not_found', message: 'Object not found', code: 'NoSuchKey' }, 400);
    const releases = source();
    await expect(releases.latest('dev')).resolves.toBeNull();
    await expect(releases.latest('dev')).resolves.toBeNull();
    expect(calls).toHaveLength(1);
    reply = () => json({ statusCode: '404', error: 'not_found' }, 404);
    await expect(source().latest('dev')).resolves.toBeNull();
  });

  it('treats a missing bucket as a storage failure, not an empty channel', async () => {
    reply = () => json({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found', code: 'NoSuchBucket' }, 400);
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'storage_failed', status: 400 });
  });

  it('rejects a channel file off the schema, and does not cache the rejection', async () => {
    const releases = source();
    const bad: unknown[] = [
      { ...RELEASE, extra: true },
      { ...RELEASE, sha256: 'A'.repeat(64) },
      { ...RELEASE, sha256: 'a'.repeat(63) },
      { ...RELEASE, version_code: -1 },
      { ...RELEASE, version_code: 4.5 },
      { ...RELEASE, size: 0 },
      { ...RELEASE, notes: 'x'.repeat(501) },
      { ...RELEASE, path: 'channels/stable.json' },
      { ...RELEASE, path: '5/bob-box-0.2.0.apk' },
      { ...RELEASE, version_name: '../0.2.0', path: '4/bob-box-../0.2.0.apk' },
      Object.fromEntries(Object.entries(RELEASE).filter(([key]) => key !== 'notes')),
      'not json at all',
    ];
    for (const body of bad) {
      reply = () => (typeof body === 'string' ? new Response(body, { status: 200 }) : json(body));
      expect(await failure(releases.latest('stable'))).toEqual({ reason: 'invalid_channel_file', status: 200 });
    }
    reply = () => json(RELEASE);
    await expect(releases.latest('stable')).resolves.toEqual(RELEASE);
  });

  it('fails as storage_failed on a storage error or an unreachable store', async () => {
    reply = () => json({ error: 'boom' }, 500);
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'storage_failed', status: 500 });
    reply = () => json({ statusCode: '403', error: 'Unauthorized' }, 400);
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'storage_failed', status: 400 });
    reply = () => {
      throw new TypeError('fetch failed');
    };
    expect(await failure(source().latest('stable'))).toEqual({ reason: 'storage_failed', status: 0 });
  });

  it('signs the APK path for 15 minutes and returns it on the address devices reach', async () => {
    reply = () => json({ signedURL: '/object/sign/android-releases/4/bob-box-0.2.0.apk?token=signed' });
    await expect(source().signedUrl(RELEASE)).resolves.toBe(
      `${SUPABASE}/storage/v1/object/sign/android-releases/4/bob-box-0.2.0.apk?token=signed`,
    );
    expect(calls[0]).toMatchObject({ url: `${SUPABASE}/storage/v1/object/sign/android-releases/4/bob-box-0.2.0.apk`, method: 'POST' });
    expect(calls[0]?.headers).toMatchObject({ apikey: KEY, authorization: `Bearer ${KEY}`, 'content-type': 'application/json' });
    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({ expiresIn: 900 });

    await expect(source({ BOB_PUBLIC_SUPABASE_URL: LAN }).signedUrl(RELEASE)).resolves.toBe(
      `${LAN}/storage/v1/object/sign/android-releases/4/bob-box-0.2.0.apk?token=signed`,
    );
    expect(calls[1]?.url.startsWith(`${SUPABASE}/`)).toBe(true);
  });

  it('fails as storage_failed when signing fails or answers without a signed URL', async () => {
    reply = () => json({ error: 'nope' }, 400);
    expect(await failure(source().signedUrl(RELEASE))).toEqual({ reason: 'storage_failed', status: 400 });
    reply = () => json({ url: 'elsewhere' });
    expect(await failure(source().signedUrl(RELEASE))).toEqual({ reason: 'storage_failed', status: 200 });
  });

  it('is configured only by SUPABASE_URL plus SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY', async () => {
    expect(androidReleasesFromEnv({})).toBeNull();
    expect(androidReleasesFromEnv({ SUPABASE_URL: SUPABASE })).toBeNull();
    expect(androidReleasesFromEnv({ SUPABASE_SECRET_KEY: KEY })).toBeNull();
    expect(androidReleasesFromEnv({ SUPABASE_URL: SUPABASE, SUPABASE_SECRET_KEY: '' })).toBeNull();
    expect(calls).toHaveLength(0);
    const viaServiceRole = androidReleasesFromEnv({ SUPABASE_URL: `${SUPABASE}/`, SUPABASE_SERVICE_ROLE_KEY: 'role-key' });
    await viaServiceRole?.latest('stable');
    expect(calls[0]?.url).toBe(`${SUPABASE}/storage/v1/object/android-releases/channels/stable.json`);
    expect(calls[0]?.headers).toMatchObject({ apikey: 'role-key', authorization: 'Bearer role-key' });
  });
});
