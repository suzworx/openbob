import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getPreset, presetIds } from '@bob/ai';
import { TOOL_CATALOG, isKnownTool } from '../../src/tools/catalog.ts';
function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? sources(resolve(folder, entry.name)) : entry.name.endsWith('.ts') ? [readFileSync(resolve(folder, entry.name), 'utf8')] : []);
}
describe('catalog coverage', () => {
  it('covers every Core SDK tool name, including runtime provider and routine maps', () => {
    const root = resolve(import.meta.dirname, '../../../..');
    const code = [...sources(resolve(root, 'apps/ai/src')), ...sources(resolve(root, 'apps/api/src/integrations')), ...sources(resolve(root, 'apps/api/src/timeline'))].join('\n');
    const discovered = [...code.matchAll(/\b([a-zA-Z_]+):\s*(?:tool|routineTool)\(/g), ...code.matchAll(/tools\.([a-zA-Z_]+)\s*=\s*providerTool\(/g)].map((match) => match[1]);
    const ids = new Set(TOOL_CATALOG.map((entry) => entry.id));
    expect(discovered.filter((id) => !id || !ids.has(id))).toEqual([]);
    expect(ids.has('currentDateTime')).toBe(true);
    expect(ids.size).toBe(TOOL_CATALOG.length);
  });
  // I-42.2-fix: the tool policy filter keeps only catalog tools, so a preset tool named outside apps/ai (game_state is
  // bound in apps/api) slipped past the scan above and was never offered on a device or chat turn.
  it('covers every tool a game preset plays with', () => {
    const ids = new Set(TOOL_CATALOG.map((entry) => entry.id));
    const named = presetIds().flatMap((id) => getPreset(id)?.tools ?? []);
    expect(named).toContain('game_state');
    expect(named.filter((id) => !ids.has(id))).toEqual([]);
  });
  it('marks game_state internal so preferences cannot list or switch it', () => {
    expect(TOOL_CATALOG.filter((entry) => entry.internal).map((entry) => entry.id)).toEqual(['game_state']);
    expect(isKnownTool('game_state')).toBe(false);
    expect(isKnownTool('game_status')).toBe(true);
  });
});
