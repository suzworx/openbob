---
title: What is OpenBob?
description: "What OpenBob is and is not, what it is made of, and what exists today."
---

OpenBob is a personal voice assistant you can run yourself. Hold a button on a small ESP32 device, talk,
and Bob answers out loud. The same assistant is in a web app and a native iPhone app. Bob keeps tasks,
notes, reminders, calendars and memories for you and for the people you share a space with.

The project has one guiding rule: **Bob lightens up people's moods.** Replies, errors and animations are
judged first by whether they leave the person feeling better.

## How it works, in short

1. A client captures your words. The device streams push-to-talk audio over one WebSocket. The web app
   sends text, or records audio and uploads it.
2. The API server turns the audio into text (speech-to-text), runs the agent with the tools it may use,
   and turns the reply into speech (text-to-speech).
3. The reply goes back to the client: as streamed MP3 or PCM audio for a device, or as a streamed
   message for the web app.
4. The conversation, and what Bob learned from it, is saved in Supabase Postgres. Row-level security
   keeps each account's data apart.

All model calls (chat, speech-to-text, text-to-speech and embeddings) go through the
[Vercel AI Gateway](https://vercel.com/ai-gateway), so one credential (`AI_GATEWAY_API_KEY`) covers them.
For local work you can stub every model call and run with no key at all.

## What is in the repository

| Part | Path | What it is |
| --- | --- | --- |
| Voice and API server | `apps/api` | Node and TypeScript (run with `tsx`): the `/v2/cardputer` WebSocket, the `/api/*` HTTP routes, the turn pipeline and the stores |
| Agent layer | `apps/ai` | The agent loop and its tools on the Vercel AI SDK, imported by the server as `@bob/ai` |
| Web app | `apps/ui-v2` | React 19 and Vite on the Astryx design system: chat, voice, tasks, notes, calendar, memory, devices |
| Device firmware | `apps/cardputer` | PlatformIO ESP32 firmware for the M5Stack Cardputer and the Waveshare ESP32-S3 round display |
| Device library | `libs/bob-device` | The board-independent half of the device UI, plain C++17 |
| iPhone app | `apps/ios` | Native SwiftUI app; `BobKit` holds the API clients and state |
| iOS web shell | `apps/mobile` | A Capacitor shell that wraps the web app |
| Database | `supabase/` | Migrations, auth config, edge functions and email templates |
| Documentation | `docs/`, `apps/docs` | Design notes and records, and this site |

See [Components](/contribute/repo-tour/) for one page per part.

## Core principle

Bob's intelligence lives in one place: the server. Clients are interfaces onto it, never
implementations of it. A client transport or a device must never become coupled to the agent. This is
what lets the device talk over a WebSocket today and move to another transport later without rewriting
the assistant. Read more in [System overview](/concepts/architecture/).

## What exists today

The repository's `docs/architecture.md` keeps an honest "today versus destination" table. In short:

- **Built:** invite-only accounts on Supabase Auth; per-device tokens minted by pairing; Postgres
  persistence with forced row-level security; one conversation shared across the device and the web
  ("follow me"); cross-session memory; Spaces for sharing with a partner or a family; tasks, notes,
  calendars, reminders and timers; the device voice path; web chat and push-to-talk voice; opt-in
  user-connected MCP tool servers over Streamable HTTP with per-tool owner approval.
- **Not built:** the hands-free "Converse" web voice surface over LiveKit. Do not write code or docs
  that assume it exists.

## License

OpenBob is released under the [MIT License](https://github.com/suzworx/openbob/blob/main/LICENSE).
Report security issues privately, as described in `SECURITY.md`.
