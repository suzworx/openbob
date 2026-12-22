/**
 * Eval clock: an eval run can pin the agent's date/time context with
 * BOB_EVAL_NOW (an ISO instant). Without it, production behaviour is
 * unchanged (the real clock). Pinning the clock keeps eval prompts stable
 * across calls, so a local model can reuse its prompt cache; the scorecard
 * sets it to the run start time.
 */
export function evalNow(env: NodeJS.ProcessEnv = process.env): Date {
  const raw = (env.BOB_EVAL_NOW ?? '').trim();
  if (raw === '') return new Date();
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}
