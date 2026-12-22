/**
 * Eval spend-cap state and the language-model wrapper that meters every call.
 * Kept separate from chat-model.ts so eval-runner can read the total spent
 * without importing the provider or loading dotenv. Local Ollama calls cost
 * USD 0; a Gateway call that reports no cost fails closed.
 */
import type { LanguageModel } from 'ai';

type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: 'v4' }>;
type GenerateResult = Awaited<ReturnType<LanguageModelV4['doGenerate']>>;

export interface SpendCapState {
  capUsd: number;
  spentUsd: number;
  calls: number;
}

let sharedSpendState: SpendCapState | undefined;

/** Creates a fresh spend-cap state; exported so tests can isolate their own cap. */
export function createSpendCapState(capUsd: number): SpendCapState {
  if (!Number.isFinite(capUsd) || capUsd < 0) throw new Error('spend cap must be a non-negative number of US dollars');
  return { capUsd, spentUsd: 0, calls: 0 };
}

/** Clears the process-wide spend state (tests only). */
export function resetSpendCapState(): void {
  sharedSpendState = undefined;
}

/** The shared state for one cap value, so agent and judge calls in a process share the cap. */
export function spendStateForCap(capUsd: number): SpendCapState {
  if (sharedSpendState === undefined || sharedSpendState.capUsd !== capUsd) {
    sharedSpendState = createSpendCapState(capUsd);
  }
  return sharedSpendState;
}

/** Total dollars spent so far in this process, or 0 when no cap state exists. */
export function currentSpendUsd(): number {
  return sharedSpendState?.spentUsd ?? 0;
}

function gatewayCostUsd(result: GenerateResult): number | undefined {
  const gatewayMeta = result.providerMetadata?.gateway as { cost?: unknown } | undefined;
  const cost = Number(gatewayMeta?.cost);
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}

/** Wraps a language model with the spend cap; local Ollama calls cost USD 0. */
export function withSpendCap(model: LanguageModel, state: SpendCapState): LanguageModel {
  const inner = model as LanguageModelV4;
  const free = inner.provider === 'ollama';
  const checkBeforeCall = (): void => {
    if (!free && state.spentUsd >= state.capUsd) {
      throw new Error(`eval spend cap of ${formatUsd(state.capUsd)} reached (spent ${formatUsd(state.spentUsd)})`);
    }
  };
  const record = (costUsd: number): void => {
    state.calls += 1;
    state.spentUsd += costUsd;
    if (state.spentUsd > state.capUsd + 1e-9) {
      throw new Error(`eval spend cap of ${formatUsd(state.capUsd)} exceeded (spent ${formatUsd(state.spentUsd)})`);
    }
  };
  const wrapped: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    async doGenerate(call) {
      checkBeforeCall();
      const result = await inner.doGenerate(call);
      if (free) {
        record(0);
      } else {
        const cost = gatewayCostUsd(result);
        if (cost === undefined) {
          state.spentUsd = state.capUsd;
          throw new Error('AI Gateway reported no cost for a call; refusing to continue because the eval spend cap cannot be enforced');
        }
        record(cost);
      }
      return result;
    },
    async doStream(call) {
      if (!free) {
        throw new Error('eval spend cap cannot be enforced on streaming calls; use a non-streaming eval call');
      }
      checkBeforeCall();
      record(0);
      return inner.doStream(call);
    },
  };
  return wrapped;
}
