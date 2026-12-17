// The renders must be the same every run: they feed self-QA and the flash gate. This renders bobScreensTest twice and
// fails on any PNG whose bytes differ between the two runs (or that only one run wrote).
//
//   node scripts/shots-determinism.mjs      (npm run shots:determinism --workspace @bob/android)
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradlew } from './gradlew.mjs';

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), '../app/build/bob-screens');

/** Every PNG under `dir`, relative path -> sha256. */
export function hashes(dir) {
  const out = new Map();
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile() || !e.name.endsWith('.png')) continue;
    const path = join(e.parentPath ?? e.path, e.name);
    out.set(path.slice(dir.length + 1).replaceAll('\\', '/'), createHash('sha256').update(readFileSync(path)).digest('hex'));
  }
  return out;
}

/** The PNGs that differ between two hash maps (changed, or present in one only), sorted. */
export function differing(a, b) {
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runs = [];
  for (let i = 0; i < 2; i++) {
    // A fresh dir each run, so a shot that one run fails to write shows up as present in one run only.
    rmSync(SHOTS, { recursive: true, force: true });
    const status = gradlew([':app:bobScreensTest', '--console=plain']);
    if (status !== 0) process.exit(status);
    runs.push(hashes(SHOTS));
  }
  const diff = differing(runs[0], runs[1]);
  console.log(`shots-determinism: ${runs[1].size} PNGs, ${diff.length} differ`);
  for (const k of diff) {
    const why = !runs[0].has(k) ? 'only in run 2' : !runs[1].has(k) ? 'only in run 1' : 'bytes differ';
    console.log(`  ${k} (${why})`);
  }
  process.exitCode = diff.length ? 1 : 0;
}
