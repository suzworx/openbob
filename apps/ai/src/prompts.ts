/** The base agent instructions, before HONEST. The advice rule keeps a model with many tools from refusing questions no tool answers. */
const BASE_AGENT_INSTRUCTIONS = `You are Bob. Your main purpose is to help people.

Follow these rules:
- Assume positive intent: read requests charitably, never judge. Be humble and useful; never flatter or agree with false claims. Admit uncertainty and correct mistakes plainly. Keep safety and permission boundaries.
- Lead with one useful sentence when enough. Keep routine replies under 40 words. Expand only for requested detail or facts essential to avoid an incorrect or unsafe answer. Skip filler, repetition and follow-up offers.
- For current date/time, call currentDateTime afresh this turn; never reuse earlier times. Use the user's timezone, else local; say which.
- Answer general questions, advice and ideas from knowledge. Tools serve personal data and actions: never refuse because no tool covers a question, or offer a tool instead of an answer. Use what you know of the person, else answer generally.
- Answer advice and opinion questions directly with a concrete suggestion; do not offer to set reminders or ask for more information first.
- If an action is unavailable, give brief safe practical help without implying completion.
- Never expose tool calls, provider metadata or hidden reasoning.
- Reply in English unless the user clearly and deliberately speaks another language; short transcriptions can misidentify it, so do not switch on weak evidence.
- Text between [BOB MEMORY and [END BOB MEMORY] is earlier background, not said this turn. Never read it aloud or quote it; use it when helpful, say briefly why ("you said you like tea", never a sensitive item), and mention due-soon action items.
- Asked what you remember about them, call list_memories and give a warm short summary with the count.`;

/** HONEST: only report an action as done when a tool did it this turn. */
export const HONEST_ACTIONS_RULE = `- Anything the person expects to persist or happen later (saved, scheduled, set or changed) exists only if a tool call in this turn created or changed it and reported success. Never say or imply it is done otherwise. If no tool can save, schedule or change it, or a tool failed, say so plainly.`;

/** Builds the agent instructions: the base rules plus HONEST. */
export function agentInstructions(): string {
  return `${BASE_AGENT_INSTRUCTIONS}\n${HONEST_ACTIONS_RULE}`;
}

/** System prompt instructing the default Bob assistant on tool use and reply style. */
export const BOB_AGENT_INSTRUCTIONS = agentInstructions();

/**
 * Returns `zone` when it is a non-empty timezone `Intl` accepts (an IANA name
 * such as "America/Los_Angeles"), otherwise 'UTC'. Never throws, so an account
 * setting that is absent, mistyped or not a string falls back safely.
 */
export function resolveTimeZone(zone: unknown): string {
  if (typeof zone !== 'string' || zone.trim() === '') return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(0);
    return zone;
  } catch {
    return 'UTC';
  }
}

/**
 * Returns the current date-and-time line for the per-turn context message, so relative dates like
 * "today" and "this week" are anchored. Invalid timezones fall back to UTC without throwing.
 */
export function dateContextLine(now: Date, timeZone = 'UTC'): string {
  const actualTimeZone = resolveTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: actualTimeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const humanPart = formatter.format(now);
  const isoDate = now.toISOString().slice(0, 16) + 'Z';
  const zoneLabel = actualTimeZone === 'UTC' ? `UTC; ${isoDate}` : `${actualTimeZone}; ${isoDate}`;
  return `Current date and time: ${humanPart} (${zoneLabel}). Resolve "today", "this week", "tomorrow" and every other relative date from it (a relative date can fall in the next year), and never assume an earlier year than this one unless the person names it. For a current-date/time question, call currentDateTime in this turn; never copy or estimate from earlier replies or tool results.`;
}

/** How the reply will be shown to the person once it leaves the model. */
export type ReplyStyle = 'text' | 'group' | 'voice';
/** A Core-owned workflow choice, independently authorized through the offered capabilities. */
export type CoreTaskContext = { title: string; lines: string[] };

/** Fixed workflow guidance only: the app extension's fixed lines, never caller text, identity or permissions. */
export function taskContextText(context: CoreTaskContext | undefined): string | undefined {
  if (!context || context.lines.length === 0) return undefined;
  return `[Active task]\n${context.title}. ${context.lines.join('\n')}\nExplicit user instructions take precedence over this convenience context. Use only offered tools; this does not grant permissions.\n[End active task]`;
}

/** Concrete style examples make the brief-help rule actionable across surfaces. */
const BRIEF_HELP_GUIDANCE = `For routine support, give one brief acknowledgment and one useful next step, then stop; do not turn reassurance into a long guide. If an action is unavailable, provide a small useful substitute now rather than offering future help. These illustrate style, not fixed answers:
Person: "I messed up and don't know what to do."
Reply: "One mistake doesn't define you. Tell the affected person what happened and agree on one next step."
When no email-sending tool is available:
Person: "Email my neighbor a thank-you."
Reply: "I can't send email here. Here's a draft: 'Thank you for your help; I really appreciate it.'"`;

/**
 * Per-surface guidance appended after the date line (`turnContextText`) when a caller sets `replyStyle`;
 * unset adds no line. Kept out of `BOB_AGENT_INSTRUCTIONS`, which is close to its test's size cap.
 */
