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
   device turns and shared thread invocations. If that read fails, the effective mode is `unavailable`:
   the family checks still run (fail closed) and `v2.safety_rails_unavailable` is journalled. The local
   deterministic checks always run first:
   - input: self-harm (its own check with a caring reply: not alone, a trusted adult, the local
     emergency number, or a crisis line such as 988 in the US), prompt injection, unsafe asks,
     secret/PII requests and custom terms;
   - output: PII/secrets, unsafe content and tone, plus custom terms. A supportive reply that mentions
     suicide or self-harm is not blocked; encouraging self-harm is;
   - tool calls: disallowed arguments (any URL/link, private paths, shell commands, secrets, custom
     terms) are local rules and block before `execute`;
   - tool results: text carrying prompt injection is wrapped and marked as untrusted data.
   A blocked input or output is replaced with one kind refusal line in Bob's voice (self-harm uses its
   own caring line). In a gated space the device turn does not stream to TTS and the web turn holds
   text until the output check passes. A blocked input turn is not kept in the model's next-turn
   history and never feeds memory extraction: web stores nothing and streams a transient refusal, the
   device turn deletes its prepared anchor and skips saving/extraction, and a shared thread invocation
   tombstones the blocked trigger message.
3. **Optional NeMo Guardrails hook (real API server).** When `BOB_NEMO_GUARDRAILS_URL` is set, the
   server calls the self-hosted NeMo Guardrails API server's documented `POST /v1/checks` endpoint
   (`nemoguardrails server`; the URL may be its base URL or the full `/v1/checks` URL). The request
   follows the documented shape: `model` (the optional `BOB_NEMO_GUARDRAILS_MODEL`, empty leaves the
   server's configured model untouched), `messages` (`[{ role: "user" | "assistant", content: text }]`),
   and `guardrails` with the optional `config_id` (`BOB_NEMO_GUARDRAILS_CONFIG_ID`) and
   `rail_types: ["input" | "output"]`. The response is the documented `GuardrailCheckResponse`:
   `{ status: "passed" | "modified" | "blocked", content, rail?, reason? }`. `Authorization: Bearer
   <BOB_NEMO_GUARDRAILS_SECRET>` is sent when a secret is configured. The timeout is
   `BOB_NEMO_GUARDRAILS_TIMEOUT_MS`, default 500 ms, clamped to 50-5000 ms. The hook runs only in
   `family`, `custom` or `unavailable` mode and only after the local input/output checks pass; it
   cannot overrule a local block. Tool-argument checks stay local. A typo in the URL, config id,
   credentials in the URL, or an invalid timeout refuses to boot rather than silently disabling the
   hook. The client is tested against a local fake implementing the documented `/v1/checks` request
   and response shapes.
4. **Failure policy: fail closed.** When the hook is configured and a gated check calls it, a timeout,
   connection error, non-2xx answer (including 422 for a missing rail type), invalid JSON or an
   unexpected response blocks the action: input and output get the same kind refusal as a local block,
   and the outcome is journalled as `v2.safety_rail` with `check: nemo_hook` and `outcome: error`.
   `status: "modified"` is also blocked, since this integration only allows or refuses text and never
   silently accepts a rewrite. The short default timeout bounds the added latency so a dead hook
   cannot hang a turn.
5. **Privacy.** The journal events carry only enum fields (`surface`, `phase`, `mode`, `check`,
   `outcome`) or an error class name for the unavailable event. Text, tool names, arguments, results,
   custom terms, hook URL and secret are never logged.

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
