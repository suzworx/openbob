// "Bob, take a selfie": the bound take_selfie callback sends `selfie` only to the
// calling Bob box (never from web chat), remembers a one-use pending selfie for
// the device turn's private conversation, and journals only metadata.
import type { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeviceSessions } from '../../src/voice/device-sessions.ts';
import { rememberSocketCaps } from '../../src/voice/device-caps.ts';
import { bindDeviceTools } from '../../src/voice/device-tools.ts';
import { SelfieDtoSchema } from '../../src/voice/protocol.ts';
import { pendSelfie, rememberSelfie, resetSelfies, SELFIE_ACCOUNT_CAP, SELFIE_PENDING_CAP, SELFIE_TTL_MS, takeSelfie } from '../../src/devices/selfie-store.ts';
import { setJournalSink } from '../../src/platform/logger.ts';

const USER = 'u1';
const DEVICE = 'dev1';
const CONVERSATION = '6f1c2b8e-0d2a-4c1e-9a55-1b2c3d4e5f60';
const THREAD = 'thr_0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let registry: DeviceSessions;
let sent: string[];
let journal: Array<Record<string, unknown>>;
let session: { id: string; activeConversationId?: string };

function connect(caps: string[]): void {
  const socket = { readyState: 1, send: (text: string) => { sent.push(text); } } as unknown as WebSocket;
  rememberSocketCaps(socket, caps);
  registry.register(socket, session as never, USER, DEVICE);
}

function deviceTurn(deviceId: string | null = DEVICE): NonNullable<ReturnType<typeof bindDeviceTools>['selfie']> {
  const selfie = bindDeviceTools({ userId: USER, deviceId, state: () => undefined, registry }).selfie;
  if (selfie === undefined) throw new Error('no selfie callback');
  return selfie;
}

const requested = (): Array<Record<string, unknown>> => journal.filter((line) => line.event === 'v2.selfie_requested');

beforeEach(() => {
  sent = [];
  journal = [];
  session = { id: 's1', activeConversationId: CONVERSATION };
  resetSelfies();
  setJournalSink((line) => { journal.push(JSON.parse(line) as Record<string, unknown>); });
  registry = new DeviceSessions({ subscribe: () => () => undefined });
});
afterEach(() => setJournalSink(null));

describe('take_selfie on a device turn', () => {
  it('sends selfie to the calling Bob box and remembers it for the turn\'s private conversation', async () => {
    connect(['express', 'selfie']);
    await deviceTurn()();
    expect(sent).toHaveLength(1);
    const dto = SelfieDtoSchema.parse(JSON.parse(sent[0]!));
    expect(dto.payload).toMatchObject({ countdown_s: 3, preview_s: 4 });
    expect(takeSelfie(dto.payload.selfie_id, { userId: USER, deviceId: DEVICE })).toMatchObject({ userId: USER, deviceId: DEVICE, conversationId: CONVERSATION });
    expect(requested()).toEqual([expect.objectContaining({ device_id: DEVICE, ok: true })]);
    expect(JSON.stringify(journal)).not.toContain(CONVERSATION);
    expect(JSON.stringify(journal)).not.toContain(dto.payload.selfie_id);
  });

  it('never fires from web chat, even with a camera connected', async () => {
    connect(['selfie']);
    await expect(deviceTurn(null)()).rejects.toThrow(/Bob box/);
    expect(sent).toEqual([]);
    expect(requested()).toEqual([expect.objectContaining({ ok: false, reason: 'no_device' })]);
  });

  it("refuses a device without a camera: this device can't take photos", async () => {
    connect(['express']);
    await expect(deviceTurn()()).rejects.toThrow("this device can't take photos");
    expect(sent).toEqual([]);
    expect(requested()).toEqual([expect.objectContaining({ device_id: DEVICE, ok: false, reason: 'not_capable' })]);
  });

  it('refuses a device that is not connected', async () => {
    await expect(deviceTurn()()).rejects.toThrow("this device can't take photos");
    expect(sent).toEqual([]);
  });

  it('sends nothing for a shared space thread: selfies only go to your own chat', async () => {
    session.activeConversationId = THREAD;
    connect(['selfie']);
    await expect(deviceTurn()()).rejects.toThrow('Selfies only go to your own chat for now');
    expect(sent).toEqual([]);
    expect(requested()).toEqual([expect.objectContaining({ ok: false, reason: 'shared_thread' })]);
  });

  it('sends nothing when the turn has no conversation yet', async () => {
    delete session.activeConversationId;
    connect(['selfie']);
    await expect(deviceTurn()()).rejects.toThrow();
    expect(sent).toEqual([]);
    expect(requested()).toEqual([expect.objectContaining({ ok: false, reason: 'no_conversation' })]);
  });
});

