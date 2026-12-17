/**
 * The inbound frame cap every device WebSocket shares. websocket-express 4.1 builds one `ws.WebSocketServer` for
 * all its routes with ws's default `maxPayload` of 100 MiB and exposes no option, so the cap is written onto that
 * server's options at mount time, before the first upgrade; ws reads it for every receiver it builds.
 *
 * Why this size: the largest legal control message is UI_CATALOG_LIMIT_BYTES (6 KiB, voice/protocol.ts) and the
 * largest audio frame is 20 header bytes + 4096 payload (AUDIO_PAYLOAD_LIMIT_BYTES), so 16 KiB accepts every frame
 * both sockets may carry with room to spare and refuses an accidental megabyte before it is buffered. A frame over
 * the cap closes the socket with code 1009 (message too big); the existing close/error journal lines record it,
 * with no frame content. Below the cap nothing changes: an oversized audio frame still fails as FRAME_TOO_LARGE and
 * an oversized control message still fails as FRAME_TOO_LARGE / `too_large` in the handler.
 */
import type { WebSocketExpress } from 'websocket-express';

/** Every inbound device WebSocket frame may be at most this many bytes (see the file comment for the margin). */
export const WS_MAX_PAYLOAD_BYTES = 16 * 1024;

/** The private part of a websocket-express app that owns the one ws server (not in its public typings). */
interface AppWithWsServer {
  wsServer?: { options?: { maxPayload?: number } };
}

/**
 * Caps every websocket-express route of `app` (the voice socket and the control socket share its one ws server).
 * Call it in an `ApiModule.mount` so it runs before the first upgrade; a second call with the same value is a
 * no-op. Throws rather than running uncapped when the app does not expose the server, because a 100 MiB default
 * is exactly what this exists to replace.
 */
export function capWebSocketFrames(app: WebSocketExpress, bytes: number = WS_MAX_PAYLOAD_BYTES): void {
  const server = (app as unknown as AppWithWsServer).wsServer;
  if (server?.options === undefined) throw new Error('websocket-express exposed no ws server to cap');
  server.options.maxPayload = bytes;
}

/** The cap currently applied to `app`'s routes: for a wiring test, never for production logic. */
export function webSocketFrameLimit(app: WebSocketExpress): number | undefined {
  return (app as unknown as AppWithWsServer).wsServer?.options?.maxPayload;
}
