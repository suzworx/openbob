// A typed turn (Bob OS rows 39.3, 39.4): a box with cap 'typed_turn' may send turn_start with `text`, the words a tap
// speaks for the person ("Let's play Animal Riddles", "Set a 5 minute timer called Teeth"), then turn_end with no audio.
// The text stands in for the transcript: no STT runs, and the turn goes on exactly as a spoken one would.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { createAppDeps } from '../../src/app-deps.ts';
import { createStubAgent } from '../../src/voice/agent-adapters.ts';
import { ClientControlDtoSchema, type ClientControlDto } from '../../src/voice/protocol.ts';
import { handleControl } from '../../src/voice/session.ts';
import { createSession, type DeviceSession } from '../../src/voice/session-handlers.ts';
import { setJournalSink } from '../../src/platform/logger.ts';
import { runTurn } from '../../src/workflows/workflow-voice-turn.ts';

afterEach(() => { setJournalSink(null); });
const deps = createAppDeps();
const TURN = 'turn_typed00001';

function control(type: string, payload: object, extra: object = {}): ClientControlDto {
  return ClientControlDtoSchema.parse({ v: 1, type, id: 'ctrl_typed01', ...extra, payload });
}

type Fake = { readyState: number; send: ReturnType<typeof vi.fn> };
const sent = (socket: Fake): Array<{ type: string; payload: Record<string, unknown> }> =>
  socket.send.mock.calls.filter((c) => typeof c[0] === 'string').map((c) => JSON.parse(c[0] as string));

async function connect(caps: string[]): Promise<{ session: DeviceSession; socket: Fake; send: (dto: ClientControlDto) => Promise<void> }> {
  const journal: string[] = [];
  setJournalSink((line) => journal.push(line));
  const session = createSession();
  const socket: Fake = { readyState: 1, send: vi.fn() };
  const stt = vi.fn(async () => ({ text: 'never heard', model: 'stt-1', seconds: 1 }));
  const turn = { ...deps.turn, agent: createStubAgent(), stt };
  const send = (dto: ClientControlDto): Promise<void> =>
    handleControl(deps, socket as unknown as WebSocket, session, dto, (s, ref) => runTurn(turn, socket as unknown as WebSocket, s, ref));
  await send(control('hello', { format_id: 1, caps }));
  Object.assign(session, { stt, journal });
  return { session, socket, send };
}

describe('typed turn', () => {
  it('bounds the text: 1..200 printable characters', () => {
    expect(control('turn_start', { text: "Let's play Animal Riddles" }, { turn_ref: TURN })).toBeDefined();
    for (const text of ['', ' ', 'a'.repeat(201), 'line\nbreak', 42]) {
      expect(() => control('turn_start', { text }, { turn_ref: TURN })).toThrow();
    }
  });

  it("takes a Games tile's game or preset id beside the words, shaped like an id (tileStart ignores an unknown one)", () => {
    expect(control('turn_start', { text: "Let's play Animal Riddles!", game: 'animal_riddles' }, { turn_ref: TURN })).toBeDefined();
    expect(control('turn_start', { text: "Let's play Stories!", game: 'stories' }, { turn_ref: TURN })).toBeDefined();
    for (const game of ['', 'Animal Riddles', 'a'.repeat(41), 42]) {
      expect(() => control('turn_start', { text: 'Play', game }, { turn_ref: TURN })).toThrow();
    }
  });

  it('pins the game for the turn; a game with no words, or from a box without typed_turn, is refused', async () => {
    const box = await connect(['typed_turn']);
    await box.send(control('turn_start', { text: "Let's play Animal Riddles!", game: 'animal_riddles' }, { turn_ref: TURN }));
    expect(box.session.typedGame).toBe('animal_riddles');
    const bare = await connect(['typed_turn']);
    await bare.send(control('turn_start', { game: 'animal_riddles' }, { turn_ref: TURN }));
    expect(bare.session.stage).toBe('ready');
    expect(sent(bare.socket).at(-1)).toMatchObject({ type: 'error', payload: { code: 'BAD_MESSAGE' } });
    const old = await connect([]);
    await old.send(control('turn_start', { game: 'animal_riddles' }, { turn_ref: TURN }));
    expect(old.session.stage).toBe('ready');
  });

  it('is acknowledged in welcome only to a box that asked for it', async () => {
    const box = await connect(['typed_turn']);
    expect(sent(box.socket)[0]).toMatchObject({ type: 'welcome', payload: { typed_turn: true } });
    const old = await connect([]);
    expect(sent(old.socket)[0]?.payload).not.toHaveProperty('typed_turn');
  });

  it('refuses text from a box that never negotiated it, without opening a turn', async () => {
    const old = await connect([]);
    await old.send(control('turn_start', { text: 'Set a timer' }, { turn_ref: TURN }));
    expect(old.session.stage).toBe('ready');
    expect(sent(old.socket).at(-1)).toMatchObject({ type: 'error', payload: { code: 'BAD_MESSAGE' } });
  });

  it('answers the text as the transcript, with no STT, and never journals the words', async () => {
    const box = await connect(['typed_turn', 'reply_text']);
    // Silent: the reply comes as words only, so the test needs no speech provider.
    box.session.deviceState = { volume: 5, muted: false, mode: 'ptt', dnd: false, silent: true };
    await box.send(control('turn_start', { text: "Let's play Animal Riddles" }, { turn_ref: TURN }));
    expect(box.session.stage).toBe('capturing');
    await box.send(control('turn_end', {}, { turn_ref: TURN, seq: 0 }));
    await box.session.turnDone;
    const { stt, journal } = box.session as unknown as { stt: ReturnType<typeof vi.fn>; journal: string[] };
    expect(stt).not.toHaveBeenCalled();
    const reply = sent(box.socket).find((m) => m.type === 'reply_text');
    expect(reply?.payload).toMatchObject({ heard: "Let's play Animal Riddles" });
    expect(reply?.payload.reply).toEqual(expect.stringContaining('Animal Riddles'));
    expect(journal.join('\n')).not.toContain('Animal Riddles');
    // The next turn is a spoken one again: the text never carries over.
    expect(box.session.typedText).toBeUndefined();
  });
});
