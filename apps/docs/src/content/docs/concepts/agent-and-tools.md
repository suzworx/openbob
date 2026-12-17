---
title: Agent and tools
description: "How the agent is built for each turn, which tools it gets, and the rules that keep tools safe."
---

The agent layer is `apps/ai` (`@bob/ai`). It is a library, not a server: `apps/api` imports its raw
TypeScript source, and `apps/ai` never imports `apps/api` or a database driver. It owns the tool loop, the
provider, the tool definitions and the speech adapters.

## One agent per turn

The agent is a `ToolLoopAgent` from the [Vercel AI SDK](https://ai-sdk.dev), built fresh for each turn by
`createBobAgent` (`apps/ai/src/agents.ts`):

```mermaid
flowchart TD
  GW["createGateway (AI Gateway)"] --> Model["chat model = BOB_CHAT_MODEL"]
  Base["Base tools<br/>currentDateTime"] --> Merge
  Cap["Capability tools<br/>tasks, agenda, timers, notes, reminders…"] --> Merge
  Mem["Memory tools<br/>remember, forget, list_actions, complete_action"] --> Merge
  Late["Late tools<br/>voice, device, apps"] --> Merge
  Merge["mergeTools<br/>(a name clash throws)"] --> Policy["turn profile + filterTools policy"]
  Policy --> Agent["ToolLoopAgent<br/>max 6 model steps"]
  Model --> Agent
  Ctx["Per-turn context<br/>date line, [BOB MEMORY] block"] --> Agent
```

- **Turn profiles.** A turn has a mode (`device`, `chat`, `web_voice`, `group`, their `_degraded` no-tools
  variants, and app modes). The mode's row in `TURN_PROFILES` sets the reply style (voice or text), whether
  tools are offered, and whether private memory may be passed at all. A shared-space mode refuses memory
  input outright.
- **Step cap.** Every agent stops after `BOB_MAX_AGENT_STEPS` (6) model calls.
- **Stable prompt.** The instructions stay byte-identical across turns (good for provider prompt caching);
  the per-turn context rides in one system message before the user's latest message.
- **Tool order.** Base, then capability tools, then memory tools, then late tools, so the always-present tools
  keep a stable prefix.

## The instructions

The base instructions are in `apps/ai/src/prompts.ts`. In short: help people; assume positive intent; lead
with one useful sentence and keep routine replies under 40 words; call `currentDateTime` afresh for the time;
answer general questions from knowledge instead of refusing because no tool covers them; never expose tool
calls or hidden reasoning; reply in English unless the person clearly speaks another language; and treat the
`[BOB MEMORY …]` block as background, never something to read aloud.

One rule is called **HONEST**: anything the person expects to persist or happen later (saved, scheduled, set,
changed) exists only if a tool call in this turn did it and reported success. Otherwise Bob says plainly that
it could not.

## Where tools come from

`apps/api/src/turn/tool-wiring.ts` is the one place a turn builds its tool groups, shared by the device turn
and the web chat turn:

1. first-party groups from one registry (`apps/api/src/voice/tool-registry.ts`, `tool-providers.ts`): timers
   early; voice, apps and device tools late;
2. productivity tools bound to a space;
3. the game scope, which narrows the tool set while a game is running;
4. memory tools, only in a private space;
5. Google tools, only in a live private conversation with a connected account;
6. tools from an installed Bob app.

The full list is in [Agent tools](/reference/agent-tools/).

## Rules every tool follows

- **Strict schemas.** Each tool is an AI SDK `tool()` with a Zod `inputSchema` (and usually an
  `outputSchema`).
- **Injected callbacks.** Tools in `apps/ai` own no SQL. `apps/api` binds their callbacks to one account,
  one conversation and, where relevant, one device or space.
- **No identity in the input.** Because callbacks are bound per turn, a tool's input has no `user_id` or
  `space_id` field for the model to fill in. There is nowhere in the schema to name a different account.
- **Re-checked authorization.** Write callbacks re-check membership before they touch a store, and the
  stores run under row-level security.
- **No phrase rules.** Nothing matches the transcript to pick an action. The model picks a tool from its
  description; the server decides the rest (for games: scores, turns, whether an answer is right).
- **Kind failures.** A rejected callback becomes a result like `{ ok: false, reason, say }`, not a thrown
  error, so Bob can explain it.

## Specialists

Some modes can delegate a scoped task to a specialist agent (`apps/ai/src/specialists.ts`), under a shared
budget of model calls and a timeout. Today the only specialist lanes belong to Bob apps.

## Speech

Speech-to-text and text-to-speech run through the same AI Gateway (`transcribe`, `streamTranscribe` and
`generateSpeech` in the AI SDK). The model only ever sees text. The defaults and how to change them are in
[Choose models and voices](/guides/models-and-voices/).

## Testing the agent

`apps/ai` has no unit suite of its own: its modules are covered by `@bob/api`'s Vitest suite, which imports
them directly and mocks `@bob/ai` where needed. Model behaviour is measured with evals; see
[Run the evals](/guides/evals/).
