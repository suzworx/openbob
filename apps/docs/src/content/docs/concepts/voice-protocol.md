---
title: The device protocol
description: "How devices talk to the server: one WebSocket with JSON control messages and BOB2 audio frames."
---

Devices talk to the server over **one WebSocket** at `ws(s)://<host>:7444/v2/cardputer`. The socket carries
two kinds of message:

- **JSON control messages** in a small envelope (text frames, at most 1024 bytes each);
- **binary `BOB2` audio frames**: a 20-byte header plus a payload.

The single authoritative contract is `apps/api/src/voice/protocol.ts` (with `protocol-base.ts`,
`protocol-ota.ts` and `protocol-timing.ts`). Every message has a Zod schema there, and the firmware side is
`apps/cardputer/include/protocol.h`. `GET /health` advertises the protocol (`"protocol":"bob.v2"`, `"path":"/v2/cardputer"`) beside the
database schema check.

This page explains the model. The [WebSocket messages reference](/reference/voice-protocol/) lists every message.

## Connecting and authenticating

The upgrade request's `Authorization` header decides the session kind before any session exists
(`apps/api/src/devices/device-auth.ts`):

| Header | Result |
| --- | --- |
| `Bearer bobd_<43 chars>`, a known paired device | A **device** session |
| `Bearer bobd_…`, unknown, revoked or disabled | Accepted as **unpaired**; the `hello` is answered with `pairing_required` (never a 401) |
| `Bearer <DEVICE_SHARED_SECRET>` | A **legacy** session, only when `BOB_LEGACY_DEVICE_OWNER` is set |
| Any other bearer | **401** `invalid_token` at the upgrade |
| No header | **Unpaired** (`reason: none`) |
| The token store is down | **503** `auth_unavailable`: undecidable, never guessed as unpaired |

Unpaired sockets are capped at 3 per IP (the fourth upgrade gets 503 `too_many_unpaired`), may send only
`hello`, `pair_request` and `pong`, and are closed after 11 minutes idle.

## The control envelope

```json
{ "v": 1, "type": "turn_start", "id": "msg_8f2c41d0", "turn_ref": "turn_0001", "payload": {} }
```

| Field | Meaning |
| --- | --- |
| `v` | Protocol version, always `1` |
| `type` | The message type |
| `id` | An opaque id, 8 to 64 characters of `[A-Za-z0-9_-]` |
| `turn_ref` | The turn this message belongs to (optional) |
| `seq` | A sequence number, where the message needs one (for example `turn_end`) |
| `payload` | The message body |

Payloads are strict: an unknown key is refused, except in `hello`, which strips unknown keys so newer
firmware still gets a `welcome`. Some server payloads must keep their key order, because the firmware
parser is order-sensitive.

## The BOB2 audio frame

```text
offset  size  field
0       4     magic        "BOB2" (ASCII)
4       1     version      1
5       1     kind         1 = audio_up (device → server), 2 = audio_down (server → device)
6       1     format       1 = PCM16 16 kHz mono, 2 = MP3 16 kHz mono
7       1     channels     1
8       4     turn handle  uint32, big-endian
12      4     sequence     uint32, big-endian
16      4     payload bytes uint32, big-endian
20      …     payload
```

| Limit | Value |
| --- | --- |
| Uplink frame payload | at most 4096 bytes (`AUDIO_PAYLOAD_LIMIT_BYTES`) |
| PCM frame | 320 bytes = 10 ms of 16 kHz mono PCM16 |
| MP3 downlink chunk | 1024 bytes, decoded on the device |
| Uplink per turn | 1,000,000 bytes, about 31 s (`QUEUE_FULL` beyond it) |
| PCM reply | capped to the device's 320 KB playback buffer |
| MP3 reply | capped at 3 MB |

## Session lifecycle

```mermaid
stateDiagram-v2
    [*] --> await_hello
    await_hello --> ready: hello → welcome
    ready --> capturing: turn_start
    capturing --> responding: turn_end
    responding --> ready: reply done (playback_end, status idle)
    capturing --> ready: cancel / QUEUE_FULL
    responding --> ready: cancel
    ready --> ready: list_conversations, select_conversation,<br/>list_spaces, select_space, device_state, pong
```

