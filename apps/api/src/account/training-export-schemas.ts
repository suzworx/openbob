/**
 * Consent-gated training-data export DTOs: the recorded consent state and the
 * explicit grant/revoke request. Strict, enum-only, no free text.
 */
import { z } from 'zod';

/** The consent wording/version this server records and checks at export time. */
export const TRAINING_CONSENT_VERSION = '2026-12-22';

export const TrainingConsentRequestSchema = z.object({ granted: z.boolean() }).strict();

const TrainingConsentStateSchema = z
  .object({
    granted: z.boolean(),
    version: z.string().min(1).max(32).nullable(),
    granted_at: z.string().nullable(),
    revoked_at: z.string().nullable(),
    updated_at: z.string().nullable(),
  })
  .strict();

export const TrainingConsentResponseSchema = z.object({ consent: TrainingConsentStateSchema }).strict();

export type TrainingConsentState = z.infer<typeof TrainingConsentStateSchema>;

/** One JSONL training line: the chat format TRL accepts (`messages`). */
export interface TrainingChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface TrainingConversation {
  id: string;
  messages: TrainingChatMessage[];
}
