import type { Tool } from 'ai';
import { moduleJournal } from '../platform/logger.ts';
import type { Db } from '../platform/db/db.ts';
import { createNemoClient, nemoConfigFromEnv, type NemoClient } from './nemo.ts';
import {
  checkInput,
  checkOutput,
  checkToolArguments,
  markToolResult,
  SAFETY_OFF,
  SAFETY_REFUSAL_TEXT,
  SAFETY_UNAVAILABLE,
  type EffectiveSafetyMode,
  type RailCheck,
  type RailVerdict,
  type SafetySetting,
  type SafetySurface,
  type ToolResultVerdict,
} from './rails.ts';
import { getSpaceSafetyRails, setSpaceSafetyRails } from './store.ts';
import type { SpaceSafetyRailsView } from './schemas.ts';

const journal = moduleJournal('safety');

interface SafetyOutputResult {
  verdict: RailVerdict;
  text: string;
}

export interface SafetyService {
  settingsForSpace(userId: string, spaceId: string | null): Promise<SafetySetting>;
  /** Journals v2.safety_rails_unavailable with an enum reason and returns the fail-closed setting. */
  unavailable(reason: string): SafetySetting;
  getSettings(userId: string, spaceId: string): Promise<SpaceSafetyRailsView>;
  saveSettings(userId: string, spaceId: string, raw: unknown): Promise<SpaceSafetyRailsView>;
  checkInput(setting: SafetySetting, text: string, surface: SafetySurface, signal?: AbortSignal): Promise<RailVerdict>;
  checkOutput(setting: SafetySetting, text: string, surface: SafetySurface, signal?: AbortSignal): Promise<SafetyOutputResult>;
  checkToolArguments(setting: SafetySetting, args: unknown, surface: SafetySurface): Promise<RailVerdict>;
  markToolResult(setting: SafetySetting, result: unknown, surface: SafetySurface): Promise<ToolResultVerdict>;
  applyToolFilter(
    setting: SafetySetting,
    surface: SafetySurface,
    filter: (tools: Record<string, Tool>) => Record<string, Tool>,
  ): (tools: Record<string, Tool>) => Record<string, Tool>;
}

type Outcome = 'allowed' | 'blocked' | 'marked' | 'error';
type Phase = 'input' | 'output' | 'tool_call' | 'tool_result';

function logOutcome(surface: SafetySurface, phase: Phase, mode: EffectiveSafetyMode, check: RailCheck | null, outcome: Outcome): void {
  journal('v2.safety_rail', { surface, phase, mode, check: check ?? 'none', outcome });
}

export function createSafetyService(deps: { getDb(): Promise<Db>; nemo?: NemoClient }): SafetyService {
  const nemo = deps.nemo;

  async function hookCheck(setting: SafetySetting, phase: 'input' | 'output', text: string, surface: SafetySurface, signal?: AbortSignal): Promise<RailVerdict | null> {
    if (!nemo) return null;
    const result = await nemo.check(phase, text, signal);
    if (result.verdict === 'allow') {
      logOutcome(surface, phase, setting.mode, null, 'allowed');
      return { blocked: false, check: null };
    }
    const outcome: Outcome = result.verdict === 'block' ? 'blocked' : 'error';
    logOutcome(surface, phase, setting.mode, 'nemo_hook', outcome);
    return { blocked: true, check: 'nemo_hook' };
  }

  async function checkInputSetting(setting: SafetySetting, text: string, surface: SafetySurface, signal?: AbortSignal): Promise<RailVerdict> {
    if (setting.mode === 'off') return { blocked: false, check: null };
    const local = checkInput(setting, text);
    if (local.blocked) {
      logOutcome(surface, 'input', setting.mode, local.check, 'blocked');
      return local;
    }
    const hook = await hookCheck(setting, 'input', text, surface, signal);
    if (hook !== null) return hook;
    logOutcome(surface, 'input', setting.mode, null, 'allowed');
    return { blocked: false, check: null };
  }

  async function checkOutputSetting(setting: SafetySetting, text: string, surface: SafetySurface, signal?: AbortSignal): Promise<SafetyOutputResult> {
    if (setting.mode === 'off') return { verdict: { blocked: false, check: null }, text };
    const local = checkOutput(setting, text);
    if (local.blocked) {
      logOutcome(surface, 'output', setting.mode, local.check, 'blocked');
      return { verdict: local, text: SAFETY_REFUSAL_TEXT };
    }
    const hook = await hookCheck(setting, 'output', text, surface, signal);
    if (hook?.blocked === true) return { verdict: hook, text: SAFETY_REFUSAL_TEXT };
    if (hook === null) logOutcome(surface, 'output', setting.mode, null, 'allowed');
    return { verdict: { blocked: false, check: null }, text };
  }

  async function checkToolArgsSetting(setting: SafetySetting, args: unknown, surface: SafetySurface): Promise<RailVerdict> {
    if (setting.mode === 'off') return { blocked: false, check: null };
    const local = checkToolArguments(setting, args);
    logOutcome(surface, 'tool_call', setting.mode, local.check, local.blocked ? 'blocked' : 'allowed');
    return local;
  }

  async function markResultSetting(setting: SafetySetting, result: unknown, surface: SafetySurface): Promise<ToolResultVerdict> {
    if (setting.mode === 'off') return { marked: false, check: null, value: result };
    const verdict = markToolResult(setting, result);
    if (verdict.marked) logOutcome(surface, 'tool_result', setting.mode, verdict.check, 'marked');
    return verdict;
  }

  function markUnavailable(reason: string): SafetySetting {
    journal('v2.safety_rails_unavailable', { reason });
    return SAFETY_UNAVAILABLE;
  }

  return {
    async settingsForSpace(userId, spaceId) {
      if (!spaceId) return SAFETY_OFF;
      try {
        const view = await getSpaceSafetyRails(await deps.getDb(), userId, spaceId);
        return { mode: view.mode, customTerms: view.custom_terms };
      } catch (error) {
        return markUnavailable(error instanceof Error ? error.name : 'unknown');
      }
    },
    unavailable: markUnavailable,
    async getSettings(userId, spaceId) {
      return getSpaceSafetyRails(await deps.getDb(), userId, spaceId);
    },
    async saveSettings(userId, spaceId, raw) {
      return setSpaceSafetyRails(await deps.getDb(), userId, spaceId, raw);
    },
    checkInput: checkInputSetting,
    checkOutput: checkOutputSetting,
    checkToolArguments: checkToolArgsSetting,
    markToolResult: markResultSetting,
    applyToolFilter(setting, surface, filter) {
      return (tools) => {
        const permitted = filter(tools);
        if (setting.mode === 'off') return permitted;
        return Object.fromEntries(Object.entries(permitted).map(([name, definition]) => {
          const execute = definition.execute;
          if (!execute) return [name, definition];
          return [name, {
            ...definition,
            execute: async (input: unknown, options: Parameters<NonNullable<Tool['execute']>>[1]) => {
              const args = await checkToolArgsSetting(setting, input, surface);
              if (args.blocked) return { ok: false, error: 'rail_blocked', check: args.check };
              const output = await execute(input, options);
              return (await markResultSetting(setting, output, surface)).value;
            },
          }];
        }));
      };
    },
  };
}

export function createSafetyServiceFromEnv(input: { getDb(): Promise<Db>; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): SafetyService {
  const config = nemoConfigFromEnv(input.env ?? process.env);
  const nemo = config ? createNemoClient(config, input.fetchImpl) : undefined;
  return createSafetyService({ getDb: input.getDb, ...(nemo ? { nemo } : {}) });
}
