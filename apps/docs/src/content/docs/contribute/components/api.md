---
title: "API server (apps/api)"
description: "The Node and TypeScript server: the device WebSocket, the HTTP API, the turn pipeline, stores and workers."
---

`@bob/api` is the heart of Bob Core: one Node process that serves the device WebSocket, the `/api/*` HTTP
routes and, in production, the built web app.

| | |
| --- | --- |
| Entry | `src/server.ts` (composition roots: `server.ts`, `app-deps.ts`, `api-modules.ts`) |
| Port and path | `7444` (`BOB_V2_PORT`), WebSocket at `/v2/cardputer` |
| Run | `npm run dev:api` (watch), `npm run start` (once), `npm run debug` (inspector) |
| Tests | `npm run test:unit` (Vitest, needs the local stack), in `apps/api/tests/` |
| Reference | Swagger UI at `/docs`, OpenAPI at `/openapi.json` |

## Layout

- `voice/`: the device's whole server side. `protocol.ts` is the device wire contract; `session.ts` is the
  per-connection state machine; `turn/` holds the STT → agent → TTS stages; `audio/` the speech adapters.
- `turn/`: code shared by device and web turns, including `tool-wiring.ts`, the one place a turn builds its
  tools.
- Feature folders: `account/`, `devices/`, `spaces/`, `conversations/`, `memory/`, `notifications/`,
  `tasks/`, `notes/`, `calendar/`, `reminders/`, `timers/`, `integrations/`, `routines/`, `firmware/`,
  `bob-apps/` and more.
- `platform/`: shared infrastructure (database port, journal, HTTP helpers, telemetry, the transactional
  outbox). It imports nothing outside `platform/`.
- `workflows/`: one file per cross-feature orchestration, such as `workflow-voice-turn.ts`.

## Key ideas

- **One database engine.** Every store goes through the `Db` port; account queries run inside `withUser`
  under row-level security. The server refuses to boot without `BOB_DATABASE_URL`.
- **Sessions are in memory**, conversations are in Postgres.
- **Ports for swappable seams** (speech, agent): a stub flag is read once in `app-deps.ts` and becomes an
  adapter, so call paths never check it (ADR 0002).
- **Outbox.** Side effects such as emails and push are enqueued in the same transaction as the change and
  delivered by a worker, at most once per effect key.

Read next: [Architecture](/concepts/architecture/), [Life of a voice turn](/concepts/life-of-a-voice-turn/),
[HTTP API](/reference/http-api/).
