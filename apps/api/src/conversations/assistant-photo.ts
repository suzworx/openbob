/**
 * A photo Bob took (the Bob box's selfie), posted into the owner's private chat as Bob's own message.
 * Trigger: the devices module's device-authenticated photo upload.
 * Steps: 1. the JPEG passes the chat's attachment limits as a file part. 2. it is appended, after its caption, as an
 *   assistant message with origin `device` (the conversation must be the account's private one: RLS and the private
 *   scope hide anything else). 3. `message.appended` makes an open chat reload.
 * Outcome: the new message id. Bob's role keeps the photo out of the model's history (store.ts loadRecentHistory).
 */
import type { AccountEvents } from '../account/events-bus.ts';
import { StoreNotFoundError, type Db } from '../platform/db/db.ts';
import { filePartIssue } from './schemas.ts';
import { appendMessage } from './store.ts';

/** A photo the chat's attachment limits refuse (empty, too large). Its message never quotes the photo. */
export class InvalidPhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPhotoError';
  }
}

/**
 * Appends Bob's selfie to the account's private conversation and returns the message id. Throws
 * StoreNotFoundError for a conversation that is not this account's private one (another account's, a shared
 * thread, an unknown id) and InvalidPhotoError for a photo past the attachment limits; either way nothing is stored.
 */
export async function postAssistantPhoto(
  db: Db,
  events: Pick<AccountEvents, 'publish'>,
  photo: { userId: string; conversationId: string; jpeg: Uint8Array },
): Promise<string> {
  const { userId, conversationId } = photo;
  const file = { type: 'file', mediaType: 'image/jpeg', filename: 'bob-selfie.jpg', url: `data:image/jpeg;base64,${Buffer.from(photo.jpeg).toString('base64')}` };
  const issue = filePartIssue(file);
  if (issue) throw new InvalidPhotoError(issue);
  const stored = await appendMessage(db, userId, conversationId, {
    role: 'assistant',
    parts: [{ type: 'text', text: "Here's our selfie!" }, file],
    origin: 'device',
  });
  if (!stored) throw new StoreNotFoundError(`conversation ${conversationId} not found`);
  events.publish(userId, { type: 'message.appended', conversation_id: conversationId, message_id: stored.id, updated_at: Date.now() });
  return stored.id;
}
