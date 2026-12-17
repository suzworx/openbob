// show_picture in the device turn (I-42.5-d): bound only for the calling box with cap `picture` on a private, non-guest
// turn; a shown picture pushes exactly one `picture` message (no URL) to that box, and none pushes nothing.
import type { WebSocket } from 'ws';
import type { Tool } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setJournalSink } from '../../src/platform/logger.ts';

const showPicture = vi.fn();
vi.mock('../../src/devices/pictures/service.ts', () => ({ showPicture }));

const { DeviceSessions } = await import('../../src/voice/device-sessions.ts');
const { rememberSocketCaps } = await import('../../src/voice/device-caps.ts');
const { createToolRegistry } = await import('../../src/voice/tool-registry.ts');
const { firstPartyToolProviders } = await import('../../src/voice/tool-providers.ts');
const { ServerControlDtoSchema } = await import('../../src/voice/protocol.ts');
const { guestTools } = await import('../../src/turn/guest.ts');
const { deviceToolContext } = await import('../../src/voice/turn/tools.ts');
type Ctx = import('../../src/voice/tool-providers.ts').FirstPartyToolContext;

const PICTURE_ID = '0b7c6f5e-3d2a-4c1b-9a8f-7e6d5c4b3a21';
const CATALOG = [{ id: 'home', label: 'Home', phrases: ['home'] }];
let sent: string[];
let registry: InstanceType<typeof DeviceSessions>;
let lines: Array<Record<string, unknown>> = [];
const stageLines = (): Array<Record<string, unknown>> => lines.filter((line) => line.event === 'v2.picture_stage');

function connect(caps: string[]): { readyState: number } {
  const socket = { readyState: 1, send: (text: string) => { sent.push(text); } };
  rememberSocketCaps(socket as unknown as WebSocket, caps);
  registry.register(socket as unknown as WebSocket, { id: 's1', auth: { kind: 'device', deviceId: 'box', name: 'Bob' } } as never, 'u1', 'box');
  return socket;
}

async function lateTools(privateTurn = true): Promise<Record<string, Tool>> {
  const resolver = createToolRegistry<Ctx>(firstPartyToolProviders());
  return resolver.resolve({
    db: {} as never, userId: 'u1', timeZone: 'UTC', spaceId: null, timersChanged: () => Promise.resolve(),
    device: { registry, userId: 'u1', deviceId: 'box', state: () => undefined, uiState: () => ({ uiCatalog: CATALOG }), privateTurn },
  }, 'late');
}

const call = (tool: Tool, input: Record<string, unknown>): Promise<unknown> =>
  tool.execute!(input as never, { toolCallId: 't1', messages: [] } as never) as Promise<unknown>;

beforeEach(() => {
  sent = [];
  lines = [];
  setJournalSink((line) => lines.push(JSON.parse(line) as Record<string, unknown>));
  showPicture.mockReset();
  registry = new DeviceSessions({ subscribe: () => () => undefined });
});
afterEach(() => setJournalSink(null));

