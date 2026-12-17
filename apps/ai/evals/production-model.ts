/**
 * The chat model and prompt-cache setting production runs (Doppler prod and
 * Railway: BOB_CHAT_MODEL, BOB_PROVIDER_CACHE; read 2026-11-27). Import it
 * FIRST in an eval, before anything loads ../src/config.ts, which reads the env
 * once: the eval then runs on production's model, not the developer .env's.
 * On 2026-11-27 take_selfie shipped proven only on the local .env model, while
 * production's model declined every selfie request. A model named in the shell
 * (`BOB_CHAT_MODEL=<id> npm run eval:tools`) still wins, to compare another
 * model; change the id here in the same change that moves production.
 */
/** Production's chat model id; an eval that must run on it alone compares against this. */
export const PRODUCTION_CHAT_MODEL = 'anthropic/claude-haiku-5.5';
process.env.BOB_CHAT_MODEL ??= PRODUCTION_CHAT_MODEL;
process.env.BOB_PROVIDER_CACHE ??= 'on';
