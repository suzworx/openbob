import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { RATE, SOUNDS, synth, wav } from './bob-sounds.mjs';

const raw = resolve(dirname(fileURLToPath(import.meta.url)), '../app/src/main/res/raw');
const sha = (b) => createHash('sha256').update(b).digest('hex');

describe('bob-sounds', () => {
  test('makes the seven sounds of sound.md', () => {
    expect(Object.keys(SOUNDS).sort()).toEqual(['close', 'confirm', 'deny', 'done', 'open', 'tap', 'wake']);
  });

  test.each(Object.keys(SOUNDS))('%s: its length, its peak level and a silent start and end', (name) => {
    const s = synth(name);
    expect(s.length).toBe(Math.round((SOUNDS[name].ms / 1000) * RATE));
    let peak = 0;
    for (const v of s) peak = Math.max(peak, Math.abs(v));
    const db = 20 * Math.log10(peak / 32767);
    expect(Math.abs(db - SOUNDS[name].db)).toBeLessThan(0.1);
    expect(Math.abs(s[0])).toBeLessThan(200);
    expect(Math.abs(s[s.length - 1])).toBeLessThan(200);
  });

  test('is deterministic, and the shipped files are what the script makes', () => {
    for (const name of Object.keys(SOUNDS)) {
      const bytes = wav(synth(name));
      expect(sha(wav(synth(name)))).toBe(sha(bytes));
      expect(sha(readFileSync(resolve(raw, `bob_${name}.wav`)))).toBe(sha(bytes));
    }
  });

  test('writes a 16-bit 44.1 kHz mono PCM header', () => {
    const b = wav(synth('tap'));
    expect(b.toString('ascii', 0, 4)).toBe('RIFF');
    expect(b.toString('ascii', 8, 12)).toBe('WAVE');
    expect(b.readUInt16LE(20)).toBe(1);
    expect(b.readUInt16LE(22)).toBe(1);
    expect(b.readUInt32LE(24)).toBe(44_100);
    expect(b.readUInt16LE(34)).toBe(16);
    expect(b.readUInt32LE(40)).toBe(b.length - 44);
  });
});
