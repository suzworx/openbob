---
title: "Device firmware (apps/cardputer)"
description: "The PlatformIO ESP32 firmware for the Cardputer and the Waveshare round display: layout, envs, commands and tests."
---

`apps/cardputer` is the ESP32 firmware, an isolated PlatformIO project. It is also a scripts-only npm
workspace (zero dependencies, no build step, no workspace imports), so the npm scripts can drive PlatformIO.

| | |
| --- | --- |
| Project | `platformio.ini` (Arduino framework, base board `m5stack-stamps3`) |
| Headers | `include/`: `config.h`, `types.h`, `protocol.h` (the device side of the wire contract), `network.h`, `audio_capture.h`, `audio_playback.h`, `state.h`, `board.h` |
| Sources | `src/`: networking, audio, the state machine, UI; `board_waveshare_185c.cpp` implements `board.h` for the round display |
| Envs | [Supported devices](/hardware/supported-devices/#all-build-envs) |
| Build and flash | `npm run device:compile`, `device:flash`, `device:monitor`, `device:run` ([Flash from source](/hardware/flash-from-source/)) |
| Host tests | `npm run test:firmware` (`test/host/`) |
| On-device tests | `npm run device:test`; hardware-in-the-loop scenarios `npm run device:hil` |
| Wire fixtures | `test/fixtures/wire/`: JSON examples of every device message, used by the tests and by the generated [protocol reference](/reference/voice-protocol/) |

## Rules

- No secret, database module or provider SDK on the device. Wi-Fi and server settings are set on the device
  and stored in NVS; `include/secrets.h` (git-ignored) is only a first-boot seed for developer builds.
- The device side of the contract follows `apps/api/src/voice/protocol.ts`. A new message gets a schema
  there, a fixture, and a capability token if older firmware must keep working.
- `npm run firmware:budget` checks flash and RAM use.

Read next: [The device protocol](/concepts/voice-protocol/), [M5Stack Cardputer](/hardware/cardputer/).
