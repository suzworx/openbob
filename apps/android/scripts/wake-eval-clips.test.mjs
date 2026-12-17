import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { clips, DECOYS, parseArgs, RATES, VOICES, WAKE } from './wake-eval-clips.mjs';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'wake-eval-clips.mjs');
const words = (text) => text.replace(/[^A-Za-z' ]+/g, ' ').trim().split(/\s+/);

describe('the noise evaluation clips', () => {
  test('every wake line says "Hey Bob" first, and every decoy names the word stage one fires on', () => {
    for (const line of WAKE) expect(words(line).slice(0, 2).join(' ').toLowerCase()).toBe('hey bob');
    for (const [line, key, group] of DECOYS) {
      expect(words(line)[key], line).toBeDefined();
      expect(['measured', 'alike', 'name', 'assistant']).toContain(group);
    }
  });

  test('each phrase is spoken by every voice at every rate, into a file of its own', () => {
    const all = clips();
    const perVoiceRate = Object.keys(VOICES).length * RATES.length;
    expect(all.filter((c) => c.kind === 'wake')).toHaveLength(WAKE.length * perVoiceRate);
    expect(all.filter((c) => c.kind === 'decoy')).toHaveLength(DECOYS.length * perVoiceRate);
    expect(new Set(all.map((c) => c.file)).size).toBe(all.length);
    expect(all.filter((c) => c.kind === 'wake').every((c) => c.key === 1)).toBe(true);
  });

  test('--dry-run counts the clips and speaks nothing', () => {
    const run = spawnSync(process.execPath, [script, '--dry-run'], { encoding: 'utf8', env: { PATH: '' } });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/60 wake, 120 decoy, 6 talk, 12 babble/);
    expect(() => parseArgs(['--loud'])).toThrow('unknown option --loud');
  });
});
