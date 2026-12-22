---
name: device-wire-contract
description: "Use when changing the Cardputer or Bob box device protocol, the voice turn pipeline, device tools, or anything that sends or receives device messages."
---

# Device wire contract

The authoritative contract is `apps/api/src/voice/protocol.ts`: types, Zod DTOs and the frame codec for JSON control messages and binary `BOB2` audio frames on the `/v2/cardputer` WebSocket. The user-facing explanation is `docs/architecture.md` and `apps/docs/src/content/docs/concepts/voice-protocol.md`.

## Rules

- Change the contract additively: new optional fields, new message types and new hello/welcome caps. Never rename or reuse an error code, and never change the field order of server payload keys, because the firmware parser is order-sensitive.
- Only files in `apps/api/src/voice/` (plus root files, `web-schemas.ts` and the e2e fake Cardputer) import `protocol.ts`. `npm run check:boundaries` enforces this.
- Keep the agent implementation decoupled from the transport. Device turns under `apps/api/src/voice/turn/` take an injected `TurnDeps`; the shared wiring is `apps/api/src/turn/tool-wiring.ts` and the turn entry point is `apps/api/src/workflows/workflow-voice-turn.ts`.
- The server never journals audio, transcripts, agent text, `reply_text`, `ui_result` lines, credentials or URLs. Check `docs/log-reference.md` before adding a journal event.
- Device code in `apps/cardputer/` must not import secrets, DB modules or provider SDKs.
- When you add a message or cap, update the server handler in `apps/api/src/voice/session-handlers.ts` and `apps/api/src/voice/session.ts`, the DTOs in `apps/api/src/voice/protocol.ts`, the firmware parser in `apps/cardputer/src/protocol.cpp` and `apps/cardputer/include/protocol.h`, and the docs page.

## Tests and checks

- `npm run check:boundaries`
- `npm run test:unit` (needs the local database stack; the contract tests live in `apps/api/tests/contract/` and `apps/api/tests/voice/`)
- `npm run test:firmware` for the host C++ tests
- `npm run device:compile` for the firmware build
- `npm run device:hil:dry` before a hardware-in-the-loop run
