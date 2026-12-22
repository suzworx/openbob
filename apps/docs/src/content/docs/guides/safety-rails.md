---
title: Safety rails for a space
description: "Choose off, a family preset or custom checks for a space, and optionally connect a self-hosted NeMo Guardrails server."
---

Every space has a safety rails setting: **Off** (the default), **Family**, or **Custom**. The setting
is enforced on the server for that space's conversations on web chat, web voice, device turns and
shared thread invocations. Other spaces keep their own setting.

## Modes

| Mode | What it does |
| --- | --- |
| Off | No extra checks; personal spaces behave exactly as before. |
| Family | Blocks prompt-injection requests, unsafe asks, secret/PII requests, sensitive or rude replies, and disallowed tool-call arguments. Tool results that carry injected instructions are marked as untrusted data. |
| Custom | Runs the family checks and also blocks up to 20 custom words or short phrases (case-insensitive, whole words). |

A blocked input or reply becomes a short, kind refusal in Bob's voice. In a gated space the server does
not stream a device reply to speech before the output check passes, and the web stream holds the text
until it has been checked. A blocked tool call never reaches the tool's `execute`; a tool result that
contains prompt-injection text is wrapped and labelled as untrusted data before the model sees it.

## Who can change it

Open the space, choose the **Safety** tab, pick the mode and save. Only the space owner and admins can
edit the setting; other members see it read-only. The same rules are enforced by the API and by RLS in
`bob.space_safety_rails`:

- `GET /api/spaces/:id/safety-rails` returns `{ space_id, mode, custom_terms, can_edit }`.
- `PUT /api/spaces/:id/safety-rails` with `{ mode, custom_terms }` saves it (400 for an invalid body,
  403 for a member, 404 for a space the caller cannot see).

## Optional NeMo Guardrails hook

To add model-based checks from a self-hosted NeMo Guardrails server, set these environment variables:

```dotenv
BOB_NEMO_GUARDRAILS_URL=https://guardrails.internal/check
BOB_NEMO_GUARDRAILS_SECRET=<shared secret>
BOB_NEMO_GUARDRAILS_TIMEOUT_MS=500
```

The server POSTs `{ "phase": "input" | "output" | "tool_call", "text": "..." }` and expects
`{ "verdict": "allow" | "block" }`. The secret is sent as `Authorization: Bearer`. The timeout defaults
to 500 ms (50-5000 ms). The hook runs only in Family or Custom mode, only after the local checks pass,
and **fails closed**: a timeout, connection error, non-2xx answer or invalid body blocks the action and
is journalled as `v2.safety_rail` with `check: nemo_hook`, `outcome: error`. See
[ADR 0005](https://github.com/suzworx/openbob/blob/main/docs/adr/0005-safety-rails-nemo-failure-policy.md)
for the failure policy and alternatives. Leave the URL empty to use only the local checks.

The journal never carries the text, tool arguments, tool results, custom terms, hook URL or secret;
only enum fields (`surface`, `phase`, `mode`, `check`, `outcome`).

## Fixture report

The labelled synthetic fixture set lives in
`apps/api/tests/fixtures/safety-rails-fixtures.json` (attacks, unsafe asks, hidden-information asks,
tone cases, tool calls, tool results and harmless look-alikes). Run:

```sh
npm run safety:rails
```

It prints precision, recall, p95 overhead in milliseconds and any missed positives or false positives
for every check. The fixture set is synthetic, so these numbers are a regression baseline, not a
measurement of production traffic.
