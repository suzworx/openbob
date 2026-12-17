---
title: "Troubleshooting: devices"
description: "Fixes for flashing, Wi-Fi, pairing and audio problems on OpenBob devices."
---

## Flashing

| Symptom | Cause | Fix |
| --- | --- | --- |
| No serial port appears | Charge-only cable, or the board is not in download mode | Use a USB-C data cable; try another port |
| Upload fails with "port busy" | A serial monitor still holds the port | Close other monitors; `npm run free-port` in `apps/cardputer` releases it |
| Wrong port | `BOB_COM_PORT` defaults to `COM3` | Set `BOB_COM_PORT` to your port (`/dev/ttyACM0` and similar on macOS and Linux) |
| PlatformIO not found | The wrapper calls `py -3.11` (Windows) or `python3` | Install PlatformIO for that Python, or set `BOB_PIO_PY` |
| "CA roots drift check" fails on Windows | `core.autocrlf=true` checks `ca_roots.h` out with CRLF | Already normalized by `gen-ca-roots.mjs`; the header bytes are unchanged |
| The device connects to an old server after a checkout | It still uses the `V2_HOST` from `secrets.h`, or its saved settings | Re-copy `secrets.example.h`, or change the server in Settings |

## Wi-Fi

| Symptom | Fix |
| --- | --- |
| My network is not in the list | The device uses 2.4 GHz only. Pick the 2.4 GHz name, or turn 2.4 GHz on in the router. For a hidden network choose "Type a network name" |
| COULDN'T JOIN | Read the reason on screen; check capital letters and symbols (Tab shows the password) |
| NEEDS SIGN-IN | A hotel or café network with a sign-in page. Use a phone hotspot |
| Moved house or changed router | Hold Fn + `` ` `` while switching on to open the Wi-Fi settings |

## Server and pairing

| Symptom | Cause | Fix |
| --- | --- | --- |
| BOB IS AWAY with a LAN server | The server listens on loopback only, or a firewall blocks 7444 | Start with `BOB_V2_HOST=0.0.0.0`; allow inbound TCP 7444; check `curl http://<lan-ip>:7444/health` from another machine |
| The pairing code is refused | The code expired (600 s) or was mistyped | Wait for a new code on the device and enter it again |
| The device asks to pair again after reflashing | The flash was fully erased, deleting the token | Pair again. In future, reflash without erasing; use Settings → Reset when you want to reset |
| Socket closes with code 4003 | The device was revoked | Pair it again from the web app |
| The server log says `v2.device_refused` with `invalid_token` | A stale or revoked token | Unpair on the device and pair again |
| `v2.pair_rejected` with `rate_limited` | Too many code lookups | Wait a minute and try again |

## Audio and replies

| Symptom | Cause | Fix |
| --- | --- | --- |
| `i2s_driver_uninstall(2048): I2S port 1 has not installed` in the serial log | A benign defensive uninstall in the speaker driver, present in every MP3 session | Ignore it |
| Reply audio breaks right after you edit server code | `tsx watch` restarts the API and drops the socket | Use `npm run dev:debug -- --once` for listening tests |
| Bob answers "System test response" | The server runs with `--stub-ai` | Restart without the stub and with `AI_GATEWAY_API_KEY` set |
| Long silence before the reply | Slow model or speech provider | See [Life of a voice turn](/concepts/life-of-a-voice-turn/) and read the turn's timings with `npm run turn:timeline` |

## Read the logs

- Device: `npm run device:monitor` (copied to `data/device.log`).
- Server: `data/dev-api.log` and the device-protocol journal `apps/api/data/v2-journal.log` when you run
  `dev:offline`; `npm run monitor` shows device and server side by side.
- Event names and fields: [Observability](/guides/observability/). Logs never contain audio, transcripts or
  credentials.
