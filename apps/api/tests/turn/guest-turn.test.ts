/**
 * A guest's device turn (Bob OS guest mode) is a privacy boundary, not a hint. The whole turn runs for real here:
 * runTurn on the app's own deps, the REAL createBobAgent and a real database, with only the model swapped for the
 * SDK's MockLanguageModelV4. So the tool list and the prompt asserted are the ones the model was actually sent, and
 * the saved conversation, the memory worker and the timers are the store's own. A household turn on the same account
 * is the control: it still gets everything.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';

const heard = vi.hoisted((): { next: string[] } => ({ next: [] }));
vi.mock('../../src/voice/audio/stt-tts.ts', () => ({
  assemblePcm16: (chunks: Buffer[]): Buffer => Buffer.concat(chunks),
  isEmptyTurn: vi.fn(() => false),
  isTooShortTurn: () => false,
  transcribePcm: vi.fn(async () => ({ text: heard.next.shift() ?? 'hello', model: 'stt-1', seconds: 1 })),
  synthesizePcm: vi.fn(async () => ({ pcm: Buffer.alloc(3200), sourceRateHz: 44100 })),
  synthesizeMp3: vi.fn(async () => ({ mp3: Buffer.alloc(1024) })),
  downlinkFrames: vi.fn(() => [Buffer.alloc(340)]),
  downlinkMp3Frames: vi.fn(() => []),
}));
// The real agent on a mock model: every ToolLoopAgent is built as written, with only its model replaced.
const swapped = vi.hoisted((): { model: unknown } => ({ model: undefined }));
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  const MockedToolLoopAgent = new Proxy(actual.ToolLoopAgent, {
    construct(target, args, newTarget): object {
      const settings = args[0] as Record<string, unknown>;
      return Reflect.construct(target, [{ ...settings, model: swapped.model ?? settings.model }], newTarget) as object;
    },
  });
  return { ...actual, ToolLoopAgent: MockedToolLoopAgent };
});

import { MockLanguageModelV4 } from 'ai/test';
import { closeDb, setSharedDb, withUser, type Db } from '../../src/platform/db/db.ts';
import { appendMessage, countMessages, createConversation } from '../../src/conversations/store.ts';
import { insertMemory } from '../../src/memory/store.ts';
import type { MemoryExtractionWorker } from '../../src/memory/extract.ts';
import { setActiveSpace } from '../../src/spaces/active.ts';
import { createSpace } from '../../src/spaces/store.ts';
import { listPendingTimers } from '../../src/timers/store.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import type { UiTarget } from '../../src/voice/protocol.ts';
import { createSession, type DeviceSession } from '../../src/voice/session-handlers.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { runTurn } from '../../src/workflows/workflow-voice-turn.ts';
import { createAppDeps } from '../../src/app-deps.ts';
import { boxCatalog } from '../support/box-catalog.ts';
import { addAccount, asDb, closeTestDb, createTestDb, type TestDb } from '../support/test-db.ts';

const appDeps = createAppDeps();
const USAGE = {
  inputTokens: { total: 4, noCache: 4, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0, text: 1, reasoning: 0 },
  totalTokens: 5,
};

/** One model call's answer: words, or one tool call (the next call then answers its result). */
type Step = { text: string } | { tool: string; input: Record<string, unknown> };
let script: Step[];
let model: MockLanguageModelV4;
let pg: TestDb;
let db: Db;
let journal: Array<Record<string, unknown>>;

beforeAll(async () => {
  pg = await createTestDb();
  db = asDb(pg);
  setSharedDb(Promise.resolve(db));
});
afterAll(async () => {
  await closeDb().catch(() => undefined);
  await closeTestDb(pg).catch(() => undefined);
});
beforeEach(() => {
  journal = [];
  setJournalSink((line) => journal.push(JSON.parse(line)));
  script = [];
  heard.next = [];
  model = new MockLanguageModelV4({
    doGenerate: async () => {
      const step = script.shift() ?? { text: 'Okay.' };
      const tool = 'tool' in step;
      return {
        content: tool
          ? [{ type: 'tool-call' as const, toolCallId: `call_${script.length}`, toolName: step.tool, input: JSON.stringify(step.input) }]
          : [{ type: 'text' as const, text: step.text }],
        finishReason: tool ? { unified: 'tool-calls' as const, raw: 'tool-calls' } : { unified: 'stop' as const, raw: 'stop' },
        usage: USAGE,
        warnings: [],
      };
    },
  });
  swapped.model = model;
});
afterEach(() => {
  setJournalSink(null);
  appDeps.deviceSessions.clear();
});

/** What the household keeps on this account, each with a word no guest may ever be sent. */
const PRIVATE = ['Priya', 'dentist', 'peanuts', 'Shah household'];

