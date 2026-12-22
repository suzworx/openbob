import { type SessionDto } from '../protocol.ts';
import { moduleJournal } from '../../platform/logger.ts';
import { sessionUserId, type DeviceSession } from '../session-handlers.ts';
import { persistDeviceTurn, preparePrivateDeviceTurn, releasePreparedDeviceTurn } from '../cardputer-conversation.ts';
import { newId } from '../../platform/ids.ts';
import { deviceThreadId } from '../device-thread.ts';
import { personalMemoryTurn, type TurnMemoryContext } from './context.ts';
import { guestTurn } from '../../turn/guest.ts';
import type { TurnDeps } from './deps.ts';
import { withUser } from '../../platform/db/db.ts';
import { setActive, UUID_RE } from '../../conversations/active.ts';
import { openableDeviceRefTitle } from '../turn-start-conversation.ts';
import { markStreamExtracted } from '../../memory/extract-queue.ts';
import { appendMessage, SEED_PART } from '../../conversations/store.ts';

const journal = moduleJournal('voice');

/** Preparation failure degrades ordinary speech, but leaves no trusted provider anchor. A guest's turn (turn/guest.ts)
 *  writes no anchor: nothing a guest says is stored. */
export async function prepareTurn(session: SessionDto, transcriptText: string, memory: TurnMemoryContext | null): Promise<void> {
  if (!memory || guestTurn(session)) return;
  const auth = (session as DeviceSession).auth;
  try {
    const prepared = await preparePrivateDeviceTurn(memory.db, memory.userId, {
      pinnedRef: session.activeConversationId, transcriptText, deviceId: auth?.kind === 'device' ? auth.deviceId : null,
      userMessageId: newId('message'), replyMessageId: newId('message'),
    });
    if (!prepared) return;
    memory.prepared = prepared;
    memory.conversation = prepared.scope;
    memory.scopeFailed = false;
    session.activeConversationId = prepared.conversationId;
  } catch {
    // The anchor write failed: the rails must fail closed instead of reading
    // the pre-prepare (possibly absent) scope as rails off.
    memory.scopeFailed = true;
    journal('v2.turn_prepare_failed', { session: session.id });
  }
}

export async function releaseTurn(memory: TurnMemoryContext | null): Promise<void> {
  if (!memory?.prepared) return;
  try {
    await releasePreparedDeviceTurn(memory.db, memory.userId, memory.prepared);
  } catch {
    journal('v2.turn_release_failed', {});
  }
}

/**
 * Persists a device turn and publishes its events. With heardChars the reply
 * was cancelled: a private conversation saves it in full, then cuts it to what
 * was heard; a shared one saves only the heard slice. A private reply also
 * saves toolParts, the tools the run finished. A failure never affects
 * what the device already got; it is journaled (names only) and swallowed.
 * A guest's turn (turn/guest.ts) saves nothing, publishes nothing and feeds no memory.
 */
export async function persistTurn(
  deps: TurnDeps,
  session: SessionDto,
  turnRef: string,
  transcriptText: string,
  replyText: string,
  memory: TurnMemoryContext | null,
  heardChars?: number,
  toolParts: ReadonlyArray<Record<string, unknown>> = [],
): Promise<void> {
  if (memory?.inputBlocked === true) {
    await discardBlockedInputTurn(deps, session, memory);
    return;
  }
  await saveTurn(deps, session, turnRef, transcriptText, replyText, memory, heardChars, toolParts);
  await followStream(deps, session, transcriptText, memory);
}

/**
 * A blocked input's turn is not part of the conversation history and never
 * feeds memory: the prepared private anchor is deleted (shared turns were never
 * written yet) and the assistant refusal is not saved, so the next turn starts
 * from the same history as before the refusal.
 */
