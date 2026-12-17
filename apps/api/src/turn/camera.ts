/**
 * Camera off: a Bob OS box whose camera is held off (its Camera switch, or privacy) as one short context sentence.
 * Trigger: turn/device-agent.ts deviceToolSet, while it builds a device turn's per-turn context.
 * Steps: 1. read camera_off from the box's last device_state (voice/session-handlers.ts handleDeviceState).
 * Outcome: while it is true the turn offers no take_selfie (voice/tool-providers.ts) and this sentence lets Bob say why,
 *   in his own words; null otherwise. It rides after the cached prefix, so that prefix stays byte-stable.
 * Journal: none (v2.device_state carries the boolean).
 */
import type { SessionDto } from '../voice/protocol.ts';

export const CAMERA_OFF_NOTE = "This Bob box's camera is turned off right now, so you can't take a photo or selfie. "
  + 'If asked for one, say kindly that the camera is off.';

/** The camera-off sentence, or null while the box's camera may run (or it never said). */
export function cameraOffNote(session: SessionDto): string | null {
  return session.deviceState?.camera_off === true ? CAMERA_OFF_NOTE : null;
}
