/**
 * Consent-gated training-data export routes under /api/account:
 *   GET  /api/account/training-export/consent  current recorded consent
 *   PUT  /api/account/training-export/consent  grant or revoke consent
 *   GET  /api/account/training-export          own private conversations as TRL chat JSONL
 *
 * Off by default: every route answers 404 unless BOB_TRAINING_EXPORT=1. Even
 * when enabled, the export answers 403 training_consent_required until the
 * signed-in account records explicit consent; consent is re-checked in the
 * same withUser transaction that reads the data. Owner-only (JWT account +
 * active session), one export a minute per account. Never returns another
 * account's consent or conversations, and never logs message text.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { createTokenBucket } from '../platform/http/rate-limit.ts';
import { sendError } from '../platform/http/route.ts';
import { moduleJournal } from '../platform/logger.ts';
import { StoreError, type Db } from '../platform/db/db.ts';
import { TrainingConsentRequestSchema, TrainingConsentResponseSchema, type TrainingConversation } from './training-export-schemas.ts';
import {
  getTrainingConsent, readTrainingExport, setTrainingConsent, trainingConversationLine, type TrainingExportResult,
} from './training-export-store.ts';

const journal = moduleJournal('account');

/** One training export per account per minute. */
const EXPORTS_PER_MINUTE = 1;

interface TrainingExportRouterDeps {
  getDb: () => Promise<Db>;
  requireActiveSession: (request: Request, response: Response, next: NextFunction) => Promise<void>;
  limiter?: { take: (key: string) => boolean };
  now?: () => number;
  enabled?: () => boolean;
}

/** Off by default: only the exact opt-in value enables the routes. */
function trainingExportEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOB_TRAINING_EXPORT === '1';
}

function disabled(response: Response): void {
  // Same 404 an unknown route gets: the capability is not advertised while off.
  sendError(response, 404, 'not_found');
}

function respondStoreFailure(response: Response, stage: string, error: unknown): boolean {
  if (!(error instanceof StoreError)) return false;
  journal('v2.training_export_failed', { stage, error_name: error.name });
  sendError(response, 500, 'store_error');
  return true;
}

/** Writes one chunk, waiting for drain; rejects if the client went away. */
function writeChunk(response: Response, chunk: string): Promise<void> {
  if (response.destroyed) return Promise.reject(new Error('export client closed'));
  if (response.write(chunk)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const settle = (error?: Error): void => {
      response.off('drain', onDrain);
      response.off('close', onClose);
      if (error) reject(error); else resolve();
    };
    const onDrain = (): void => settle();
    const onClose = (): void => settle(new Error('export client closed'));
    response.once('drain', onDrain);
    response.once('close', onClose);
  });
}

async function streamConversations(response: Response, conversations: readonly TrainingConversation[]): Promise<void> {
  for (const conversation of conversations) {
    await writeChunk(response, `${trainingConversationLine(conversation)}\n`);
  }
}

async function sendTrainingExport(
  response: Response, result: Extract<TrainingExportResult, { ok: true }>, started: number, now: () => number,
): Promise<void> {
  const exportedAt = new Date(started).toISOString();
  response.status(200);
  response.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
  response.setHeader('content-disposition', `attachment; filename="bob-training-${exportedAt.slice(0, 10)}.jsonl"`);
  response.setHeader('cache-control', 'no-store');
  try {
    await streamConversations(response, result.conversations);
    response.end();
  } catch {
    journal('v2.training_export_failed', { stage: 'write', error_name: 'client_closed' });
    response.destroy();
    return;
  }
  journal('v2.training_exported', {
    conversations: result.stats.conversations,
    messages: result.stats.messages,
    excluded_secret: result.stats.excludedSecret,
    excluded_empty: result.stats.excludedEmpty,
    duration_ms: now() - started,
  });
}

async function runExport(getDb: () => Promise<Db>, response: Response, userId: string, now: () => number): Promise<void> {
  const started = now();
  let result: TrainingExportResult;
  try {
    result = await readTrainingExport(await getDb(), userId);
  } catch (error) {
    if (respondStoreFailure(response, 'read', error)) return;
    throw error;
  }
  if (!result.ok) {
    journal('v2.training_export_refused', { reason: result.reason });
    sendError(response, 403, 'training_consent_required');
    return;
  }
  await sendTrainingExport(response, result, started, now);
}

async function runGetConsent(getDb: () => Promise<Db>, response: Response, userId: string): Promise<void> {
  try {
    const consent = await getTrainingConsent(await getDb(), userId);
    response.status(200).json(TrainingConsentResponseSchema.parse({ consent }));
  } catch (error) {
    if (respondStoreFailure(response, 'consent_read', error)) return;
    throw error;
  }
}

async function runPutConsent(
  getDb: () => Promise<Db>, response: Response, userId: string, granted: boolean, now: () => number,
): Promise<void> {
  try {
    const consent = await setTrainingConsent(await getDb(), userId, granted, now());
    journal('v2.training_consent_updated', { granted });
    response.status(200).json(TrainingConsentResponseSchema.parse({ consent }));
  } catch (error) {
    if (respondStoreFailure(response, 'consent_write', error)) return;
    throw error;
  }
}

function accountOf(request: Request, response: Response): string | undefined {
  const userId = request.account?.userId;
  if (!userId) sendError(response, 401, 'invalid_token');
  return userId;
}

export function createTrainingExportRouter({
  getDb,
  requireActiveSession,
  limiter = createTokenBucket(EXPORTS_PER_MINUTE),
  now = Date.now,
  enabled = trainingExportEnabled,
}: TrainingExportRouterDeps): Router {
  const router = Router();

  router.get('/training-export/consent', requireActiveSession, async (request: Request, response: Response): Promise<void> => {
    if (!enabled()) { disabled(response); return; }
    const userId = accountOf(request, response);
    if (userId === undefined) return;
    await runGetConsent(getDb, response, userId);
  });

  router.put('/training-export/consent', requireActiveSession, async (request: Request, response: Response): Promise<void> => {
    if (!enabled()) { disabled(response); return; }
    const userId = accountOf(request, response);
    if (userId === undefined) return;
    const parsed = TrainingConsentRequestSchema.safeParse(request.body);
    if (!parsed.success) { sendError(response, 400, 'invalid_request'); return; }
    await runPutConsent(getDb, response, userId, parsed.data.granted, now);
  });

  router.get('/training-export', requireActiveSession, async (request: Request, response: Response): Promise<void> => {
    if (!enabled()) { disabled(response); return; }
    const userId = accountOf(request, response);
    if (userId === undefined) return;
    if (!limiter.take(userId)) {
      journal('v2.rate_limited', { route: '/api/account/training-export' });
      response.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests.' } });
      return;
    }
    await runExport(getDb, response, userId, now);
  });

  return router;
}
