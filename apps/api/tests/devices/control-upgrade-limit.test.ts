// The /v2/device/control upgrade's per-IP bucket (devices/control/socket.ts): a burst of upgrade attempts from one
// address is refused 429 before the device-token lookup runs, with one journal line (route and hashed address only).
// No bearer is sent, so each allowed attempt is the ordinary 401; the store is never read.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketExpress } from 'websocket-express';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppDeps } from '../../src/app-deps.ts';
import { CONTROL_UPGRADES_PER_MINUTE, controlSocketModule } from '../../src/devices/control/socket.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

describe('the control socket upgrade limit', () => {
  let server: Server;
  let base = '';

  /** The HTTP status the upgrade was refused with. */
  const attempt = (): Promise<number> => new Promise((resolve, reject) => {
    const socket = new WebSocket(`${base}/v2/device/control`);
    socket.on('error', () => undefined);
    socket.once('unexpected-response', (request, response) => {
      resolve(response.statusCode ?? 0);
      request.destroy();
    });
    socket.once('open', () => { socket.close(); reject(new Error('the upgrade was accepted without a token')); });
  });

  beforeAll(async () => {
    const app = new WebSocketExpress();
    controlSocketModule.mount?.(app, { getDb: async () => ({}) as Db } as unknown as AppDeps);
    server = app.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('lets the normal attempts answer 401, then refuses the burst with 429 and one line', async () => {
    const journal: Array<Record<string, unknown>> = [];
    setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
    try {
      const statuses: number[] = [];
      for (let index = 0; index <= CONTROL_UPGRADES_PER_MINUTE; index += 1) statuses.push(await attempt());
      expect(statuses.slice(0, CONTROL_UPGRADES_PER_MINUTE).every((status) => status === 401)).toBe(true);
      expect(statuses.at(-1)).toBe(429);
      expect(journal.filter((line) => line.event === 'v2.rate_limited')).toEqual([
        expect.objectContaining({ route: '/v2/device/control', module: 'devices' }),
      ]);
      expect(JSON.stringify(journal)).not.toContain('Bearer');
    } finally {
      setJournalSink(null);
    }
  });
});
