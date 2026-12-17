---
title: "iPhone app (apps/ios)"
description: "The native SwiftUI iPhone app and its BobKit package of API clients and state."
---

`apps/ios` is a native SwiftUI app. It talks to the same HTTP API as the web app, with the same Supabase
sign-in.

| | |
| --- | --- |
| App | `Bob/` (Xcode project `Bob.xcodeproj`) |
| Shared code | `BobKit/`: a Swift package (Swift tools 6.0, iOS 17 and macOS 14) with the API clients, models and state, for example `ChatClient`, `ConversationsClient`, `DevicesClient`, `CalendarClient` |
| Tests | `BobKit/Tests` |
| Product and design notes | `PRODUCT.md`, `DESIGN.md` |
| Design check | `npm run check:ios-design` |

Native builds run locally in Xcode and are not part of `npm run validate`. Push notifications and the
Google sign-in on iOS have their own notes in the repository's `docs/ios-push-notifications.md` and
`docs/ios-google-connect.md`.
