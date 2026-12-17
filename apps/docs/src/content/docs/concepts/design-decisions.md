---
title: Design decisions
description: "The architecture decision records and the standing decisions that shape OpenBob."
---

The repository records significant decisions as ADRs in `docs/adr/`, and longer decision records next to the
code they govern (for example `docs/cardputer/*-decision.md`).

## Architecture decision records

| ADR | Status | Decision |
| --- | --- | --- |
| [0001 Feature modules](https://github.com/suzworx/openbob/blob/main/docs/adr/0001-feature-modules.md) | Superseded by 0003 | Group API code by feature behind small public module APIs |
| [0002 Ports](https://github.com/suzworx/openbob/blob/main/docs/adr/0002-ports.md) | Partly built | Ports only where an implementation is really swapped: speech, the agent, tool providers, notify channels. A stub flag is read once at the composition root and becomes an adapter |
| [0003 Flat feature folders](https://github.com/suzworx/openbob/blob/main/docs/adr/0003-flat-feature-folders.md) | Accepted | One level of feature folders under `apps/api/src`, no barrels; root files wire everything together |
| [0004 Bob device platform](https://github.com/suzworx/openbob/blob/main/docs/adr/0004-bob-device-platform.md) | Proposed, phase 1 done | One board-independent device library (`libs/bob-device`) across ESP32 boards, a desktop simulator and later Raspberry Pi |

## Standing decisions

These come from `docs/architecture.md` and `AGENTS.md` and apply to every change:

- **Intelligence lives in Core.** A client transport or device never couples to the agent implementation.
- **Speech belongs to Core.** STT and TTS go through the AI Gateway for every client, so all clients sound the
  same; a realtime transport such as LiveKit stays pure transport.
- **No feature parity between interfaces.** They share capabilities; presentation differs.
- **One database engine everywhere.** Real Postgres with the same migrations in development, tests and
  production; no stand-in database.
- **Zod at every wire boundary.** HTTP bodies, device messages and tool inputs are validated by schemas.
- **Manual and agent paths share commands.** The agent is a second caller of the same authorized store
  functions, never a second implementation.
- **Vendor-neutral telemetry.** The backend is chosen only by `OTEL_*` variables; code names no provider (the
  browser RUM SDK is the single, isolated exception).
- **Privacy by construction.** No audio, transcripts, agent text, credentials, URLs or prompts in logs.

## Device decision records

The `docs/cardputer/` folder keeps decision records for the firmware: over-the-air updates
(`ota-decision.md`), the wake word (`wake-word-decision.md`), Bluetooth and internet
(`bluetooth-internet-decision.md`) and others. They describe both what was chosen and what was rejected.
