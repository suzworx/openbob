/**
 * #1391: the MP3 encode hands back its head at once and the rest of one
 * encoder stream as `tail` slices, each resolving as soon as it is encoded, so
 * the first audio_down frames wait only for the head and the rest streams
 * while the head plays.
 */
import { describe, expect, it } from 'vitest';
import { encodePcmMp3, synthesizeMp3 } from '../../src/voice/audio/stt-tts.ts';
import { wholeMp3 } from '../../src/voice/speech-port.ts';
import type { SpeechProviderFns } from '../../src/voice/speech-port.ts';
import { audioStartOffset, parseMp3Frame } from '../../src/voice/audio/mp3.ts';
import { createPcm16Wav } from '../../src/voice/audio/wav.ts';

const RATE = 16_000;

function sinePcm(seconds: number): Buffer {
  const samples = new Int16Array(Math.round(seconds * RATE));
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.round(Math.sin((2 * Math.PI * 440 * index) / RATE) * 10_000);
  }
  return Buffer.from(samples.buffer);
}

function providerFor(pcm: Buffer): SpeechProviderFns {
  const wav = createPcm16Wav(pcm, { sampleRateHz: RATE, channels: 1 });
  return {
    transcribeAudio: () => { throw new Error('unexpected stt'); },
    synthesizeSpeech: () => Promise.resolve({ audio: wav.toString('base64'), format: 'wav', contentType: 'audio/wav' }),
  } as unknown as SpeechProviderFns;
}

/** Playback seconds of the whole MP3 frames in `buffer`, and whether those frames end exactly where it does. */
function frames(buffer: Buffer): { seconds: number; whole: boolean } {
  let offset = audioStartOffset(buffer);
  let seconds = 0;
  while (offset + 4 <= buffer.length) {
    const frame = parseMp3Frame(buffer, offset);
    if (frame === null || offset + frame.frameLengthBytes > buffer.length) break;
    seconds += frame.samplesPerFrame / frame.sampleRateHz;
    offset += frame.frameLengthBytes;
  }
  return { seconds, whole: offset === buffer.length };
}

describe('synthesizeMp3 progressive encode (#1391)', () => {
  it('head ++ every tail slice is the same stream as the whole-clip encode', async () => {
    const pcm = sinePcm(4);
    const result = await synthesizeMp3('hello', providerFor(pcm));
    expect(result.tail!.length).toBeGreaterThan(1);
    const whole = Buffer.concat([result.mp3, ...(await Promise.all(result.tail!))]);
    const reference = encodePcmMp3(pcm);
    expect(frames(whole).seconds).toBeCloseTo(frames(reference).seconds, 3);
    expect(whole.equals(reference)).toBe(true);
    expect((await wholeMp3(result)).equals(reference)).toBe(true);
  });

  it('the head covers at least one second of audio', async () => {
    const result = await synthesizeMp3('hello', providerFor(sinePcm(4)));
    expect(frames(result.mp3).seconds).toBeGreaterThanOrEqual(1.0);
    expect(result.mp3.length).toBeLessThan(encodePcmMp3(sinePcm(4)).length);
  });

  it('every tail slice is whole MP3 frames, about half a second each', async () => {
    const result = await synthesizeMp3('hello', providerFor(sinePcm(4)));
    const slices = (await Promise.all(result.tail!)).map(frames);
    expect(slices.every((slice) => slice.whole)).toBe(true);
    // Seven 1152-sample blocks: 14 frames of 576 samples. The last slice is the remainder plus the flush.
    for (const slice of slices.slice(0, -1)) expect(slice.seconds).toBeCloseTo(0.504, 3);
  });

  it('each slice resolves as soon as it is encoded, before the slices after it', async () => {
    const result = await synthesizeMp3('hello', providerFor(sinePcm(4)));
    let lastResolved = false;
    void result.tail!.at(-1)!.then(() => { lastResolved = true; });
    await result.tail![0];
    expect(lastResolved).toBe(false);
  });

  it('every slice is ready before the audio ahead of it has played', async () => {
    // The underrun bound without the network: slice k must be out before the head and slices 0..k-1 have played.
    const result = await synthesizeMp3('hello', providerFor(sinePcm(6)));
    const returnedAt = performance.now();
    let aheadMs = frames(result.mp3).seconds * 1000;
    for (const slice of result.tail!) {
      const bytes = await slice;
      expect(performance.now() - returnedAt).toBeLessThan(aheadMs);
      aheadMs += frames(bytes).seconds * 1000;
    }
  });

  it('times the head as encode_ms and the tail as encode_tail_ms once the last slice resolves', async () => {
    const result = await synthesizeMp3('hello', providerFor(sinePcm(4)));
    expect(result.timing?.encode_ms).toBeGreaterThanOrEqual(0);
    await result.tail![0];
    expect(result.timing).not.toHaveProperty('encode_tail_ms');
    await result.tail!.at(-1);
    expect(result.timing?.encode_tail_ms).toBeGreaterThanOrEqual(0);
  });

  it('a clip no longer than the head returns no tail', async () => {
    const pcm = sinePcm(0.25);
    const result = await synthesizeMp3('hi', providerFor(pcm));
    expect(result.tail).toBeUndefined();
    expect(result.mp3.equals(encodePcmMp3(pcm))).toBe(true);
    expect(result.timing).not.toHaveProperty('encode_tail_ms');
    expect((await wholeMp3(result)).equals(result.mp3)).toBe(true);
  });

  it('the event loop runs between tail slices', async () => {
    const result = await synthesizeMp3('hello', providerFor(sinePcm(6)));
    let ran = false;
    setImmediate(() => { ran = true; });
    let ranBeforeLast = false;
    await result.tail!.at(-1)!.then(() => { ranBeforeLast = ran; });
    expect(ranBeforeLast).toBe(true);
  });
});
