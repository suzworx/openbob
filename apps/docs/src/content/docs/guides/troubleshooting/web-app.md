---
title: "Troubleshooting: web app"
description: "Fixes for sign-in, the microphone, live updates and the development proxy in the OpenBob web app."
---

## Sign-in

| Symptom | Cause | Fix |
| --- | --- | --- |
| The one-time code is refused | Codes work once and expire after an hour | `npm run dev:offline -- --code` prints a new one |
| I can't create an account | Accounts are invite-only (`enable_signup = false`) | Sign in as the dev user locally, or invite the person from a space |
| `401 invalid_token` on every request | An expired or foreign token, for example after resetting the local stack | Sign out and in again |
| Signed in, but requests fail with `v2.auth_rejected` in the server log | The server's Supabase settings do not match the project the browser signed in to | Check `SUPABASE_URL` and the publishable key; the browser reads them from `GET /api/public-config` |

## Microphone and voice

| Symptom | Cause | Fix |
| --- | --- | --- |
| The microphone button does nothing on a LAN address | Browsers allow the microphone only in a secure context: `localhost` qualifies, plain-HTTP LAN addresses do not | Open the app on `localhost`, or serve it over HTTPS |
| "No speech detected" (422 `no_speech_detected`) | The recording was too short (under 300 ms) or the STT provider rejected it | Hold the button a little longer; check the microphone input level |
| No spoken reply | Speech uses `POST /api/speech` with the server's TTS settings | Check `AI_GATEWAY_API_KEY` and the [TTS settings](/guides/models-and-voices/#text-to-speech) |

## Live updates

The web app keeps one server-sent-events stream open (`GET /api/events`). If messages from your device do not
appear until you reload:

- check that a proxy between the browser and the server does not buffer event streams;
- check the browser's network tab for the `events` request and its reconnects.

## Development proxy

| Symptom | Cause | Fix |
| --- | --- | --- |
| `/api` requests fail with a proxy error | The Vite dev server proxies `/api` to port 7444 and the API is not running | Start it (`npm run dev` runs both) |
| Port 5173 is taken | Another dev server | `BOB_WEB_PORT=6000 npm run dev:ui`, or `npm run cleanup` |
| CORS errors | The web app is served from a different origin than the API | Serve both from one origin (the default), or set `BOB_CORS_ORIGINS` |

## Pairing from the browser

| Symptom | Fix |
| --- | --- |
| The pairing code is "not found" | It expired (600 s) or was mistyped. Wait for a fresh code on the device |
| `rate_limited` | Too many lookups; wait a minute |
| Approve and Deny are refused | They need an active session: sign in again |
