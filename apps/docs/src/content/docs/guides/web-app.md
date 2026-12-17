---
title: Talk to Bob on the web
description: "Sign in, chat and use voice in the OpenBob web app."
---

The web app (`apps/ui-v2`) is the main control surface. Locally it runs on `http://localhost:5173`; in
production the API server serves the built app from the same origin.

:::tip[Microphone access]
Browsers allow the microphone only in a secure context. `localhost` counts as secure; a plain-HTTP LAN
address does not.
:::

## One conversation across clients

Each account has an **active conversation** pointer. A web text turn, a web voice turn, a device turn, a
pick from the device's conversation list, or "continue on device" moves the pointer, in the same database
transaction as the change that caused it.

- The web app hears pointer changes over `GET /api/events` (server-sent events).
- A connected device gets an `active_conversation` message, held until its current reply has finished
  playing.
- Deleting the active conversation clears the pointer, and the device shows "New conversation".

## Signing in

The sign-in page first reads `GET /api/public-config` (the Supabase URL, the publishable key, the pairing
URL and whether local dev sign-in is on).

- **Emailed code or magic link:** Supabase Auth sends a 6-digit code. Accounts are invite-only, so the
  page never creates an account.
- **Password**, where one is set.
- **Dev sign-in (local only):** shown only when the server runs with `BOB_SYSTEM_TEST=1` on a loopback
  address.

Every `/api/*` call then carries the Supabase access token as a bearer token. The server verifies it
locally against the project's JWKS.

## Chat

Type in the composer and Bob streams the reply. Behind the scenes:

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as API server
    participant DB as Postgres
    participant AI as Agent

    B->>S: POST /api/chat (Bearer JWT, message)
    S->>DB: create or load the conversation, append your message, move the active pointer
    S->>AI: run the agent on the conversation
    AI-->>S: UI message stream (text, tool calls)
    S-->>B: streamed reply
    S->>DB: save the reply
    S-->>S: queue memory extraction (off the reply path)
```

- A new conversation takes its title from your opening text.
- **Stop** ends a streaming reply (`POST /api/chat/stop`).
- **Regenerate** and **edit and resend** reuse ids, so you never get duplicated replies.
- Conversations can be renamed, deleted and searched (`GET /api/search`).
- Type `@` in the composer to mention Bob, a feature, people in your spaces, or (in a private chat) a
  connected Google account. A mention carries context; it does not grant access.

## Voice in the browser

The voice mode records you with push-to-talk, or hands-free with voice activity detection (VAD). A voice
turn uses three calls:

1. `POST /api/voice` uploads the recording and returns the transcript.
2. `POST /api/chat` sends the transcript as a normal chat message.
3. `POST /api/speech` turns the reply into MP3 audio when the reply should be spoken.

The browser voice path uses the same speech models as the device, so Bob sounds the same everywhere. The
hands-free realtime "Converse" surface over LiveKit is **not built**.

## Pages

| Route | What it shows |
| --- | --- |
| `/` and `/c/:id` | Conversations and chat |
| `/today` | The Today page |
| `/calendar` | Calendar and events |
| `/spaces`, `/spaces/:id/:section` | Spaces and their threads, tasks, notes, agenda and members |
| `/memory` | What Bob remembers, and action items |
| `/devices`, `/pair` | Your devices, and pairing a new one |
| `/routines`, `/insights` | Scheduled routines and their results |
| `/integrations` | Connected accounts (Google Workspace) |
| `/timeline` | The timeline of routine runs and their results |
| `/tools` | Tool preferences |
| `/account`, `/settings` | Account settings and usage (`/usage` opens the usage section of settings) |
| `/apps` | Bob apps |

The routes are defined in `apps/ui-v2/src/app/routes.ts`.
