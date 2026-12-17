---
title: HTTP API
description: "The HTTP routes the API server mounts, grouped by area, and where to find the live OpenAPI reference."
---

The authoritative, always-current reference is served by the API itself:

- `http://localhost:7444/docs`: interactive Swagger UI (assets served locally);
- `http://localhost:7444/openapi.json`: the OpenAPI 3.1 document;
- `/docs/edge` and `/openapi-edge.json`: a read-only reference for the Supabase edge functions.

The OpenAPI document is built from the server's mounted Express routes, with request schemas from the Zod
validators, so it changes with route registration. This page is a map of the same routes, taken from the
route definitions in `apps/api/src`.

## Conventions

- **Auth.** Every `/api/*` route needs `Authorization: Bearer <Supabase access token>`, except the few
  marked *public* below. Some actions also need an active session.
- **Rate limit.** 120 requests per minute per client IP by default (`BOB_RATE_LIMIT_API_RPM`), then 429.
- **Errors.** `route()` answers 400 `invalid_request` for a bad query or body, 401 `invalid_token` for a bad
  token, and the router's own mapping for store errors. A stale `revision` on a PATCH answers 409 with
  `current_revision`.
- **CORS.** Off by default; the web app is same-origin. Set `BOB_CORS_ORIGINS` only for a separately hosted
  client.
- The device WebSocket `/v2/cardputer` is not an HTTP operation; see the
  [device protocol](/reference/voice-protocol/).

## Public routes

| Method and path | Purpose |
| --- | --- |
| `GET /health` | Liveness: `ok`, `protocol` (`bob.v2`), `path` (`/v2/cardputer`) and the schema check (`schema_version`, `schema_expected`, `schema_status`: `ok`, `schema_behind`, `schema_ahead` or `unknown`). With `BOB_SCHEMA_STRICT=1` a database behind the code answers 503 |
| `GET /api/public-config` | Supabase URL, publishable key, pairing URL and whether dev sign-in is on |
| `GET /api/version` | The running version |
| `POST /api/telemetry/anonymous` | Anonymous browser telemetry |
| `POST /api/test-token` | Local system tests only: loopback bind with `BOB_SYSTEM_TEST=1`, 404 otherwise |
| `GET /api/invitations/:token` | Account-less space invitation preview (the one guard exemption) |
| `GET /api/google-accounts/native/return` | Return URL of the native Google sign-in |
| `GET /docs`, `GET /openapi.json` | The API reference |

## Chat and conversations

| Method and path | Purpose |
| --- | --- |
| `POST /api/chat` | Send a message; the reply streams back as an AI SDK UI message stream |
| `POST /api/chat/stop` | Stop a streaming reply |
| `GET /api/conversations`, `GET/PATCH/DELETE /api/conversations/:id` | List, read, rename, delete |
| `PATCH/DELETE /api/conversations/:id/messages/:messageId` | Mark a reply interrupted; delete from a message onward |
| `GET /api/active`, `POST /api/conversations/:id/activate` | The "follow me" active conversation pointer |
| `GET /api/events` | Server-sent events for the account (ids and metadata only) |
| `GET /api/search` | Search tasks, notes, events and threads you can see |
| `POST /api/voice` | Upload a recording, get the transcript |
| `POST /api/speech` | Text to MP3 speech |
| `POST /api/telemetry` | Signed-in browser telemetry |

## Devices and pairing

| Method and path | Purpose |
| --- | --- |
| `POST /api/pair/lookup`, `/approve`, `/deny` | Pair a device from its on-screen code (approve and deny need an active session) |
| `GET /api/devices`, `PATCH/DELETE /api/devices/:id` | List, rename, revoke (revoke closes the socket with 4003) |
| `PATCH /api/devices/:id/settings` | Volume, mute, mode, do-not-disturb |
| `GET /api/devices/:id/activity` | Recent device activity |
| `POST /api/devices/:id/announce` | Send an announcement to a device |
| `PUT /api/devices/active-conversation`, `PUT /api/devices/active-space` | Continue a conversation or space on the device |
| `GET /v2/firmware/:board/:file` | Firmware images, for paired devices (device token) |

