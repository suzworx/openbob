---
title: "iOS web shell (apps/mobile)"
description: "The Capacitor shell that wraps the web app as an iOS app."
---

`@bob/mobile` is a Capacitor 8 iOS shell (scripts only) that loads the web app. `CAPACITOR_SERVER_URL`
chooses which deployment it loads.

| Script | What it does |
| --- | --- |
| `npm run sync --workspace @bob/mobile` | Build the web app and sync it into the iOS project |
| `npm run ios --workspace @bob/mobile` | Run it on a simulator or device |
| `npm run assets --workspace @bob/mobile` | Generate icons and splash screens |

Native builds run locally in Xcode and are not part of `npm run validate`.
