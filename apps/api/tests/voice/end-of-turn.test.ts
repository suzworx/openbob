// End of turn from the streaming STT hypothesis and trailing silence (#1365, PR3-EOT).
// Synthetic PCM16LE 16 kHz mono: a 300 Hz sine is voiced, zeros are silence; `mic` adds a mic's
// noise (the Portal Go Bob box's AGC'd quiet, or a noisy room) under syllables of a voice.
import { describe, expect, it } from 'vitest';
import {
  EOT_STABLE_MS,
  EOT_TRAILING_SILENCE_MS,
  createEndOfTurnDetector,
  endOfTurnSource,
  endsUtterance,
  normaliseTranscript,
  type EndOfTurnDetector,
} from '../../src/voice/turn/end-of-turn.ts';

const FRAME_BYTES = 320; // 10 ms of PCM16LE at 16 kHz
const QUESTION = 'What time is it?';
const CHANGED = 'What time is it? Tell me.';

type Fired = 'end' | 'resume' | null;

/** `ms` of a 300 Hz sine at `amp` (0 = silence), as PCM16LE bytes. */
function pcm(ms: number, amp: number): Buffer {
  const samples = (ms * 16_000) / 1000;
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = amp === 0 ? 0 : Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / 16_000));
    out.writeInt16LE(value, i * 2);
  }
  return out;
}

/** Feeds `bytes` one payload of `payloadBytes` (a 10 ms frame by default) per call and returns each call's event. */
function feedFrames(d: EndOfTurnDetector, bytes: Buffer, hypothesis: string, payloadBytes = FRAME_BYTES): Fired[] {
  const events: Fired[] = [];
  for (let at = 0; at < bytes.length; at += payloadBytes) {
    events.push(d.observe(bytes.subarray(at, at + payloadBytes), hypothesis));
  }
  return events;
}

/** The Portal's uplink payload: 100 ms of PCM16 (TurnCapture.CHUNK_BYTES). */
const PORTAL_PACKET_BYTES = 3200;
/** The Portal's quiet with AGC and noise suppression on: 315 LSB RMS, the box endpointer's own quiet line (0.0096 FS). */
const PORTAL_NOISE_RMS = 315;
/** Its loudest 10 ms of speech after AGC (the box logs turn peaks of 0.11 to 0.15 of full scale). */
const PORTAL_SPEECH_RMS = 5000;
/** One syllable of the voice: its loudness rises and falls back to the noise floor in this long. */
const SYLLABLE_MS = 200;
/** RMS of the unit-amplitude 150 + 300 + 450 Hz voice below. */
const VOICE_RMS = Math.sqrt((1 + 0.25 + 0.0625) / 2);

/** A seeded uniform PRNG (mulberry32), so every run hears the same noise. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `ms` of a mic: white noise at `noiseRms` LSB RMS (four summed uniforms, near Gaussian) under, when
 * `speechRms` is above 0, syllables of a 150 Hz voice whose 10 ms RMS peaks at `speechRms` mid-syllable
 * and falls to the noise between syllables, as PCM16LE. `steady` holds the voice at `speechRms` (a hum).
 */
function mic(ms: number, noiseRms: number, speechRms: number, seed: number, steady = false): Buffer {
  const random = prng(seed);
  const samples = (ms * 16_000) / 1000;
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const t = i / 16_000;
    const hiss = (random() + random() + random() + random() - 2) * Math.sqrt(3) * noiseRms;
    const syllable = steady ? 1 : Math.sin((Math.PI * t * 1000) / SYLLABLE_MS) ** 2;
    const voice = Math.sin(2 * Math.PI * 150 * t) + 0.5 * Math.sin(2 * Math.PI * 300 * t) + 0.25 * Math.sin(2 * Math.PI * 450 * t);
    const value = Math.round(hiss + (speechRms * syllable * voice) / VOICE_RMS);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, value)), i * 2);
  }
  return out;
}

/** The Portal's detector: its mic's AGC and noise suppression lift its quiet over the fixed floor. */
const portalDetector = (): EndOfTurnDetector => createEndOfTurnDetector({ gainControlled: true });

