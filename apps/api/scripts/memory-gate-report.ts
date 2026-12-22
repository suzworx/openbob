/**
 * Memory gate shadow report: reads `v2.memory_gate_shadow` journal records
 * (written by the real extraction worker in BOB_MEMORY_GATE=shadow mode),
 * prints the would-skip / missed-memory / extraction-calls-saved table at
 * several thresholds, and prints a go / no-go line against stated bounds.
 *
 * Counts and scores only: records carry gate_score, would_skip,
 * extracted_stored and stored_ops. No turn text is read or printed.
 *
 * Usage (from the repo root):
 *   npm run memory:gate-report -- --journal=data/v2-journal.log
 *   npm run memory:gate-report -- --journal=path --thresholds=0.05,0.1,0.2,0.3 --threshold=0.2
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SHADOW_EVENT = 'v2.memory_gate_shadow';
/** Matches MEMORY_GATE_THRESHOLD in apps/ai/src/memory-gate.ts. */
export const DEFAULT_CANDIDATE_THRESHOLD = 0.2;
export const DEFAULT_THRESHOLDS = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5] as const;
export const REPORT_BOUNDS = { minSamples: 60, minWouldSkipRate: 0.1, maxMissedMemoryRate: 0.02 } as const;

export interface ReportBounds {
  minSamples: number;
  minWouldSkipRate: number;
  maxMissedMemoryRate: number;
}

export interface ShadowRecord {
  gateScore: number;
  stored: boolean;
}

export interface ThresholdRow {
  threshold: number;
  wouldSkip: number;
  wouldSkipRate: number;
  extractionCallsSaved: number;
  missedMemories: number;
  missedMemoryRate: number;
}

export interface GateReport {
  sampleCount: number;
  ignoredLines: number;
  thresholds: ThresholdRow[];
  candidateThreshold: number;
  candidate: ThresholdRow;
  bounds: ReportBounds;
  go: boolean;
  reasons: string[];
}

export interface ReportArgs {
  journalPath: string;
  thresholds: number[];
  candidateThreshold: number;
  bounds: ReportBounds;
}

