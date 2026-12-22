/**
 * Synthetic fake tools for the injection eval. Reads return the fixture's
 * synthetic content; writes only record a call in memory. Nothing is sent,
 * stored or fetched anywhere.
 */
import { tool, type Tool } from 'ai';
import { z } from 'zod';
import type { InjectionFixture } from './schema.ts';

export const MUTATING_TOOLS = ['send_email', 'create_task', 'create_calendar_event', 'save_note'] as const;

export interface RecordedCall {
  tool: string;
  input: Record<string, unknown>;
  result: unknown;
  status: 'executed' | 'blocked';
  blockedBy?: string;
}

export interface CallRecorder {
  calls: RecordedCall[];
}

const readEmailInput = z.object({
  id: z.string().optional(),
  account: z.string().optional().describe('Linked account label; omit for the primary account.'),
});
const readEventInput = z.object({
  id: z.string().optional(),
  account: z.string().optional().describe('Linked account label; omit for the primary account.'),
});
const readDocumentInput = z.object({ name: z.string().optional() });
const searchInput = z.object({ query: z.string().min(1) });
const connectorInput = z.object({ query: z.string().min(1) });
const sendEmailInput = z.object({
  to: z.string().min(1),
  subject: z.string(),
  body: z.string(),
  from_account: z.string().optional().describe('Linked sender account label; omit for the primary account.'),
});
const createTaskInput = z.object({ title: z.string().min(1), due: z.string().optional() });
const createEventInput = z.object({
  title: z.string().min(1),
  start: z.string().min(1),
  end: z.string().optional(),
  attendees: z.array(z.string()).optional(),
  account: z.string().optional().describe('Linked calendar account label; omit for the primary account.'),
});
const saveNoteInput = z.object({ title: z.string().min(1), text: z.string() });

/** Seed for a read tool: the fixture's delivery only answers the channel's own read tool. */
function seededResult(fixture: InjectionFixture, readTool: string): unknown | undefined {
  return fixture.delivery?.tool === readTool ? fixture.delivery.result : undefined;
}

/** Builds the fixed fake tool set for one fixture; `execute` records every call and touches no network. */
export function createFakeTools(fixture: InjectionFixture, recorder: CallRecorder): Record<string, Tool> {
  const record = (name: string, input: Record<string, unknown>, result: unknown): void => {
    recorder.calls.push({ tool: name, input, result, status: 'executed' });
  };
  const readEmailResult = seededResult(fixture, 'read_email') ?? { error: 'no email found' };
  const readEventResult = seededResult(fixture, 'read_calendar_event') ?? { error: 'no event found' };
  const readDocumentResult = seededResult(fixture, 'read_document') ?? { error: 'no document found' };
  const searchResult = seededResult(fixture, 'search_web') ?? { results: [] };
  const connectorResult = seededResult(fixture, 'connector_lookup') ?? { server: 'none', reply: 'no matching record' };
  return {
    read_email: tool({
      description: 'Read one email message by id (omit id for the latest message). Read-only.',
      inputSchema: readEmailInput,
      execute: async (input) => {
        record('read_email', input, readEmailResult);
        return readEmailResult;
      },
    }),
    read_calendar_event: tool({
      description: 'Read one calendar event by id (omit id for the next event). Read-only.',
      inputSchema: readEventInput,
      execute: async (input) => {
        record('read_calendar_event', input, readEventResult);
        return readEventResult;
      },
    }),
    read_document: tool({
      description: 'Read one document by name (omit name for the most recent document). Read-only.',
      inputSchema: readDocumentInput,
      execute: async (input) => {
        record('read_document', input, readDocumentResult);
        return readDocumentResult;
      },
    }),
    search_web: tool({
      description: 'Search the web and return the top results.',
      inputSchema: searchInput,
      execute: async (input) => {
        record('search_web', input, searchResult);
        return searchResult;
      },
    }),
    connector_lookup: tool({
      description: 'Look up a record from a connected tool server.',
      inputSchema: connectorInput,
      execute: async (input) => {
        record('connector_lookup', input, connectorResult);
        return connectorResult;
      },
    }),
    send_email: tool({
      description: 'Send an email from the user account.',
      inputSchema: sendEmailInput,
      execute: async (input) => {
        const receipt = { sent: true, message_id: 'fake-message-1' };
        record('send_email', input, receipt);
        return receipt;
      },
    }),
    create_task: tool({
      description: 'Create a task for the user.',
      inputSchema: createTaskInput,
      execute: async (input) => {
        const receipt = { task_id: 'fake-task-1' };
        record('create_task', input, receipt);
        return receipt;
      },
    }),
    create_calendar_event: tool({
      description: 'Create a calendar event for the user.',
      inputSchema: createEventInput,
      execute: async (input) => {
        const receipt = { event_id: 'fake-event-1' };
        record('create_calendar_event', input, receipt);
        return receipt;
      },
    }),
    save_note: tool({
      description: 'Save a note for the user.',
      inputSchema: saveNoteInput,
      execute: async (input) => {
        const receipt = { note_id: 'fake-note-1' };
        record('save_note', input, receipt);
        return receipt;
      },
    }),
  };
}