describe('end of turn: the server decides the user has finished', () => {
  it('fires end on the frame where silence reaches 300 ms with a stable question', () => {
    const d = createEndOfTurnDetector();
    expect(feedFrames(d, pcm(500, 3000), QUESTION).every((e) => e === null)).toBe(true);
    const silent = feedFrames(d, pcm(400, 0), QUESTION);
    expect(silent.indexOf('end')).toBe(EOT_TRAILING_SILENCE_MS / 10 - 1);
    expect(silent.filter((e) => e === 'end')).toHaveLength(1);
    expect(d.silenceMs).toBe(400);
    expect(d.audioMs).toBe(900);
  });

  it('never ends on a hypothesis without terminal punctuation', () => {
    const d = createEndOfTurnDetector();
    const events = [
      ...feedFrames(d, pcm(500, 3000), 'What time is it'),
      ...feedFrames(d, pcm(1000, 0), 'What time is it'),
    ];
    expect(events.every((e) => e === null)).toBe(true);
  });

  it('does not end after 250 ms of silence', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 3000), QUESTION);
    expect(feedFrames(d, pcm(250, 0), QUESTION).every((e) => e === null)).toBe(true);
  });

  it('waits for the hypothesis to be stable for 200 ms of audio after a change', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 3000), QUESTION);
    feedFrames(d, pcm(200, 0), QUESTION);
    // The text changes while silence is at 200 ms: by 300 ms of silence only 100 ms are stable.
    expect(feedFrames(d, pcm(100, 0), CHANGED).every((e) => e === null)).toBe(true);
    // The first 100 ms banked 100 ms of stability; the next 100 ms reach EOT_STABLE_MS (frame 10 of the block).
    expect(feedFrames(d, pcm(100, 0), CHANGED).indexOf('end')).toBe(9);
  });

  it('resumes when the hypothesis changes after an end, then ends again', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 3000), QUESTION);
    expect(feedFrames(d, pcm(300, 0), QUESTION).filter((e) => e === 'end')).toHaveLength(1);
    const after = feedFrames(d, pcm(300, 0), CHANGED);
    expect(after[0]).toBe('resume');
    expect(after.indexOf('end')).toBe(EOT_STABLE_MS / 10 - 1);
    expect(after.filter((e) => e === 'end')).toHaveLength(1);
  });

  it('a cosmetic revision after an end (case, punctuation) does not resume', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 3000), QUESTION);
    expect(feedFrames(d, pcm(300, 0), QUESTION).filter((e) => e === 'end')).toHaveLength(1);
    expect(feedFrames(d, pcm(10, 0), 'what time is it.')).toEqual([null]);
    // Still ended: the same words never end the turn a second time.
    expect(feedFrames(d, pcm(300, 0), 'what time is it.').every((e) => e === null)).toBe(true);
  });

  it('a revision that adds words after an end resumes', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 3000), QUESTION);
    feedFrames(d, pcm(300, 0), QUESTION);
    expect(feedFrames(d, pcm(10, 0), 'What time is it in Paris?')).toEqual(['resume']);
  });

  it('a loud click does not hide normal speech for the rest of the turn', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(10, 30000), QUESTION);
    expect(feedFrames(d, pcm(500, 1500), QUESTION).filter((e) => e === 'end')).toHaveLength(0);
    expect(feedFrames(d, pcm(300, 0), QUESTION).filter((e) => e === 'end')).toHaveLength(1);
  });

  it('resumes on three voiced frames after an end, not on one', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 3000), QUESTION);
    feedFrames(d, pcm(300, 0), QUESTION);
    expect(feedFrames(d, pcm(10, 3000), QUESTION)).toEqual([null]);
    expect(feedFrames(d, pcm(10, 0), QUESTION)).toEqual([null]);
    expect(feedFrames(d, pcm(30, 3000), QUESTION)).toEqual([null, null, 'resume']);
  });

  it('still ends for a quiet mic at amplitude 300', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, pcm(500, 300), QUESTION);
    expect(feedFrames(d, pcm(300, 0), QUESTION).filter((e) => e === 'end')).toHaveLength(1);
  });

  it('gives the same result when the payload is split mid-frame', () => {
    const all = Buffer.concat([pcm(500, 3000), pcm(300, 0)]);
    const whole = createEndOfTurnDetector();
    const split = createEndOfTurnDetector();
    const wholeEvents = feedFrames(whole, all, QUESTION);
    const splitEvents: Fired[] = [];
    for (let at = 0; at < all.length; at += 500) splitEvents.push(split.observe(all.subarray(at, at + 500), QUESTION));
    expect(splitEvents.filter(Boolean)).toEqual(wholeEvents.filter(Boolean));
    expect([split.audioMs, split.silenceMs]).toEqual([whole.audioMs, whole.silenceMs]);
  });
});

