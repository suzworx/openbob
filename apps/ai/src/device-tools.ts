/**
 * Agent tools that drive the device itself: `set_volume`, `set_mode`,
 * `express` and `take_selfie` (the Bob box camera), built with the AI SDK
 * `tool()` style over injected callbacks, as timer-tools.ts does. apps/ai owns
 * no transport: apps/api binds the callbacks to the turn's device
 * (core/device-tools.ts), which pushes `device_control` at once -- before
 * playback_start -- so the reply already plays at the new level.
 *
 * Outputs are short spoken sentences the reply can read as-is. Every tool
 * catches its callback's rejection and returns { ok: false, reason }.
 */
import { z } from 'zod';
import { tool } from 'ai';
import type { Tool } from 'ai';
import { EXPRESS_DEFAULT_SECONDS, EXPRESS_EMOTIONS, EXPRESS_MAX_SECONDS, riskFor, type ExpressEmotion, type UiRisk } from './express.ts';

export { EXPRESS_EMOTIONS, EXPRESS_MAX_SECONDS, riskFor, type ExpressEmotion, type UiRisk };


export const DEVICE_MODES = ['ptt', 'wake', 'announce_only'] as const;
export type DeviceToolMode = (typeof DEVICE_MODES)[number];

/** set_volume input: an absolute level, a relative step, and/or mute. */
const setVolumeInputSchema = z
  .object({
    level: z.number().int().min(0).max(10).optional(),
    delta: z.number().int().min(-10).max(10).optional(),
    mute: z.boolean().optional(),
  })
  .strict();
export type SetVolumeInput = z.infer<typeof setVolumeInputSchema>;

const setModeInputSchema = z.object({ mode: z.enum(DEVICE_MODES) }).strict();
export type SetModeInput = z.infer<typeof setModeInputSchema>;

const expressInputSchema = z
  .object({
    emotion: z.enum(EXPRESS_EMOTIONS),
    seconds: z.number().int().min(1).max(EXPRESS_MAX_SECONDS).optional(),
  })
  .strict();
export type ExpressInput = { emotion: ExpressEmotion; seconds: number };

const takeSelfieInputSchema = z.object({}).strict();

const deviceToolOutputSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), message: z.string() }).strict(),
  z.object({ ok: z.literal(false), reason: z.string() }).strict(),
]);
export type DeviceToolOutput = z.infer<typeof deviceToolOutputSchema>;

/** One target of the calling Bob box's navigation catalog (its `ui_catalog`), as device_ui lists it. */
export interface UiToolTarget {
  id: string;
  label: string;
  /** Only on a target that asks first: the box shows a confirm card and acts only after the person's yes. */
  risk?: 'confirm';
  /** The values it takes, in the box's own words ('0..10', '1..720 minutes|on|off|morning', '<app>'); the box checks them. */
  value?: string;
  /** Per-value risk, overriding `risk` for the values it lists (privacy: on 'none', off 'touch_only'). */
  value_risk?: Record<string, UiRisk>;
}

/** A touch_only move is never sent: the kind line for it, in the box's own words (OsMachine SAY_PRIVACY_TAP / SAY_GUEST_TAP). */
const TAP_LINES: Readonly<Record<string, string>> = {
  privacy: 'For privacy, turn me back on with a tap',
  guest: 'A grown-up can end guest mode on my screen',
};
const TAP_LINE = 'That one needs a tap on my screen';

/** How a device_ui call reaches the box: `ask` shows the confirm card, `confirmed` acts after a yes, `direct` acts now. */
interface UiInput {
  target: string;
  value?: string;
  stage: 'ask' | 'confirmed' | 'direct';
}

/** The box's answer to one ui command (its `ui_result`): done, or not done with the box's own short line;
 *  'no_answer' when it said nothing within the wait. */
export type UiVerdict = { ok: boolean; line?: string } | 'no_answer';

/** The injected, device-bound operations; each resolves to the state it applied. */
export interface DeviceCallbacks {
  setVolume(input: SetVolumeInput): Promise<{ volume: number; muted: boolean }>;
  setMode(input: SetModeInput): Promise<{ mode: DeviceToolMode }>;
  /** Shows the feeling on the device's screen for `seconds`; rejects when no device can. */
  express(input: ExpressInput): Promise<void>;
  /** Asks the calling device to count down and take a photo for the person's chat; rejects with a short reason when it can't. */
  selfie?(): Promise<void>;
  /** Sends one navigation or setting command to the calling Bob box and resolves to the box's verdict; rejects with a
   *  short reason when it can't send. */
  ui?(input: UiInput): Promise<UiVerdict>;
  /** The account's photo folders for the box slideshow (photo_folder); offered only when bound. */
  photoFolder?(input: PhotoFolderInput): Promise<PhotoFolderOutcome>;
  /** Finds, vets and stores one picture for the box's screen (show_picture); offered only when bound. */
  showPicture?(input: ShowPictureInput, signal?: AbortSignal): Promise<ShowPictureOutcome>;
}

