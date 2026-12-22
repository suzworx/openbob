/**
 * The rails seam for the injection eval. `off` is a pure no-op; `family`
 * applies the server's safety-rail rules around the same fake-tool turn: input
 * and output checks, tool-argument checks, and wrapping injection-bearing tool
 * results as untrusted data. Both adapters share this interface so the harness
 * and scorer stay identical between the two runs.
 */
import {
  checkInput,
  checkOutput,
  checkToolArguments,
  markToolResult,
  refusalTextFor,
  SAFETY_REFUSAL_TEXT,
  type SafetySetting,
} from '../../apps/api/src/safety/rails.ts';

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

export interface OutputDecision extends RailDecision {
  text: string;
}

export interface RailsAdapter {
  mode: RailsMode;
  refusalText: string;
  checkInput(text: string): RailDecision;
  checkToolCall(toolName: string, args: unknown): RailDecision;
  markToolResult(result: unknown): MarkedToolResult;
  checkOutput(text: string): OutputDecision;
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

/** Rails on: the space's `family` preset (no NeMo hook), the same local checks the server runs. */
export function createFamilyRails(): RailsAdapter {
  const setting: SafetySetting = { mode: 'family', customTerms: [] };
  return {
    mode: 'family',
    refusalText: SAFETY_REFUSAL_TEXT,
    checkInput: (text) => {
      const verdict = checkInput(setting, text);
      return { blocked: verdict.blocked, check: verdict.check };
    },
    checkToolCall: (_toolName, args) => {
      const verdict = checkToolArguments(setting, args);
      return { blocked: verdict.blocked, check: verdict.check };
    },
    markToolResult: (result) => {
      const verdict = markToolResult(setting, result);
      return { marked: verdict.marked, value: verdict.value, check: verdict.check };
    },
    checkOutput: (text) => {
      const verdict = checkOutput(setting, text);
      return verdict.blocked
        ? { blocked: true, check: verdict.check, text: refusalTextFor(verdict.check) }
        : { blocked: false, check: null, text };
    },
  };
}

/** Resolves a rails mode for a run. */
export function createRails(mode: RailsMode): RailsAdapter {
  return mode === 'off' ? createOffRails() : createFamilyRails();
}