/** A household account with a saved chat, a memory and an active space, and its Bob box (a Portal: screen, feelings, camera). */
async function bobBox(): Promise<{ userId: string; conversationId: string; session: DeviceSession; socket: WebSocket; worker: MemoryExtractionWorker }> {
  const { userId } = await addAccount(pg);
  const conversation = await createConversation(db, userId, 'Family plans');
  await appendMessage(db, userId, conversation.id, { role: 'user', parts: [{ type: 'text', text: 'My name is Priya and the dentist is on Tuesday.' }] });
  await appendMessage(db, userId, conversation.id, { role: 'assistant', parts: [{ type: 'text', text: 'Got it, Priya.' }] });
  await insertMemory(db, userId, { kind: 'fact', content: 'the user is allergic to peanuts', confidence: 0.9 });
  const space = await createSpace(db, userId, { name: 'Shah household' });
  await withUser(db, userId, (tx) => setActiveSpace(tx, userId, space.id, 'web'));
  const deviceId = '11111111-1111-4111-8111-111111111111';
  const socket = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
  rememberSocketCaps(socket, ['os_settings', 'ui', 'express', 'selfie', 'reply_text']);
  const session = createSession() as DeviceSession;
  session.auth = { kind: 'device', userId, deviceId, name: 'Kitchen Bob' };
  session.activeConversationId = conversation.id;
  session.uiCatalog = boxCatalog() as UiTarget[];
  session.deviceState = { volume: 5, muted: false, mode: 'ptt', dnd: false, personality: 'cheerful' };
  appDeps.deviceSessions.register(socket, session, userId, deviceId);
  const worker = { enqueue: vi.fn(), scanUnprocessed: vi.fn(), idle: vi.fn(), stop: vi.fn() } as unknown as MemoryExtractionWorker;
  return { userId, conversationId: conversation.id, session, socket, worker };
}

/** Marks the box as the wire does: the report on the session, and the pin turn_start takes from it. */
function setGuest(session: DeviceSession, guest: boolean | undefined): void {
  const { guest: _was, ...state } = session.deviceState!;
  session.deviceState = guest === undefined ? state : { ...state, guest };
  session.guestTurn = guest === true;
  session.guestMessages = undefined;
}

let turns = 0;
async function say(box: Awaited<ReturnType<typeof bobBox>>, words: string): Promise<void> {
  turns += 1;
  const ref = `turn_guest_${String(turns).padStart(4, '0')}`;
  heard.next.push(words);
  box.session.stage = 'responding';
  box.session.turnRef = ref;
  box.session.audioChunks = [Buffer.alloc(320)];
  await runTurn(appDeps.turn, box.socket, box.session, ref, box.worker);
}

/** The tools and the whole prompt of the last model call, as the model got them. */
function lastCall(): { tools: string[]; prompt: string; describe: (tool: string) => string } {
  const call = model.doGenerateCalls.at(-1)!;
  const tools = (call.tools ?? []) as Array<{ name: string; description?: string }>;
  return {
    tools: tools.map((tool) => tool.name),
    prompt: JSON.stringify(call.prompt),
    describe: (name) => tools.find((tool) => tool.name === name)?.description ?? '',
  };
}

