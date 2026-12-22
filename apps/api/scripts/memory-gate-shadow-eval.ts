/**
 * Synthetic end-to-end proof of the memory gate's shadow rollout: drives 60
 * labelled synthetic turns (30 memory-worthy, 30 noise; balanced) through the
 * REAL createMemoryExtractionWorker in shadow mode (memoryGate.enforce=false),
 * then reads the worker's v2.memory_gate_shadow journal lines with the same
 * report reader as `memory-gate-report` and prints the table and go/no-go.
 *
 * The gate scorer and extractor are deterministic label-driven doubles (no
 * model call, no network, no database): this proves the worker, shadow record,
 * telemetry and report wiring, not live model accuracy. The turns are
 * synthetic and never printed by the report (counts and scores only).
 */
import { pathToFileURL } from 'node:url';
import { createMemoryExtractionWorker } from '../src/memory/extract.ts';
import type { UnextractedTurn } from '../src/memory/extract-queue.ts';
import {
  DEFAULT_CANDIDATE_THRESHOLD,
  REPORT_BOUNDS,
  buildGateReport,
  formatGateReport,
  recordsFromJournalText,
  type GateReport,
} from './memory-gate-report.ts';

export const MEMORY_TURNS = 200;
export const NOISE_TURNS = 200;

const MEMORY_PHRASES = [
  'I prefer oat milk in coffee every morning.',
  'My favourite colour is teal.',
  'I am allergic to peanuts.',
  'I usually go for a long walk on Sundays.',
  'I am learning to play the piano.',
  'My sister lives in a small coastal town.',
  'I like my tea without sugar.',
  'I work from home three days a week.',
  'I am trying to read more books this year.',
  'I keep my keys in the blue bowl by the door.',
];

const NOISE_PHRASES = [
  'Tell me a fact about clouds today.',
  'What is a simple way to boil an egg?',
  'How many minutes are in an hour?',
  'Give me a short rhyme about the sea.',
  'What is the capital of a made-up country?',
  'Can you suggest a name for a paper plane?',
  'How do I fold a square piece of paper?',
  'What is a good colour for a kite?',
  'Tell me something interesting about rainbows.',
  'What is the plural of the word cloud?',
];

type TurnLabel = 'memory' | 'noise';

interface LabelledTurn {
  turn: UnextractedTurn;
  label: TurnLabel;
  index: number;
}

function buildTurns(): LabelledTurn[] {
  const turns: LabelledTurn[] = [];
  for (let index = 0; index < MEMORY_TURNS; index += 1) {
    const memoryPhrase = MEMORY_PHRASES[index % MEMORY_PHRASES.length] ?? MEMORY_PHRASES[0] ?? '';
    const noisePhrase = NOISE_PHRASES[index % NOISE_PHRASES.length] ?? NOISE_PHRASES[0] ?? '';
    turns.push({
      label: 'memory',
      index,
      turn: {
        messageId: `msg_shadow_memory_${index}`,
        conversationId: `cnv_shadow_${index}`,
        surface: 'web_text',
        userText: `Synthetic memory turn ${index}: ${memoryPhrase}`,
        assistantText: 'Noted.',
      },
    });
    turns.push({
      label: 'noise',
      index,
      turn: {
        messageId: `msg_shadow_noise_${index}`,
        conversationId: `cnv_shadow_${index}`,
        surface: 'web_text',
        userText: `Synthetic noise turn ${index}: ${noisePhrase}`,
        assistantText: 'Here is a short answer.',
      },
    });
  }
  return turns;
}

function gateScoreFor(label: TurnLabel, index: number): number {
  // Memory turns score 0.22..0.78; noise turns score 0.04..0.16, rounded to 2 decimals in the journal.
  return label === 'memory' ? 0.22 + (index % 15) * 0.04 : 0.04 + (index % 9) * 0.015;
}

export interface ShadowEvaluation {
  turns: number;
  memoryTurns: number;
  noiseTurns: number;
  journalLines: string[];
  report: GateReport;
  lines: string[];
}

export async function runShadowEvaluation(options: { candidateThreshold?: number } = {}): Promise<ShadowEvaluation> {
  const labelled = buildTurns();
  const byText = new Map(labelled.map((item) => [item.turn.userText, item]));
  const journalLines: string[] = [];
  const worker = createMemoryExtractionWorker({
    db: {} as never,
    extractor: async ({ userText }) => {
      const item = byText.get(userText);
      if (item?.label === 'memory') {
        return {
          ops: [{ op: 'add', kind: 'fact', content: 'Synthetic stored fact from the shadow evaluation.', confidence: 0.9 }],
          dropped: { secret: 0, sensitive: 0 },
        };
      }
      return { ops: [], dropped: { secret: 0, sensitive: 0 } };
    },
    embedder: {
      modelId: 'synthetic-shadow-embedder',
      dim: 4,
      embed: async () => [0, 0, 0, 1],
      embedMany: async (texts) => texts.map(() => [0, 0, 0, 1]),
    },
    listUnextracted: async () => labelled.map((item) => item.turn),
    listAccounts: async () => [{ userId: 'synthetic-account' }],
    matchMemories: async () => [],
    applyExtractionOps: async () => undefined,
    memoryAvailable: async () => true,
    journal: (event, fields = {}) => {
      journalLines.push(JSON.stringify({ event, ...fields }));
    },
    clock: () => 1_700_000_000_000,
    memoryGate: {
      enforce: false,
      score: async ({ userText }) => {
        const item = byText.get(userText);
        if (item === undefined) throw new Error('unknown synthetic turn');
        return gateScoreFor(item.label, item.index);
      },
    },
    debounceMs: 1,
    maxAttempts: 1,
  });
  worker.enqueue('synthetic-account');
  await worker.idle();
  await worker.stop();
  const { records, ignoredLines, recordedThresholds } = recordsFromJournalText(journalLines.join('\n'));
  const report = buildGateReport(records, {
    candidateThreshold: options.candidateThreshold ?? DEFAULT_CANDIDATE_THRESHOLD,
    thresholds: [0.05, 0.1, 0.2, 0.3, 0.4, 0.5],
    bounds: REPORT_BOUNDS,
    ignoredLines,
    recordedThresholds,
  });
  const lines = [
    `synthetic shadow evaluation: ${labelled.length} turns (${MEMORY_TURNS} labelled memory-worthy, ${NOISE_TURNS} noise) through the real createMemoryExtractionWorker in shadow mode; gate scorer and extractor are deterministic label-driven doubles (no model call)`,
    ...formatGateReport(report, 'worker v2.memory_gate_shadow journal lines'),
  ];
  return { turns: labelled.length, memoryTurns: MEMORY_TURNS, noiseTurns: NOISE_TURNS, journalLines, report, lines };
}

async function main(): Promise<void> {
  const thresholdArg = process.argv.find((arg) => arg.startsWith('--threshold='));
  const candidate = thresholdArg === undefined ? DEFAULT_CANDIDATE_THRESHOLD : Number(thresholdArg.slice('--threshold='.length));
  if (!Number.isFinite(candidate) || candidate < 0 || candidate > 1) throw new Error('--threshold must be a number from 0 to 1');
  const result = await runShadowEvaluation({ candidateThreshold: candidate });
  for (const line of result.lines) console.log(line);
  process.exitCode = result.report.go ? 0 : 1;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