The stages come from `SessionStageSchema`: `await_hello`, `ready`, `capturing`, `responding`.

A typical turn:

```mermaid
sequenceDiagram
    participant D as Device
    participant S as Server
    D->>S: hello { format_id: 2, fw_version, caps }
    S-->>D: welcome { protocol: "bob.v2", format_id, session_id, device, active_conversation, … }
    D->>S: device_state { volume, muted, mode, dnd, battery_pct, charging, fw_version }
    D->>S: turn_start { turn_ref }
    D->>S: audio_up frames …
    D->>S: turn_end { turn_ref, seq }
    S-->>D: status { stage: thinking }
    S-->>D: reply_text { heard, reply }
    S-->>D: playback_start
    S-->>D: audio_down frames …
    S-->>D: playback_end
    S-->>D: status { stage: idle }
```

## Capabilities: how the protocol grows

New features are **additive** and negotiated, so old firmware keeps working with a new server and new
firmware with an old server:

1. The device lists capability tokens in `hello.caps` (for example `reply_text`, `announce`, `express`,
   `scene`, `turn_timing`, `turn_conversation`, `ota`, `end_of_turn`). Unknown tokens are kept.
2. The server sends a capability's messages only to a device that advertised it, and acknowledges some
   capabilities in `welcome` (for example `welcome.turn_conversation: true`).
3. Only after that acknowledgement does the device send the matching new field. For example
   `turn_start.payload.conversation_id` is sent only after `welcome.turn_conversation: true`, because an older
   server's strict `turn_start` would refuse the key.

## Pushes held until playback ends

`active_conversation` and `active_space` pushes are held while a reply is playing and sent after
`playback_end`, each in its own pending slot. Announcements (`announce`) are kept in a per-account
in-memory outbox (up to 20): held while you talk, during a reply or in do-not-disturb, deduplicated by id,
and replayed on reconnect until acknowledged (`announce_ack`) or expired.

## Revoke and the token erase rule

`DELETE /api/devices/:id` closes the device's socket with close code **4003**. The device reconnects with
its stored token and is answered `pairing_required { reason: revoked }`. The device erases its stored
`bobd_` token **only** on an explicit `pairing_required` with reason `unknown` or `revoked`
(`apps/cardputer/src/state_pairing.cpp`).

## Firmware updates over the socket

A device that advertises `ota` can receive an `update_offer` (version, size, SHA-256, signing key id,
whether it is mandatory) in `welcome` or in answer to `check_update`, and reports progress with
`ota_progress`. When `BOB_MIN_FW_VERSION` is set, a device below it gets `update_required` right after
`welcome` and its turns are refused. Images are served from `/v2/firmware/:board/:file` to paired devices
and are verified against public keys compiled into the firmware. See `docs/cardputer/ota-*.md`.

## Privacy rules on the wire

- The journal never records transcripts, reply text (`reply_text` is never journaled), scene labels, space
  names, tokens or hosts.
- Device logs (`device_log`) carry only an event name and counters (uptime, heap).
- `turn_timing` carries enums and device-clock offsets only, and is never compared with server time.

## Writing a client

If you build a new device client:

1. open the socket with `Authorization: Bearer <bobd_ token>`, or with no header to pair;
2. send `hello` with the format you can play (`format_id` 1 or 2) and the capabilities you support;
3. handle `pairing_required` by sending `pair_request` and showing the `pair_code.user_code`;
4. store the `paired.device_token` and reconnect with it;
5. for each turn send `turn_start`, then 10 ms `audio_up` frames with increasing sequence numbers, then
   `turn_end` with the last sequence;
6. play `audio_down` frames between `playback_start` and `playback_end`;
7. keep the socket alive: the server sends WebSocket pings every `BOB_WS_HEARTBEAT_MS` (30 s by default)
   and terminates a device that sends no pong or message in that window.

The fake Cardputer in the web e2e suite (`apps/ui-v2/e2e/support/fake-cardputer.ts`) is a small working
example.