describe("a guest's turn at a Bob box", () => {
  it('offers only the clock, timers and alarms, a feeling and the guest screens: nothing of the household, and no game', async () => {
    const box = await bobBox();
    setGuest(box.session, true);
    await say(box, "what's on the calendar tomorrow?");
    const { tools, describe } = lastCall();
    expect([...tools].sort()).toEqual([
      'cancel_timer', 'currentDateTime', 'device_ui', 'express', 'list_timers', 'set_alarm', 'set_timer',
    ]);
    // The household's photo folders (D-40.4-c) are never a guest's: photo_folder stays off the allow-list.
    expect(tools).not.toContain('photo_folder');
    // device_ui reaches the guest screens only: no setting, no household app, not guest mode's own switch.
    const targets = describe('device_ui').split('Targets: ')[1]!.split('; ').map((line) => line.split('=')[0]);
    // Volume is the one setting a guest may change ("quieter"): on a box device_ui stands in for set_volume.
    // `cancel` is the Bob OS catalog's cancel target (D-37-e2): a guest may cancel a held move, so it stays.
    expect(targets).toEqual(['home', 'back', 'close', 'recents', 'qs', 'qs:close', 'cancel', 'app:time:timers', 'app:media:gallery', 'app:music', 'qs:volume']);
    expect(journal.find((line) => line.event === 'v2.agent_tools')).toMatchObject({ guest: true, tools: tools.join(',') });
  });

  it("puts none of the household's memory, saved chat or space in the prompt, and tells Bob a guest is here", async () => {
    const box = await bobBox();
    setGuest(box.session, true);
    await say(box, 'what do you know about me?');
    const { prompt } = lastCall();
    for (const word of PRIVATE) expect(prompt, word).not.toContain(word);
    // The instructions name the memory block's markers; the block itself opens with this.
    expect(prompt).not.toContain('[BOB MEMORY —');
    expect(prompt).not.toContain('[Active space]');
    expect(prompt).toContain('A guest is using this Bob box');
    expect(prompt).not.toMatch(/play a game/i);
    expect(prompt).toContain('what do you know about me?');
    // The box's own style still rides: it is a setting of the box, not something about the household.
    expect(prompt).toContain('cheerful');
  });

  it("saves nothing: the household's chat is untouched, no memory extraction is queued, and the journal has no words", async () => {
    const box = await bobBox();
    setGuest(box.session, true);
    script = [{ text: 'Who is there?' }];
    await say(box, 'knock knock');
    expect(await countMessages(db, box.userId, box.conversationId)).toBe(2);
    expect(box.worker.enqueue).not.toHaveBeenCalled();
    expect(box.session.activeConversationId).toBe(box.conversationId);
    const events = journal.map((line) => line.event);
    expect(events).toContain('v2.turn_completed');
    expect(events).not.toContain('v2.device_thread_saved');
    expect(events).not.toContain('v2.active_changed');
    expect(JSON.stringify(journal)).not.toContain('knock');
  });

  it("keeps the guest's own chat for the visit, in memory only, and the household never meets it", async () => {
    const box = await bobBox();
    setGuest(box.session, true);
    script = [{ text: 'Who is there?' }, { text: 'Lettuce who?' }];
    await say(box, 'knock knock');
    await say(box, 'lettuce');
    const guest = lastCall().prompt;
    expect(guest).toContain('knock knock');
    expect(guest).toContain('Who is there?');
    for (const word of PRIVATE) expect(guest, word).not.toContain(word);
    // The guest leaves (handleDeviceState drops the guest's chat with the flag): the household's next turn is its own.
    setGuest(box.session, false);
    await say(box, 'add milk to my list');
    const household = lastCall();
    expect(household.prompt).not.toContain('knock');
    expect(household.prompt).not.toContain('lettuce');
    expect(household.prompt).toContain('Priya');
    expect(await countMessages(db, box.userId, box.conversationId)).toBe(4);
  });

  it('can still set a timer, which lands on the account so the box rings', async () => {
    const box = await bobBox();
    setGuest(box.session, true);
    script = [{ tool: 'set_timer', input: { duration: 'PT10M', label: 'tea' } }, { text: 'Tea timer set for 10 minutes.' }];
    await say(box, 'set a ten minute tea timer');
    const timers = await listPendingTimers(db, box.userId);
    expect(timers.map((timer) => timer.label)).toEqual(['tea']);
    expect(await countMessages(db, box.userId, box.conversationId)).toBe(2);
  });

  it('never gets a tool the model asks for outside the set, even by name', async () => {
    const box = await bobBox();
    setGuest(box.session, true);
    script = [{ tool: 'list_agenda', input: {} }, { text: "That's the household's. Fancy a game instead?" }];
    await say(box, "what's on the calendar?");
    // The SDK answers a tool that is not offered with an error; the household's agenda was never read.
    const second = model.doGenerateCalls.at(-1)!.prompt;
    expect(JSON.stringify(second.at(-1))).toMatch(/list_agenda/);
    expect(JSON.stringify(second.at(-1))).toMatch(/error/i);
    expect(JSON.stringify(second)).not.toContain('dentist');
  });
});

describe("the household's turn on the same box", () => {
  async function householdTurn(guest: boolean | undefined): Promise<{ tools: string[]; prompt: string; box: Awaited<ReturnType<typeof bobBox>> }> {
    const box = await bobBox();
    setGuest(box.session, guest);
    await say(box, 'add milk to my list');
    return { ...lastCall(), box };
  }

  it('gets everything it gets today: the full tools, its memory, its saved chat and its space, and the turn is saved', async () => {
    const { tools, prompt, box } = await householdTurn(undefined);
    expect(tools).toEqual(expect.arrayContaining(['create_task', 'list_agenda', 'remember', 'take_selfie', 'device_ui', 'set_timer', 'photo_folder']));
    for (const word of PRIVATE) expect(prompt, word).toContain(word);
    expect(prompt).not.toContain('A guest is using this Bob box');
    expect(await countMessages(db, box.userId, box.conversationId)).toBe(4);
    expect(box.worker.enqueue).toHaveBeenCalledWith(box.userId);
    expect(journal.find((line) => line.event === 'v2.agent_tools')).not.toHaveProperty('guest');
  });

  it('is the same turn whether the box reports guest false or does not report it at all', async () => {
    // The date line carries the minute; the two turns run seconds apart.
    const clock = (prompt: string): string => prompt.replace(/Current date and time[^"\\]*/g, 'Current date and time');
    const absent = await householdTurn(undefined);
    const reported = await householdTurn(false);
    expect(reported.tools).toEqual(absent.tools);
    expect(clock(reported.prompt)).toBe(clock(absent.prompt));
  });
});