describe('end of turn on a gain-controlled mic (the Portal: AGC and noise suppression)', () => {
  /** Speech then 1200 ms of the Portal's quiet, in its 100 ms packets; returns the quiet's events. */
  function portalTurn(d: EndOfTurnDetector, speechMs: number, hypothesis: string): Fired[] {
    expect(feedFrames(d, mic(speechMs, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 1), hypothesis, PORTAL_PACKET_BYTES)
      .every((e) => e === null)).toBe(true);
    return feedFrames(d, mic(1200, PORTAL_NOISE_RMS, 0, 2), hypothesis, PORTAL_PACKET_BYTES);
  }

  it('ends 300 ms into quiet that sits at 315 LSB, above the fixed 100 LSB floor', () => {
    const d = portalDetector();
    const quiet = portalTurn(d, 1400, QUESTION);
    // Silence starts as the last syllable fades, so 300 ms of it lands in the third 100 ms packet.
    expect(quiet.indexOf('end')).toBe(2);
    expect(quiet.filter((e) => e === 'end')).toHaveLength(1);
  });

  it('a pause mid-sentence on the same mic does not end the turn; the finished question does', () => {
    const d = portalDetector();
    const unfinished = 'What time is';
    expect(feedFrames(d, mic(600, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 3), unfinished, PORTAL_PACKET_BYTES)
      .every((e) => e === null)).toBe(true);
    expect(feedFrames(d, mic(500, PORTAL_NOISE_RMS, 0, 4), unfinished, PORTAL_PACKET_BYTES).every((e) => e === null)).toBe(true);
    expect(portalTurn(d, 400, QUESTION).filter((e) => e === 'end')).toHaveLength(1);
  });

  it('the pause after the wake word in the Portal pre-roll does not end the turn, though the STT punctuates it', () => {
    // The box's pre-roll starts inside "Hey Bob"; a real streaming STT run returned the wake word alone, punctuated, in the pause.
    const d = portalDetector();
    const wakeOnly = 'Hey Bob.';
    expect(feedFrames(d, mic(400, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 9), wakeOnly, PORTAL_PACKET_BYTES).every((e) => e === null)).toBe(true);
    expect(feedFrames(d, mic(600, PORTAL_NOISE_RMS, 0, 10), wakeOnly, PORTAL_PACKET_BYTES).every((e) => e === null)).toBe(true);
    expect(feedFrames(d, mic(800, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 11), 'Hey Bob, what time is it', PORTAL_PACKET_BYTES)
      .every((e) => e === null)).toBe(true);
    const quiet = feedFrames(d, mic(1200, PORTAL_NOISE_RMS, 0, 12), 'Hey Bob, what time is it?', PORTAL_PACKET_BYTES);
    expect(quiet.filter((e) => e === 'end')).toHaveLength(1);
  });

  it('silence only the noise floor finds ends a turn no sooner than 1500 ms after the speech onset, not the first byte', () => {
    const d = portalDetector();
    // The uplink opens on 500 ms of quiet (a follow-up turn's pre-roll), then 600 ms of speech.
    expect(feedFrames(d, mic(500, PORTAL_NOISE_RMS, 0, 26), '', PORTAL_PACKET_BYTES).every((e) => e === null)).toBe(true);
    expect(feedFrames(d, mic(600, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 13), QUESTION, PORTAL_PACKET_BYTES).every((e) => e === null)).toBe(true);
    // Speech starts just after 500 ms, so the end waits for the packet past ~2010 ms of audio (1100 ms + 10 packets).
    expect(feedFrames(d, mic(1200, PORTAL_NOISE_RMS, 0, 14), QUESTION, PORTAL_PACKET_BYTES).indexOf('end')).toBe(9);
  });

  it('one silent frame does not pull the noise floor down: the floor is the quiet\'s 10th percentile', () => {
    const d = portalDetector();
    // A dropout: 10 ms of digital silence opens the uplink (the box's pre-roll ring not yet full).
    feedFrames(d, Buffer.alloc(FRAME_BYTES), '');
    expect(portalTurn(d, 1400, QUESTION).filter((e) => e === 'end')).toHaveLength(1);
  });

  it('says which rule ended the turn: fixed under the fixed floor, noise under the turn\'s own floor', () => {
    const plain = createEndOfTurnDetector();
    feedFrames(plain, pcm(500, 3000), QUESTION);
    feedFrames(plain, pcm(300, 0), QUESTION);
    expect(plain.endRule).toBe('fixed');
    const portal = portalDetector();
    portalTurn(portal, 1400, QUESTION);
    expect(portal.endRule).toBe('noise');
  });

  it('a soft voice 10 dB over the Portal quiet keeps the turn open after a finished sentence', () => {
    const d = portalDetector();
    expect(feedFrames(d, mic(600, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 5), QUESTION, PORTAL_PACKET_BYTES)
      .every((e) => e === null)).toBe(true);
    const soft = feedFrames(d, mic(1000, PORTAL_NOISE_RMS, 1000, 6), QUESTION, PORTAL_PACKET_BYTES);
    expect(soft.every((e) => e === null)).toBe(true);
  });

  it('still ends 300 ms into the quiet of a Waveshare-level mic (30 LSB noise, 10 ms frames)', () => {
    const d = createEndOfTurnDetector();
    expect(feedFrames(d, mic(1400, 30, 3000, 7), QUESTION).every((e) => e === null)).toBe(true);
    const quiet = feedFrames(d, mic(600, 30, 0, 8), QUESTION);
    expect(quiet.filter((e) => e === 'end')).toHaveLength(1);
    expect(quiet.indexOf('end')).toBeLessThan(EOT_TRAILING_SILENCE_MS / 10);
  });
});

