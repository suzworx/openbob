// Wire contract for the server -> device `game` message (queue row E-9.1-e2): the three fixtures in
// apps/android/app/src/test/resources/wire/server/ are the exact bytes the box's Kotlin parser (E-9.1-e3) reads, so a
// field, bound or key-order change fails here before it strands the box. Payload keys in this order, because the box's
// parser reads them in order and mirrors GamePayloadSchema.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type FirmwareCap, type GamePayload, GameDtoSchema, GamePayloadSchema, ServerControlDtoSchema, gameDto, parseClientControl } from '../../src/voice/protocol.ts';

const dir = fileURLToPath(new URL('../../../android/app/src/test/resources/wire/server/', import.meta.url));
const names = ['game_playing.json', 'game_paused.json', 'game_ended.json'] as const;
interface RawGame { v: number; type: string; id: string; payload: Record<string, unknown> }
const raw = (name: string): RawGame => JSON.parse(readFileSync(`${dir}${name}`, 'utf8')) as RawGame;

describe('game (server -> device)', () => {
  it.each([...names])('%s parses alone and in the server-message union', (name) => {
    const message = raw(name);
    expect(GameDtoSchema.safeParse(message).success).toBe(true);
    expect(ServerControlDtoSchema.safeParse(message).success).toBe(true);
  });

  it('carries one realistic message per status', () => {
    expect(raw('game_playing.json').payload).toEqual({ status: 'playing', scores: [2, 1, 0], turn_index: 2, game: 'animal_riddles' });
    expect(raw('game_paused.json').payload).toEqual({ status: 'paused', scores: [4, 6], turn_index: 0, game: 'simon_says' });
    // No turn once the game is over: turn_index is null, not a stale index.
    expect(raw('game_ended.json').payload).toEqual({ status: 'ended', scores: [7, 5], turn_index: null, game: 'pictionary' });
  });

  it('parses a payload on its own, with and without a turn', () => {
    const payload: GamePayload = { status: 'playing', scores: [2, 1, 0], turn_index: 2, game: 'animal_riddles' };
    expect(GamePayloadSchema.safeParse(payload).success).toBe(true);
    expect(GamePayloadSchema.safeParse({ ...payload, status: 'ended', turn_index: null }).success).toBe(true);
    expect(GamePayloadSchema.safeParse({ ...payload, turn_index: undefined }).success).toBe(false);
  });

  it('keeps the payload keys in contract order, in the fixtures and in gameDto', () => {
    for (const name of names) expect(Object.keys(raw(name).payload)).toEqual(['status', 'scores', 'turn_index', 'game']);
    const dto = gameDto({ status: 'playing', scores: [1, 0], turn_index: 1, game: 'animal_riddles' });
    expect(Object.keys(dto.payload)).toEqual(['status', 'scores', 'turn_index', 'game']);
    expect(JSON.stringify(dto)).toMatch(/^\{"v":1,"type":"game","id":"gmst_[a-f0-9]{20}","payload":\{"status":"playing","scores":\[1,0\],"turn_index":1,"game":"animal_riddles"\}\}$/);
    expect(ServerControlDtoSchema.safeParse(dto).success).toBe(true);
  });

  it('holds the bounds the box parses', () => {
    const envelope = raw('game_playing.json');
    const parses = (payload: object): boolean => GameDtoSchema.safeParse({ ...envelope, payload }).success;

    // scores: six numbers, the whole scoreboard (GAME_MAX_PLAYERS); position-keyed integers.
    expect(parses({ ...envelope.payload, scores: Array.from({ length: 6 }, (_, i) => i) })).toBe(true);
    expect(parses({ ...envelope.payload, scores: Array.from({ length: 7 }, (_, i) => i) })).toBe(false);
    expect(parses({ ...envelope.payload, scores: [1.5] })).toBe(false);
    expect(parses({ ...envelope.payload, scores: ['2'] })).toBe(false);

    // turn_index: a non-negative index into players/scores, or null when there is no turn.
    expect(parses({ ...envelope.payload, turn_index: 0 })).toBe(true);
    expect(parses({ ...envelope.payload, turn_index: null })).toBe(true);
    expect(parses({ ...envelope.payload, turn_index: -1 })).toBe(false);
    expect(parses({ ...envelope.payload, turn_index: 1.5 })).toBe(false);

    // game: the turn_start.game id rule, 1..40 characters.
    expect(parses({ ...envelope.payload, game: 'a'.repeat(40) })).toBe(true);
    expect(parses({ ...envelope.payload, game: 'a'.repeat(41) })).toBe(false);
    expect(parses({ ...envelope.payload, game: '' })).toBe(false);
    expect(parses({ ...envelope.payload, game: 'Animal_Riddles' })).toBe(false);
    expect(parses({ ...envelope.payload, game: 'animal-riddles' })).toBe(false);

    // status: the three wire words; the row's own 'active' is not one of them.
    expect(parses({ ...envelope.payload, status: 'paused' })).toBe(true);
    expect(parses({ ...envelope.payload, status: 'ended' })).toBe(true);
    expect(parses({ ...envelope.payload, status: 'active' })).toBe(false);
    expect(parses({ ...envelope.payload, status: 'over' })).toBe(false);
    expect(parses({ ...envelope.payload, players: ['Ada'] })).toBe(false);
  });

  it('is a firmware cap a hello keeps', () => {
    const cap: FirmwareCap = 'game';
    const parsed = parseClientControl(Buffer.from(JSON.stringify({
      v: 1, type: 'hello', id: 'hello_0123456789abcdef', payload: { format_id: 2, caps: ['reply_text', cap] },
    })));
    expect(parsed.ok && parsed.value.type === 'hello' && parsed.value.payload.caps).toEqual(['reply_text', 'game']);
  });
});