async function discardBlockedInputTurn(
  deps: TurnDeps,
  session: SessionDto,
  memory: TurnMemoryContext,
): Promise<void> {
  try {
    const userId = sessionUserId(session as DeviceSession);
    if (userId === undefined || guestTurn(session) || !memory.prepared) return;
    const db = await deps.getDb();
    const prepared = memory.prepared;
    await withUser(db, userId, (tx) => tx.query(
      `DELETE FROM bob.messages WHERE id = $1 AND conversation_id = $2 AND role = 'user'`,
      [prepared.userMessageId, prepared.conversationId],
    ));
  } catch (error) {
    journal('v2.turn_persist_failed', {
      session: session.id,
      conversation_id: memory.prepared?.conversationId ?? session.activeConversationId,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

async function saveTurn(
  deps: TurnDeps,
  session: SessionDto,
  turnRef: string,
  transcriptText: string,
  replyText: string,
  memory: TurnMemoryContext | null,
  heardChars?: number,
  toolParts: ReadonlyArray<Record<string, unknown>> = [],
): Promise<void> {
  try {
    const userId = sessionUserId(session as DeviceSession);
    if (userId === undefined || guestTurn(session)) return;
    const db = await deps.getDb();
    // Every saved message names the paired device that spoke it.
    const auth = (session as DeviceSession).auth;
    const deviceId = auth?.kind === 'device' ? auth.deviceId : null;
    // A lost shared conversation falls back to a new private one that takes the pointer.
    const events = deps.accountEvents();
    // Decided on the pinned conversation's scope, before the pointer moves.
    const feedsMemory = feedsPersonalMemory(session, memory);
    const result = await persistDeviceTurn(db, userId, {
      pinnedRef: session.activeConversationId, sessionId: session.id, turnRef, deviceId, transcriptText, replyText, heardChars, toolParts,
      prepared: memory?.prepared,
    }, events);
    if (result.changedAt === null) {
      journal('v2.device_thread_saved', {
        session: session.id, thread_id: deviceThreadId(result.conversationId) ?? undefined, space_id: result.spaceId ?? undefined,
        user_message_id: result.userMessageId, reply_message_id: result.replyMessageId ?? undefined, created: result.created,
        outcome: result.outcome, published: result.published,
      });
      return;
    }
    if (result.fellBackFromShared) journal('v2.device_thread_lost', { session: session.id, thread_id: deviceThreadId(session.activeConversationId) ?? undefined });
    (session as DeviceSession).activeConversationId = result.conversationId;
    (session as DeviceSession).activeConversationTitle = result.title;
    if (result.created) {
      events.publish(userId, { type: 'conversation.updated', conversation_id: result.conversationId, updated_at: Date.now() });
    }
    events.publish(userId, {
      type: 'active.changed',
      conversation_id: result.conversationId,
      title: result.title,
      surface: 'device',
      changed_at: result.changedAt,
    });
    events.publish(userId, {
      type: 'message.appended',
      conversation_id: result.conversationId,
      message_id: result.userMessageId,
      updated_at: Date.now(),
    });
    journal('v2.active_changed', { surface: 'device' });
    // A lost-thread fallback ran SHARED (other members' history), so it is neither fed nor marked.
    await afterSave(db, userId, result, feedsMemory, memory);
  } catch (error) {
    journal('v2.turn_persist_failed', {
      session: session.id,
      conversation_id: session.activeConversationId,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

/** After the save: an ordinary turn enqueues extraction (the worker runs it later). A stream's turn is never
 *  extracted: it is marked done now (awaited, its failure journaled on its own), so it leaves the unextracted set and
 *  the startup scan stops listing its account on every boot. */
async function afterSave(
  db: Awaited<ReturnType<TurnDeps['getDb']>>, userId: string, saved: { userMessageId: string; fellBackFromShared?: boolean },
  feedsMemory: boolean, memory: TurnMemoryContext | null,
): Promise<void> {
  if (saved.fellBackFromShared === true || memory === null) return;
  if (feedsMemory) memory.worker?.enqueue(userId);
  else if (memory.streamChild === true) {
    await markStreamExtracted(db, userId, saved.userMessageId).catch((error: unknown) => {
      journal('v2.stream_mark_failed', { error: error instanceof Error ? error.name : 'unknown' });
    });
  }
}

/** Whether the saved turn feeds memory extraction; a preset's stream (a child conversation) never does (O56). */
function feedsPersonalMemory(session: SessionDto, memory: TurnMemoryContext | null): memory is TurnMemoryContext {
  return personalMemoryTurn(session, memory) && memory?.streamChild !== true;
}

/** After the turn is saved, moves the box to where its game stream went (plan 42.8): a preset's new child, or the
 *  parent once its game ended. The device's pointer moves, so the next turn_start resolves to it. */
async function followStream(deps: TurnDeps, session: SessionDto, transcriptText: string, memory: TurnMemoryContext | null): Promise<void> {
  const target = memory?.gameTurn?.switchTo ?? null;
  if (memory === null || target === null || target === session.activeConversationId) return;
  try {
    const { db, userId } = memory;
    const title = await openableDeviceRefTitle(db, userId, target);
    if (title === null) return;
    if (memory.gameTurn?.started?.conversationId === target) await seedStream(db, userId, target, transcriptText, title);
    const auth = (session as DeviceSession).auth;
    const deviceId = auth?.kind === 'device' && UUID_RE.test(auth.deviceId) ? auth.deviceId : undefined;
    const changedAt = await withUser(db, userId, (tx) => setActive(tx, userId, target, 'device', deviceId === undefined ? {} : { deviceId, moveAccount: false }));
    session.activeConversationId = target;
    (session as DeviceSession).activeConversationTitle = title;
    // Scoped to this box: another device or the web app never jumps into its game's child.
    deps.accountEvents().publish(userId, {
      type: 'active.changed', conversation_id: target, title, surface: 'device', changed_at: changedAt,
      ...(deviceId === undefined ? {} : { device_id: deviceId }),
    });
    journal('v2.active_changed', { surface: 'device' });
  } catch (error) {
    journal('v2.turn_persist_failed', { session: session.id, error: error instanceof Error ? error.name : 'unknown' });
  }
}

/** I-42.8-seed: a preset's fresh child starts with the start exchange as its history, so its first turn (a quick guess)
 *  is not read as the opening of a new chat. A copy: the parent keeps the turn. Bob's real reply is not copied, since
 *  the model picked the secret word on that turn and could have spoken it; a neutral line stands in, with no tool parts.
 *  The child has a preset_id, so extraction never reads these; the user message is marked done like any stream turn.
 *  Both carry SEED_PART (I-42.8-dup): the display read leaves them out, so the thread does not show the start twice. */
async function seedStream(db: Awaited<ReturnType<TurnDeps['getDb']>>, userId: string, child: string, transcriptText: string, title: string): Promise<void> {
  const asked = await appendMessage(db, userId, child, { role: 'user', origin: 'device', parts: [{ type: 'text', text: transcriptText }, SEED_PART] });
  await appendMessage(db, userId, child, { role: 'assistant', origin: 'device', parts: [{ type: 'text', text: streamOpening(title) }, SEED_PART] });
  if (asked !== null) await markStreamExtracted(db, userId, asked.id);
}

/** The neutral stand-in for Bob's start reply in a fresh stream: names the game, never anything the model chose. */
export function streamOpening(title: string): string {
  return `Game on! I set up ${title} and we are playing now. Your turn!`;
}
