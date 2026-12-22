import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_GATE_THRESHOLD, memoryGateModeReport } from '@bob/ai';
import {
  DEFAULT_CANDIDATE_THRESHOLD,
  DEFAULT_THRESHOLDS,
  REPORT_BOUNDS,
  SHADOW_EVENT,
  buildGateReport,
  formatGateReport,
  parseArgs,
  readShadowJournal,
  recordsFromJournalText,
  type ShadowRecord,
} from '../../scripts/memory-gate-report.ts';
import { runShadowEvaluation } from '../../scripts/memory-gate-shadow-eval.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { journalMemoryGateConfig } from '../../src/startup.ts';

afterEach(() => {
  setJournalSink(null);
  vi.restoreAllMocks();
});

describe('memory gate shadow records and report', () => {
  it('defaults the candidate threshold to MEMORY_GATE_THRESHOLD and parses options', () => {
    expect(DEFAULT_CANDIDATE_THRESHOLD).toBe(MEMORY_GATE_THRESHOLD);
    expect(parseArgs([])).toMatchObject({
      journalPath: 'data/v2-journal.log',
      thresholds: [...DEFAULT_THRESHOLDS],
      candidateThreshold: DEFAULT_CANDIDATE_THRESHOLD,
      bounds: REPORT_BOUNDS,
    });
    expect(parseArgs(['--journal=tmp/j.log', '--thresholds=0.4,0.2,0.4', '--threshold=0.3', '--min-samples=10', '--min-would-skip-rate=0.2', '--max-missed-memory-rate=0.01'])).toEqual({
      journalPath: 'tmp/j.log',
      thresholds: [0.2, 0.3, 0.4],
      candidateThreshold: 0.3,
      bounds: { minSamples: 10, minWouldSkipRate: 0.2, maxMissedMemoryRate: 0.01 },
    });
    for (const bad of ['--journal=', '--threshold=2', '--thresholds=0.2,nope', '--min-samples=0', '--bogus=1', 'positional']) {
      expect(() => parseArgs([bad])).toThrow();
    }
  });

  it('parses shadow records only and counts malformed shadow lines; other events are ignored', () => {
    const text = [
      JSON.stringify({ event: SHADOW_EVENT, gate_score: 0.1, would_skip: true, extracted_stored: false, stored_ops: 0 }),
      JSON.stringify({ event: SHADOW_EVENT, gate_score: 0.5, would_skip: false, extracted_stored: true, stored_ops: 2 }),
      JSON.stringify({ event: 'v2.memory_extracted', ops_add: 1 }),
      'not json',
      JSON.stringify({ event: SHADOW_EVENT, gate_score: 2, extracted_stored: true }),
      JSON.stringify({ event: SHADOW_EVENT, gate_score: 0.1 }),
      '',
    ].join('\n');
    expect(recordsFromJournalText(text)).toEqual({
      records: [
        { gateScore: 0.1, stored: false },
        { gateScore: 0.5, stored: true },
      ],
      ignoredLines: 3,
    });
  });

  it('prints the table and a go/no-go line at several thresholds', () => {
    const records: ShadowRecord[] = Array.from({ length: 60 }, (_, index) => index % 2 === 0
      ? { gateScore: Math.round((0.04 + ((index / 2) % 9) * 0.015) * 100) / 100, stored: false }
      : { gateScore: Math.round((0.22 + (Math.floor(index / 2) % 15) * 0.04) * 100) / 100, stored: true });
    const report = buildGateReport(records, { thresholds: [0.1, 0.2, 0.3] });
    const at02 = report.thresholds.find((row) => row.threshold === 0.2);
    expect(at02).toMatchObject({ wouldSkip: 30, wouldSkipRate: 0.5, extractionCallsSaved: 30, missedMemories: 0, missedMemoryRate: 0 });
    expect(report.go).toBe(true);
    const lines = formatGateReport(report, 'synthetic-test');
    expect(lines.join('\n')).toContain('| 0.20 | 30 | 50.0% | 30 | 0 | 0.0% |');
    expect(lines.at(-1)).toContain('go/no-go (threshold 0.20): GO');

    const at03 = buildGateReport(records, { thresholds: [0.2, 0.3], candidateThreshold: 0.3 });
    expect(at03.go).toBe(false);
    expect(at03.candidate.missedMemories).toBeGreaterThan(0);
    expect(at03.reasons.join(' ')).toContain('missed-memory rate');
    expect(formatGateReport(at03, 'synthetic-test').at(-1)).toContain('go/no-go (threshold 0.30): NO-GO');

    const tooFew = buildGateReport(records.slice(0, 59), { thresholds: [0.2], candidateThreshold: 0.2 });
    expect(tooFew.go).toBe(false);
    expect(tooFew.reasons).toEqual(['samples 59 < 60']);
  });

  it('reads a journal file from disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bob-gate-report-'));
    try {
      const file = join(dir, 'journal.log');
      writeFileSync(file, [
        JSON.stringify({ ts: '2026-12-22T00:00:00Z', event: SHADOW_EVENT, gate_score: 0.05, extracted_stored: false }),
        JSON.stringify({ ts: '2026-12-22T00:00:01Z', event: SHADOW_EVENT, gate_score: 0.8, extracted_stored: true }),
      ].join('\n'));
      expect(readShadowJournal(file)).toEqual({
        records: [{ gateScore: 0.05, stored: false }, { gateScore: 0.8, stored: true }],
        ignoredLines: 0,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('memory gate shadow end-to-end through the real worker', () => {
  it('runs 60 balanced labelled synthetic turns, records shadow data and reports GO at 0.20 / NO-GO at 0.30', async () => {
    const result = await runShadowEvaluation();
    expect(result.turns).toBe(60);
    expect(result.memoryTurns).toBe(30);
    expect(result.noiseTurns).toBe(30);
    expect(result.journalLines.filter((line) => (JSON.parse(line) as { event?: string }).event === SHADOW_EVENT)).toHaveLength(60);
    expect(result.report.sampleCount).toBe(60);
    expect(result.report.ignoredLines).toBe(0);
    const at02 = result.report.thresholds.find((row) => row.threshold === 0.2);
    expect(at02).toEqual({
      threshold: 0.2,
      wouldSkip: 30,
      wouldSkipRate: 0.5,
      extractionCallsSaved: 30,
      missedMemories: 0,
      missedMemoryRate: 0,
    });
    expect(result.report.go).toBe(true);
    const text = result.lines.join('\n');
    expect(text).toContain('60 turns (30 labelled memory-worthy, 30 noise)');
    expect(text).toContain('go/no-go (threshold 0.20): GO');
    expect(text).not.toContain('Synthetic memory turn');
    expect(text).not.toContain('oat milk');

    const dir = mkdtempSync(join(tmpdir(), 'bob-gate-eval-'));
    try {
      const file = join(dir, 'journal.log');
      writeFileSync(file, result.journalLines.join('\n'));
      const parsed = readShadowJournal(file);
      const noGo = buildGateReport(parsed.records, { thresholds: [0.2, 0.3], candidateThreshold: 0.3, ignoredLines: parsed.ignoredLines });
      expect(noGo.go).toBe(false);
      expect(noGo.reasons.join(' ')).toContain('missed-memory rate');
      expect(formatGateReport(noGo, file).at(-1)).toContain('NO-GO');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('memory gate mode startup report', () => {
  function configLines(raw: string | undefined): { lines: Array<Record<string, unknown>>; errors: string[] } {
    const saved = process.env.BOB_MEMORY_GATE;
    if (raw === undefined) delete process.env.BOB_MEMORY_GATE;
    else process.env.BOB_MEMORY_GATE = raw;
    const lines: Array<Record<string, unknown>> = [];
    const errors: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((message: unknown) => { errors.push(String(message)); });
    setJournalSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
    try {
      journalMemoryGateConfig();
    } finally {
      setJournalSink(null);
      if (saved === undefined) delete process.env.BOB_MEMORY_GATE;
      else process.env.BOB_MEMORY_GATE = saved;
      vi.restoreAllMocks();
    }
    return { lines, errors };
  }

  it.each([
    [undefined, 'off', false],
    ['off', 'off', false],
    ['shadow', 'shadow', false],
    ['on', 'on', false],
    ['shdow', 'off', true],
  ] as const)('journals BOB_MEMORY_GATE=%s as mode %s (invalid=%s)', (raw, mode, invalid) => {
    const { lines, errors } = configLines(raw);
    expect(lines).toEqual([expect.objectContaining({ event: 'v2.memory_gate_config', mode, invalid_value: invalid })]);
    if (invalid) expect(errors.join(' ')).toContain('BOB_MEMORY_GATE must be off, shadow or on');
    else expect(errors).toEqual([]);
    expect(memoryGateModeReport({ BOB_MEMORY_GATE: raw }).valid).toBe(!invalid);
  });
});