describe('pending selfies', () => {
  const owner = { userId: USER, deviceId: DEVICE };
  const entry = { ...owner, conversationId: CONVERSATION, requestedAt: 1_000 };

  it('are taken once, by their own device only', () => {
    rememberSelfie('selfie_a', entry, 1_000);
    expect(takeSelfie('selfie_a', { userId: USER, deviceId: 'dev2' }, 2_000)).toBeNull();
    expect(takeSelfie('selfie_a', { userId: 'u2', deviceId: DEVICE }, 2_000)).toBeNull();
    expect(takeSelfie('selfie_a', owner, 2_000)).toEqual(entry);
    expect(takeSelfie('selfie_a', owner, 2_000)).toBeNull();
    expect(takeSelfie('selfie_unknown', owner, 2_000)).toBeNull();
  });

  it('expire 120 s after the request', () => {
    expect(SELFIE_TTL_MS).toBe(120_000);
    rememberSelfie('selfie_a', entry, 1_000);
    rememberSelfie('selfie_b', entry, 1_000);
    expect(takeSelfie('selfie_a', owner, 1_000 + SELFIE_TTL_MS - 1)).toEqual(entry);
    expect(takeSelfie('selfie_b', owner, 1_000 + SELFIE_TTL_MS)).toBeNull();
  });

  it('are capped across every account, dropping the process\'s oldest first', () => {
    const account = (index: number): { userId: string; deviceId: string } => ({ userId: `u${index}`, deviceId: DEVICE });
    for (let index = 0; index <= SELFIE_PENDING_CAP; index += 1) {
      rememberSelfie(`selfie_${index}`, { ...entry, userId: `u${index}` }, 1_000);
    }
    expect(takeSelfie('selfie_0', account(0), 1_000)).toBeNull();
    expect(takeSelfie('selfie_1', account(1), 1_000)).toEqual({ ...entry, userId: 'u1' });
    expect(takeSelfie(`selfie_${SELFIE_PENDING_CAP}`, account(SELFIE_PENDING_CAP), 1_000)).toEqual({ ...entry, userId: `u${SELFIE_PENDING_CAP}` });
  });

  it('are capped per account, so one household cannot fill the map', () => {
    for (let index = 0; index <= SELFIE_ACCOUNT_CAP; index += 1) rememberSelfie(`selfie_${index}`, entry, 1_000);
    expect(takeSelfie('selfie_0', owner, 1_000)).toBeNull();
    expect(takeSelfie('selfie_1', owner, 1_000)).toEqual(entry);
    expect(takeSelfie(`selfie_${SELFIE_ACCOUNT_CAP}`, owner, 1_000)).toEqual(entry);
    // Another account's pending selfie is untouched by this account's overflow.
    const other = { userId: 'u2', deviceId: 'dev2', conversationId: CONVERSATION, requestedAt: 1_000 };
    rememberSelfie('selfie_other', other, 1_000);
    for (let index = 0; index < SELFIE_ACCOUNT_CAP; index += 1) rememberSelfie(`selfie_more_${index}`, entry, 1_000);
    expect(takeSelfie('selfie_other', { userId: 'u2', deviceId: 'dev2' }, 1_000)).toEqual(other);
  });
});

describe('pendSelfie: the private-chat rule the tool and the control command share', () => {
  const owner = { userId: USER, deviceId: DEVICE };

  it('remembers a fresh selfie for a private chat', () => {
    const pended = pendSelfie(owner, CONVERSATION, 1_000);
    const selfieId = 'selfieId' in pended ? pended.selfieId : '';
    expect(selfieId).toMatch(/^selfie_[0-9a-f]{20}$/);
    expect(takeSelfie(selfieId, owner, 1_000)).toEqual({ ...owner, conversationId: CONVERSATION, requestedAt: 1_000 });
  });

  it('refuses a shared space thread and no conversation', () => {
    expect(pendSelfie(owner, THREAD)).toEqual({ refused: 'shared_thread' });
    expect(pendSelfie(owner, undefined)).toEqual({ refused: 'no_conversation' });
    expect(pendSelfie(owner, null)).toEqual({ refused: 'no_conversation' });
  });
});
