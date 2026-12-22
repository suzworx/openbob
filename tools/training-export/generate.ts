/**
 * Writes the deterministic synthetic training export from the eval fixtures:
 *   <out>/train.jsonl      TRL chat-format lines {"messages":[...]}
 *   <out>/heldout.jsonl    same format, disjoint templates
 *   <out>/manifest.json    template split, counts, hashes, per-line expected tool and args rule
 *
 * Usage: npm run training:synthetic -- [--out <dir>] [--train-per-template 40]
 *   [--heldout-per-template 28] [--seed 20261222]
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertTemplateAnchors, buildJsonl, generateSyntheticDataset, type HandwrittenFixture } from './lib.ts';

function valueArg(args: string[], flag: string, fallback: string): string {
  const index = args.indexOf(flag);
  if (index === -1) return fallback;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
  return value;
}

function intArg(args: string[], flag: string, fallback: number): number {
  const raw = valueArg(args, flag, String(fallback));
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${flag} must be a positive integer`);
  return value;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: npm run training:synthetic -- [--out <dir>] [--train-per-template 40] [--heldout-per-template 28] [--seed 20261222]');
    return;
  }
  const outDir = resolve(valueArg(args, '--out', 'tools/training-export/synthetic'));
  const trainPerTemplate = intArg(args, '--train-per-template', 40);
  const heldoutPerTemplate = intArg(args, '--heldout-per-template', 28);
  const seed = intArg(args, '--seed', 20261222);

  const fixturePath = new URL('../../apps/ai/evals/data/tools.json', import.meta.url);
  const fixtureText = readFileSync(fixturePath, 'utf8');
  const fixtures = JSON.parse(fixtureText) as Array<HandwrittenFixture & { input?: unknown }>;
  const inputs = new Set(fixtures.map((fixture) => (typeof fixture.input === 'string' ? fixture.input : '')).filter((input) => input !== ''));
  assertTemplateAnchors(inputs);

  const dataset = generateSyntheticDataset({
    trainPerTemplate, heldoutPerTemplate, seed, handwrittenFixtures: fixtures,
    sourceToolsSha256: createHash('sha256').update(fixtureText).digest('hex'),
  });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'train.jsonl'), buildJsonl(dataset.train));
  writeFileSync(resolve(outDir, 'heldout.jsonl'), buildJsonl(dataset.heldout));
  writeFileSync(resolve(outDir, 'handwritten.jsonl'), buildJsonl(dataset.handwritten));
  writeFileSync(resolve(outDir, 'manifest.json'), `${JSON.stringify(dataset.manifest, null, 2)}\n`);
  console.log(`synthetic training export: ${dataset.train.length} train + ${dataset.heldout.length} template held-out + ${dataset.handwritten.length} hand-written held-out cases (split by template)`);
  console.log(`templates: train ${dataset.manifest.templates.train.join(', ')}`);
  console.log(`held-out templates: ${dataset.manifest.templates.heldout.join(', ')}`);
  console.log(`hand-written categories: ${dataset.manifest.handwritten.categories.join(', ')}`);
  console.log(`wrote ${resolve(outDir, 'train.jsonl')}, ${resolve(outDir, 'heldout.jsonl')}, ${resolve(outDir, 'handwritten.jsonl')} and ${resolve(outDir, 'manifest.json')}`);
}

try {
  main();
} catch (error) {
  console.error(`training-export: ${error instanceof Error ? error.message : 'failed'}`);
  process.exitCode = 1;
}
