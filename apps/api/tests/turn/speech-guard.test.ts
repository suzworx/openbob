/**
 * The speech guard (I-42.2-fix9): while a Pictionary word is in play, Bob's reply never names it, in the text that goes
 * to TTS, the box's reply_text caption and the save (generateReply's `text`); a turn that closed the round (a right
 * guess, a reveal) reads no word and keeps it; no game changes nothing; the journal never carries the word.
 * The real generateReply over the real-SDK harness agent (tests/support/agent-harness.ts); no database.
 */
import type { CreateBobAgentOptions } from '@bob/ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../../src/voice/session-handlers.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import type { AgentImpl } from '../../src/voice/agent-port.ts';
import type { TurnDeps } from '../../src/voice/turn/deps.ts';
import type { TurnMemoryContext } from '../../src/voice/turn/context.ts';
import { prepScopeKey, type TurnPrep } from '../../src/turn/device-prep.ts';
import type { EarlyPrep } from '../../src/turn/early-prep.ts';
import { newGameTurnState, type GameScope } from '../../src/voice/game-tools.ts';
import { generateReply } from '../../src/voice/turn/generate.ts';
import { redactSecretWord } from '../../src/turn/speech-guard.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { createAgentHarness, words } from '../support/agent-harness.ts';

vi.mock('@bob/ai', async (orig) => ({
  ...(await orig<typeof import('@bob/ai')>()),
  traceSpan: vi.fn(async (_name, _attrs, run) => run()),
}));

const memory = { db: {} as Db, userId: 'user-1', memoryOn: false, timeZone: 'UTC', conversation: null } as TurnMemoryContext;

/** One device turn's reply over a harness agent saying `reply`, in a game whose word in play is `word` (undefined: no game). */
async function replyFor(reply: string, word?: string | null): Promise<string> {
  const harness = createAgentHarness([words(reply)]);
  const agent = harness.agent as unknown as AgentImpl;
  const deps = {
    agent: { kind: 'real', base: () => agent, create: (_o: CreateBobAgentOptions) => agent, createInvocation: () => agent as never, withOfferedTools: (given: unknown) => given },
  } as unknown as TurnDeps;
  const session = createSession();
  const game: GameScope | null = word === undefined ? null : { mode: 'active', tools: {}, turn: { ...newGameTurnState(), gameTurn: true }, secret: async () => word };
  const prep = {
    source: 'inline', scopeKey: prepScopeKey(session, memory), startedAt: Date.now(),
    capabilities: Promise.resolve({ capabilityTools: {}, spaceContext: null, scope: 'private', spaceMs: 0, game }),
    policy: Promise.resolve((tools: Record<string, unknown>) => tools),
    history: { result: Promise.resolve([{ role: 'user', content: 'is it a dog' }]) },
    pack: null, google: Promise.resolve({}), appTools: Promise.resolve({}), timings: {},
  } as unknown as TurnPrep;
  const early = { snapshot: Promise.resolve(prep), gate: Promise.resolve(), sealed: false } as unknown as EarlyPrep;
  return (await generateReply(deps, session, 'is it a dog', 'turn_word_0001', memory, undefined, undefined, undefined, undefined, early)).text;
}

let lines: string[];
beforeEach(() => {
  lines = [];
  setJournalSink((line) => lines.push(line));
});
afterEach(() => setJournalSink(null));

describe('the speech guard in the device turn', () => {
  it('redacts the word in play, and its plural, from the reply that goes to TTS and the caption', async () => {
    const text = await replyFor('Not a dog! Here is a clue about rainbows. Rainbow fans love it.', 'rainbow');
    expect(text).toBe('Not a dog! Here is a clue about the secret word. The secret word fans love it.');
    expect(text.toLowerCase()).not.toContain('rainbow');
  });

  it('keeps the word on a turn that closed the round (a right guess or a reveal: no word in play)', async () => {
    expect(await replyFor('Yes! It was a rainbow!', null)).toBe('Yes! It was a rainbow!');
  });

  it('changes nothing with no game', async () => {
    expect(await replyFor('A rainbow is pretty.')).toBe('A rainbow is pretty.');
  });

  it('journals redacted=1 and never the word', async () => {
    await replyFor('The answer is cats, of course.', 'cat');
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toContainEqual(expect.objectContaining({ event: 'v2.game_guard_replaced', reason: 'secret_word', redacted: 1 }));
    expect(lines.join('\n').toLowerCase()).not.toMatch(/\bcats?\b/u);
  });
});

describe('redactSecretWord', () => {
  it('matches whole words only, any case, a compound split in two, and drops a leading article', () => {
    expect(redactSecretWord('A caterpillar, not a cat.', 'cat')).toEqual({ text: 'A caterpillar, not the secret word.', redacted: true });
    expect(redactSecretWord('Look at the RAIN BOW!', 'rainbow').text).toBe('Look at the secret word!');
    expect(redactSecretWord('Cookies are yummy', 'cookie').text).toBe('The secret word are yummy');
    expect(redactSecretWord('Nothing here.', 'kite')).toEqual({ text: 'Nothing here.', redacted: false });
  });
});
