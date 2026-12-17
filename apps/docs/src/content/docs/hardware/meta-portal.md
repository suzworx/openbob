---
title: Meta Portal (Bob box)
description: "Run Bob on a Meta Portal Go or another Android 9+ tablet: what the Bob box app is, its status, and how to build it and install it with adb."
---

The Bob box is an Android app that turns a **Meta Portal Go** into a Bob device. Any Android 9+ tablet works too.
It is a native Kotlin and Jetpack Compose client of the same [device protocol](/concepts/voice-protocol/) the ESP32
boards use, so the server treats it like any other device. Its source is in `apps/android`, and its README
(`apps/android/README.md`) is the full reference.

## Status

**In development.** The app is used every day on a Portal Go, but:

- There is no published APK and no store listing. You build it from source and install it with `adb`.
- The application id is `fun.openbob.box` (`fun.openbob.box.local` for the local test build). Portals already in use
  run a private build under a different id. This build installs beside that build and does not replace it.
- The "Hey Bob" wake model and the second-stage Vosk model are not in the repository. Without them, the build wakes on
  "Alexa" and has no second-stage check (see [Wake word](#wake-word)).

## What it does

- **Bob's stage.** Bob is drawn full-screen at the Portal's 1280 x 800 and shows listening, thinking, speaking, timers,
  announcements, scenes and expressions.
- **Bob OS.** A status strip, a home surface and a dock surround Bob: clock, timers, settings, quick settings, recents,
  guest mode and a grown-ups-only gate for settings that need an adult. The app tells the server what can be changed by
  voice (`ui_catalog`), so "turn the volume down" works.
- **Voice.** On-device wake word, streaming 16 kHz audio up and the spoken reply down, plus a follow-up window so you
  can answer without the wake word.
- **Ambient slideshow.** After two minutes untouched, the screen shows photos and cards. Photos are Bob's selfies, and
  your chat uploads only if you opt in.
- **Selfies, pictures and games.** The app can take a front-camera selfie, show a picture the agent picked, and play
  the picture games.
- **Control channel.** The web app can manage a paired box: logs, crash records, diagnostics, screen and volume, and
  update checks.

## Before you start

You need:

- A Meta Portal Go (or an Android 9+ tablet) and a USB-C cable.
- JDK 17 or newer, and the Android SDK (platform 36, build-tools 36). Android Studio's SDK works, or the command-line
  tools.
- `adb` on your `PATH` (Android platform-tools).
- A running OpenBob server. Follow the [Quickstart](/start/quickstart/) for a local one.

On the Portal, open **Settings > Debug**, turn **ADB** on, plug in USB-C and accept **Allow USB debugging**. ADB turns
itself off every time the Portal restarts.

Tell Gradle where the SDK is. Either set `ANDROID_HOME`, or write it to `apps/android/local.properties`, which git
ignores:

```bash
echo "sdk.dir=/path/to/android-sdk" > apps/android/local.properties
```

## Build

From the repository root:

```bash
npm run test --workspace @bob/android    # JVM unit tests
npm run build --workspace @bob/android   # app/build/outputs/apk/debug/app-debug.apk
```

Both run the Gradle wrapper through `apps/android/scripts/gradlew.mjs` without a shell, so the commands are the same
in a POSIX shell and in Windows `cmd.exe`.

By default the build connects to the hosted server. To use your own server, pass its device socket URL. Debug builds
allow cleartext `ws://` for this, and release builds do not:

```bash
cd apps/android
./gradlew assembleDebug -PbobServer=ws://<your-pc-ip>:7444/v2/cardputer
```

## Install with adb

The checked install keeps Bob's pairing across reinstalls:

```bash
npm run portal:install --workspace @bob/android -- --dry-run   # print the adb commands first
npm run portal:install --workspace @bob/android                # install the debug APK
```

The install:

1. Refuses an APK without the wake models, unless you pass `--allow-fallback`. Use that flag for a fresh clone.
2. Runs `adb install -r`. If an APK signed with another machine's debug key blocks the update, it backs up Bob's
   settings and pairing, then uninstalls, reinstalls and restores them.
3. Grants the overlay permission the crash relaunch needs, then restarts Bob.

For a plain install, without the checks or the backup:

```bash
adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n fun.openbob.box/.MainActivity
```

## Pair

On first start, Bob shows a pairing code. Approve it in the web app at `/pair`, signed in to your account, the same way
as for the [other devices](/hardware/pairing/). The box stores its own device token. A reinstall through
`portal:install` keeps that token.

To test against a local server without touching your installed Bob, use the local test build. It installs
`fun.openbob.box.local` and reaches your PC through `adb reverse`:

```bash
npm run portal:local --workspace @bob/android -- up     # local API, adb reverse, build, install and start
npm run portal:local --workspace @bob/android -- pair   # pair it with dev@bob.local on the local server
npm run portal:local --workspace @bob/android -- down   # stop it and remove the reverse
```

## Make Bob the home screen (optional)

Installing Bob never takes over the home screen. To make him the Portal's launcher:

```bash
npm run portal:provision --workspace @bob/android -- --dry-run   # print the adb commands first
npm run portal:provision --workspace @bob/android                # Bob becomes HOME
npm run portal:restore   --workspace @bob/android                # Meta's launcher is HOME again
```

`provision` first saves the Portal's original settings to `data/portal/<serial>-provision.json`, which git ignores, so
`restore` can put them back. Two optional flags change more:

- `--disable-meta-apps` disables a short list of Meta apps.
- `--block-ota` stops Meta OS updates. This also stops security patches.

## Wake word

- **Hey Bob** is used when `data/wake-test/hey_bob.tflite` exists at build time, or when you pass
  `-PbobWakeModel=<path>`. The model is not in the repository.
- Otherwise the build falls back to the Apache-2.0 **Alexa** model from `apps/cardputer/lib/wake_models`.
- The second stage is Vosk's small English model (Apache-2.0), at `data/vosk/vosk-model-small-en-us-0.15`, which git
  ignores. Unzip `https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip` there. Builds without it run
  the first stage only.

## Troubleshooting

- **`adb devices` is empty after a restart.** ADB turns off on every Portal restart. Turn it on again under
  **Settings > Debug**.
- **The update fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`.** The installed Bob was signed by another machine's
  debug key. Use `portal:install`, which backs up and restores the pairing.
- **Logs.** `npm run logs --workspace @bob/android` shows Bob's states and counts. It never shows tokens or URLs.

For screen renders without a device, frame timing, releases, the control channel and the full layout of the app, see
`apps/android/README.md`.
