---
title: Glossary
description: "The words OpenBob's code and docs use, in one place."
---

**Action item.** Something Bob noticed you need to do, kept beside memories (`bob.action_items`).

**Active conversation.** The per-account pointer that keeps the device and the web on the same conversation
("follow me"). Stored in `bob.user_state`.

**Active space.** A second per-account pointer: the space the device and web are focused on.

**Announcement.** A one-way card pushed to a connected device: a timer, an alarm, a reminder or a notice
(`announce`).

**Bob Core.** The API server plus the agent layer: everything that is the assistant, as opposed to a client.

**Capability (device).** A token a device lists in `hello.caps` to say which newer messages it understands.

**Contract migration.** The second half of an expand-then-contract schema change, which drops the old shape.

**Effect key.** The unique key on an outbox row naming one side effect, so it happens at most once.

**Invocation.** One "ask Bob" run in a shared thread, triggered by `@bob` (`bob.ai_invocations`).

**Journal.** The server's structured log of `v2.*` events: JSON lines on stdout and in `data/v2-journal.log`.

**OLX2.** The binary audio frame on the device WebSocket: a 20-byte header (magic `OLX2`) plus a payload.

**Occurrence.** One instance of a recurring event or reminder. An edited instance is stored as an exception.

**Outbox.** A transactional queue: a row is enqueued in the same transaction as the change it reports, and a
worker delivers it.

**Pairing.** Linking a device to an account with a short code; it mints the device's `olxd_` token.

**Port.** An interface for a swappable seam (speech, the agent), with adapters chosen once at the composition
root (ADR 0002).

**Session.** One device's live WebSocket connection and its state machine; held in memory only.

**Space.** Who something is shared with: `private`, `pair` or `group`. Membership is the unit of access.

**Stub mode.** Running with model calls replaced by stubs (`--stub-ai`, `BOB_AI_STUB=1`, `BOB_SYSTEM_TEST=1`).

**Thread.** A conversation in a pair or group space.

**Turn.** One exchange: what you said or typed, then Bob's reply. Saved as messages; its per-stage timings go
to `bob.turn_metrics`.

**Turn profile.** The row in `TURN_PROFILES` that sets a turn's reply style, tools and memory rules.
