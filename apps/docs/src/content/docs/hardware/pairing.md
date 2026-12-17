---
title: Set up and pair a device
description: "Join Wi-Fi, pair a device with your account, and manage it from the web app."
---

Bob runs on small ESP32-S3 devices. The firmware is in `apps/cardputer` and supports two boards:

| Board | PlatformIO envs | How you talk |
| --- | --- | --- |
| [M5Stack Cardputer](https://docs.m5stack.com/en/core/Cardputer) | `m5stack-cardputer-v2-poc` (developer), `m5stack-cardputer-release` (customer) and their `-hil` test variants | Hold **GO**, speak, release |
| Waveshare ESP32-S3-Touch-LCD-1.85C (round touch display) | `waveshare-s3-185c` and its `-hil` variants | Tap the screen away from Bob to talk; tap Bob for info |

Both boards speak the same [wire protocol](/concepts/voice-protocol/) to the same server. Device code
never holds an AI key, a database connection or a provider SDK.

## Set up a device

1. **Switch it on.** First boot runs a guided setup.
2. **Join Wi-Fi.** Pick your network and type the password. The radio is **2.4 GHz only**. The device
   remembers up to five networks and tries them in order.
3. **Pair it.** The device shows **PAIR YOUR BOB** with a code like `XXXX-XXXX` (and a QR code). Open the
   web app's pairing page, sign in, enter the code and approve.
4. **Talk.** Hold **GO** and ask a question.

On the Cardputer, `,` opens Settings on the Ready, Wi-Fi, pairing and "Bob is away" screens. Settings hold
the Wi-Fi networks, the server (Production, Local dev or Custom on developer builds) and the reset options.
Holding **Fn** and `` ` `` while switching on opens the Wi-Fi settings without erasing anything.

The customer quick-start, key map and FAQ are in `docs/cardputer/device-setup.md`.

## How pairing works

```mermaid
sequenceDiagram
    participant D as Device
    participant S as API server
    participant W as Web app
    participant DB as Postgres

    D->>S: connect /v2/cardputer (no token, or an unknown one)
    S-->>D: pairing_required { reason }
    D->>S: pair_request { model, fw_version, claim }
    S-->>D: pair_code { pairing_id, user_code, verification_uri, expires_in: 600 }
    Note over D,W: you read the code off the device screen
    W->>S: POST /api/pair/lookup { user_code }
    W->>S: POST /api/pair/approve { pairing_id, name }
    S->>DB: mint an bobd_ device token, insert the device row
    S-->>D: paired { device_id, device_token, name }
    D->>D: save the token in flash (NVS), reconnect
    D->>S: reconnect with Bearer bobd_… → welcome
```

- A pairing code expires after 10 minutes. `pair_request` is rate-limited (5 per minute by default,
  `BOB_PAIR_REQUEST_RPM`).
- An unpaired socket may only send `hello`, `pair_request` and `pong`. At most three unpaired sockets per
  IP are allowed, and they are closed after 11 minutes idle (`BOB_UNPAIRED_IDLE_MS`).

## Managing devices

The **Devices** page lists your paired devices (`GET /api/devices`). From there you can:

- **Rename** a device (1 to 40 characters).
- **Change its settings**: volume (0 to 10), mute, mode and do-not-disturb. The server pushes changes to
  a connected device at once (`device_control`).
- **Revoke** it. The server keeps the row but marks it revoked, closes the live socket with WebSocket close
  code **4003**, and the device's next connect is answered `pairing_required { reason: revoked }`.
- **Continue on device**: make a conversation or a space thread the device's active one.

The device erases its stored token **only** on an explicit `pairing_required` with reason `unknown` or
`revoked`, never on a 4003 close, a rejected upgrade, a reboot or an expired code.

## Device modes

A device is in one of three modes:

| Mode | Behaviour |
| --- | --- |
| `ptt` | Push-to-talk: hold the button (or tap) to talk |
| `wake` | Listens for a wake word. The server's settings accept one wake word, `bob` ("Hey Bob") |
| `announce_only` | Does not listen; only shows and plays announcements |

Bob can also change the volume or mode by voice (the `set_volume` and `set_mode` tools).

## What the device shows

Beyond the spoken reply, a device that advertises the matching capability can get:

- `reply_text`: what Bob heard and the reply text, shown on screen;
- `express`: an emotion for Bob's face, chosen by the agent's `express` tool;
- `scene`: an action scene after a tool call succeeds (for example a timer being set), chosen by the tool,
  never by phrase;
- `announce`: timer, alarm, reminder and notice cards. Announcements are held while you are talking or in
  do-not-disturb, and replayed on reconnect until acknowledged or expired.

## Conversations and spaces on the device

The device has a conversation picker (`list_conversations`, `select_conversation`, `new_conversation`) and
can choose the account's active space (`list_spaces`, `select_space`). A device turn in a shared space's
thread runs in shared mode, with no personal memory, and appears live in every member's open tabs.

## Building the firmware yourself

See the [firmware component page](/contribute/components/cardputer/).
