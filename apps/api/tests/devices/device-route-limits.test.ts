// The per-IP bucket every device HTTP route carries (platform/http/rate-limit.ts): a normal request reaches the
// route, a burst over the limit is refused before the device-token lookup runs, and each refusal writes exactly one
// journal line with the route and a hashed address (never a header, a body, a photo or a token).
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDiagnosticsRouter } from '../../src/devices/diagnostics-http.ts';
import { createMirrorRouter } from '../../src/devices/mirror-http.ts';
import { createSelfieRouter } from '../../src/devices/selfie-http.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

/** The limit the test mounts: one normal request, then the second request is already the burst. */
const PER_MINUTE = 1;

describe('the device routes\' per-IP rate limit', () => {
  let server: Server;
  let base = '';
  let journal: Array<Record<string, unknown>> = [];
  // No bearer is sent, so authentication refuses with 401 before any store read: the limit is what this file measures.
  const getDb = async (): Promise<Db> => ({}) as Db;
  const post = (path: string, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}${path}`, { method: 'POST', headers, body: '{}' });
  const limited = (): Array<Record<string, unknown>> => journal.filter((line) => line.event === 'v2.rate_limited');

  beforeAll(async () => {
    const app = express();
    app.use('/v2/device/selfie', createSelfieRouter({ getDb, events: { publish: () => undefined }, perMinute: PER_MINUTE }));
    app.use('/v2/device/mirror', createMirrorRouter({ getDb, perMinute: PER_MINUTE }));
    app.use('/v2/device/diagnostics', createDiagnosticsRouter({ getDb, perMinute: PER_MINUTE }));
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    journal = [];
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
  });
  afterEach(() => {
    setJournalSink(null);
    vi.unstubAllEnvs();
  });

  it('lets the normal request reach its route, then answers 429 for the burst, one line per route', async () => {
    for (const path of ['/v2/device/mirror/frame', '/v2/device/diagnostics']) {
      expect((await post(path)).status).toBe(401);
      const refused = await post(path);
      expect(refused.status).toBe(429);
      expect(await refused.json()).toEqual({ error: { code: 'rate_limited' } });
    }
    expect(limited().map((line) => line.route)).toEqual([
      '/v2/device/mirror/frame', '/v2/device/diagnostics',
    ]);
    // ids only: no header, body, token or photo text ever reaches the line.
    for (const line of limited()) {
      expect(line).toMatchObject({ event: 'v2.rate_limited', level: 'info', module: 'platform' });
      expect(String(line.ip_hash)).toMatch(/^[0-9a-f]{8}$/);
    }
    expect(JSON.stringify(journal)).not.toContain('Bearer');
  });

  it('refuses the selfie upload at the same bucket as its mint, before the bearer check', async () => {
    expect((await post('/v2/device/selfie/selfie_00000000000000000000')).status).toBe(401);
    expect((await post('/v2/device/selfie')).status).toBe(429);
    expect(limited()).toEqual([expect.objectContaining({ route: '/v2/device/selfie' })]);
  });

  it('keeps one bucket per address, so a second device behind another address is not refused', async () => {
    vi.stubEnv('BOB_CLIENT_IP_HEADER', 'x-forwarded-for');
    expect((await post('/v2/device/mirror/frame', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(401);
    expect((await post('/v2/device/mirror/frame', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(429);
    expect((await post('/v2/device/mirror/frame', { 'x-forwarded-for': '198.51.100.9' })).status).toBe(401);
    expect(limited()).toEqual([expect.objectContaining({ route: '/v2/device/mirror/frame' })]);
  });
});
