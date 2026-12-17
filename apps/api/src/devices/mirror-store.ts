/**
 * The live mirror's one frame per Bob box (row 15.2): the latest JPEG a box POSTed to /v2/device/mirror/frame, in
 * memory like the device sessions themselves (one server process), read by GET /api/devices/:id/mirror/frame for its
 * owner. Latest wins, so a queue never builds up and a slow reader only ever sees the newest picture; a frame older
 * than MIRROR_FRAME_TTL_MS is dropped, never served, and forgotten on a stop or a revoke. Nothing here is journaled
 * or written to disk: a restart forgets every frame.
 *
 * A frame is keyed by device id and remembers the account that posted it, so another account's read finds nothing.
 * Every write sweeps the frames of other boxes that have expired, so a box that goes away leaves no picture behind.
 */

/** How long a frame stays readable: at 1 fps, four more frames arrive before this one would vanish. */
export const MIRROR_FRAME_TTL_MS = 5_000;

export interface MirrorFrame {
  /** The JPEG bytes as posted (at most the upload route's 1 MiB cap). */
  bytes: Buffer;
  /** When the box posted it (epoch ms). */
  at: number;
  /** A server counter that only rises: the web's ETag, so an unchanged frame answers 304. */
  seq: number;
}

interface StoredFrame extends MirrorFrame {
  userId: string;
}

const frames = new Map<string, StoredFrame>();
let lastSeq = 0;

const expired = (frame: StoredFrame, now: number): boolean => frame.at + MIRROR_FRAME_TTL_MS <= now;

/** Keeps a box's newest frame in place of its last one; answers the frame's seq for the owner's poll. */
export function putMirrorFrame(device: { userId: string; deviceId: string }, jpeg: Buffer, now = Date.now()): number {
  for (const [id, other] of frames) if (expired(other, now)) frames.delete(id);
  lastSeq += 1;
  frames.set(device.deviceId, { ...device, bytes: jpeg, at: now, seq: lastSeq });
  return lastSeq;
}

/** The box's live frame as this account sees it; null when there is none, it expired, or it is another account's. */
export function latestMirrorFrame(userId: string, deviceId: string, now = Date.now()): MirrorFrame | null {
  const frame = frames.get(deviceId);
  if (frame === undefined || frame.userId !== userId) return null;
  if (expired(frame, now)) {
    frames.delete(deviceId);
    return null;
  }
  return { bytes: frame.bytes, at: frame.at, seq: frame.seq };
}

/** Drops a box's frame: the mirror stopped, or the device was revoked. */
export function forgetMirrorFrame(deviceId: string): void {
  frames.delete(deviceId);
}

/** Test seam: forgets every frame. */
export function resetMirrorFrames(): void {
  frames.clear();
  lastSeq = 0;
}