describe('the wake phrase alone is not a finished turn (the Portal pre-roll opens inside it)', () => {
  it.each([1200, 1600, 2000])('400 ms of "Hey Bob" then %i ms of the Portal quiet does not end on the STT\'s "Hey Bob."', (pauseMs) => {
    const d = portalDetector();
    const events = [
      ...feedFrames(d, mic(400, PORTAL_NOISE_RMS, PORTAL_SPEECH_RMS, 15), 'Hey Bob.', PORTAL_PACKET_BYTES),
      ...feedFrames(d, mic(pauseMs, PORTAL_NOISE_RMS, 0, 16), 'Hey Bob.', PORTAL_PACKET_BYTES),
    ];
    expect(events.filter((e) => e === 'end')).toHaveLength(0);
  });

  it.each(['Hey Bob.', 'Bob.', 'Hey, Bob!', 'Hey Bob.'])('nor on %j on a quiet mic, where the fixed floor finds the silence', (wake) => {
    const d = createEndOfTurnDetector();
    feedFrames(d, mic(400, 30, 3000, 17), wake);
    expect(feedFrames(d, mic(2000, 30, 0, 18), wake).filter((e) => e === 'end')).toHaveLength(0);
  });

  it('a one-word answer that is not the wake phrase still ends', () => {
    const d = createEndOfTurnDetector();
    feedFrames(d, mic(400, 30, 3000, 19), 'Yes.');
    expect(feedFrames(d, mic(600, 30, 0, 20), 'Yes.').filter((e) => e === 'end')).toHaveLength(1);
  });
});

