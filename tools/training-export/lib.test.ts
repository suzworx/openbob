import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TEMPLATES, argumentsValid, assertTemplateAnchors, buildJsonl, buildManifest, chatJsonlLine, extractJsonObject,
  generateSyntheticDataset, scoreSyntheticReply,
} from './lib.ts';

const fixtures = JSON.parse(readFileSync(new URL('../../apps/ai/evals/data/tools.json', import.meta.url), 'utf8')) as Array<{
  input?: unknown; expected?: string[]; category?: string; args?: Record<string, Record<string, unknown>>;
}>;
const fixtureInputs = new Set(fixtures.map((fixture) => (typeof fixture.input === 'string' ? fixture.input : '')).filter((input) => input !== ''));
const handwrittenFixtures = fixtures.flatMap((fixture) => (
  typeof fixture.input === 'string' && Array.isArray(fixture.expected) && typeof fixture.category === 'string'
    ? [{ input: fixture.input, expected: fixture.expected, category: fixture.category, ...(fixture.args === undefined ? {} : { args: fixture.args }) }]
    : []
));

describe('synthetic training export from eval fixtures', () => {
  it('anchors every template in a real synthetic eval fixture and rejects an unknown anchor', () => {
    expect(() => assertTemplateAnchors(fixtureInputs)).not.toThrow();
    expect(() => assertTemplateAnchors(new Set())).toThrow(/source fixture not found/);
  });

  it('generates at least 300 train and 100 held-out cases with no template in both splits', () => {
    const { train, heldout, handwritten, manifest } = generateSyntheticDataset({ handwrittenFixtures });
    expect(train.length).toBe(320);
    expect(heldout.length).toBe(112);
    expect(train.length).toBeGreaterThanOrEqual(300);
    expect(heldout.length).toBeGreaterThanOrEqual(100);
    expect(handwritten.length).toBeGreaterThanOrEqual(60);
    expect(manifest.counts).toEqual({ train: 320, heldout: 112, handwritten: handwritten.length });
    expect(manifest.splitBy).toBe('template');
    const trainTemplates = new Set(train.map((item) => item.template));
    const heldoutTemplates = new Set(heldout.map((item) => item.template));
    for (const template of heldoutTemplates) expect(trainTemplates.has(template)).toBe(false);
    for (const template of trainTemplates) expect(heldoutTemplates.has(template)).toBe(false);
    expect(manifest.templates.train.sort()).toEqual([...trainTemplates].sort());
    expect(manifest.templates.heldout.sort()).toEqual([...heldoutTemplates].sort());
    for (const template of TEMPLATES) expect(manifest.sourceFixtures.anchors[template.id]).toBe(template.sourceFixture);
    const anchors = new Set(TEMPLATES.map((template) => template.sourceFixture));
    const generatedInputs = new Set([...train, ...heldout].map((item) => item.input));
    for (const item of handwritten) {
      expect(anchors.has(item.input)).toBe(false);
      expect(generatedInputs.has(item.input)).toBe(false);
      expect(item.messages[0]?.role).toBe('system');
      expect(item.messages.at(-1)?.role).toBe('assistant');
      expect(item.messages.at(-2)?.role).toBe('user');
      const scored = scoreSyntheticReply(item.target, item.argsMatch, item.messages.at(-1)?.content ?? '');
      expect(scored.ok).toBe(true);
    }
    expect(manifest.handwritten.count).toBe(handwritten.length);
    expect(manifest.handwritten.categories.length).toBeGreaterThanOrEqual(3);
    expect(manifest.handwritten.sha256).toBe(manifest.sha256.handwritten);
    expect(Object.keys(manifest.handwritten.cases[0] ?? {})).toEqual(expect.arrayContaining(['line', 'category', 'expectedTool']));
  });

  it('has unique user inputs across every case and emits pure TRL chat JSONL', () => {
    const { train, heldout, handwritten } = generateSyntheticDataset({ handwrittenFixtures });
    const inputs = [...train, ...heldout, ...handwritten].map((item) => item.input);
    expect(new Set(inputs).size).toBe(inputs.length);
    for (const item of [...train, ...heldout]) {
      expect(item.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant']);
      expect(item.messages[1]?.content).toBe(item.input);
      const line = JSON.parse(chatJsonlLine(item)) as Record<string, unknown>;
      expect(Object.keys(line)).toEqual(['messages']);
      const messages = line.messages as Array<{ role: string; content: string }>;
      expect(messages).toHaveLength(3);
      const target = JSON.parse(messages[2]?.content ?? '') as { tool: string | null; arguments: Record<string, unknown> };
      expect(target.tool === null || ['set_timer', 'create_reminder', 'list_reminders', 'remember', 'list_tasks', 'create_task'].includes(target.tool)).toBe(true);
      expect(argumentsValid(target.tool, target.arguments)).toBe(true);
      const scored = scoreSyntheticReply(target, item.argsMatch, messages[2]?.content ?? '');
      expect(scored).toMatchObject({ ok: true, toolMatch: true, argumentsValid: true, argsMatch: true });
    }
    for (const item of handwritten) {
      const line = JSON.parse(chatJsonlLine(item)) as Record<string, unknown>;
      expect(Object.keys(line)).toEqual(['messages']);
      const messages = line.messages as Array<{ role: string; content: string }>;
      expect(messages.length).toBeGreaterThanOrEqual(3);
      const target = JSON.parse(messages.at(-1)?.content ?? '') as { tool: string | null; arguments: Record<string, unknown> };
      expect(argumentsValid(target.tool, target.arguments)).toBe(true);
      expect(scoreSyntheticReply(target, item.argsMatch, messages.at(-1)?.content ?? '').ok).toBe(true);
    }
  });

  it('is deterministic for a seed and records aligned per-line metadata and hashes', () => {
    const first = generateSyntheticDataset({ seed: 7, handwrittenFixtures });
    const second = generateSyntheticDataset({ seed: 7, handwrittenFixtures });
    expect(buildJsonl(first.train)).toBe(buildJsonl(second.train));
    expect(buildJsonl(first.heldout)).toBe(buildJsonl(second.heldout));
    expect(buildJsonl(first.handwritten)).toBe(buildJsonl(second.handwritten));
    expect(first.manifest.sha256).toEqual(second.manifest.sha256);
    expect(Object.keys(first.manifest.cases.train[0] ?? {})).toEqual(expect.arrayContaining(['line', 'template', 'expectedTool']));
    const line = JSON.parse(buildJsonl(first.train).split('\n')[0] ?? '{}') as { messages: Array<{ content: string }> };
    const target = JSON.parse(line.messages[2]?.content ?? '') as { tool: string | null };
    expect(first.manifest.cases.train[0]?.expectedTool).toBe(target.tool);
    const rebuilt = buildManifest(first.train, first.heldout, first.handwritten, { seed: 7 });
    expect(rebuilt.sha256).toEqual(first.manifest.sha256);
    expect(rebuilt.counts.handwritten).toBe(first.handwritten.length);
  });

  it('has each template generate at least the default per-template count', () => {
    for (const template of TEMPLATES) {
      const generated = template.generate();
      expect(generated.length, template.id).toBeGreaterThanOrEqual(template.split === 'train' ? 40 : 28);
      const inputs = generated.map((item) => item.input);
      expect(new Set(inputs).size, template.id).toBe(inputs.length);
    }
    expect(() => generateSyntheticDataset({ trainPerTemplate: 1000, handwrittenFixtures })).toThrow(/requested 1000/);
  });
});

describe('rule scoring for synthetic replies', () => {
  const timerTarget = { tool: 'set_timer', arguments: { duration: 600 } };
  const timerArgs = { set_timer: { duration: { anyOf: [600, 'PT10M'] } } };

  it('accepts a valid tool call and rejects wrong tool, invalid args and missing JSON', () => {
    expect(scoreSyntheticReply(timerTarget, timerArgs, '{"tool":"set_timer","arguments":{"duration":600}}')).toMatchObject({ ok: true });
    expect(scoreSyntheticReply(timerTarget, timerArgs, '```json\n{"tool":"set_timer","arguments":{"duration":"PT10M"}}\n```')).toMatchObject({ ok: true });
    expect(scoreSyntheticReply(timerTarget, timerArgs, '{"tool":"set_timer","arguments":{"duration":300}}')).toMatchObject({
      ok: false, toolMatch: true, argumentsValid: true, argsMatch: false,
    });
    expect(scoreSyntheticReply(timerTarget, timerArgs, '{"tool":"remember","arguments":{"content":"x"}}')).toMatchObject({ ok: false, toolMatch: false });
    expect(scoreSyntheticReply(timerTarget, timerArgs, '{"tool":"set_timer","arguments":{}}')).toMatchObject({ ok: false, argumentsValid: false });
    expect(scoreSyntheticReply(timerTarget, timerArgs, 'I would set a timer.').ok).toBe(false);
  });

  it('scores a no-tool target only when the reply chooses null', () => {
    const target = { tool: null, arguments: {} };
    expect(scoreSyntheticReply(target, undefined, '{"tool":null,"arguments":{}}')).toMatchObject({ ok: true, toolMatch: true });
    expect(scoreSyntheticReply(target, undefined, '{"tool":"list_tasks","arguments":{}}').ok).toBe(false);
    expect(scoreSyntheticReply(target, undefined, 'just chatting').ok).toBe(false);
  });

  it('validates arguments per tool', () => {
    expect(argumentsValid('set_timer', { duration: 'PT10M', label: 'tea' })).toBe(true);
    expect(argumentsValid('set_timer', { duration: 0 })).toBe(false);
    expect(argumentsValid('create_reminder', { text: 'water plants', repeat: 'weekdays', when: '2026-12-23T09:00:00Z' })).toBe(true);
    expect(argumentsValid('create_reminder', { text: 'x', repeat: 'sometimes' })).toBe(false);
    expect(argumentsValid('create_reminder', { text: 'x', every_hours: 13 })).toBe(false);
    expect(argumentsValid('list_reminders', {})).toBe(true);
    expect(argumentsValid('list_reminders', { scope: 'today' })).toBe(false);
    expect(argumentsValid('remember', { content: 'I like tea' })).toBe(true);
    expect(argumentsValid('remember', { content: '' })).toBe(false);
    expect(argumentsValid('list_tasks', { status: 'completed' })).toBe(true);
    expect(argumentsValid('list_tasks', { status: 'maybe' })).toBe(false);
    expect(argumentsValid('create_task', { title: 'Buy milk' })).toBe(true);
    expect(argumentsValid('create_task', {})).toBe(false);
    expect(argumentsValid(null, {})).toBe(true);
    expect(argumentsValid(null, { tool: 'x' })).toBe(false);
    expect(argumentsValid('unknown_tool', {})).toBe(false);
  });

  it('extracts the first balanced JSON object from prose and ignores malformed braces', () => {
    expect(extractJsonObject('note {"tool":"remember","arguments":{"content":"a } brace"}} tail')).toEqual({
      tool: 'remember', arguments: { content: 'a } brace' },
    });
    expect(extractJsonObject('not json')).toBeUndefined();
    expect(extractJsonObject('{bad} {"tool":null,"arguments":{}}')).toEqual({ tool: null, arguments: {} });
  });
});