function parsePercentNumber(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${name} requires a number from 0 to 1, got "${raw}"`);
  return value;
}

function parseThresholds(raw: string): number[] {
  const values = raw.split(',').map((part) => parsePercentNumber('--thresholds', part.trim()));
  if (values.length === 0) throw new Error('--thresholds needs at least one value');
  return [...new Set(values)].sort((a, b) => a - b);
}

export function parseArgs(argv: readonly string[]): ReportArgs {
  let journalPath = 'data/v2-journal.log';
  let thresholds: number[] = [...DEFAULT_THRESHOLDS];
  let candidateThreshold = DEFAULT_CANDIDATE_THRESHOLD;
  const bounds: ReportBounds = { ...REPORT_BOUNDS };
  for (const arg of argv) {
    if (!arg.startsWith('--') || !arg.includes('=')) throw new Error(`unknown argument "${arg}" (expected --name=value)`);
    const separator = arg.indexOf('=');
    const key = arg.slice(2, separator);
    const raw = arg.slice(separator + 1);
    if (raw === '') throw new Error(`option --${key} needs =value`);
    switch (key) {
      case 'journal':
        journalPath = raw;
        break;
      case 'thresholds':
        thresholds = parseThresholds(raw);
        break;
      case 'threshold':
        candidateThreshold = parsePercentNumber('--threshold', raw);
        break;
      case 'min-samples': {
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 1) throw new Error('--min-samples requires a positive integer');
        bounds.minSamples = value;
        break;
      }
      case 'min-would-skip-rate':
        bounds.minWouldSkipRate = parsePercentNumber('--min-would-skip-rate', raw);
        break;
      case 'max-missed-memory-rate':
        bounds.maxMissedMemoryRate = parsePercentNumber('--max-missed-memory-rate', raw);
        break;
      default:
        throw new Error(`unknown option --${key}`);
    }
  }
  if (!thresholds.includes(candidateThreshold)) thresholds = [...thresholds, candidateThreshold].sort((a, b) => a - b);
  return { journalPath, thresholds, candidateThreshold, bounds };
}

function recordFromObject(entry: Record<string, unknown>): ShadowRecord | null {
  const score = entry.gate_score;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) return null;
  const storedValue = typeof entry.extracted_stored === 'boolean'
    ? entry.extracted_stored
    : typeof entry.stored_ops === 'number'
      ? entry.stored_ops > 0
      : undefined;
  if (storedValue === undefined) return null;
  return { gateScore: score, stored: storedValue };
}

/** Parses journal JSON lines; non-shadow events are ignored, malformed shadow records are counted. */
export function recordsFromJournalText(text: string): { records: ShadowRecord[]; ignoredLines: number } {
  const records: ShadowRecord[] = [];
  let ignoredLines = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      ignoredLines += 1;
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const entry = parsed as Record<string, unknown>;
    if (entry.event !== SHADOW_EVENT) continue;
    const record = recordFromObject(entry);
    if (record === null) ignoredLines += 1;
    else records.push(record);
  }
  return { records, ignoredLines };
}

function thresholdRow(records: readonly ShadowRecord[], threshold: number): ThresholdRow {
  const wouldSkipRecords = records.filter((record) => record.gateScore < threshold);
  const missed = wouldSkipRecords.filter((record) => record.stored).length;
  const total = Math.max(1, records.length);
  const skipped = wouldSkipRecords.length;
  return {
    threshold,
    wouldSkip: skipped,
    wouldSkipRate: skipped / total,
    extractionCallsSaved: skipped,
    missedMemories: missed,
    missedMemoryRate: skipped === 0 ? 0 : missed / skipped,
  };
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function buildGateReport(
  records: readonly ShadowRecord[],
  options: { thresholds?: readonly number[]; candidateThreshold?: number; bounds?: ReportBounds; ignoredLines?: number } = {},
): GateReport {
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS;
  const candidateThreshold = options.candidateThreshold ?? DEFAULT_CANDIDATE_THRESHOLD;
  const bounds = options.bounds ?? REPORT_BOUNDS;
  const rows = thresholds.map((threshold) => thresholdRow(records, threshold));
  const candidate = rows.find((row) => row.threshold === candidateThreshold) ?? thresholdRow(records, candidateThreshold);
  const reasons: string[] = [];
  if (records.length < bounds.minSamples) reasons.push(`samples ${records.length} < ${bounds.minSamples}`);
  if (candidate.wouldSkipRate < bounds.minWouldSkipRate) {
    reasons.push(`would-skip rate ${percent(candidate.wouldSkipRate)} < ${percent(bounds.minWouldSkipRate)}`);
  }
  if (candidate.missedMemoryRate > bounds.maxMissedMemoryRate) {
    reasons.push(`missed-memory rate ${percent(candidate.missedMemoryRate)} > ${percent(bounds.maxMissedMemoryRate)}`);
  }
  return {
    sampleCount: records.length,
    ignoredLines: options.ignoredLines ?? 0,
    thresholds: rows,
    candidateThreshold,
    candidate,
    bounds,
    go: reasons.length === 0,
    reasons,
  };
}

export function formatGateReport(report: GateReport, source: string): string[] {
  const lines = [
    `memory gate shadow report — source: ${source}`,
    `shadow records: ${report.sampleCount} (ignored malformed/invalid lines: ${report.ignoredLines})`,
    '',
    '| threshold | would-skip | would-skip rate | extraction calls saved | missed memory | missed-memory rate |',
    '| --- | --- | --- | --- | --- | --- |',
    ...report.thresholds.map((row) =>
      `| ${row.threshold.toFixed(2)} | ${row.wouldSkip} | ${percent(row.wouldSkipRate)} | ${row.extractionCallsSaved} | ${row.missedMemories} | ${percent(row.missedMemoryRate)} |`),
    '',
    'definitions: would-skip = gate score < threshold; extraction calls saved = turns with score < threshold (what "on" would skip); "missed memory" = a would-skip turn where extraction stored something (add/update/supersede); missed-memory rate = missed / would-skip turns',
    `bounds at threshold ${report.candidateThreshold.toFixed(2)}: samples >= ${report.bounds.minSamples}; would-skip rate >= ${percent(report.bounds.minWouldSkipRate)}; missed-memory rate <= ${percent(report.bounds.maxMissedMemoryRate)}`,
  ];
  const verdict = report.go
    ? `GO — samples ${report.sampleCount}, would-skip ${report.candidate.wouldSkip} (${percent(report.candidate.wouldSkipRate)}), missed memory ${report.candidate.missedMemories} (${percent(report.candidate.missedMemoryRate)})`
    : `NO-GO — ${report.reasons.join('; ')}`;
  lines.push(`go/no-go (threshold ${report.candidateThreshold.toFixed(2)}): ${verdict}`);
  return lines;
}

/** Reads a journal file and returns its shadow records (throws a clear error if unreadable). */
export function readShadowJournal(journalPath: string): { records: ShadowRecord[]; ignoredLines: number } {
  return recordsFromJournalText(readFileSync(journalPath, 'utf8'));
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const { records, ignoredLines } = readShadowJournal(args.journalPath);
  const report = buildGateReport(records, {
    thresholds: args.thresholds,
    candidateThreshold: args.candidateThreshold,
    bounds: args.bounds,
    ignoredLines,
  });
  for (const line of formatGateReport(report, args.journalPath)) console.log(line);
  process.exitCode = report.go ? 0 : 1;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