## Spaces, threads and sharing

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/spaces`, `GET/PATCH/DELETE /api/spaces/:id` | Spaces |
| `GET /api/spaces/:id/members`, `PATCH/DELETE /api/spaces/:id/members/:userId`, `PUT /api/spaces/:id/owner` | Members and ownership |
| `GET/POST /api/spaces/:id/invitations`, `DELETE /api/invitations/:id`, `POST /api/invitations/:token/accept` | Invitations |
| `GET/POST /api/spaces/:spaceId/threads`, `GET/PATCH/DELETE /api/threads/:id` | Threads |
| `GET/POST /api/threads/:id/messages`, `PATCH/DELETE /api/messages/:id`, `GET /api/messages/:id/revisions`, `PUT /api/threads/:id/read` | Thread messages and read state |
| `POST /api/threads/:id/invocations`, `GET/DELETE /api/invocations/:id` | Ask Bob in a thread |
| `/api/group-chats…` | Conversation-only group chats, their members, links and invitations |
| `POST /api/notes/:id/publish`, `POST /api/memories/:id/promote` | Publish a private note or memory to a space |

## Productivity

| Method and path | Purpose |
| --- | --- |
| `GET/POST /api/spaces/:spaceId/tasks`, `GET/PATCH/DELETE /api/tasks/:id`, `POST /api/tasks/:id/restore` | Tasks |
| `/api/tasks/:id/items…`, `/api/tasks/:id/subscribers…` | Checklist items and subscribers |
| `GET/POST /api/spaces/:spaceId/notes`, `GET /api/spaces/:spaceId/notes/search`, `GET/PATCH/DELETE /api/notes/:id` | Notes |
| `GET /api/notes/:id/revisions`, `POST /api/notes/:id/restore`, `PUT/DELETE /api/notes/:id/pin` | Note history and pins |
| `GET/POST /api/spaces/:spaceId/calendars`, `GET/POST /api/calendars/:id/events`, `GET/PATCH/DELETE /api/events/:id` | Calendars and events |
| `/api/events/:id/attendees…`, `PUT /api/events/:id/rsvp`, `GET /api/agenda` | Attendees, RSVP, agenda |
| `GET/POST /api/spaces/:spaceId/reminders`, `PATCH /api/reminders/:id`, `POST /api/reminders/:id/cancel`, `POST /api/reminders/:id/occurrences/snooze`, `GET /api/reminders/preview` | Reminders |
| `GET /api/timers`, `DELETE /api/timers/:id`, `GET /api/timers/notification-state` | Timers |
| `GET/POST/DELETE /api/memories`, `PATCH/DELETE /api/memories/:id` | Memories |
| `GET /api/action-items`, `PATCH /api/action-items/:id` | Action items |
| `/api/approvals…` | Proposals that need your approval |

## Notifications

| Method and path | Purpose |
| --- | --- |
| `GET /api/notifications`, `PUT /api/notifications/read` | The inbox |
| `GET/PUT /api/notification-preferences` | Preferences |
| `POST /api/push/devices`, `DELETE /api/push/devices/:installationId` | iPhone push registration |

## Integrations, routines and apps

| Method and path | Purpose |
| --- | --- |
| `/api/google-accounts…` | Connect, list, rename, select and disconnect Google accounts; calendar selection |
| `/api/routines…`, `/api/insights…`, `GET /api/timeline` | Routines, their runs, insights and the timeline |
| `GET /api/tools`, `PATCH /api/tools/preferences` | The tool catalogue and your preferences |
| `/api/bob-apps…` | Bob apps and their installations |

## Account and operations

| Method and path | Purpose |
| --- | --- |
| `GET /api/account/export` | Export your data |
| `DELETE /api/account` | Erase your account |
| `GET /api/me/usage` | Your usage |
| `/api/admin…`, `/api/operator…` | Operator routes, gated by an operator scope and an active session |
