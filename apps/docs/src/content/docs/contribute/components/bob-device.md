---
title: "Device core library (libs/bob-device)"
description: "The board-independent C++17 core shared by the firmware, the desktop simulator and the host tests."
---

`libs/bob-device` is the portable half of the round-display UI, as a PlatformIO library inside the
repository ([ADR 0004](/concepts/design-decisions/), phase 1). Every file is plain C++17 with no Arduino,
M5 or ESP-IDF include, so the same sources build for the ESP32, the desktop simulator and the host tests.

## What is in `src/`

| Piece | Files |
| --- | --- |
| Design tokens (generated) | `bob_tokens.h` |
| Emotion table: poses, eyes, gestures, accents, palette | `bob_emotion_table.h` |
| Moves, idle behaviour, springs | `bob_moves.h`, `bob_demo_moves.h`, `bob_life.h` |
| Rig: part tables, kinematics, rasteriser, eyes | `bob_rig_data.h`, `bob_rig.h`, `bob_raster.h`, `bob_face_aa.h`, `bob_rig.cpp` |
| Ring light | `round_ring_spec.h`, `round_ring_policy.h`, `round_ring_compose.h` |
| Scenes | `scene_table.h`, `scene_layers.h` |
| Board seam | `bob_hal.h` |

## The board seam

`bob_hal.h` describes a board as one `bob::Board`: display geometry, capability flags and operations
(framebuffer, present, touch, talk button, audio levels, clock, memory). A null operation means the board
lacks the feature. Each target defines `bob::hal()` once: the firmware in `apps/cardputer/src/bob_board.cpp`,
the simulator in `tools/bob-sim/src/stubs.cpp`.

## Rules

- No Arduino, M5, ESP-IDF or board macros here; a new board need becomes a `bob::Board` operation.
- Generated files change only through their generators.
- A change here counts as a firmware change. Rendering should stay byte-identical across a refactor: render
  the visual-gate cases before and after and compare.
