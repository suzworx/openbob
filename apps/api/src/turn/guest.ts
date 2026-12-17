/**
 * Guest turn: what a device turn may offer and read while a guest is at the Bob box (Bob OS guest mode: a visitor may
 *   use timers, music and photos, and chat, and nothing of the household's).
 * Trigger: every stage of a device turn that would read or write the household's data: its tools and context
 *   (turn/device-agent.ts, turn/policy.ts, voice/turn/tools.ts), its memory and history (voice/turn/context.ts,
 *   voice/turn/generate.ts, voice/turn/speculate.ts) and its save (voice/turn/persist.ts).
 * Steps: 1. read the pin turn_start took (voice/session-handlers.ts handleTurnStart) from guestAtBox: the box's last
 *   device_state, or a Bob OS box that has not reported yet. 2. tools: an allow-list by name, applied last, over
 *   everything the agent would offer; device_ui over the box's guest targets only; no game (a game belongs to the
 *   household's conversation). 3. context: one note in the per-turn context, in place of the household's memory block
 *   and Space. 4. history: the guest's own chat, on the session.
 * Outcome: a guest's turn is a privacy boundary. A tool added later is not offered to a guest until it is listed here.
 *   A guest's conversation is never stored (their chat lives on the session for the visit); only what a guest tool
 *   keeps is, which today is a timer or alarm and its label.
 * Journal: none (voice/turn/generate.ts adds `guest` to v2.agent_tools).
 */
import type { Tool } from 'ai';
import type { ChatMessage, SessionDto } from '../voice/protocol.ts';

/** Whether a guest is, or may be, at the box: it said so, or it is a Bob OS box (`osBox`: cap 'os_settings') that has
 *  not reported its settings on this session yet. A reconnect mid-visit starts from the stored settings, which never
 *  hold a guest, so until the first device_state the safe reading is a guest. */
export function guestAtBox(session: { deviceState?: { guest?: boolean }; settingsReported?: boolean }, osBox: boolean): boolean {
  return session.deviceState?.guest === true || (osBox && session.settingsReported !== true);
}

/** Whether this turn is a guest's: fixed at turn_start, so a turn never changes sides halfway (the household's "yes"
 *  that starts guest mode stays theirs; a guest's turn stays unsaved when the household ends guest mode on the screen). */
export function guestTurn(session: SessionDto): boolean {
  return session.guestTurn === true;
}

/** Every tool a guest may be offered: the clock, timers and alarms, a Bob feeling, and the box's screen (its guest
 *  targets only). Anything not named here is the household's. */
const GUEST_TOOLS: ReadonlySet<string> = new Set(['currentDateTime', 'set_timer', 'set_alarm', 'list_timers', 'cancel_timer', 'express', 'device_ui']);

/** The box targets a guest may name by voice: the way around (Recents and quick settings too, where the volume is), the
 *  three guest apps (Photos under its old id app:photos too, for a box on an older build: docs/naming.md) and the volume (on a box device_ui stands in for set_volume, and a guest may say "quieter"). No other
 *  setting, no other app. The box's own guest set is the same list (apps/android Catalog.guestTargets): the contract test
 *  android-ui-catalog.test.ts pins the two together through the box's committed guest_targets.json. */
// cancel drops an announced move (D-37-e2), so a guest may say it too.
// Timers is app:time:timers since D40 (docs/naming.md); app:timers stays for a box from before the rename.
const GUEST_UI_TARGETS: ReadonlySet<string> = new Set(['home', 'back', 'close', 'recents', 'qs', 'qs:close', 'cancel', 'app:time:timers', 'app:timers', 'app:photos', 'app:media:gallery', 'app:music', 'qs:volume']);

/** The one line that tells Bob who he is talking to; the tool set does the refusing, this keeps it kind. */
export const GUEST_NOTE = 'A guest is using this Bob box, not the household. You can chat and help with timers, the volume, '
  + "music and photos where you have a tool for it. Everything else here (calendar, tasks, notes, reminders, memories, settings, smart home) is the household's: "
  + "if asked, say so kindly in one short sentence and offer something you can do. You know nothing about the household; never guess.";

/** `tools` narrowed to what a guest may be offered: the allow-list. */
export function guestTools(tools: Record<string, Tool>): Record<string, Tool> {
  return Object.fromEntries(Object.entries(tools).filter(([name]) => GUEST_TOOLS.has(name)));
}

/** The box's navigation state as a guest's turn sees it: the catalog's guest targets only. Everything else (the turn,
 *  the confirm card, and every write) is the session's own. */
export function guestUiState<S extends { uiCatalog?: readonly { id: string }[] }>(state: S): S {
  return new Proxy(state, {
    get: (target, key) => (key === 'uiCatalog' ? target.uiCatalog?.filter((item) => GUEST_UI_TARGETS.has(item.id)) : Reflect.get(target, key, target)),
  });
}

/** The words-only chat a turn falls back on when it reads no store: the guest's own for a guest's turn (the only
 *  history it has), else the session's. */
export function sessionChat(session: SessionDto): ChatMessage[] {
  return [...(guestTurn(session) ? session.guestMessages ?? [] : session.messages)];
}

/** Keeps a finished turn's words-only chat on the side that spoke it, so neither ever reads the other's. */
export function keepSessionChat(session: SessionDto, kept: ChatMessage[]): void {
  if (guestTurn(session)) session.guestMessages = kept; else session.messages = kept;
}