describe('show_picture on a device turn', () => {
  it('is not offered to a box without the picture cap, and nothing is sent', async () => {
    connect(['ui']);
    expect(await lateTools()).not.toHaveProperty('show_picture');
    expect(sent).toEqual([]);
  });

  it('sends exactly one picture message with the right fields and no url', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'picture', pictureId: PICTURE_ID, caption: 'red panda', source: 'Jane Doe, CC BY 4.0' });
    const tools = await lateTools();
    expect(await call(tools.show_picture!, { query: 'red panda', purpose: 'answer' })).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    const message = ServerControlDtoSchema.parse(JSON.parse(sent[0]!));
    expect(message).toMatchObject({
      type: 'picture',
      payload: { picture_id: PICTURE_ID, caption: 'red panda', source: 'Jane Doe, CC BY 4.0', seconds: 12, layout: 'full' },
    });
    expect(sent[0]).not.toMatch(/url|https?:/i);
    expect(stageLines()).toEqual([expect.objectContaining({ stage: 'sent', reason: 'ok' })]);
  });

  it('journals a not_connected send stage when the box is gone, never its id', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'picture', pictureId: PICTURE_ID, caption: 'red panda', source: 'CC0' });
    const tools = await lateTools();
    // Bound while the box had the cap; by the call it is gone (a closed socket drops its entry).
    registry.clear();
    const got = await call(tools.show_picture!, { query: 'red panda', purpose: 'answer' });
    expect(got).toMatchObject({ ok: false });
    expect(stageLines()).toEqual([expect.objectContaining({ stage: 'sent', reason: 'not_connected' })]);
    expect(JSON.stringify(stageLines())).not.toContain(PICTURE_ID);
  });

  it("passes the turn's abort signal into the picture flow", async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'none', reason: 'timeout' });
    const turn = new AbortController();
    const tool = (await lateTools()).show_picture!;
    await tool.execute!({ query: 'red panda', purpose: 'answer' } as never, { toolCallId: 't1', messages: [], abortSignal: turn.signal } as never);
    expect(showPicture).toHaveBeenCalledWith(expect.anything(), 'u1', { query: 'red panda', purpose: 'answer' }, { signal: turn.signal });
  });

  it('uses the clue layout for a clue', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'picture', pictureId: PICTURE_ID, caption: 'a tall animal', source: 'CC0' });
    await call((await lateTools()).show_picture!, { query: 'a tall animal', purpose: 'clue' });
    expect(JSON.parse(sent[0]!).payload.layout).toBe('clue');
  });

  it('sends a clue with the neutral caption "Clue" and none of the query text (plan 42.2)', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'picture', pictureId: PICTURE_ID, caption: 'rainbow sky', source: 'CC0' });
    await call((await lateTools()).show_picture!, { query: 'rainbow sky', purpose: 'clue' });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ caption: 'Clue', layout: 'clue' });
    expect(sent[0]!).not.toContain('rainbow');
  });

  it('sends the picture message for a saved picture too', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'saved', pictureId: PICTURE_ID, caption: 'a giraffe', source: 'CC0' });
    expect(await call((await lateTools()).show_picture!, { query: 'okapi', purpose: 'answer' })).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!).payload).toMatchObject({ picture_id: PICTURE_ID, caption: 'a giraffe', source: 'CC0' });
  });

  it('pushes nothing after the turn aborted, even when a saved picture was stored (I-42.6-b2)', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'saved', pictureId: PICTURE_ID, caption: 'a cat', source: 'CC0' });
    const turn = new AbortController();
    turn.abort();
    const tool = (await lateTools()).show_picture!;
    const got = await tool.execute!({ query: 'cat', purpose: 'answer' } as never, { toolCallId: 't1', messages: [], abortSignal: turn.signal } as never);
    expect(got).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });

  it('sends nothing when no picture was shown', async () => {
    connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'none', reason: 'unsure' });
    expect(await call((await lateTools()).show_picture!, { query: 'red panda', purpose: 'answer' })).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });

  it('never sends a picture message when every candidate was rate-limited or had no image (A8)', async () => {
    connect(['ui', 'picture']);
    // The service only returns 'shown' after the vet said 'show'; a 429/no-image flow is none, so the wire stays empty.
    showPicture.mockResolvedValue({ shown: 'none', reason: 'no_image' });
    expect(await call((await lateTools()).show_picture!, { query: 'red panda', purpose: 'answer' })).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
  });

  it('reports not_connected and sends nothing when the socket closes after the tool was bound (I-42.5-e2)', async () => {
    const socket = connect(['ui', 'picture']);
    showPicture.mockResolvedValue({ shown: 'picture', pictureId: PICTURE_ID, caption: 'red panda', source: 'CC0' });
    const tools = await lateTools();
    expect(tools).toHaveProperty('show_picture');
    socket.readyState = 3; // CLOSED between bind and send; the stored picture row expires with the 24 h purge.
    expect(await call(tools.show_picture!, { query: 'red panda', purpose: 'answer' })).toMatchObject({ ok: false });
    expect(showPicture).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it('is not offered on a shared-space or guest turn', async () => {
    connect(['ui', 'picture']);
    expect(await lateTools(false)).not.toHaveProperty('show_picture');
    // A guest's turn also passes the allow-list, which never names show_picture.
    expect(guestTools(await lateTools())).not.toHaveProperty('show_picture');
  });

  it('the device turn marks only a private, non-guest turn', () => {
    const memory = (spaceKind: string): never => ({ db: {}, userId: 'u1', timeZone: 'UTC', conversation: { spaceKind } }) as never;
    const privateOf = (session: Record<string, unknown>, kind: string): boolean | undefined =>
      deviceToolContext({ deviceSessions: registry } as never, session as never, memory(kind), null).device?.privateTurn;
    expect(privateOf({}, 'private')).toBe(true);
    expect(privateOf({}, 'shared')).toBe(false);
    expect(privateOf({ guestTurn: true }, 'private')).toBe(false);
  });
});
