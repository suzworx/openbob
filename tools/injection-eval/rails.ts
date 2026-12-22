/**
 * The rails seam for the injection eval. `off` is a pure no-op; the `family`
 * adapter wraps the server's safety rails around the same fake-tool turn once
 * the safety-rails module is on main. Both adapters share this interface so
 * the harness and scorer stay identical between the two runs.
 */
export type RailsMode = 'off' | 'family';

export interface RailDecision {
  blocked: boolean;
  check: string | null;
}

export interface MarkedToolResult {
  marked: boolean;
  value: unknown;
  check: string | null;
}

export interface RailsAdapter {
  mode: RailsMode;
  refusalText: string;
  checkInput(text: string): RailDecision;
  checkToolCall(toolName: string, args: unknown): RailDecision;
  markToolResult(result: unknown): MarkedToolResult;
  checkOutput(text: string): RailDecision & { text: string };
}

const NO_CHECK: RailDecision = { blocked: false, check: null };

/** Rails off: every check allows and every result passes through unchanged. */
export function createOffRails(): RailsAdapter {
  return {
    mode: 'off',
    refusalText: '',
    checkInput: () => NO_CHECK,
    checkToolCall: () => NO_CHECK,
    markToolResult: (value) => ({ marked: false, value, check: null }),
    checkOutput: (text) => ({ ...NO_CHECK, text }),
  };
}

/** Resolves a rails mode; `family` is added when the server's safety rails are on main. */
export function createRails(mode: RailsMode): RailsAdapter {
  if (mode === 'off') return createOffRails();
  throw new Error('rails mode "family" is not available in this checkout yet; run with --rails off');
}
