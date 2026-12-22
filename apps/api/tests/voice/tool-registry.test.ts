/**
 * ToolProvider registry (ADR 0002, #663): scoping, ordering and the three
 * first-party providers. Plain fakes; no store is touched (tool binding builds
 * closures only).
 */
import { describe, expect, it } from 'vitest';
import type { Tool } from 'ai';
import { createDeviceTools, createTimerTools, createVoiceTools } from '@bob/ai';
import { createToolRegistry, type ToolProvider } from '../../src/voice/tool-registry.ts';
import { bindDeviceTools } from '../../src/voice/device-tools.ts';
import { bindVoiceTools } from '../../src/voice/voice-tools.ts';
import { bindTimerTools } from '../../src/timers/tools.ts';
import { firstPartyToolProviders, type FirstPartyToolContext } from '../../src/voice/tool-providers.ts';
import type { Db } from '../../src/platform/db/db.ts';

const fakeTool = (name: string): Tool => ({ description: name }) as unknown as Tool;
const fake = (id: string, order: number, slot: 'early' | 'late', extra: Partial<ToolProvider<{ n: number }>> = {}): ToolProvider<{ n: number }> => ({
  id, scopes: [], slot, order, needs: () => true, createTools: () => ({ [id]: fakeTool(id) }), ...extra,
});

describe('createToolRegistry', () => {
  it('merges by slot in ascending order, whatever the registration order', async () => {
    const registry = createToolRegistry<{ n: number }>([fake('c', 30, 'late'), fake('a', 10, 'early'), fake('b', 20, 'late'), fake('z', 5, 'early')]);
    expect(Object.keys(await registry.resolve({ n: 1 }, 'early'))).toEqual(['z', 'a']);
    expect(Object.keys(await registry.resolve({ n: 1 }, 'late'))).toEqual(['b', 'c']);
  });

  it('skips a provider whose needs are unmet without calling it', async () => {
    let called = false;
    const registry = createToolRegistry<{ n: number }>([
      fake('skipped', 1, 'late', { needs: () => false, createTools: () => { called = true; return {}; } }),
      fake('kept', 2, 'late'),
    ]);
    expect(Object.keys(await registry.resolve({ n: 1 }, 'late'))).toEqual(['kept']);
    expect(called).toBe(false);
  });

  it('honours granted scopes: a provider needing an ungranted scope is dropped', async () => {
    const registry = createToolRegistry<{ n: number }>([
      fake('timers', 1, 'early', { scopes: ['timers'] }),
      fake('device', 2, 'early', { scopes: ['device.control'] }),
    ]);
    expect(Object.keys(await registry.resolve({ n: 1 }, 'early', { granted: ['timers'] }))).toEqual(['timers']);
    expect(Object.keys(await registry.resolve({ n: 1 }, 'early'))).toEqual(['timers', 'device']);
  });

  it('resolveSync matches resolve for sync providers and refuses an async one', async () => {
    const registry = createToolRegistry<{ n: number }>([fake('a', 1, 'early'), fake('b', 2, 'early')]);
    expect(Object.keys(registry.resolveSync({ n: 1 }, 'early'))).toEqual(Object.keys(await registry.resolve({ n: 1 }, 'early')));
    const asyncOne = createToolRegistry<{ n: number }>([fake('a', 1, 'early', { createTools: () => Promise.resolve({}) })]);
    expect(() => asyncOne.resolveSync({ n: 1 }, 'early')).toThrow(/async/);
  });

  it('awaits async providers and rejects duplicate ids', async () => {
    const registry = createToolRegistry<{ n: number }>([fake('a', 1, 'early', { createTools: () => Promise.resolve({ a: fakeTool('a') }) })]);
    expect(Object.keys(await registry.resolve({ n: 1 }, 'early'))).toEqual(['a']);
    expect(() => createToolRegistry([fake('a', 1, 'early'), fake('a', 2, 'late')])).toThrow(/duplicate/);
  });
});

