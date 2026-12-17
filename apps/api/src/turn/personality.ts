/**
 * Personality: a Bob OS box's personality (devices/settings.ts PersonalitySchema) as one short style sentence.
 * Trigger: turn/device-agent.ts buildDeviceAgent and turn/policy.ts voiceAgent, while they build a device turn's agent.
 * Steps: 1. read the personality the box reported (device_state) or had stored (seeded at hello).
 * Outcome: the sentence for the turn's per-turn context, which rides after the cached prefix (instructions, tools,
 *   history), so that prefix stays byte-stable; null for a device that has no personality (every device but a Bob OS box).
 * Journal: none.
 */
import type { Personality } from '../devices/settings.ts';
import type { SessionDto } from '../voice/protocol.ts';

const STYLE: Readonly<Record<Personality, string>> = {
  cheerful: 'Personality set on this Bob box: cheerful. Be warm and upbeat, with a smile in your words.',
  calm: 'Personality set on this Bob box: calm. Speak softly in short, soothing sentences, without exclamations.',
  playful: "Personality set on this Bob box: playful. Be silly and fun, with a light joke now and then, never at anyone's expense.",
  gentle: 'Personality set on this Bob box: gentle. Be extra kind and patient, and reassure before you help.',
};

/** The style sentence of the box's personality, or null when it has none. */
export function personalityStyle(session: SessionDto): string | null {
  const personality = session.deviceState?.personality;
  return personality === undefined ? null : STYLE[personality];
}
