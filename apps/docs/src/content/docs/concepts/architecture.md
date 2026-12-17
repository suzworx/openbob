---
title: Architecture
description: "The big picture: Bob Core, its clients, the layers and the boundaries that keep them apart."
---

This section explains how OpenBob is built and why. It follows `docs/architecture.md`, `AGENTS.md` and
`docs/diagrams/` in the repository, checked against the code.

## The core principle

Bob's intelligence lives in one place, **Bob Core** (the API server plus the agent layer). Clients are
interfaces onto it, never implementations of it. A client transport or device must never become coupled to
the agent implementation.

```mermaid
flowchart TB
  Core["Bob Core<br/>Vercel AI SDK agent · tools · memory · STT/TTS"]
  Core --- HTTP["HTTP streaming"]
  Core --- WS["WebSocket (OLX2 frames)"]
  Core -.- LK["LiveKit (planned, not built)"]
  HTTP --- Chat["Web and iPhone apps"]
  WS --- Dev["Cardputer / Waveshare devices"]
  LK -.- Conv["Converse: hands-free web voice"]
```

The interfaces share capabilities but not presentation. Do not pursue feature parity between them.

## Layers and what each one owns

| Layer | Owns | Must not own |
| --- | --- | --- |
| **Bob Core** (`apps/api`, `apps/ai`) | Agent behaviour, context, tools, conversation state, the choice of speech models | Transport specifics |
| **Supabase** | Persistence and identity: Postgres, Auth, row-level security for per-user isolation | Agent behaviour, transport |
| **Vercel AI SDK** | Model abstraction, the agent loop, streaming, tool calling, structured output | Transport, session media |
| **AI Gateway** | Model routing for chat, embeddings, transcription and speech | Anything else |
| **WebSocket gateway** (`apps/api/src/voice/`) | Adapting the device transport | Agent logic |
| **Clients** | Presentation, capture, playback, local UI state | Assistant behaviour of any kind |

### Speech belongs to Core

Speech-to-text and text-to-speech run in Core, for every client, through the AI Gateway. The web and the
device therefore use the same voice and the same transcription, and there is one place to change them.
A future LiveKit transport would stay pure transport and not bring its own speech models.

## The deployed shape

```mermaid
flowchart LR
  subgraph Host["One container (root Dockerfile)"]
    API["API server :7444<br/>Express + ws"]
    UI["Built web app<br/>(served by the API)"]
    Loops["Background loops<br/>outbox, reminders, timers,<br/>memory extraction, jobs"]
  end
  Dev["Devices"] -->|"wss /v2/cardputer"| API
  Browser["Browsers / iPhone"] -->|"https /api/*"| API
  Browser --> UI
  API --> PG[("Supabase Postgres<br/>bob, bob_private, bob_jobs")]
  API --> Auth["Supabase Auth<br/>(JWKS)"]
  API --> GW["Vercel AI Gateway"]
  API --> Fn["Supabase edge functions<br/>email, invite-account"]
  API -.-> OTLP["Any OTLP backend<br/>(optional)"]
```

- Sessions with devices are in memory; a restart drops them and devices reconnect.
- Conversations, accounts and memory are in Postgres. The server refuses to boot without
  `BOB_DATABASE_URL`.

## Request paths

**HTTP** (`apps/api/README.md`):

```text
client → CORS + rate limit (platform/http)
       → JWT auth guard (platform/http/auth-guard.ts)
       → router (<feature>/http.ts), each handler wrapped in route()
       → store (<feature>/store.ts)
       → Postgres + row-level security (platform/db)
```

`route()` validates the query and body (400 `invalid_request`), then the account (401 `invalid_token`),
then the path parameters (400), and hands store errors to the router's own `mapError`. A stale `revision`
on a PATCH answers 409 with `current_revision`.

**Device:** an upgrade to `/v2/cardputer`, authenticated by the `Authorization` header, then a session
state machine that drives the [voice turn pipeline](/concepts/life-of-a-voice-turn/).

## Code layout and boundaries

`apps/api/src` uses **flat feature folders**: one folder per feature (`account/`, `devices/`,
`conversations/`, `memory/`, `spaces/`, `tasks/`, `notes/`, `calendar/`, `reminders/`, `timers/`,
`notifications/`, `firmware/`, `integrations/`, `routines/`, `voice/` and more), usually `store.ts` plus
`http.ts` plus `schemas.ts`. Shared infrastructure is in `platform/`, and cross-feature orchestrations are in
`workflows/`, one `workflow-<name>.ts` each.

`scripts/check-boundaries.mjs` enforces the layering on every `npm run check` and `npm run validate`, with no
exception list. Among its rules:

- `apps/api` imports `apps/ai` only through the `@bob/ai` package; `apps/ai` never imports `apps/api` or a
  database driver.
- Only files in `voice/` (and the composition roots) import the device wire contract, `voice/protocol.ts`.
- The web app may import from `apps/api` only `web-schemas.ts`, the HTTP contract.
- `platform/**` imports only `platform/**`.
- No feature, store or platform file imports a workflow.

Swappable seams (the agent and speech) are **ports** in `apps/api/src/voice/` (`agent-port.ts`,
`speech-port.ts`), decided in `docs/adr/0002-ports.md`. A stub flag is read once, at the composition root
(`apps/api/src/app-deps.ts`), and becomes an adapter; call paths never check it.

## Decision records

The repository keeps architecture decision records in `docs/adr/`:

| ADR | Decision |
| --- | --- |
| 0001 | Feature modules |
| 0002 | Ports for the agent and speech |
| 0003 | Flat feature folders |
| 0004 | One Bob device library across boards (`libs/bob-device`) |

## In this section

- [The voice turn pipeline](/concepts/life-of-a-voice-turn/)
- [Device wire protocol (v2)](/concepts/voice-protocol/)
- [Data model and RLS](/concepts/data-and-security/)
- [Agent and tools](/concepts/agent-and-tools/)
- [Memory](/concepts/memory/)
- [Observability](/guides/observability/)
