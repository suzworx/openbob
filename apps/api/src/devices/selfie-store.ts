/**
 * Selfies a Bob box was asked for and has not uploaded yet, by selfie id. In memory, like the device sessions
 * themselves (one server process): a restart forgets them and the upload answers 404. Each is taken once, only by
 * the device it was sent to, within SELFIE_TTL_MS of the request; expired ones are swept on every write.
 *
 * Two bounds keep the map small, both dropping the oldest first: SELFIE_ACCOUNT_CAP per account (one household,
 * however many boxes and asks it makes, can never hold more than that many unclaimed selfies) and
 * SELFIE_PENDING_CAP across every account (one process's ceiling). Neither journals: the store knows only ids
 * (never an image, a conversation title or a token), and a dropped selfie's upload answers 404.
 */
import { THREAD_REF_PREFIX } from './conversation-ref.ts';
import { shortId } from './control/protocol.ts';

export const SELFIE_TTL_MS = 120_000;
/** Unclaimed selfies one account may hold at once: a private chat has a handful of boxes, each asking one at a time. */
export const SELFIE_ACCOUNT_CAP = 8;
export const SELFIE_PENDING_CAP = 100;

export interface PendingSelfie {
  userId: string;
  deviceId: string;
  /** The device turn's private conversation, where the photo is posted. */
  conversationId: string;
  requestedAt: number;
}

const pending = new Map<string, PendingSelfie>();

const expired = (entry: PendingSelfie, now: number): boolean => entry.requestedAt + SELFIE_TTL_MS <= now;

/** Drops this account's oldest pending selfies until it holds `keep` of them (insertion order is age order). */
function trimAccount(userId: string, keep: number): void {
  let held = 0;
  for (const entry of pending.values()) if (entry.userId === userId) held += 1;
  for (const [id, entry] of pending) {
    if (held <= keep) return;
    if (entry.userId !== userId) continue;
    pending.delete(id);
    held -= 1;
  }
}

/** Remembers (or, after a failed post, restores) a pending selfie, under the account's bound and the process's. */
export function rememberSelfie(selfieId: string, entry: PendingSelfie, now = Date.now()): void {
  for (const [id, other] of pending) if (expired(other, now)) pending.delete(id);
  pending.delete(selfieId);
  // `entry` is about to be added: the account keeps at most SELFIE_ACCOUNT_CAP - 1 of its own before it.
  trimAccount(entry.userId, SELFIE_ACCOUNT_CAP - 1);
  while (pending.size >= SELFIE_PENDING_CAP) pending.delete(pending.keys().next().value as string);
  pending.set(selfieId, entry);
}

/** Why a selfie cannot be taken for the device's conversation. */
type SelfieChatRefusal = 'shared_thread' | 'no_conversation';

/**
 * The private-chat rule every selfie trigger follows (the voice turn's take_selfie tool and the companion app's
 * take_selfie control command): the photo is posted only into the owner's own chat, so a space thread or no
 * conversation at all is refused; otherwise a fresh selfie id is minted and remembered for this device.
 */
export function pendSelfie(
  device: { userId: string; deviceId: string }, conversationId: string | null | undefined, now = Date.now(),
): { selfieId: string } | { refused: SelfieChatRefusal } {
  if (conversationId === null || conversationId === undefined) return { refused: 'no_conversation' };
  if (conversationId.startsWith(THREAD_REF_PREFIX)) return { refused: 'shared_thread' };
  const selfieId = shortId('selfie');
  rememberSelfie(selfieId, { ...device, conversationId, requestedAt: now }, now);
  return { selfieId };
}

/** Removes and returns the live selfie when it was sent to this device of this account; null for an unknown,
 *  expired or used id, and for another device's (which stays pending for its own device). */
export function takeSelfie(selfieId: string, device: { userId: string; deviceId: string }, now = Date.now()): PendingSelfie | null {
  const entry = pending.get(selfieId);
  if (entry === undefined) return null;
  if (expired(entry, now)) {
    pending.delete(selfieId);
    return null;
  }
  if (entry.userId !== device.userId || entry.deviceId !== device.deviceId) return null;
  pending.delete(selfieId);
  return entry;
}

/** Drops a pending selfie the device never got. */
export function forgetSelfie(selfieId: string): void {
  pending.delete(selfieId);
}

/** Test seam: forgets every pending selfie. */
export function resetSelfies(): void {
  pending.clear();
}
