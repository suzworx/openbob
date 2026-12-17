// The interface's sound family (docs/design/bob-os/sound.md): seven soft synthesized sounds, sine and triangle tones on
// the A major pentatonic scale, fast attack, exponential decay, no samples. Writes them as 16-bit 44.1 kHz mono WAVs into
// app/src/main/res/raw (bob_<name>.wav). Deterministic: the same bytes on every run, so regenerate, never hand-edit.
//
//   node scripts/bob-sounds.mjs [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RATE = 44_100;

// A major pentatonic, Hz.
const A5 = 880;
const CS6 = 1108.73;
const E6 = 1318.51;
const A6 = 1760;

/**
 * Each sound: its length (ms), peak level (dBFS) and notes. A note starts at `at` ms, glides from `from` to `to` Hz (equal
 * for a steady tone), on a `wave` (sine or triangle), and decays with time constant `tau` ms (null: over its own length).
 */
export const SOUNDS = {
  tap: { ms: 12, db: -30, notes: [{ at: 0, len: 12, from: 2600, to: 2600, wave: 'sine', tau: 3 }] },
  open: { ms: 110, db: -24, notes: [{ at: 0, len: 110, from: 520, to: 880, wave: 'sine' }] },
  close: { ms: 110, db: -24, notes: [{ at: 0, len: 110, from: 880, to: 520, wave: 'sine' }] },
  confirm: { ms: 120, db: -22, notes: [{ at: 0, len: 60, from: E6, to: E6, wave: 'sine' }, { at: 50, len: 70, from: A6, to: A6, wave: 'sine' }] },
  deny: { ms: 90, db: -24, notes: [{ at: 0, len: 90, from: 220, to: 220, wave: 'triangle' }] },
  wake: {
    ms: 180,
    db: -20,
    notes: [
      { at: 0, len: 70, from: A5, to: A5, wave: 'sine' },
      { at: 55, len: 70, from: CS6, to: CS6, wave: 'sine' },
      { at: 110, len: 70, from: E6, to: E6, wave: 'sine' },
    ],
  },
  done: { ms: 220, db: -20, notes: [{ at: 0, len: 120, from: E6, to: E6, wave: 'sine' }, { at: 90, len: 130, from: A5, to: A5, wave: 'sine' }] },
};

const ATTACK_MS = 2;
const RELEASE_MS = 2;

function oscillator(wave, phase) {
  if (wave === 'triangle') return (2 / Math.PI) * Math.asin(Math.sin(phase));
  return Math.sin(phase);
}

/** One note into `out` (floats), its phase integrated so a glide stays smooth. */
function addNote(out, n) {
  const start = Math.round((n.at / 1000) * RATE);
  const count = Math.round((n.len / 1000) * RATE);
  const tau = ((n.tau ?? n.len / 4) / 1000) * RATE;
  const attack = (ATTACK_MS / 1000) * RATE;
  const release = (RELEASE_MS / 1000) * RATE;
  let phase = 0;
  for (let i = 0; i < count && start + i < out.length; i++) {
    const f = n.from + ((n.to - n.from) * i) / Math.max(1, count - 1);
    phase += (2 * Math.PI * f) / RATE;
    const env = Math.min(1, i / attack) * Math.exp(-i / tau) * Math.min(1, (count - 1 - i) / release);
    out[start + i] += oscillator(n.wave, phase) * env;
  }
}

/** The sound's samples, 16-bit, its peak at the spec's level. */
export function synth(name) {
  const spec = SOUNDS[name];
  const raw = new Float64Array(Math.round((spec.ms / 1000) * RATE));
  for (const n of spec.notes) addNote(raw, n);
  let peak = 0;
  for (const v of raw) peak = Math.max(peak, Math.abs(v));
  const gain = 10 ** (spec.db / 20) / (peak || 1);
  const out = new Int16Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = Math.round(raw[i] * gain * 32767);
  return out;
}

/** A mono 16-bit PCM WAV file of `samples`. */
export function wav(samples) {
  const data = samples.length * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(samples[i], 44 + i * 2);
  return b;
}

/** Writes every sound into `dir`; returns the paths. */
function writeAll(dir) {
  mkdirSync(dir, { recursive: true });
  return Object.keys(SOUNDS).map((name) => {
    const path = join(dir, `bob_${name}.wav`);
    writeFileSync(path, wav(synth(name)));
    return path;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../app/src/main/res/raw');
  for (const p of writeAll(out)) console.log(p);
}