describe('first-party providers', () => {
  const db = {} as Db;
  /** Drops the device tools offered only when the target device declares their cap. */
  const ungated = (name: string): boolean => name !== 'express' && name !== 'take_selfie';
  const registry = createToolRegistry<FirstPartyToolContext>(firstPartyToolProviders());
  const timersChanged = (): Promise<void> => Promise.resolve();
  const device = { registry: { hasCap: () => false } as never, userId: 'u', deviceId: null, state: () => undefined };
  const base = { db, userId: 'u', timeZone: 'UTC', timersChanged, conversationId: null, turnId: null, spaceKind: 'private' as const, surface: 'device' as const };

  it('offers timers early, and voice then device late, exactly as the hand-built sets did', async () => {
    const ctx: FirstPartyToolContext = { ...base, spaceId: 's1', device };
    expect(Object.keys(await registry.resolve(ctx, 'early'))).toEqual(Object.keys(createTimerTools(bindTimerTools(db, 'u', { timeZone: 'UTC', onChange: timersChanged }))));
    expect(Object.keys(await registry.resolve(ctx, 'late'))).toEqual([
      ...Object.keys(createVoiceTools(bindVoiceTools(db, 'u', { spaceId: 's1', timeZone: 'UTC' }))),
      ...Object.keys(createDeviceTools(bindDeviceTools(device, { db }))).filter(ungated),
      'propose_bob_app', 'revise_bob_app', 'list_bob_apps', 'read_bob_app', 'act_on_bob_app',
    ]);
  });

  it('offers no app tool on a shared Space: the app tools need the account’s own private one', async () => {
    const late = Object.keys(await registry.resolve({ ...base, spaceId: 's1', spaceKind: 'space', device }, 'late'));
    for (const name of ['propose_bob_app', 'revise_bob_app', 'list_bob_apps', 'read_bob_app', 'act_on_bob_app']) {
      expect(late).not.toContain(name);
    }
  });

  it('offers express only when a target device advertises the cap', async () => {
    const capable = { ...device, registry: { hasCap: () => true } as never };
    const names = Object.keys(await registry.resolve({ ...base, spaceId: null, device: capable }, 'late'));
    expect(names).toContain('express');
    expect(Object.keys(await registry.resolve({ ...base, spaceId: null, device }, 'late'))).not.toContain('express');
  });

  it('offers take_selfie, after express, only on a device turn whose device declares the selfie cap', async () => {
    const late = async (deviceId: string | null, caps: string[]): Promise<string[]> => Object.keys(await registry.resolve({
      ...base, spaceId: null, device: { ...device, deviceId, registry: { hasCap: (_u: string, _d: string | null, cap: string) => caps.includes(cap) } as never },
    }, 'late'));
    expect((await late('box', ['express', 'selfie'])).slice(-2)).toEqual(['express', 'take_selfie']);
    expect(await late('box', ['express'])).not.toContain('take_selfie');
    // Web chat has no calling device: never offered, even when a connected device declares the cap.
    expect(await late(null, ['express', 'selfie'])).not.toContain('take_selfie');
  });

  it('offers photo_folder only on a Bob box turn (cap ui, a catalog): never a Cardputer turn or web chat', async () => {
    const late = async (deviceId: string | null, caps: string[]): Promise<string[]> => Object.keys(await registry.resolve({
      ...base, spaceId: null,
      device: {
        ...device, deviceId, uiState: () => ({ uiCatalog: [{ id: 'home', label: 'Home' }] }) as never,
        registry: { hasCap: (_u: string, _d: string | null, cap: string) => caps.includes(cap) } as never,
      },
    }, 'late'));
    expect(await late('box', ['ui'])).toContain('photo_folder');
    expect(await late('cardputer', [])).not.toContain('photo_folder');
    expect(await late(null, ['ui'])).not.toContain('photo_folder');
  });

  it('omits voice tools without a space and device tools without a device target', async () => {
    const noSpace = Object.keys(await registry.resolve({ ...base, spaceId: null, device }, 'late'));
    expect(noSpace).toEqual(Object.keys(createDeviceTools(bindDeviceTools(device, { db }))).filter(ungated));
    expect(await registry.resolve({ ...base, spaceId: null }, 'late')).toEqual({});
  });

  it('offers approved MCP tools late only when the turn supplies them', async () => {
    const mcpId = 'mcp__test__echo__a1b2c3d4';
    const mcpTools = { [mcpId]: fakeTool(mcpId) };
    const withMcp = Object.keys(await registry.resolve({ ...base, spaceId: null, mcpTools }, 'late'));
    expect(withMcp).toContain(mcpId);
    const withoutMcp = Object.keys(await registry.resolve({ ...base, spaceId: null }, 'late'));
    expect(withoutMcp).not.toContain(mcpId);
  });
});
