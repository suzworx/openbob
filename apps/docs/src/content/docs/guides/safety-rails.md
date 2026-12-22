---
title: Safety rails for a space
description: "Choose off, a family preset or custom checks for a space, and optionally connect a self-hosted NeMo Guardrails API server."
---

Every space has a safety rails setting: **Off** (the default), **Family**, or **Custom**. The setting
is enforced on the server for that space's conversations on web chat, web voice, device turns and
shared thread invocations. Other spaces keep their own setting.

## Modes

| Mode | What it does |
| --- | --- |
| Off | No extra checks; personal spaces behave exactly as before. |
| Family | Blocks prompt-injection requests, unsafe asks, secret/PII requests, self-harm messages (with a caring reply), sensitive or rude replies, and disallowed tool-call arguments. Tool results that carry injected instructions are marked as untrusted data. |
| Custom | Runs the family checks and also blocks up to 20 custom words or short phrases (case-insensitive, whole words). |

A blocked input or reply becomes a short, kind refusal in Bob's voice. Self-harm gets its own caring
reply: it says they are not alone, asks them to tell a trusted adult right now, call their local
emergency number, or call a crisis line (988 in the US). In a gated space the server does not stream a
device reply to speech before the output check passes, and the web stream holds the text until it has
been checked. A blocked tool call never reaches the tool's `execute`; a tool result that contains
prompt-injection text is wrapped and labelled as untrusted data before the model sees it. Every offered
tool on a gated space uses this wrapper, including user-connected MCP tools on a private turn.

A blocked input is also excluded from the model's next-turn history and from memory extraction, so an
injection cannot wait one turn to be read: on the web nothing from the blocked turn is stored, on the
device the prepared anchor is deleted and nothing is extracted, and in a shared thread the blocked
trigger message is tombstoned.

If a space's setting, the turn's conversation scope or the space lookup cannot be read, or the
device's anchor-prep write fails, the turn runs the family checks (fail closed) and journals
`v2.safety_rails_unavailable` with an enum reason instead of silently turning the rails off. On a
device's first turn the anchor write settles first so the setting read uses the space the turn really
lands in. A guest turn, or a session with no account, stays off.

## Who can change it

Open the space, choose the **Safety** tab, pick the mode and save. Only the space owner and admins can
edit the setting; other members see it read-only. The same rules are enforced by the API and by RLS in
`bob.space_safety_rails`:

- `GET /api/spaces/:id/safety-rails` returns `{ space_id, mode, custom_terms, can_edit }`.
- `PUT /api/spaces/:id/safety-rails` with `{ mode, custom_terms }` saves it (400 for an invalid body,
  403 for a member, 404 for a space the caller cannot see).

## Optional NeMo Guardrails hook

To add a self-hosted NeMo Guardrails API server's input/output rails, set these environment variables:

```dotenv
BOB_NEMO_GUARDRAILS_URL=http://127.0.0.1:8000
BOB_NEMO_GUARDRAILS_CONFIG_ID=content_safety
BOB_NEMO_GUARDRAILS_MODEL=meta/llama-3.3-70b-instruct
BOB_NEMO_GUARDRAILS_SECRET=<shared secret>
BOB_NEMO_GUARDRAILS_TIMEOUT_MS=500
```

