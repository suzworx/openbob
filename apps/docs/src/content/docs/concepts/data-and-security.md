---
title: Data and security
description: "The data model, how row-level security isolates accounts and spaces, and how browsers and devices authenticate."
---

All persistent state lives in Supabase Postgres. There is one database engine everywhere: development, the
test suites and hardware-in-the-loop runs use the local Supabase stack in Docker, production uses a hosted
project, and all of them apply the same migrations. The server refuses to boot without `BOB_DATABASE_URL`.

## Schemas and roles

| Schema | Holds |
| --- | --- |
| `bob` | The application tables: conversations, messages, memories, spaces, tasks, devices and more |
| `bob_private` | Helper and security-definer functions, such as `is_space_member` and `revoke_device` |
| `bob_jobs` | The server's Postgres-backed job queue |

The API connects as a dedicated role, **`bob_server`**, with no row-level-security bypass. Every query made
on behalf of an account runs inside `withUser` (`apps/api/src/platform/db/db.ts`): one transaction that sets
the request's JWT claims and switches to the `authenticated` role, so the database itself applies the
policies. Server-side work that is not on behalf of one account uses `asServer`.

## Row-level security

The migrations enable and **force** row-level security on the `bob` tables (forced also binds the table owner). The
[Database tables](/reference/database/) page lists each table and its RLS state, generated from the
migrations.

Two ideas carry most of the policies:

- **Ownership.** Personal rows (memories, devices, notification preferences…) are visible only to the account
  that owns them.
- **Space membership.** Shared rows (threads, tasks, notes, calendars…) belong to one space and are visible to
  its members. Every such policy keys on one helper, `bob_private.is_space_member(space_id)`, so there is no
  second membership check to keep in step.

The test harness connects as `bob_server` too, so tests exercise exactly the production policies. For how
Supabase RLS works in general, see the [Supabase RLS guide](https://supabase.com/docs/guides/database/postgres/row-level-security).

## One conversation model

Every message lives in one store: `conversations`, `messages`, `message_versions` and `conversation_reads`,
scoped by space. A **thread** is a conversation in a pair or group space; your private space's
conversations are "General".

```mermaid
erDiagram
  SPACES ||--o{ SPACE_MEMBERSHIPS : has
  SPACES ||--o{ CONVERSATIONS : contains
  CONVERSATIONS ||--o{ MESSAGES : has
  MESSAGES ||--o{ MESSAGE_VERSIONS : has
  CONVERSATIONS ||--o{ CONVERSATION_READS : tracks
  CONVERSATIONS ||--o{ AI_INVOCATIONS : runs
  USERS ||--|| USER_STATE : points
  USER_STATE |o--o| CONVERSATIONS : active_conversation_id
  SPACES ||--o{ MEMORIES : scopes
  SPACES ||--o{ TASKS : contains
  SPACES ||--o{ NOTES : contains
  SPACES ||--o{ CALENDARS : contains
  USERS ||--o{ DEVICES : owns
```

- Conversation ids are opaque: `cnv_…` for General conversations and `thr_<uuid>` on the device wire for a
  thread.
- `bob.user_state` holds per-account pointers such as `active_conversation_id`, written in the same
  transaction as the change that moved it.
- Shared-mode behaviour (no personal memory, fan-out to members) keys off the conversation's **space kind**,
  not the id prefix.

## Authentication

| Caller | How it authenticates | Code |
| --- | --- | --- |
| Browser and iPhone app | Supabase Auth access token as `Authorization: Bearer …`, verified locally against the project's JWKS | `apps/api/src/account/auth.ts`, `platform/http/auth-guard.ts` |
| Device | A per-device `olxd_` token minted by pairing, sent on the WebSocket upgrade | `apps/api/src/devices/device-auth.ts` |
| Legacy device | A shared secret, only when `BOB_LEGACY_DEVICE_OWNER` is set | same |
| Operator routes | An operator scope on the account, plus an active session | `apps/api/src/api-modules.ts` |

Some sensitive actions also require an **active session** (`requireActiveSession`): approving or denying a
pairing, revoking a device, deleting memories, and moving the active conversation.

Accounts are **invite-only**: `enable_signup = false` in `supabase/config.toml`, and a test pins it
(`scripts/invite-only.test.ts`).

## Changing the schema

Migrations are plain SQL files in `supabase/migrations`, applied in order. Changes that remove something use
**expand, then contract**: one migration adds the new shape and copies data, and a later contract migration
drops the old shape once no running code reads it, after proving every old row has its new twin. Read the
repository's `docs/deploy.md` before writing one, and load the Supabase skills listed in `AGENTS.md`.

## Privacy rules

- Logs, traces and metrics never include audio, transcripts, agent text, credentials, URLs or prompts.
- Spans are metadata-only unless `BOB_TRACE_PAYLOAD=1` is set, which production refuses.
- Secrets live only in git-ignored env files and your host's secret store; `npm run validate` scans the staged
  diff for credential-shaped content.
- Your data can be exported (`GET /api/account/export`) and erased (`DELETE /api/account`).
