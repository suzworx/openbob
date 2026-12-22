/**
 * Consent-gated training-data export store. Every read and write runs inside
 * withUser (RLS scopes to the caller's own rows); the export re-checks the
 * recorded consent inside the same transaction/snapshot that reads the data,
 * then reads only the caller's OWN private conversations, selected message
 * versions' text parts, non-tombstoned messages authored by the caller.
 * Shared-space rows and other people's messages are excluded by SQL, and any
 * conversation with a secret-like message (memory-safety classifier) is
 * dropped whole. Hard deletions are honoured because the live tables are read.
 */
import { secretReason } from '@bob/ai';
import { withUser, type Db } from '../platform/db/db.ts';
import {
  TRAINING_CONSENT_VERSION,
  type TrainingChatMessage,
  type TrainingConsentState,
  type TrainingConversation,
} from './training-export-schemas.ts';

type TrainingExportStats = {
  conversations: number;
  messages: number;
  excludedSecret: number;
  excludedEmpty: number;
};

export type TrainingExportResult =
  | { ok: false; reason: 'consent_required' }
  | { ok: true; conversations: TrainingConversation[]; stats: TrainingExportStats };

type ConsentRow = {
  granted: unknown;
  version: unknown;
  granted_at: unknown;
  revoked_at: unknown;
  updated_at: unknown;
};

type MessageRow = { conversationId: unknown; role: unknown; text: unknown };

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function consentFromRow(row: ConsentRow | undefined): TrainingConsentState {
  if (row === undefined) {
    return { granted: false, version: null, granted_at: null, revoked_at: null, updated_at: null };
  }
  return {
    granted: row.granted === true,
    version: typeof row.version === 'string' ? row.version : null,
    granted_at: iso(row.granted_at),
    revoked_at: iso(row.revoked_at),
    updated_at: iso(row.updated_at),
  };
}

const CONSENT_COLUMNS = `granted, consent_version AS version, granted_at, revoked_at, updated_at`;

/** The caller's current recorded consent (default: not granted, never recorded). */
export async function getTrainingConsent(db: Db, userId: string): Promise<TrainingConsentState> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ConsentRow>(
      `SELECT ${CONSENT_COLUMNS} FROM bob.training_export_consents WHERE user_id = $1`,
      [userId],
    );
    return consentFromRow(rows[0]);
  });
}

/** Records an explicit grant or revoke with the server-side version and timestamp. */
export async function setTrainingConsent(
  db: Db,
  userId: string,
  granted: boolean,
  now: number = Date.now(),
): Promise<TrainingConsentState> {
  return withUser(db, userId, async (tx) => {
    const rows = await tx.query<ConsentRow>(
      `INSERT INTO bob.training_export_consents AS c
         (user_id, granted, consent_version, granted_at, revoked_at, updated_at)
       VALUES ($1, $2, $3,
         CASE WHEN $2 THEN to_timestamp($4 / 1000.0) END,
         CASE WHEN $2 THEN NULL ELSE to_timestamp($4 / 1000.0) END,
         to_timestamp($4 / 1000.0))
       ON CONFLICT (user_id) DO UPDATE SET
         granted = excluded.granted,
         consent_version = excluded.consent_version,
         granted_at = CASE WHEN excluded.granted THEN excluded.granted_at ELSE c.granted_at END,
         revoked_at = CASE WHEN excluded.granted THEN NULL ELSE excluded.revoked_at END,
         updated_at = excluded.updated_at
       RETURNING ${CONSENT_COLUMNS}`,
      [userId, granted, TRAINING_CONSENT_VERSION, now],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('training consent write returned no row');
    return consentFromRow(row);
  });
}

// Own private conversations only: no space yet or a private space owned by the
// caller; the caller's own non-tombstoned messages; selected version text only.
const EXPORT_SQL = `
  SELECT c.id AS "conversationId", m.role,
    COALESCE((SELECT string_agg(e.part->>'text', '' ORDER BY e.ord)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.parts) = 'array' THEN d.parts ELSE '[]'::jsonb END)
        WITH ORDINALITY AS e(part, ord)
      WHERE e.part->>'type' = 'text'), '') AS text
  FROM bob.conversations c
  JOIN bob.messages m ON m.conversation_id = c.id AND m.space_id IS NOT DISTINCT FROM c.space_id
  JOIN bob.message_versions v ON v.message_id = m.id AND v.is_selected
  CROSS JOIN LATERAL (SELECT CASE jsonb_typeof(v.parts) WHEN 'string' THEN (v.parts #>> '{}')::jsonb
    ELSE v.parts END AS parts) d
  WHERE c.user_id = $1
    AND (c.space_id IS NULL OR c.space_id IN (
      SELECT s.id FROM bob.spaces s WHERE s.kind = 'private' AND s.owner_user_id = $1))
    AND m.user_id = $1
    AND (m.author_user_id IS NULL OR m.author_user_id = $1)
    AND m.tombstoned_at IS NULL
    AND m.role IN ('user', 'assistant')
  ORDER BY c.created_at, c.id, m.position`;

function consentCurrentlyGranted(row: { granted: unknown; version: unknown; revoked_at: unknown } | undefined): boolean {
  return row !== undefined && row.granted === true && row.version === TRAINING_CONSENT_VERSION && row.revoked_at === null;
}

function aggregateMessages(rows: readonly MessageRow[]): { conversations: TrainingConversation[]; excludedSecret: number; excludedEmpty: number } {
  const byConversation = new Map<string, TrainingChatMessage[]>();
  const tainted = new Set<string>();
  for (const row of rows) {
    const id = String(row.conversationId);
    if (tainted.has(id)) continue;
    const content = String(row.text ?? '').trim();
    if (content === '') { byConversation.set(id, byConversation.get(id) ?? []); continue; }
    if (secretReason(content) !== null) {
      tainted.add(id);
      byConversation.delete(id);
      continue;
    }
    const list = byConversation.get(id) ?? [];
    const role: TrainingChatMessage['role'] = row.role === 'assistant' ? 'assistant' : 'user';
    list.push({ role, content });
    byConversation.set(id, list);
  }
  const conversations: TrainingConversation[] = [];
  let excludedEmpty = 0;
  for (const [id, messages] of byConversation) {
    if (messages.length === 0) { excludedEmpty += 1; continue; }
    conversations.push({ id, messages });
  }
  return { conversations, excludedSecret: tainted.size, excludedEmpty };
}

/** Reads the caller's own private conversations as TRL chat messages, or refuses without current consent. */
export async function readTrainingExport(db: Db, userId: string): Promise<TrainingExportResult> {
  return withUser(db, userId, async (tx) => {
    const consentRows = await tx.query<{ granted: unknown; version: unknown; revoked_at: unknown }>(
      'SELECT granted, consent_version AS version, revoked_at FROM bob.training_export_consents WHERE user_id = $1',
      [userId],
    );
    if (!consentCurrentlyGranted(consentRows[0])) return { ok: false, reason: 'consent_required' };
    const rows = await tx.query<MessageRow>(EXPORT_SQL, [userId]);
    const { conversations, excludedSecret, excludedEmpty } = aggregateMessages(rows);
    return {
      ok: true,
      conversations,
      stats: {
        conversations: conversations.length,
        messages: conversations.reduce((total, conversation) => total + conversation.messages.length, 0),
        excludedSecret,
        excludedEmpty,
      },
    };
  });
}

/** One JSONL line in the chat format TRL accepts. No ids, titles or metadata. */
export function trainingConversationLine(conversation: TrainingConversation): string {
  return JSON.stringify({ messages: conversation.messages });
}
