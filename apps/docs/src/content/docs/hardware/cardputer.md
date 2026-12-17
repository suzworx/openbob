---
title: M5Stack Cardputer
description: "Using OpenBob on the M5Stack Cardputer: first-boot setup, the keys, settings, resets and the customer and developer builds."
---

The [M5Stack Cardputer](https://docs.m5stack.com/en/core/Cardputer) is a pocket ESP32-S3 computer with a
keyboard, a small screen, a microphone and a speaker. It is OpenBob's primary device: a push-to-talk client
for the `/v2/cardputer` WebSocket.

## Builds

| Env | For | Server |
| --- | --- | --- |
| `m5stack-cardputer-release` | Someone using the device | Production only, over TLS. The Server menu is hidden until you type `developer` on the About screen |
| `m5stack-cardputer-v2-poc` | Developers | Production, Local dev or Custom. Seeds Wi-Fi and server from `secrets.h` on first boot |
| `m5stack-cardputer-hil` | Test rigs | The developer build plus a serial test console |

How to build and flash: [Flash from source](/hardware/flash-from-source/).

## First boot

1. Switch it on. It says **HI, I'M BOB**. Press **Enter** (or **s** to set up later).
2. Pick your Wi-Fi from the list and press **Enter**. The device uses **2.4 GHz** Wi-Fi only.
3. Type the password and press **Enter**. **Tab** shows what you typed.
4. It shows **PAIR YOUR BOB** and a code. Enter the code in the web app's **Pair** page and approve
   ([Pairing](/hardware/pairing/)).
5. **ALL SET!** Hold **GO**, ask a question, release.

## Keys

| Key | Where | What it does |
| --- | --- | --- |
| GO (hold) | Ready | Push-to-talk: talk while held, release to send |
| `,` | Ready, Wi-Fi screens, pairing, "Bob is away" | Opens Settings |
| `;` `.` | Lists | Up / down |
| Enter | Lists, fields | Choose / confirm |
| `` ` `` (Esc) | Lists, screens | Back |
| Tab | Password | Show or hide what you typed |
| Del | Fields | Erase (hold to erase more) |
| Fn + `,` / Fn + `/` | Fields | Move the cursor left / right |
| Fn + `` ` `` | Fields | Cancel |
| Fn + `` ` `` held at power-on | Switching on | Rescue: opens the Wi-Fi settings; nothing is erased |

Never hold GO while switching on.

## Settings

Everything is set on the device, in **Settings**: Wi-Fi networks (up to five, tried in the order shown; Move
up / Move down changes the order), the server (developer builds), sound, and resets. A paired device's
volume, mode and do-not-disturb can also be changed from the web app's **Devices** page.

## Resets

| Option | Clears | Keeps |
| --- | --- | --- |
| Forget all Wi-Fi | Every saved network and password | Pairing, server, sound |
| Server back to Production (developer options only) | Local dev and Custom servers | Every pairing |
| Unpair this device | This server's pairing | Wi-Fi, other pairings |
| Factory reset (type `RESET`) | Everything | Nothing: the device starts as new |

Giving the device away? Factory-reset it, then remove it from your account on the web app's **Devices** page.

## Status screens

| Screen | Meaning |
| --- | --- |
| COULDN'T JOIN | Wi-Fi refused; it says why (password, not found, timeout). Nothing is saved until it joins |
| NEEDS SIGN-IN | The network wants a captive sign-in page, which the device cannot open. Use a phone hotspot |
| NO WI-FI / NO INTERNET | It retries every minute, then every 5 minutes, and never restarts. Enter retries now |
| BOB IS AWAY | Wi-Fi works but the server is not answering. It keeps trying |

The customer setup guide with an FAQ and a support checklist is in the repository at
`docs/cardputer/device-setup.md`.
