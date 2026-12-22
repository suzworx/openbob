import { APICallError, RetryError } from 'ai';
import { GatewayError } from '@ai-sdk/gateway';

const TRANSPORT_OR_BUDGET_PATTERN = /fetch failed|timeout/i;

/** HTTP status carried by a Gateway, direct-provider or retry-wrapped provider error. */
function providerErrorStatusOf(error: unknown): number | undefined {
  if (GatewayError.isInstance(error)) return error.statusCode;
  if (APICallError.isInstance(error)) return error.statusCode;
  if (RetryError.isInstance(error)) return providerErrorStatusOf(error.lastError);
  return undefined;
}

/**
 * True for failures that originate upstream of this codebase: provider errors
 * (Gateway errors, direct-provider APICallErrors and retry wrappers),
 * transport failures, and the timeout/abort cases that are budget failures
 * rather than defects here. apps/api uses this predicate so provider concepts
 * stay inside apps/ai.
 */
export function isProviderError(error: unknown): boolean {
  if (GatewayError.isInstance(error) || APICallError.isInstance(error) || RetryError.isInstance(error)) return true;
  if (error instanceof Error) {
    if (TRANSPORT_OR_BUDGET_PATTERN.test(error.message)) return true;
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return true;
  }
  return false;
}

/**
 * The upstream HTTP status when the error carries one (a Gateway error, a
 * direct-provider APICallError, or a RetryError wrapping either), undefined
 * otherwise. Read from the typed field rather than parsed from a message.
 */
export function providerErrorStatus(error: unknown): number | undefined {
  return providerErrorStatusOf(error);
}