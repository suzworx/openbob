---
title: Waveshare round display
description: "The Waveshare ESP32-S3-Touch-LCD-1.85C build: the animated Bob character, touch gestures, and how to build it."
---

:::caution[In development]
The round-display firmware is under active development. Its product env embeds a wake-word model file that
is not in the repository (`data/wake-test/hey_bob.tflite`), so a fresh clone cannot build
`waveshare-s3-185c` unchanged.
:::

The [Waveshare ESP32-S3-Touch-LCD-1.85C](https://www.waveshare.com/esp32-s3-touch-lcd-1.85c.htm) (V2) is
a round 360 × 360 touch display with a microphone and speaker. The firmware runs the same product sources as
the Cardputer (`src/board_waveshare_185c.cpp` implements the board interface) and adds Bob as an animated
character with a ring light around the edge.

## Bob on the round screen

- **Character.** Bob's emotions are built from the same character art: a body pose, an eye expression drawn
  on the visor, a motion gesture and an animated accent. The table lives once, in
  `libs/bob-device/src/bob_emotion_table.h`, and the repository keeps a contact sheet of every emotion in
  `docs/cardputer/bob-emotions.png`.
- **Ring light.** The ring shows listening, thinking and speaking states and mood
  (`libs/bob-device/src/round_ring_*.h`).
- **Scenes.** When a tool call succeeds, the server can send a `scene` (for example a timer or weather
  scene) to a device that advertised the capability.

## Touch

From `apps/cardputer/src/round_touch.cpp`:

| Gesture | What it does |
| --- | --- |
| Tap | GO: on Ready, start a hands-free turn that ends on silence; while listening, send now; while Bob thinks or speaks, stop and listen again; on an error, retry |
| Tap Bob | A giggle; on Ready, an info view with the device's details |
| Swipe up / down | On Ready: volume. In lists and replies: scroll |
| Swipe left or long press | Shortcut chips |
| Swipe right | Back |
| Tap a list row or key | Select it, or type on the on-screen keyboard |
| Touch held in the first 1.5 s after boot | Rescue: opens the Wi-Fi settings |

The **BOOT** button is push-to-talk; a touch never holds GO.

## Build

The env is `waveshare-s3-185c` (16 MB flash, octal PSRAM). Wi-Fi for developer builds comes from the
git-ignored secrets file through `scripts/ws185_secrets.py`. To point a build at a LAN server, seed the dev
profile at build time:

```bash
BOB_WS185_SERVER=<lan-ip>:7444 python3 -m platformio run -e waveshare-s3-185c
```

Only the first boot reads the seed, so on a device that already has settings choose **Dev** in its Server
menu instead. Pairing works exactly as on the Cardputer ([Pairing](/hardware/pairing/)); the device keeps a
separate token per server profile.

## Simulator and visual checks

`tools/bob-sim` builds the board-independent UI for a desktop, and the repository's visual gate
(`npm run visual:gate`) renders reference cases so a change to Bob's look can be reviewed as images before it
is flashed.
