// The inbound frame cap on the device WebSockets (platform/http/ws-frame-limit.ts): a frame over 16 KiB closes the
// socket 1009 before it is buffered, while every size the wire may legitimately carry still reaches its handler —
// a real hello, the real 44-target ui_catalog the Android box sends, and the largest legal BOB2 audio frame.
// The socket is unpaired (no token, no store): the assertions are about the ws layer, not the session's answers.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketExpress } from 'websocket-express';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppDeps } from '../../src/app-deps.ts';
import { WS_MAX_PAYLOAD_BYTES, webSocketFrameLimit } from '../../src/platform/http/ws-frame-limit.ts';
import { getDeviceSessions } from '../../src/voice/device-sessions.ts';
import { deviceSocketModule } from '../../src/voice/device-socket.ts';
import { AUDIO_HEADER_BYTES, AUDIO_PAYLOAD_LIMIT_BYTES, V2_VERSION } from '../../src/voice/protocol.ts';
import { boxCatalog, uiCatalogText } from '../support/box-catalog.ts';

const HELLO = JSON.stringify({
  v: 1, type: 'hello', id: 'hello_0123456789abcdef',
  payload: { format_id: 2, fw_version: '0.2.0', model: 'android', caps: ['device_control', 'os_settings', 'ui', 'selfie', 'scene', 'express', 'turn_timing'] },
});

/** A valid BOB2 uplink frame of `payloadBytes` (the parser's ceiling is AUDIO_PAYLOAD_LIMIT_BYTES). */
function audioFrame(payloadBytes: number): Buffer {
  const payload = Buffer.alloc(payloadBytes);
  const frame = Buffer.alloc(AUDIO_HEADER_BYTES + payload.length);
  frame.write('BOB2', 0, 'ascii');
  frame.writeUInt8(V2_VERSION, 4);
  frame.writeUInt8(1, 5);
  frame.writeUInt8(1, 6);
  frame.writeUInt8(1, 7);
  frame.writeUInt32BE(1, 8);
  frame.writeUInt32BE(0, 12);
  frame.writeUInt32BE(payload.length, 16);
  payload.copy(frame, AUDIO_HEADER_BYTES);
  return frame;
}

interface Client {
  socket: WebSocket;
  /** The next text message the server sent, as parsed JSON. */
  next(): Promise<Record<string, unknown>>;
  /** Resolves with the close code when the server closes this socket. */
  closed: Promise<number>;
}

describe('the inbound frame cap on the device socket', () => {
  let server: Server;
  let app: WebSocketExpress;

  const connect = (): Promise<Client> => new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/v2/cardputer`);
    const queue: Array<Record<string, unknown>> = [];
    const waiting: Array<(message: Record<string, unknown>) => void> = [];
    let closed: (code: number) => void = () => undefined;
    const closedPromise = new Promise<number>((done) => { closed = done; });
    socket.on('error', () => undefined);
    socket.on('message', (raw, isBinary) => {
      if (isBinary) return;
      const message = JSON.parse(raw.toString()) as Record<string, unknown>;
      const resume = waiting.shift();
      if (resume === undefined) queue.push(message);
      else resume(message);
    });
    socket.on('close', (code: number) => closed(code));
    socket.once('open', () => resolve({
      socket,
      next: () => new Promise<Record<string, unknown>>((done) => {
        const queued = queue.shift();
        if (queued !== undefined) done(queued);
        else waiting.push(done);
      }),
      closed: closedPromise,
    }));
    socket.once('error', reject);
  });

  beforeAll(async () => {
    app = new WebSocketExpress();
    deviceSocketModule.mount?.(app, {
      deviceSessions: getDeviceSessions(),
      // Reached only for a paired device; this file's socket is unpaired on purpose.
      getDb: async () => { throw new Error('no store in this test'); },
    } as unknown as AppDeps);
    server = app.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('caps every route the app serves at 16 KiB', () => {
    expect(webSocketFrameLimit(app)).toBe(WS_MAX_PAYLOAD_BYTES);
    expect(WS_MAX_PAYLOAD_BYTES).toBeGreaterThanOrEqual(8 * 1024);
  });

  it('closes one byte over the cap with 1009, before the handler sees it', async () => {
    const { socket, closed } = await connect();
    socket.send('x'.repeat(WS_MAX_PAYLOAD_BYTES + 1));
    await expect(closed).resolves.toBe(1009);
  });

  it('takes the largest legal control message (16 KiB exactly) and answers it', async () => {
    const { socket, next, closed } = await connect();
    socket.send('x'.repeat(WS_MAX_PAYLOAD_BYTES));
    const error = await next();
    expect(error).toMatchObject({ type: 'error', payload: { code: 'FRAME_TOO_LARGE' } });
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close(1000);
    await expect(closed).resolves.toBe(1000);
  });

  it('takes a real hello, the box\'s real ui_catalog and the largest BOB2 audio frame', async () => {
    const catalog = uiCatalogText(boxCatalog());
    expect(Buffer.byteLength(catalog)).toBeGreaterThan(4 * 1024);
    const { socket, next, closed } = await connect();
    socket.send(HELLO);
    expect(await next()).toMatchObject({ type: 'pairing_required' });
    // The 44-target catalog parses (an oversized or malformed frame would answer FRAME_TOO_LARGE/BAD_MESSAGE); only
    // the unpaired session refuses it.
    socket.send(catalog);
    expect(await next()).toMatchObject({ type: 'error', payload: { code: 'UNPAIRED' } });
    // The largest legal audio frame reaches the audio handler (STATE_VIOLATION: this socket is not capturing).
    socket.send(audioFrame(AUDIO_PAYLOAD_LIMIT_BYTES));
    expect(await next()).toMatchObject({ type: 'error', payload: { code: 'STATE_VIOLATION' } });
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close(1000);
    await expect(closed).resolves.toBe(1000);
  });
});
