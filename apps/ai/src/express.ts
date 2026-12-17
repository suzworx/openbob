/**
 * The wire vocabulary of `express` and the Bob box ui risk rule, kept free of
 * imports so the protocol can share them without loading the agent layer
 * (@bob/ai/express).
 */
/** Bob's feelings the device can show (the firmware's emotion table, in its order). */
export const EXPRESS_EMOTIONS = [
  'idle', 'listening', 'thinking', 'speaking', 'sleeping', 'waking_up', 'hello', 'updating', 'offline', 'error',
  'success', 'failed', 'happy', 'joyful', 'laughing', 'love', 'grateful', 'proud', 'playful', 'excited',
  'celebrating', 'relieved', 'calm', 'cool', 'curious', 'surprised', 'amazed', 'confused', 'skeptical', 'focused',
  'idea', 'sad', 'crying', 'worried', 'scared', 'grumpy', 'annoyed', 'embarrassed', 'shy', 'bored', 'sleepy',
  'dizzy', 'sick', 'apologetic', 'alarm', 'music', 'reminder',
] as const;
export type ExpressEmotion = (typeof EXPRESS_EMOTIONS)[number];
export const EXPRESS_DEFAULT_SECONDS = 6;
export const EXPRESS_MAX_SECONDS = 15;

/** none: act at once; confirm: confirm card, act on a yes or a tap; touch_only: voice never acts, only a tap. */
export type UiRisk = 'none' | 'confirm' | 'touch_only';

/** The one rule for how a Bob box target acts on `value`: its value_risk entry when listed, else its own risk, else
 *  none. The value is matched trimmed and lowercased, as the box's token() reads it ("Off", " off " are `off`). */
export function riskFor(
  target: { readonly risk?: 'confirm'; readonly value_risk?: Readonly<Record<string, UiRisk>> },
  value: string | undefined,
): UiRisk {
  const key = value?.trim().toLowerCase();
  const map = target.value_risk;
  const listed = key !== undefined && map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;
  return listed ?? target.risk ?? 'none';
}
