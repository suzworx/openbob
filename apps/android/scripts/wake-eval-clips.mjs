// The clips behind the wake check's noise evaluation (app/src/test/java/org/openbob/box/WakeNoiseEvalTest.kt): "Hey Bob"
// lines, near-miss decoys, talk, and babble talkers, spoken by Windows SAPI (System.Speech, the voices
// `portal:converse` speaks with) at 16 kHz mono PCM16 into the git-ignored data/wake-test/noise-eval, with the
// manifest.json the test reads. Synthetic voices only, and never committed (AGENTS.md: no audio in git).
//
//   node apps/android/scripts/wake-eval-clips.mjs [--out <dir>] [--dry-run]
//
// SAPI renders the same text the same way each time (byte for byte, 2026-11-27), so the clips are rebuilt, never kept.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUT = resolve(HERE, '../../../data/wake-test/noise-eval');

export const VOICES = { david: 'Microsoft David Desktop', zira: 'Microsoft Zira Desktop' };
export const RATES = [-2, 0, 2];
export const WAKE = [
  'Hey Bob, what time is it?',
  'Hey Bob, tell me a joke.',
  'Hey Bob, set a timer for five minutes.',
  'Hey Bob, how is the weather today?',
  "Hey Bob what's up?",
  'Hey, Bob, are you there?',
  'Hey Bob!',
  'Hey Bob, my favourite colour is green.',
  'Hey Bob, stop.',
  'Hey Bob, play some music.',
];
/**
 * [line, the word stage one would fire on (0-based), group]: `measured` are the near-misses that woke stage one on the
 * Portal (apps/android/README.md, "Second stage"), `alike` sound like "Hey Bob", `name` say Bob without "hey", and
 * `assistant` call another assistant.
 */
export const DECOYS = [
  ['Hey Rob, what time is it?', 1, 'measured'],
  ['I bought a new bowl.', 4, 'measured'],
  ['Hey Bub, come here.', 1, 'alike'],
  ["Hey Mom, what's for dinner?", 1, 'alike'],
  ['Hey Bart, look at this.', 1, 'alike'],
  ['Hey Pop, how are you?', 1, 'alike'],
  ['Thanks Bob.', 1, 'name'],
  ['OK Bob, see you later.', 1, 'name'],
  ['Good job, Bob.', 2, 'name'],
  ["Hey babe, what's up?", 1, 'alike'],
  ['Hey Jacob, come here.', 1, 'alike'],
  ['Hey Todd, nice job.', 3, 'alike'],
  ['Bob is here.', 0, 'name'],
  ['A good job.', 2, 'alike'],
  ['Hey Siri, what time is it?', 1, 'assistant'],
  ['Alexa, what time is it?', 0, 'assistant'],
  ['Hey Google, play music.', 1, 'assistant'],
  ['Hey Barb, are you there?', 1, 'alike'],
  ['Hey Rob!', 1, 'measured'],
  ["Hey bro, what's up?", 1, 'alike'],
];
/** Kitchen talk with the near-miss words in it, judged every 400 ms. */
export const TALK = [
  'The weather today is mostly sunny with a light breeze from the west. Later this afternoon clouds will roll in, and there is a small chance of rain in the evening.',
  'Robert and his brother bought a new boat last summer. They sailed it around the bay every weekend, and their mother said it was a good job, well done.',
  'Can you pass me the bowl? I think the soup needs more salt. Hey, did you call your mom back? She said dinner is at seven, so we should not be late.',
];
/** The talkers summed into babble (a TV across the room): no phrase word in them. */
export const BABBLE = [
  'In other news, the city council met on Tuesday to discuss the new library, which will open next spring near the river with a large garden and a cafe.',
  'Preheat the oven to two hundred degrees, then mix the flour, sugar and butter in a large dish until the dough is smooth and soft to the touch.',
  'The team played well in the second half, scoring twice in ten minutes, and the crowd cheered loudly as the final whistle sounded across the stadium.',
  'Scientists say the comet will be visible just after sunset this week, low in the western sky, and a small telescope will show its long bright tail.',
  'Traffic is heavy on the main road this morning because of repairs near the bridge, so drivers should allow extra time or take the coastal route instead.',
  'The museum has a new exhibition of old maps and photographs, showing how the town grew from a small fishing village into the busy place it is today.',
];

const two = (i) => String(i + 1).padStart(2, '0');

/** Every clip: kind (wake, decoy, talk, babble), group, file, text, voice, rate and the key word's index (-1: none). */
export function clips() {
  const out = [];
  for (const [v, voice] of Object.entries(VOICES)) {
    for (const rate of RATES) {
      WAKE.forEach((text, i) => out.push({ kind: 'wake', group: 'wake', file: `wake-${two(i)}-${v}-r${rate}.wav`, text, voice, rate, key: 1 }));
      DECOYS.forEach(([text, key, group], i) => out.push({ kind: 'decoy', group, file: `decoy-${two(i)}-${v}-r${rate}.wav`, text, voice, rate, key }));
    }
    TALK.forEach((text, i) => out.push({ kind: 'talk', group: 'talk', file: `talk-${i + 1}-${v}.wav`, text, voice, rate: 0, key: -1 }));
    BABBLE.forEach((text, i) => out.push({ kind: 'babble', group: 'babble', file: `babble-${i + 1}-${v}.wav`, text, voice, rate: 0, key: -1 }));
  }
  return out;
}

/** Renders every clip in $env:WAKE_EVAL_DIR's manifest.json into that dir (the list never goes on a command line). */
const SAPI = 'Add-Type -AssemblyName System.Speech; $d = $env:WAKE_EVAL_DIR; ' +
  '$items = Get-Content -LiteralPath (Join-Path $d "manifest.json") -Raw | ConvertFrom-Json; ' +
  '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); ' +
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ' +
  'try { foreach ($i in $items) { $s.SelectVoice($i.voice); $s.Rate = [int]$i.rate; $s.Volume = 100; ' +
  '$s.SetOutputToWaveFile((Join-Path $d $i.file), $f); $s.Speak($i.text); $s.SetOutputToNull() } } finally { $s.Dispose() }; ' +
  '"wrote $($items.Count)"';

export function parseArgs(argv) {
  const opts = { out: DEFAULT_OUT, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') opts.dryRun = true;
    else if (argv[i] === '--out' && argv[i + 1] !== undefined) opts.out = resolve(process.env.INIT_CWD || process.cwd(), argv[++i]);
    else throw new Error(`unknown option ${argv[i]}`);
  }
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  const list = clips();
  const count = (kind) => list.filter((c) => c.kind === kind).length;
  console.log(`wake-eval-clips: ${count('wake')} wake, ${count('decoy')} decoy, ${count('talk')} talk, ${count('babble')} babble -> ${opts.out}`);
  if (opts.dryRun) return 0;
  mkdirSync(opts.out, { recursive: true });
  writeFileSync(join(opts.out, 'manifest.json'), `${JSON.stringify(list, null, 1)}\n`);
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SAPI],
    { env: { ...process.env, WAKE_EVAL_DIR: opts.out }, encoding: 'utf8' });
  if (run.error || run.status !== 0) {
    console.error(`wake-eval-clips: SAPI failed (${run.error?.code ?? `exit ${run.status}`}): it needs Windows and its David and Zira voices`);
    return 1;
  }
  console.log(run.stdout.trim());
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`wake-eval-clips: ${error.message}`);
    process.exitCode = 2;
  }
}
