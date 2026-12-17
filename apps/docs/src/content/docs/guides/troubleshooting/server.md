---
title: "Troubleshooting: server"
description: "Fixes for the API server refusing to start, the local stack, AI provider errors and slow turns."
---

The server explains most start-up failures itself, in one line on stderr, and journals an event naming the
problem (never a secret or URL).

## The server will not start

| Message or event | Cause | Fix |
| --- | --- | --- |
| `BOB_DATABASE_URL is required` (`v2.database_url_missing`) | No database configured. There is no stand-in database | Run `npm run dev:offline`, which sets it, or point it at your Postgres |
| `Port 7444 is already in use` | A previous dev server still holds the port | `npm run cleanup -- --dry` shows what holds Bob's ports; `npm run cleanup` releases them |
| `Permission denied binding port` | A port below 1024 | Set `BOB_V2_PORT` to a higher port |
| `BOB_PRODUCTION=1 requires … to be set` | A production-only variable is missing | Set the named variable (see [Self-host](/guides/self-hosting/)) |
| `BOB_DATABASE_URL points at the Supabase direct host` (`v2.database_url_unreachable_host`) | The direct host is IPv6-only and unreachable from many hosts | Use the Session pooler connection string from the Supabase dashboard |
| `v2.payload_flag_error` | `BOB_TRACE_PAYLOAD` or `BOB_DEBUG_PAYLOAD` set with `BOB_PRODUCTION=1` | Unset the payload flag |
| Partial Google configuration | Some but not all `BOB_GOOGLE_*` variables set | Set all four or none ([Google Workspace](/guides/google-workspace/)) |

## `npm run dev:offline` fails

| Message | Fix |
| --- | --- |
| `Docker CLI was not found` | Install Docker Desktop and start it |
| `Docker daemon is not responding` | Start Docker Desktop and wait until it is ready |
| `` `npx supabase start` failed `` | Read the Supabase output above it; often a port in 54321–54324 is taken by another stack |
| `REFUSING to continue: Supabase must run on 127.0.0.1/localhost` | The script only ever talks to a local stack; check your Supabase CLI configuration |
| `could not create a sign-in code` | The local Auth service is not ready yet; run `npm run dev:offline -- --code` again |
| `LegacyMigrationMissingLocalError` | Your branch lags `main` and its migrations differ from the local database. Update the branch |

## AI and speech

| Symptom | Cause | Fix |
| --- | --- | --- |
| Bob replies "System test response" | Stub mode (`--stub-ai`, `BOB_AI_STUB=1` or `BOB_SYSTEM_TEST=1`) | Restart without it and with `AI_GATEWAY_API_KEY` set |
| `test:live` or an eval refuses to run | No `AI_GATEWAY_API_KEY` | Add the key to the root `.env` |
| `v2.turn_failed` with `kind=upstream_error` | A provider error | Read `error_name` and `upstream_status`; check the model id |
| STT 400 "audio could not be decoded" | A WebM upload; the STT model does not decode webm | Send WAV, MP3, M4A or OGG |
| Replies in the wrong language | Language auto-detect on short clips | Keep `BOB_STT_LANGUAGE=en` (or your language) pinned |

## Slow turns

Draw the turn's waterfall with `npm run turn:timeline -- latest` and look for the longest stage. Typical
measured numbers are in [Life of a voice turn](/concepts/life-of-a-voice-turn/#measured-numbers). Memory
retrieval has a hard timeout (`BOB_MEMORY_RETRIEVAL_TIMEOUT_MS`); speech has `BOB_STT_TIMEOUT_MS` and
`BOB_TTS_TIMEOUT_MS`, and STT is hedged to a backup model after `BOB_STT_HEDGE_MS`.

## Health check

```bash
curl http://localhost:7444/health
```

`schema_status` should be `ok`. `schema_behind` means the database is missing migrations this code
expects: apply them (`dev:offline` does this for the local stack).