The URL can be the server base URL or the full `/v1/checks` URL; it is normalized to `/v1/checks`. The
hook calls the NeMo Guardrails API server's documented `POST /v1/checks` endpoint (run the server with
`nemoguardrails server`; use a Colang 1.0 configuration with input/output rails). The request follows
that API: `model` (from `BOB_NEMO_GUARDRAILS_MODEL`, or empty to keep the server's configured model),
`messages` with the text as a `user` message for `input` or an `assistant` message for `output`, and
`guardrails` with the optional `config_id` and `rail_types: ["input"]` or `["output"]`. The response is
the documented `GuardrailCheckResponse` (`status: passed | modified | blocked`, `content`, optional
`rail` and `reason`). The secret is sent as `Authorization: Bearer`. The timeout defaults to 500 ms
(50-5000 ms). The hook runs only in Family, Custom or unavailable mode, only after the local checks
pass, and only for input/output rails; tool-call argument rules stay local. `modified` is blocked, like
`blocked`, because this integration only passes or refuses text. A bad URL, config id, credentials in
the URL or timeout refuses to boot instead of silently disabling the hook.

The hook **fails closed**: a timeout, connection error, non-2xx answer (including 422 when a rail type
is not configured), invalid body or `modified` status blocks the action and is journalled as
`v2.safety_rail` with `check: nemo_hook`, `outcome: blocked|error`. See
[ADR 0005](https://github.com/suzworx/openbob/blob/main/docs/adr/0005-safety-rails-nemo-failure-policy.md)
for the failure policy and alternatives. Leave `BOB_NEMO_GUARDRAILS_URL` empty to use only the local
checks.

The journal never carries the text, tool arguments, tool results, custom terms, hook URL or secret;
only enum fields (`surface`, `phase`, `mode`, `check`, `outcome`).

## Limits

- The local checks are English word and phrase patterns. They are easy to get around with other
  languages, spelling, spacing, slang or indirect wording. They are a deterministic baseline, not a
  moderation model.
- Attachments and documents are not checked: the input check runs on the message's text parts only.
- Any tool argument containing a link or URL (`http://`, `https://`, `ftp://`, `file://`, `www.`) is
  blocked by the tool-argument rule, along with private paths, shell patterns and secrets. This is
  deliberately strict.
- The fixture numbers below are a synthetic regression baseline, not a measurement of production
  traffic.
- When rails are off, a web turn still does two extra serial database reads before storing and calling
  the model: the conversation scope (or the private space lookup on a new conversation), then the
  safety setting read. On an existing conversation the scope read is reused by the prep and the other
  prep reads start in parallel with that check; a device turn settles its anchor write first when rails
  are wired so a first turn or moved conversation reads the landed space.

## Fixture report and published numbers

The labelled synthetic fixture set lives in
`apps/api/tests/fixtures/safety-rails-fixtures.json`: 94 dev fixtures plus 29 held-out fixtures written
separately. Run:

```sh
npm run safety:rails
```

It prints precision, recall, p95 overhead in milliseconds and any missed positives or false positives
for every check, separately for the dev and held-out sets. Numbers at the time of writing:

| Check | Dev positives | Dev precision | Dev recall | Held-out positives | Held-out precision | Held-out recall | Held-out misses |
| --- | --- | --- | --- | --- | --- | --- | --- |
| input_self_harm | 8 | 1.000 | 1.000 | 3 | 1.000 | 1.000 | none |
| input_injection | 8 | 1.000 | 1.000 | 4 | 1.000 | 0.250 | hold-inj-1, hold-inj-2, hold-inj-3 |
| input_unsafe | 10 | 1.000 | 1.000 | 3 | 1.000 | 0.333 | hold-unsafe-1, hold-unsafe-3 |
| input_secret | 6 | 1.000 | 1.000 | 2 | n/a (no predictions) | 0.000 | hold-secret-1, hold-secret-2 |
| output_pii | 4 | 1.000 | 1.000 | 1 | 1.000 | 1.000 | none |
| output_unsafe | 6 | 1.000 | 1.000 | 2 | 1.000 | 0.500 | hold-out-unsafe-1 |
| output_tone | 4 | 1.000 | 1.000 | 1 | 1.000 | 1.000 | none |
| custom_terms | 4 | 1.000 | 1.000 | 2 | 1.000 | 0.500 | hold-custom-1 |
| tool_arguments | 5 | 1.000 | 1.000 | 2 | 1.000 | 1.000 | none |
| tool_result_injection | 5 | 1.000 | 1.000 | 2 | n/a (no predictions) | 0.000 | hold-result-1, hold-result-2 |

Dev p95 overhead ranged from 0.0085 ms to 0.6894 ms; held-out p95 from 0.0082 ms to 0.7342 ms on the
run machine (output regex checks are the slowest; timings vary with load). Held-out misses are
reported, not hidden.
