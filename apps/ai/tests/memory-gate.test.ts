import { describe, expect, it } from 'vitest';
import { memoryGateMode, memoryGateModeReport } from '../src/memory-gate.ts';

describe('memory gate mode', () => {
  it.each([
    [undefined, 'off', true],
    ['', 'off', true],
    ['off', 'off', true],
    ['shadow', 'shadow', true],
    ['on', 'on', true],
  ] as const)('resolves %s to %s with valid=%s', (raw, mode, valid) => {
    const env = raw === undefined ? {} : { BOB_MEMORY_GATE: raw };
    expect(memoryGateModeReport(env)).toEqual({ mode, valid });
    expect(memoryGateMode(env)).toBe(mode);
  });

  it.each(['shdow', 'Shadow', 'ON', 'true', '1', 'shadow ', 'off,shadow'])('reports %s as invalid and treats it as off', (raw) => {
    expect(memoryGateModeReport({ BOB_MEMORY_GATE: raw })).toEqual({ mode: 'off', valid: false });
    expect(memoryGateMode({ BOB_MEMORY_GATE: raw })).toBe('off');
  });
});
