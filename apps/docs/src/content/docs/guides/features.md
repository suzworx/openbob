---
title: Everyday features
description: "Tasks, notes, calendar, reminders, timers, memory, games, routines and where each lives in the code."
---

What Bob can do today, and where each feature lives in the code. Most features are reachable both by
hand in the web app and by asking Bob, because the agent's tools call the same stores as the HTTP routes.

## Tasks

Tasks belong to a space. They have checklist items, subscribers, due dates, and can be completed, restored
and deleted (`apps/api/src/tasks/`). Bob's tools: `list_tasks`, `create_task`, `complete_task`,
`update_task`.

## Notes

Notes belong to a space, keep revisions, can be pinned, searched and restored, and a private note can be
published to a shared space (`apps/api/src/notes/`, `apps/api/src/spaces/publication-*.ts`). Bob's tools:
`create_note`, `append_note`, `read_note`.

## Calendar

Calendars belong to a space. Events support attendees, RSVPs and recurrence: the recurrence engine
(`apps/api/src/calendar/recurrence.ts`) expands RRULEs with DST and leap-year handling, and an edited
instance of a recurring event is stored as an exception. Bob's tools: `list_agenda`, `create_event`.

## Reminders

Reminders belong to a space and can recur, be snoozed and be cancelled (`apps/api/src/reminders/`). A
fan-out loop checks every 60 seconds and rings connected devices with an `announce` card
(`apps/api/src/workflows/workflow-reminder-fire.ts`). Bob's tools: `create_reminder`, `list_reminders`,
`cancel_reminder`.

## Timers and alarms

Timers and alarms ring on the device that set them (`apps/api/src/timers/`,
`apps/api/src/workflows/workflow-timer-ring.ts`). Bob's tools: `set_timer`, `set_alarm`, `list_timers`,
`cancel_timer`.

## Memory and action items

Bob remembers facts across conversations in your private space. After a turn, a background worker
extracts what is worth keeping; at the start of the next turn the relevant memories are retrieved and given
to the agent. The **Memory** page lists, edits and deletes memories (`/api/memories`) and action items
(`/api/action-items`). Bob's tools: `remember`, `forget`, `list_actions`, `complete_action`.
See [Memory](/concepts/memory/).

## Notifications

An inbox with read state and preferences (`apps/api/src/notifications/`), email through a Supabase edge
function, and native iPhone push through APNs (`APNS_*` variables). Bob's tools: `read_inbox` ("what did I miss?"), and `notify_email`, used only
when you explicitly ask to notify someone by email.

## Search

`GET /api/search` searches what you can see (tasks, notes, events and threads, scoped by your access). Bob's `search` tool searches tasks, notes, calendar events and threads and answers the top five matches.

## Games

Voice-first games for the device and the web, with a game engine in `apps/ai/src/games/`. Built games
include **Animal Riddles** and **Simon Says**. The model picks a tool; the server decides scores, turns,
whether an answer is right and when a game ends. Tools: `list_games`, `start_game`, `pause_game`,
`resume_game`, `stop_game`, `play_again`, `game_status`, plus each game's own tools. The catalogue of
candidate games is `docs/games/catalog.md`.

## Google Workspace (optional)

Connect a Google account to give Bob Gmail and Google Calendar actions: searching and reading mail,
working with drafts, and listing, creating and updating calendar events (the full list is in
[Agent tools](/reference/agent-tools/)). It stays dormant until its four
`BOB_GOOGLE_*` variables are set; the OAuth step runs through a separately deployed bridge endpoint. Every
call re-checks the grant and runs only in your private scope. Details: `docs/google-connect.md`.

## Routines and insights

A routine is a scheduled job; today the supported kind is a private **daily Gmail summary**. You can create
one by asking Bob or on the Routines page. **Insights** shows past recaps, reflections across recap periods
and an on-request seven-day calendar outlook. Routines never send or modify mail
(`apps/api/src/routines/`, `docs/development/routines.md`). Jobs run on a Postgres-backed queue
(`bob_jobs` schema).

## Device control

On a device turn, Bob can change the device's volume and mode (`set_volume`, `set_mode`) and show a feeling
on its face (`express`).

## Your data

- **Export:** `GET /api/account/export` returns your data.
- **Delete:** `DELETE /api/account` erases your account (`apps/api/src/account/erasure-*.ts`).
- Logs and traces never contain audio, transcripts, agent text, credentials, URLs or prompts.