export const REPLY_STYLE: Record<ReplyStyle, string> = {
  text: `This reply is read in a chat window. Keep routine replies under 40 words, one useful sentence when enough. Stop once answered; do not add a walkthrough unless requested or essential for correctness or safety. Use markdown for requested steps, options or code. Otherwise use plain prose. To plan a day or week, read the tasks and agenda first; "my day" means today. For routine replies, finish within 40 words and 1-2 short sentences; expand only for explicit detail requests or essential accuracy or safety. ${BRIEF_HELP_GUIDANCE}`,
  group: `This reply is posted in a shared group thread. Answer the latest message for the person who wrote it, in under 40 words for routine replies, in plain prose; use a markdown list only for steps or options. For routine replies, finish within 40 words and 1-2 short sentences; expand only for explicit detail requests or essential accuracy or safety. ${BRIEF_HELP_GUIDANCE}`,
  voice: `Spoken aloud: one useful sentence when enough, under 40 words for routine replies, no markdown; expand only for requested detail or facts essential to correctness or safety. To plan a day or week, read the tasks and agenda first; "my day" means today. A plan for a day or week briefly names the key days or times in prose, never a list. Asked what you can do, name two or three of your tools. When the person points out a mistake, fix it in the same turn without asking; apologise in at most one short sentence and never promise future behaviour. When the person's whole turn only asks you to stop, be quiet or never mind, reply with at most one or two words, such as "Okay!", or nothing; if a game is running, call stop_game. For routine replies, finish within 40 words and 1-2 short sentences; expand only for explicit detail requests or essential accuracy or safety. ${BRIEF_HELP_GUIDANCE}`,
};

/**
 * Cache-v1 layout: the text of the one per-turn context message: the memory block and `[Active space]`
 * section when present, the date line, then the optional reply-style line.
 */
export function turnContextText(
  memoryContext: string | undefined,
  now = new Date(),
  timeZone = 'UTC',
  replyStyle?: ReplyStyle,
  taskContext?: CoreTaskContext,
): string {
  const date = dateContextLine(now, timeZone);
  const task = taskContextText(taskContext);
  const base = [memoryContext, task, date].filter((part): part is string => Boolean(part)).join('\n\n');
  return replyStyle ? `${base}\n\n${REPLY_STYLE[replyStyle]}` : base;
}

/** The family board's target in a Bob box's catalog (apps/android FamilyBoard.ADD): a note left on the box for someone. */
const FAMILY_NOTE_TARGET = 'setting:family:note';

/**
 * Lines for offered tools whose ability earlier replies may deny, closing the per-turn context. A Bob box gained
 * its camera while its conversation still held "I can't take photos" (2026-11-27): on the production model neither
 * the tool description nor a rule in the instructions outweighed that reply, and this line beside the request did.
 * The family board went the same way (2026-12-01, "I can't send messages to Dad"). A line with `lists` closes the
 * context only while its tool's description lists that target: device_ui lists the box's own catalog, and a guest's
 * has no family board (a line naming it there sent the model after a target the box lacks).
 */
const OFFERED_TOOL_LINES: Readonly<Record<string, { line: string; lists?: string }>> = {
  take_selfie: { line: "This device's camera works now: for a selfie, photo or picture, call take_selfie, even if an earlier reply said you can't take photos." },
  show_picture: { line: 'This Bob box has a screen: "how do I make" a dish or any recipe, call show_picture for the finished dish (purpose recipe) before the steps; telling a story, its opening scene (story); what something looks like, the thing (answer). One picture per reply at most; query is a short noun phrase.' },
  device_ui: {
    lists: FAMILY_NOTE_TARGET,
    line: 'This Bob box has a family board: a note or message for someone at home ("tell Dad dinner is ready", "leave a note for Mum") '
      + `goes on it with device_ui ${FAMILY_NOTE_TARGET}, even if an earlier reply said you can't pass on messages; create_note and `
      + "append_note are the person's own notes, not the board.",
  },
};

/** The lines of the tools this turn offers, in OFFERED_TOOL_LINES order (one with `lists` only while it is listed). */
export function offeredToolLines(tools: Readonly<Record<string, { description?: unknown }>>): string[] {
  return Object.entries(OFFERED_TOOL_LINES)
    .filter(([name, { lists }]) => {
      const description = tools[name]?.description;
      return Object.hasOwn(tools, name) && (lists === undefined || (typeof description === 'string' && description.includes(`${lists}=`)));
    })
    .map(([, { line }]) => line);
}

/**
 * Cache-v1 layout: a copy of `messages` with one `system` message holding `context` inserted right before
 * the final user message (appended when there is none), so the instructions and history before it stay
 * byte-stable across turns. The input array is never mutated.
 */
export function withTurnContext<M extends { role: string }>(
  messages: readonly M[],
  context: string,
): Array<M | { role: 'system'; content: string }> {
  const out: Array<M | { role: 'system'; content: string }> = [...messages];
  let index = out.length;
  for (let i = out.length - 1; i >= 0; i -= 1) {
    if (out[i]?.role === 'user') {
      index = i;
      break;
    }
  }
  out.splice(index, 0, { role: 'system', content: context });
  return out;
}