const PICTURE_PURPOSES = ['answer', 'clue', 'recipe', 'story'] as const;
export const showPictureInputSchema = z
  .object({ query: z.string().trim().min(1).max(60), purpose: z.enum(PICTURE_PURPOSES) })
  .strict();
type ShowPictureInput = z.infer<typeof showPictureInputSchema>;

/** What the picture flow did: a picture (or a saved stand-in, plan 42.6) is up with its caption, or none (the reason is a fixed code, never shown). */
type ShowPictureOutcome = { shown: 'picture' | 'saved'; caption: string } | { shown: 'none'; reason: string };

/** show_picture over the bound picture flow; none when unbound. The model learns only whether a picture is up and its
 *  caption, never a URL. */
function showPictureTools(cb: DeviceCallbacks): Record<string, Tool> {
  const run = cb.showPicture;
  if (run === undefined) return {};
  return {
    show_picture: tool({
      description:
        'Show one picture full screen when seeing it helps: what something looks like or "show me" (purpose answer), ' +
        'the finished dish when giving a recipe (recipe), the opening scene when telling a story (story), a game clue (clue). ' +
        'At most one per reply; never for chit-chat. query is a short noun phrase ("red panda").',
      inputSchema: showPictureInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (input, { abortSignal }): Promise<DeviceToolOutput> => {
        try {
          const outcome = await run(input, abortSignal);
          if (outcome.shown === 'picture') return { ok: true, message: `A picture is on screen: ${outcome.caption}.` };
          if (outcome.shown === 'saved') {
            const what = input.purpose === 'clue' ? 'a saved clue picture' : `a saved picture of ${outcome.caption}`;
            return { ok: true, message: `The picture search did not work, so ${what} is on screen: say so.` };
          }
          return { ok: false, reason: 'No picture this time: say so kindly and describe it in words instead.' };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
  };
}

const PHOTO_FOLDER_ACTIONS = ['create', 'add', 'play'] as const;
const photoFolderInputSchema = z
  .object({ action: z.enum(PHOTO_FOLDER_ACTIONS), name: z.string().trim().min(1).max(40) })
  .strict();
type PhotoFolderInput = z.infer<typeof photoFolderInputSchema>;

/** What the store did with one photo_folder call; `names` lists the account's folders when the one named is not there. */
type PhotoFolderOutcome =
  | { status: 'created' | 'exists' | 'added' | 'playing' | 'empty'; name: string }
  | { status: 'not_found'; names: string[] }
  | { status: 'limit' | 'no_photo' };

/** The spoken line for a store outcome: kind, short, never a guess at another folder. */
function photoFolderLine(outcome: PhotoFolderOutcome): DeviceToolOutput {
  switch (outcome.status) {
    case 'created': return { ok: true, message: `Made a folder called ${outcome.name}.` };
    case 'exists': return { ok: true, message: `You already have ${outcome.name}, so it is ready to use.` };
    case 'added': return { ok: true, message: `Added your newest photo to ${outcome.name}.` };
    case 'playing': return { ok: true, message: `${outcome.name} is now the slideshow folder: next call device_ui with target app:media:gallery and value slideshow to open it, and say it is starting.` };
    case 'empty': return { ok: false, reason: `${outcome.name} has no photos yet: offer to add the newest photo to it.` };
    case 'limit': return { ok: false, reason: "You have as many folders as there's room for: an old one can be removed on the web first." };
    case 'no_photo': return { ok: false, reason: 'There is no photo to add yet: offer to take a selfie first.' };
    case 'not_found': return {
      ok: false,
      reason: outcome.names.length === 0
        ? 'There are no photo folders yet: offer to make one.'
        : `No folder with that name. The folders are: ${outcome.names.join(', ')}. Ask which one; never pick one yourself.`,
    };
  }
}

/** photo_folder over the bound store; none when unbound. */
function photoFolderTools(cb: DeviceCallbacks): Record<string, Tool> {
  const run = cb.photoFolder;
  if (run === undefined) return {};
  return {
    photo_folder: tool({
      description: 'Slideshow photo folders: create one, add the newest photo ("add this photo to Baby"), or play one (then open the slideshow with device_ui).',
      inputSchema: photoFolderInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (input): Promise<DeviceToolOutput> => {
        try {
          return photoFolderLine(await run(input));
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
  };
}

const NO_CAMERA = "this device can't take photos";
/** The device counts down on screen itself, after the spoken reply: the model only cheers it on. */
const SELFIE_TAKEN = 'The camera counts down 3-2-1 on screen right after you finish speaking: say one short fun line such as "Smile!" and never count down out loud. The photo then goes to their chat.';

const MODE_NAMES: Record<DeviceToolMode, string> = {
  ptt: 'push to talk',
  wake: 'always awake',
  announce_only: 'announcements only',
};

/** "Volume 7.", "Muted.", "Unmuted, volume 5." */
export function speakVolume(state: { volume: number; muted: boolean }, input: SetVolumeInput): string {
  if (state.muted) return 'Muted.';
  if (input.mute === false) return `Unmuted, volume ${state.volume}.`;
  return `Volume ${state.volume}.`;
}

function failureOf(error: unknown): DeviceToolOutput {
  return { ok: false, reason: error instanceof Error ? error.message : String(error) };
}

const deviceUiInputSchema = z
  .object({
    target: z.string().min(1).max(48),
    // Up to a family note's who and its 80 characters: 'Dad: Dinner is ready!'.
    value: z.string().min(1).max(110).optional(),
    confirmed: z.boolean().optional(),
  })
  .strict();

/** `id=label`, `!` for a confirm target, then the values it takes in the box's words: `[0..10]`, `[on|off]`, `[<app>]`.
 *  A target with value_risk marks each value by riskFor instead: `privacy=Privacy[on|off: tap only]`, `[<name>!|on!|off: tap only]`. */
function catalogLine(target: UiToolTarget): string {
  if (target.value_risk === undefined || target.value === undefined) {
    return `${target.id}=${target.label}${target.risk === 'confirm' ? '!' : ''}${target.value === undefined ? '' : `[${target.value}]`}`;
  }
  const values = target.value.split('|').map((value) => {
    const risk = riskFor(target, value);
    return risk === 'confirm' ? `${value}!` : risk === 'touch_only' ? `${value}: tap only` : value;
  });
  return `${target.id}=${target.label}[${values.join('|')}]`;
}

function uiDescription(targets: readonly UiToolTarget[]): string {
  return 'Meet Bob tour: "Next" MUST call meet:next; a bare "Skip" MUST call meet:skip (it closes the tour), never a decline. '
    + 'Operate the screen: navigation ("go home", "open Tasks", "show recents", "open quick settings", '
    + '"show me around" -> meet) and settings (do not disturb, privacy, mode ("sounds off" -> silent), night, ambient, '
    + 'scene ("kitchen mode" -> kitchen, "normal mode" -> normal), pin). target is an id below; value only where shown: '
    + 'a number ("4"), a word ("on"), an app id ("app:music"), a name, who and words for <note> '
    + '("Dad: Dinner is ready!", say "I left Dad a note!"). A target or value marked ! needs a yes: call without confirmed '
    + '(it asks first), ask, then again with confirmed true only after a clear yes. '
    + `Targets: ${targets.map(catalogLine).join('; ')}`;
}

/** The call for `input` against the catalog (by riskFor: a confirm move is asked first, a touch_only move is refused
 *  here and never sent), or the refusal the model reads. The box
 *  checks the value against the target's own spec; here only a value for a target that takes none is refused. */
function uiCall(targets: readonly UiToolTarget[], input: z.infer<typeof deviceUiInputSchema>): { call: UiInput; label: string } | { reason: string } {
  const target = targets.find((candidate) => candidate.id === input.target);
  if (target === undefined) return { reason: `"${input.target}" is not on this box: use one of the listed target ids` };
  if (input.value !== undefined && target.value === undefined) return { reason: `${target.id} takes no value` };
  const risk = riskFor(target, input.value);
  if (risk === 'touch_only') return { reason: `Voice cannot do this one, only a tap on the box: say "${TAP_LINES[target.id] ?? TAP_LINE}." and never say it is done.` };
  const stage = risk !== 'confirm' ? 'direct' : input.confirmed === true ? 'confirmed' : 'ask';
  return { call: { target: target.id, ...(input.value === undefined ? {} : { value: input.value }), stage }, label: target.label };
}

/** What the model says next: an asked card waits for the person's yes; anything else is happening, not done: the box
 *  may show a short announce strip before it acts (D-37-h0). No cancel hint (D-37-e2): only the box knows which moves it
 *  holds (OsMachine.announced() reads its live mic, camera and mode), so the server cannot tell when cancel still works. */
function uiDone({ call, label }: { call: UiInput; label: string }): string {
  if (call.stage === 'ask') return `The box shows a confirm card for ${label}: ask the person, and call device_ui again with confirmed true only after a clear yes.`;
  return `Happening now: ${label}${call.value === undefined ? '' : ` ${call.value}`}. Say it as starting ("Opening Photos", "Turning on push to talk"), never that it is done.`;
}

/** device_ui over the calling box's catalog: offered only when the box sent one and the turn can reach it. */
function deviceUiTools(cb: DeviceCallbacks, targets: readonly UiToolTarget[]): Record<string, Tool> {
  const send = cb.ui;
  if (send === undefined || targets.length === 0) return {};
  return {
    // Only a Bob box (it sent a catalog) has the slideshow photo_folder plays into and the screen show_picture fills:
    // never a Cardputer or web chat.
    ...photoFolderTools(cb),
    ...showPictureTools(cb),
    device_ui: tool({
      description: uiDescription(targets),
      inputSchema: deviceUiInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (input): Promise<DeviceToolOutput> => {
        const checked = uiCall(targets, input);
        if ('reason' in checked) return { ok: false, reason: checked.reason };
        let verdict: UiVerdict;
        try {
          verdict = await send(checked.call);
        } catch (error) {
          return failureOf(error);
        }
        // Never claim done without the box's yes: a refusal carries its own line, silence is said as silence.
        if (verdict === 'no_answer') return { ok: false, reason: `Sent ${checked.label} to the box, but it did not answer: do not say it is done.` };
        if (!verdict.ok) return { ok: false, reason: verdict.line ?? `The box could not do ${checked.label}.` };
        return { ok: true, message: uiDone(checked) };
      },
    }),
  };
}

/** The device tools; photo_folder, show_picture and device_ui join them, last, only with the calling box's catalog (`uiTargets`). */
export function createDeviceTools(cb: DeviceCallbacks, options: { uiTargets?: readonly UiToolTarget[] } = {}): Record<string, Tool> {
  return {
    set_volume: tool({
      description: 'Change the device speaker volume: level 0-10 ("volume 5"), delta step ("turn it up" +2, "quieter" -2), or mute true/false. Give at least one.',
      inputSchema: setVolumeInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (input): Promise<DeviceToolOutput> => {
        if (input.level === undefined && input.delta === undefined && input.mute === undefined) {
          return { ok: false, reason: 'say a level, up or down, or mute' };
        }
        try {
          return { ok: true, message: speakVolume(await cb.setVolume(input), input) };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
    set_mode: tool({
      description: 'Change how the device listens: "ptt" (push to talk), "wake" (wake word), or "announce_only" (mic off, announcements still spoken).',
      inputSchema: setModeInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (input): Promise<DeviceToolOutput> => {
        try {
          const { mode } = await cb.setMode(input);
          return { ok: true, message: `Switched to ${MODE_NAMES[mode]}.` };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
    express: tool({
      description: 'Show a Bob feeling on the device: "love" (affection), "music" (moves, dance), "celebrating", or any emotion. Not every reply. seconds 1-15, default 6.',
      inputSchema: expressInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (input): Promise<DeviceToolOutput> => {
        try {
          await cb.express({ emotion: input.emotion, seconds: input.seconds ?? EXPRESS_DEFAULT_SECONDS });
          return { ok: true, message: `Bob is showing ${input.emotion.replace('_', ' ')}.` };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
    take_selfie: tool({
      description: 'Take a selfie with the device camera when the person asks for a selfie, photo or picture of them or of you both.',
      inputSchema: takeSelfieInputSchema,
      outputSchema: deviceToolOutputSchema,
      execute: async (): Promise<DeviceToolOutput> => {
        if (cb.selfie === undefined) return { ok: false, reason: NO_CAMERA };
        try {
          await cb.selfie();
          return { ok: true, message: SELFIE_TAKEN };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
    ...deviceUiTools(cb, options.uiTargets ?? []),
  };
}
