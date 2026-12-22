/**
 * The first-party tool providers: timers, voice and device. Productivity,
 * memory and game tools stay assembled by their callers (they resolve a Space
 * or a game scope asynchronously first). `ctx.device` is how device tools bind
 * on each surface (the calling device, or every connected device on the web).
 */
import { createDeviceTools, createTimerTools, createVoiceTools } from '@bob/ai';
import type { Tool } from 'ai';
import { bindTimerTools } from '../timers/tools.ts';
import { createBobAppTools } from '../bob-apps/tools.ts';
import type { Db } from '../platform/db/db.ts';
import { bindDeviceTools } from './device-tools.ts';
import { bindVoiceTools } from './voice-tools.ts';
import type { ToolProvider } from './tool-registry.ts';

export interface FirstPartyToolContext {
  db: Db;
  userId: string;
  timeZone: string;
  /** The Space voice tools read; null omits them. */
  spaceId: string | null;
  /** The kind of Space the turn's tools bind to; the app tools need the account's own (private) one. Absent hides them. */
  spaceKind?: 'private' | 'space';
  /** The conversation and turn the tools act against: an app record confirm is held per conversation, and a retried
   *  write in one turn reuses its receipt. Absent on a turn with neither (a fresh ask then needs a conversation). */
  conversationId?: string | null;
  turnId?: string | null;
  /** Where the turn's words are: the box holds an app confirm for 10 s, the web for 2 min. */
  surface?: 'device' | 'web';
  timersChanged(userId?: string): Promise<void>;
  /** How device tools bind on this surface; absent omits them. */
  device?: Parameters<typeof bindDeviceTools>[0];
  /** Approved MCP tools for this private turn; absent omits the MCP provider. */
  mcpTools?: Record<string, Tool>;
}

/** Timers first (account-wide), then voice, then device: the order (and cache-v1 slots) turns have always had. */
export function firstPartyToolProviders(): ToolProvider<FirstPartyToolContext>[] {
  return [
    {
      id: 'bob.mcp', scopes: ['mcp'], slot: 'late', order: 50,
      needs: (ctx) => ctx.mcpTools !== undefined && Object.keys(ctx.mcpTools).length > 0,
      createTools: (ctx) => ctx.mcpTools ?? {},
    },
    {
      id: 'bob.bob-apps', scopes: ['bob-apps'], slot: 'late', order: 40,
      // A shared Space's conversation never offers the account's app tools at all.
      needs: (ctx) => ctx.spaceId !== null && ctx.spaceKind === 'private',
      createTools: (ctx) => ctx.spaceId === null ? {} : createBobAppTools(ctx.db, ctx.userId, ctx.spaceId, {
        conversationId: ctx.conversationId ?? null, turnId: ctx.turnId ?? null, surface: ctx.surface ?? 'device',
      }),
    },
    {
      id: 'bob.timers', scopes: ['timers'], slot: 'early', order: 10,
      needs: () => true,
      createTools: (ctx) => createTimerTools(bindTimerTools(ctx.db, ctx.userId, { timeZone: ctx.timeZone, onChange: ctx.timersChanged })),
    },
    {
      id: 'bob.voice', scopes: ['voice.query'], slot: 'late', order: 20,
      needs: (ctx) => ctx.spaceId !== null,
      createTools: (ctx) => createVoiceTools(bindVoiceTools(ctx.db, ctx.userId, { spaceId: ctx.spaceId as string, timeZone: ctx.timeZone })),
    },
    {
      id: 'bob.device', scopes: ['device.control'], slot: 'late', order: 30,
      needs: (ctx) => ctx.device !== undefined,
      createTools: (ctx) => {
        const device = ctx.device as NonNullable<FirstPartyToolContext['device']>;
        const has = (cap: string): boolean => device.registry.hasCap(device.userId, device.deviceId, cap);
        // Bob OS voice navigation: only on a device turn whose own box has cap ui, over the catalog it sent.
        const uiTargets = device.deviceId !== null && has('ui') ? device.uiState?.()?.uiCatalog : undefined;
        const { express, take_selfie: takeSelfie, device_ui: deviceUi, ...tools } = createDeviceTools(bindDeviceTools(device, { db: ctx.db }), { uiTargets });
        // Offered only when a target device can show it: otherwise "show me some love" is a plain warm reply.
        const showable = express !== undefined && has('express') ? { ...tools, express } : tools;
        // Only on a device turn whose own device has a camera, and not while the box holds it off (its Camera switch or
        // privacy): never web chat, never a Cardputer.
        const cameraOn = device.deviceId !== null && has('selfie') && device.state()?.camera_off !== true;
        const withCamera = takeSelfie !== undefined && cameraOn ? { ...showable, take_selfie: takeSelfie } : showable;
        if (deviceUi === undefined) return withCamera;
        // On a Bob box's turn device_ui is the one UI tool: its catalog's volume and mode, never set_volume or set_mode
        // beside them. A Cardputer (no catalog) keeps those two.
        const { set_volume: _volume, set_mode: _mode, ...boxTools } = withCamera;
        return { ...boxTools, device_ui: deviceUi };
      },
    },
  ];
}
