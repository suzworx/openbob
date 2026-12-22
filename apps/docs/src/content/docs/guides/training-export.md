---
title: Export training data with consent
description: "Turn on the owner-only consent-gated export of your own private conversations as TRL chat JSONL, and generate the synthetic export from eval fixtures."
---

A quiet opt-in capability for people who want to fine-tune a small model for
their own Bob tool-selection task. It is off unless enabled and consent is
recorded.

| Piece | What it does |
| --- | --- |
| Consent routes | `GET`/`PUT /api/account/training-export/consent` records or revokes explicit consent (version `2026-12-22`) for the signed-in account |
| Private export | `GET /api/account/training-export` streams the account's own private conversations as JSONL lines `{"messages":[{"role":"user","content":"..."},{"role":"assistant","content":"..."}]}` — the chat format TRL accepts |
| Synthetic export | `npm run training:synthetic` writes deterministic `train.jsonl` (TRL chat), `heldout.jsonl` (template-disjoint held-out), `handwritten.jsonl` (prompt-only second held-out from hand-written eval fixtures) and `manifest.json` |

## Turn it on

The HTTP routes are off by default: unset `BOB_TRAINING_EXPORT` answers 404.

```bash
# .env
BOB_TRAINING_EXPORT=1
```

Even when enabled, export stays refused until this account records explicit
consent. Both calls require the signed-in account's bearer token and an active
session:

```bash
curl -X PUT "$BOB_APP_URL/api/account/training-export/consent" \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"granted":true}'

curl "$BOB_APP_URL/api/account/training-export/consent" -H "authorization: Bearer $TOKEN"
# {"consent":{"granted":true,"version":"2026-12-22","granted_at":"...","revoked_at":null,"updated_at":"..."}}

curl -OJ "$BOB_APP_URL/api/account/training-export" -H "authorization: Bearer $TOKEN"
# bob-training-2026-12-22.jsonl
```

Revoke at any time with `-d '{"granted":false}'`; the timestamp is kept and
`revoked_at` is set. Consent is checked again inside the transaction that reads
the data on every export, so a revoke takes effect immediately.

Synthetic export (no server or database needed):

```bash
npm run training:synthetic -- --out tools/training-export/synthetic
# 320 train + 112 template held-out + 63 hand-written held-out cases (split by template)
```

The committed copy lives under `tools/training-export/synthetic/`; its manifest
lists the train and template held-out templates (disjoint), counts, SHA-256
hashes, each template's source fixture in `apps/ai/evals/data/tools.json`, and
the per-line expected tool / argument rule used for scoring. Each case's system
message offers six Bob tools (`set_timer`, `create_reminder`, `list_reminders`,
`remember`, `list_tasks`, `create_task`) and asks for one JSON tool call.

There are two held-out sets:

- `heldout.jsonl` — 112 cases from 4 scenario templates (all templates held out
  from training), so its score should be read per template, not as 112
  independent questions.
- `handwritten.jsonl` — 63 prompt-only hand-written cases from `tools.json`
  for these six tools that are neither a template anchor nor a generated input;
  its rows contain only the system and user messages (no assistant answer),
  and the expected tool and scoring rule live in `manifest.json`. Do not train
  on this file; it is the headline evaluation set for the LoRA experiment,
  scored per fixture category. **28 of the 63 cases expect no tool, so an
  always-null strategy scores 28/63 = 44.4% on this set**; the remaining 35
  cases expect a tool call.

No real user data is exported, read or used by the synthetic export or by the
LoRA experiment; every case is synthetic and generated from the eval fixtures.
The `list_reminders` tool appears only in the held-out set, never in the
training templates.

## What the private export includes, and what it never includes

- **Only the caller's own private conversations**: conversations owned by the
  signed-in account with no space or in a private space they own. Pair/group
  shared spaces and shared threads are excluded entirely.
- **Only the caller's own messages**: non-tombstoned messages whose author is
  the caller (or legacy rows with no author), from each message's selected
  version, text parts only. Tool payloads and attachments are never included.
- **Secret filter**: every message passes the shared memory-safety classifier
  (`secretReason`, `apps/ai/src/memory-safety.ts`); if any message in a
  conversation looks like a secret (labelled password/PIN, API key/JWT,
  payment card, SSN, credential pair), the whole conversation is dropped.
- **Deletion honoured**: conversations and messages are read from the live
  tables inside one transaction, so deleted conversations, messages deleted
  from a point onward, and tombstoned messages are absent on the next export.
- **Owner-only**: the route derives the account from the verified bearer token
  and never accepts an account id; row-level security scopes the consent table
  and every query to that account. `GET` is limited to one export per minute
  per account.
- **No text in logs**: journal events carry counts, enums, booleans and
  durations only.

## Limits

- Consent is per account and version; changing the wording increments the
  version in code and old grants no longer pass the check.
- The export buffer is one transaction, like the account export; a very large
  history uses memory while it reads before streaming.
- The feature flag is read per request; there is no UI button in the web app
  yet (use the API or a script).
- The synthetic export is a narrow rule-scored task; it is not a general chat
  fine-tuning dataset.
