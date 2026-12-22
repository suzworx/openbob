# ADR 0005: Per-space safety rails and optional NeMo Guardrails hook failure policy

Status: accepted. Date: 2026-12-22.

## Context

OpenBob already has kid-safe word filters inside games, secret/PII heuristics for memory, and a tool
policy per account. A shared or family space has no place to say "run extra checks on this space's
turns", and there is no way to plug in a self-hosted NeMo Guardrails checks server.

The checks must run on the server, must be off unless an owner or admin turns them on for a space, and
must never put message text, tool arguments or tool results into logs. A remote hook can be slow,
unreachable or return garbage; a turn must not hang on it.

## Decision

1. **Per-space setting.** `bob.space_safety_rails` stores one row per space: `mode` is `off`, `family`
   or `custom`, plus up to 20 `custom_terms`. No row means `off`. RLS lets any active member read the
   row and lets only an owner or admin write it (`bob_private.is_space_owner_or_admin`). The HTTP API is
   `GET` and `PUT /api/spaces/:id/safety-rails`; `PUT` requires an active session and rejects non-admin
   edits with 403 and foreign or missing spaces with 404.
2. **Enforced server-side.** The mode is read for the conversation's space on web chat, web voice,
   device turns and shared thread invocations. The local deterministic checks always run first:
   - input: prompt injection, unsafe asks, secret/PII requests and custom terms;
   - output: PII/secrets, unsafe content and tone, plus custom terms;
   - tool calls: disallowed arguments (URLs, private paths, shell commands, secrets, custom terms) are
     blocked before `execute`;
   - tool results: text carrying prompt injection is wrapped and marked as untrusted data.
   A blocked input or output is replaced with one kind refusal line in Bob's voice. In a gated space the
   device turn does not stream to TTS and the web turn holds text until the output check passes.
3. **Optional NeMo Guardrails hook.** When `BOB_NEMO_GUARDRAILS_URL` is set, the server POSTs
   `{ phase, text }` (`phase` is `input`, `output` or `tool_call`) to that self-hosted endpoint with
   `Authorization: Bearer <BOB_NEMO_GUARDRAILS_SECRET>` when a secret is configured, and expects
   `{ "verdict": "allow" | "block" }`. The timeout is `BOB_NEMO_GUARDRAILS_TIMEOUT_MS`, default 500 ms
   and clamped to 50-5000 ms. The hook runs only in `family` or `custom` mode and only after the local
   checks pass; it cannot overrule a local block. It is tested with a local fake server in the api test
   suite.
4. **Failure policy: fail closed.** When the hook is configured and a gated check calls it, a timeout,
   connection error, non-2xx answer, invalid JSON or unexpected verdict blocks the action: input and
   output get the same kind refusal as a local block, and a tool call returns
   `{ ok: false, error: 'rail_blocked', check: 'nemo_hook' }` without running the tool. The outcome is
   journalled as `v2.safety_rail` with `check: nemo_hook` and `outcome: error`. The short default timeout
   bounds the added latency so a dead hook cannot hang a turn.
5. **Privacy.** The journal event carries only enum fields (`surface`, `phase`, `mode`, `check`,
   `outcome`). Text, tool names, arguments, results, custom terms, hook URL and secret are never logged.

## Alternatives rejected

- **Fail open on hook errors.** A broken or timing-out guardrail would silently disable the protection
  the owner asked for; fail closed makes the failure visible as a refusal and keeps the turn bounded.
- **Retry the hook.** Retries multiply the latency budget of every checked turn for a self-hosted
  service that is usually local and fast; a single bounded attempt is enough.
- **An external moderation model.** Out of scope: the local checks are deterministic and inspectable,
  and a self-hosted NeMo Guardrails server can be attached when a deployment wants model-based checks.

## Consequences

- A configured hook that is down makes gated spaces refuse input/output and block tool calls until the
  hook recovers or the operator clears `BOB_NEMO_GUARDRAILS_URL`; `off` spaces are unaffected.
- Deterministic checks can produce false positives and misses; the labelled fixture set and
  `npm run safety:rails` report precision, recall and p95 overhead per check, including misses.
- The fixture numbers are a regression baseline for these synthetic fixtures, not a claim about
  production traffic.