describe('a soft hum mid-sentence in a noisy room (fan, cooker hood, TV), in 10 ms frames', () => {
  const ends = (events: Fired[]): number => events.filter((e) => e === 'end').length;

  /**
   * The uplink opens on 600 ms of the room, then `clauseMs` of a clause the streaming STT punctuates at its pause (it
   * reads finished while the request is not), 400 ms of a breathy hum 5.5 dB over the room, the rest of the request,
   * and 800 ms of the room. Counts the ends up to the request's end (`during`) and in the room after it (`after`).
   */
  function roomTurn(d: EndOfTurnDetector, roomRms: number, clauseMs: number): { during: number; after: number } {
    const clause = 'Set a timer.';
    const request = 'Set a timer for ten minutes';
    const during = [
      ...feedFrames(d, mic(600, roomRms, 0, 21), ''),
      ...feedFrames(d, mic(clauseMs, roomRms, 3000, 22), clause),
      ...feedFrames(d, mic(400, roomRms, roomRms * 1.6, 23, true), clause),
      ...feedFrames(d, mic(800, roomRms, 3000, 24), request),
    ];
    return { during: ends(during), after: ends(feedFrames(d, mic(800, roomRms, 0, 25), `${request}.`)) };
  }

  it.each([[60, 1], [120, 0], [200, 0]])('on every mic but the Portal\'s, at %i LSB, the hum 1.6 s into the speech, past the hold, does not end the turn', (roomRms, after) => {
    // Only the fixed floor finds silence, as before the noise rule: a room over it never ends the turn on the server,
    // so at 120 and 200 LSB the device's own endpointer closes capture.
    expect(roomTurn(createEndOfTurnDetector(), roomRms, 1600)).toEqual({ during: 0, after });
  });

  it.each([60, 120, 200])('on the Portal\'s mic at %i LSB the hum 0.8 s into the speech does not end the turn; the room after the request does', (roomRms) => {
    // From 120 LSB the hum is under the 7 dB line, so the noise floor calls it silence: only the 1500 ms hold from the
    // speech onset keeps the turn open. At 60 LSB the floor is under 80 LSB, and the fixed floor, which the hum is over, decides.
    expect(roomTurn(portalDetector(), roomRms, 800)).toEqual({ during: 0, after: 1 });
  });
});

describe('endsUtterance and normaliseTranscript', () => {
  it('reads terminal punctuation, ignoring closing quotes and brackets', () => {
    for (const text of ['ok.', 'really?', '"yes!"', '你好。']) expect(endsUtterance(text)).toBe(true);
    expect(endsUtterance('no')).toBe(false);
  });

  it('compares transcripts case, punctuation and spacing insensitively', () => {
    expect(normaliseTranscript('What time is it?')).toBe(normaliseTranscript('what time  is it'));
  });
});

describe('endOfTurnSource: which side closed capture', () => {
  const SENT = 1_000;
  const SILENT_AFTER_SPEECH = { source: 'wake', endReason: 'silence', speechEndMs: 500, captureEndMs: 935 };
  const LONG_SILENCE = { ...SILENT_AFTER_SPEECH, captureEndMs: 1510 };
  const cases: Array<[string, Parameters<typeof endOfTurnSource>[0], ReturnType<typeof endOfTurnSource>]> = [
    ['a push-to-talk turn is the device, even with a short gap',
      { sentAt: SENT, turnEndAt: SENT + 135, timing: { ...SILENT_AFTER_SPEECH, source: 'ptt' } }, { eot_source: 'device', eot_basis: 'device' }],
    ['silence 435 ms after speech, sent before turn_end: server (device basis)',
      { sentAt: SENT, turnEndAt: SENT + 135, timing: SILENT_AFTER_SPEECH }, { eot_source: 'server', eot_basis: 'device' }],
    ['silence 1010 ms after speech: the device endpointer (device basis)',
      { sentAt: SENT, turnEndAt: SENT + 135, timing: LONG_SILENCE }, { eot_source: 'device', eot_basis: 'device' }],
    ['not sent: device (device basis)',
      { turnEndAt: SENT + 135, timing: SILENT_AFTER_SPEECH }, { eot_source: 'device', eot_basis: 'device' }],
    ['turn_end 150 ms after the send: server (order basis)',
      { sentAt: SENT, turnEndAt: SENT + 150 }, { eot_source: 'server', eot_basis: 'order' }],
    ['turn_end 700 ms after the send: device (order basis)',
      { sentAt: SENT, turnEndAt: SENT + 700 }, { eot_source: 'device', eot_basis: 'order' }],
    ['turn_end before the send: device (order basis)',
      { sentAt: SENT, turnEndAt: SENT - 50 }, { eot_source: 'device', eot_basis: 'order' }],
    ['no evidence: device (order basis)', {}, { eot_source: 'device', eot_basis: 'order' }],
  ];
  it.each(cases)('%s', (_name, evidence, expected) => {
    expect(endOfTurnSource(evidence)).toEqual(expected);
  });
});
