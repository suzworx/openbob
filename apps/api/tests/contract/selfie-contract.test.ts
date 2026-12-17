// Wire contract for the Bob box selfie: the server -> device `selfie` message (key order, bounds) and the
// POST /v2/device/selfie/:selfieId statuses through the real server wiring (outside /api: no JWT, no JSON parser).
// Only the device-token lookup and the chat post are faked, at their module seams.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppDeps } from '../../src/app-deps.ts';
import { createV2Server } from '../../src/server.ts';
import { postAssistantPhoto } from '../../src/conversations/assistant-photo.ts';
import { deviceForToken } from '../../src/devices/pairing-store.ts';
import { SELFIE_MAX_BYTES } from '../../src/devices/selfie-http.ts';
import { rememberSelfie, resetSelfies } from '../../src/devices/selfie-store.ts';
import type { Db } from '../../src/platform/db/db.ts';
import { selfieDto, ServerControlDtoSchema } from '../../src/voice/protocol.ts';

vi.mock('../../src/devices/pairing-store.ts', async (original) => ({
  ...(await original<typeof import('../../src/devices/pairing-store.ts')>()),
  deviceForToken: vi.fn(),
}));
vi.mock('../../src/conversations/assistant-photo.ts', async (original) => ({
  ...(await original<typeof import('../../src/conversations/assistant-photo.ts')>()),
  postAssistantPhoto: vi.fn(async () => 'msg_1'),
}));

const SELFIE_ID = 'selfie_0123456789abcdef0123';
const BOX = { userId: '11111111-1111-4111-8111-111111111111', deviceId: '22222222-2222-4222-8222-222222222222' };
const TOKEN = `olxd_${'a'.repeat(43)}`;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

describe('selfie message', () => {
  it('builds the DTO in contract order and the schema accepts it', () => {
    const dto = selfieDto(SELFIE_ID);
    expect(Object.keys(dto)).toEqual(['v', 'type', 'id', 'payload']);
    expect(Object.keys(dto.payload)).toEqual(['selfie_id', 'countdown_s', 'preview_s']);
    expect(dto.payload).toEqual({ selfie_id: SELFIE_ID, countdown_s: 3, preview_s: 4 });
    expect(ServerControlDtoSchema.safeParse(dto).success).toBe(true);
    expect(ServerControlDtoSchema.safeParse({ ...dto, payload: { ...dto.payload, selfie_id: 'selfie_nope' } }).success).toBe(false);
  });
});

describe('POST /v2/device/selfie/:selfieId on the real server', () => {
  let server: Server;
  let memoryWorker: { stop(): Promise<void> };
  let base = '';
  const post = (id: string, body: Uint8Array = JPEG, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${base}/v2/device/selfie/${id}`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'image/jpeg', ...headers }, body: body as BodyInit });

  beforeAll(async () => {
    vi.stubEnv('BOB_SYSTEM_TEST', '1');
    vi.stubEnv('BOB_V2_HOST', '127.0.0.1');
    const deps = createAppDeps();
    deps.getDb = async () => ({}) as Db;
    const created = await createV2Server(deps);
    server = created.server;
    memoryWorker = created.memoryWorker;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await memoryWorker.stop().catch(() => undefined);
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetSelfies();
    vi.mocked(deviceForToken).mockResolvedValue({ ...BOX, name: 'Bob box', revoked: false, disabled: false });
    rememberSelfie(SELFIE_ID, { ...BOX, conversationId: 'conv_1', requestedAt: Date.now() });
  });

  it('201 {"ok":true} posts the photo into the turn conversation', async () => {
    const response = await post(SELFIE_ID);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(vi.mocked(postAssistantPhoto)).toHaveBeenCalledWith(expect.anything(), expect.anything(), { userId: BOX.userId, conversationId: 'conv_1', jpeg: JPEG });
  });

  it('answers 400, 401, 404, 413 and 415 with the error code and never posts', async () => {
    const status = async (response: Promise<Response>): Promise<[number, unknown]> => {
      const settled = await response;
      return [settled.status, ((await settled.json()) as { error: { code: string } }).error.code];
    };
    expect(await status(post(SELFIE_ID, Buffer.from('not a jpeg')))).toEqual([400, 'not_jpeg']);
    rememberSelfie(SELFIE_ID, { ...BOX, conversationId: 'conv_1', requestedAt: Date.now() });
    expect(await status(post(SELFIE_ID, JPEG, { Authorization: '' }))).toEqual([401, 'unauthorized']);
    expect(await status(post(SELFIE_ID, JPEG, { Authorization: 'Bearer nope' }))).toEqual([401, 'unauthorized']);
    vi.mocked(deviceForToken).mockResolvedValueOnce(null);
    expect(await status(post(SELFIE_ID))).toEqual([401, 'unauthorized']);
    expect(await status(post('selfie_ffffffffffffffffffff'))).toEqual([404, 'not_found']);
    expect(await status(post(SELFIE_ID, Buffer.alloc(SELFIE_MAX_BYTES + 1, 0xff)))).toEqual([413, 'too_large']);
    expect(await status(post(SELFIE_ID, JPEG, { 'Content-Type': 'image/png' }))).toEqual([415, 'unsupported_type']);
    expect(vi.mocked(postAssistantPhoto)).not.toHaveBeenCalled();
  });
});
