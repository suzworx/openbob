/** The per-turn game verdict (I-42.2-a6): judged once on the committed transcript, never on a speculative run. */
import { describe, expect, it, vi } from 'vitest';
import { judgedTurn, type DeviceAgentInput } from '../../src/turn/device-agent.ts';

const input = (over: Partial<DeviceAgentInput>): DeviceAgentInput => ({ speculative: {}, toolGate: undefined, journal: vi.fn(), ...over } as DeviceAgentInput);

describe('judgedTurn', () => {
  it('judges the committed transcript once and returns its line', async () => {
    const judge = vi.fn(async () => 'Verdict: cheer');
    expect(await judgedTurn(judge, input({ transcript: 'a kite' }))).toBe('Verdict: cheer');
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge).toHaveBeenCalledWith('a kite', undefined);
  });

  it("passes the turn's signal, so a cancelled turn commits nothing (I-42.2-a8)", async () => {
    const judge = vi.fn(async () => 'x');
    const signal = new AbortController().signal;
    await judgedTurn(judge, input({ transcript: 'a kite', signal }));
    expect(judge).toHaveBeenCalledWith('a kite', signal);
  });

  it('a speculative run never calls the judge, so it never commits', async () => {
    const judge = vi.fn(async () => 'x');
    expect(await judgedTurn(judge, input({ transcript: 'a kite', speculative: { speculative: true } }))).toBeNull();
    expect(judge).not.toHaveBeenCalled();
  });

  it('no transcript, or a closed tool gate, gives no line and no commit', async () => {
    const judge = vi.fn(async () => 'x');
    expect(await judgedTurn(judge, input({}))).toBeNull();
    expect(await judgedTurn(judge, input({ transcript: 'a kite', toolGate: Promise.reject(new Error('turn_scope_moved')) }))).toBeNull();
    expect(judge).not.toHaveBeenCalled();
    expect(await judgedTurn(undefined, input({ transcript: 'a kite' }))).toBeNull();
  });

  it('journals every skip after a judge exists with a closed reason only (plan 42.2)', async () => {
    const journal = vi.fn();
    const judge = vi.fn(async () => 'x');
    await judgedTurn(judge, input({ journal }));
    await judgedTurn(judge, input({ journal, transcript: 'a kite', speculative: { speculative: true } }));
    await judgedTurn(judge, input({ journal, transcript: 'a kite', toolGate: Promise.reject(new Error('turn_scope_moved')) }));
    expect(journal.mock.calls).toEqual([
      ['v2.game_judge', { outcome: 'skipped', reason: 'no_transcript' }],
      ['v2.game_judge', { outcome: 'skipped', reason: 'speculative' }],
      ['v2.game_judge', { outcome: 'skipped', reason: 'gate_failed' }],
    ]);
    // A turn with no judge at all (no game, or a reducer game) is silent, not a skip per turn.
    const silent = vi.fn();
    await judgedTurn(undefined, input({ journal: silent, transcript: 'a kite' }));
    expect(silent).not.toHaveBeenCalled();
  });
});
