// The Android Bob box (apps/android) sends these control messages. Its JVM test writes them to
// apps/android/app/src/test/resources/wire/ and checks they stay what it sends; this test checks the
// server still accepts every one, so a protocol change that would strand the Portal fails here.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONTROL_LIMIT_BYTES, parseClientControl, ServerControlDtoSchema } from '../../src/voice/protocol.ts';

const dir = fileURLToPath(new URL('../../../android/app/src/test/resources/wire/', import.meta.url));
const fixtures = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();

describe('Android Bob box client messages', () => {
  it('has fixtures to check', () => {
    expect(fixtures).toEqual(expect.arrayContaining(['hello.json', 'pair_request.json', 'turn_start.json', 'turn_end.json', 'cancel.json']));
  });

  it.each(fixtures)('%s parses as a client control message', (name) => {
    const text = readFileSync(`${dir}${name}`, 'utf8').trim();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTROL_LIMIT_BYTES);
    const parsed = parseClientControl(Buffer.from(text));
    expect(parsed).toMatchObject({ ok: true });
  });

  it('hello keeps every advertised cap', () => {
    const parsed = parseClientControl(Buffer.from(readFileSync(`${dir}hello.json`, 'utf8')));
    expect(parsed.ok && parsed.value.type === 'hello' && parsed.value.payload.caps).toEqual(
      ['reply_text', 'assistant_name', 'end_of_turn', 'express', 'scene', 'timers_state', 'selfie', 'announce', 'os_settings', 'typed_turn', 'ui', 'transcript', 'ui_result', 'voice_commands', 'pair_resume', 'picture', 'game', 'picture_ask'],
    );
  });

  // After a welcome that answered os_settings the box reports Bob OS's keys: the mode stays the wire's under Mic off,
  // guest and camera_off are always there (true or false), dnd_until is a timed end or null, and there is no personality yet.
  it('device_state for a Bob OS server carries the Bob OS keys the server reads', () => {
    const payloadOf = (name: string): Record<string, unknown> => {
      const parsed = parseClientControl(Buffer.from(readFileSync(`${dir}${name}`, 'utf8')));
      if (!parsed.ok || parsed.value.type !== 'device_state') throw new Error(`${name} is not a device_state`);
      return parsed.value.payload;
    };
    expect(payloadOf('device_state_os.json')).toMatchObject({ mode: 'wake', mic_off: true, silent: false, dnd_until: null, guest: true, camera_off: true });
    expect(payloadOf('device_state_os_timed.json')).toMatchObject({ mode: 'ptt', mic_off: false, silent: true, dnd_until: 4102444800000, guest: false, camera_off: false });
    expect(payloadOf('device_state_os.json')).not.toHaveProperty('personality');
    // An older server's report is today's: none of the Bob OS keys.
    for (const key of ['mic_off', 'silent', 'dnd_until', 'personality', 'guest', 'camera_off']) expect(payloadOf('device_state.json')).not.toHaveProperty(key);
  });
});

// Server -> box messages, kept in wire/server/ out of the client set above; the box's Kotlin parser test (I-42.5-e) reads them.
describe('Android Bob box server messages', () => {
  const picture = JSON.parse(readFileSync(`${dir}server/picture.json`, 'utf8')) as { payload: Record<string, unknown> };
  const parses = (payload: Record<string, unknown>): boolean => ServerControlDtoSchema.safeParse({ ...picture, payload }).success;

  it('picture.json parses as a server control message', () => {
    expect(ServerControlDtoSchema.safeParse(picture).success).toBe(true);
  });

  // The box only builds Bob's own route from picture_id: a url key is refused, never carried.
  it('picture refuses a url', () => {
    expect(parses({ ...picture.payload, url: 'https://example.com/a.jpg' })).toBe(false);
  });

  it('picture holds its bounds', () => {
    const p = picture.payload;
    expect(parses({ ...p, picture_id: 'pict_1234567890' })).toBe(false);
    expect(parses({ ...p, caption: '' })).toBe(false);
    expect(parses({ ...p, caption: 'x'.repeat(60) })).toBe(true);
    expect(parses({ ...p, caption: 'x'.repeat(61) })).toBe(false);
    expect(parses({ ...p, source: '' })).toBe(false);
    expect(parses({ ...p, source: 'x'.repeat(40) })).toBe(true);
    expect(parses({ ...p, source: 'x'.repeat(41) })).toBe(false);
    // Code points, as the DB's char_length: an emoji counts once.
    expect(parses({ ...p, caption: '🐼'.repeat(60) })).toBe(true);
    expect(parses({ ...p, caption: '🐼'.repeat(61) })).toBe(false);
    expect(parses({ ...p, source: '🐼'.repeat(40) })).toBe(true);
    expect(parses({ ...p, source: '🐼'.repeat(41) })).toBe(false);
    expect(parses({ ...p, seconds: 1 })).toBe(true);
    expect(parses({ ...p, seconds: 30 })).toBe(true);
    expect(parses({ ...p, seconds: 0 })).toBe(false);
    expect(parses({ ...p, seconds: 31 })).toBe(false);
    expect(parses({ ...p, seconds: 2.5 })).toBe(false);
    expect(parses({ ...p, layout: 'clue' })).toBe(true);
    expect(parses({ ...p, layout: 'half' })).toBe(false);
  });
});
