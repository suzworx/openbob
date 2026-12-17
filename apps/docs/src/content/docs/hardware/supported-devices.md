---
title: Supported devices
description: "Which boards run the OpenBob firmware, their support status, and the PlatformIO env to build for each."
---

All ESP32 firmware lives in one PlatformIO project, `apps/cardputer`. The Meta Portal runs an Android app instead,
in `apps/android`. The board-independent half (Bob's
character, ring light and scenes) is the `libs/bob-device` library, shared by every board and the desktop
simulator ([ADR 0004](/concepts/design-decisions/)). Every device speaks the same
[device protocol](/concepts/voice-protocol/), so the server does not care which board it is talking to.

## Support status

| Device | Status | Build env | Notes |
| --- | --- | --- | --- |
| [M5Stack Cardputer](/hardware/cardputer/) (ESP32-S3) | **Supported** | `m5stack-cardputer-release` (customer), `m5stack-cardputer-v2-poc` (developer) | Push-to-talk with the GO button, full keyboard for setup and settings |
| [Waveshare ESP32-S3-Touch-LCD-1.85C](/hardware/waveshare/) (V2, round touch display) | **In development** | `waveshare-s3-185c` | Animated Bob character and ring light. The env embeds a wake-word model that is not in the repository, so a fresh clone cannot build it unchanged |
| [Meta Portal Go](/hardware/meta-portal/) (Android 10), or any Android 9+ tablet | **In development** | Gradle (`apps/android`) | The Bob box app ("Bob OS"): full-screen Bob, wake word, slideshow and touch controls. Built from source and installed with `adb`; no published APK |
| Desktop simulator (`tools/bob-sim`) | **Developer tool** | CMake | Renders the round UI on a PC for visual checks; not a voice client |
| Raspberry Pi | **Planned** | none | Named as a later target in ADR 0004; no code yet |

There are no published firmware binaries and no browser flasher yet: build and flash from source, as
described in [Flash from source](/hardware/flash-from-source/).

## All build envs

| Env | Board | Purpose |
| --- | --- | --- |
| `m5stack-cardputer-v2-poc` | Cardputer | Developer build: `secrets.h` first-boot seed, developer options |
| `m5stack-cardputer-hil` | Cardputer | Developer build plus the serial test console for hardware-in-the-loop runs |
| `m5stack-cardputer-release` | Cardputer | Customer build: production server over TLS only, no seed, server menu hidden |
| `m5stack-cardputer-bob`, `-bob-hil` | Cardputer | Experimental wake-word builds; need a model file outside git |
| `waveshare-s3-185c` | Waveshare 1.85C | The round-display firmware (same product sources as the Cardputer) |
| `waveshare-s3-185c-hil`, `-hil-exp` | Waveshare 1.85C | Plus the serial test console; `-exp` turns on display experiments |
| `waveshare-s3-185c-bringup`, `-swatch` | Waveshare 1.85C | Board bring-up and colour diagnosis sketches only |

## What the firmware does

- Joins Wi-Fi (2.4 GHz), remembers up to five networks and retries on its own.
- Pairs with a short code and stores its own device token; one token per server profile.
- Streams 16 kHz PCM16 audio up while you talk, and plays the reply as it streams down (MP3 by default).
- Shows conversation, timers, announcements and, on capable boards, Bob's expressions and scenes.
- Holds no secret, database code or provider SDK: all intelligence is on the server.
