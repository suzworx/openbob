# Bob box for Android (`@bob/android`)

A native Kotlin client of the `/v2/cardputer` device socket that turns a Meta Portal (or any Android 9+ tablet) into a
Bob box like the Waveshare round device.

## Setup (once, macOS)

```bash
brew install --cask android-platform-tools android-commandlinetools
yes | sdkmanager --sdk_root=/opt/homebrew/share/android-commandlinetools "platform-tools" "platforms;android-36" "build-tools;36.0.0"
echo "sdk.dir=/opt/homebrew/share/android-commandlinetools" > apps/android/local.properties
```

The build needs JDK 17 or newer (`JAVA_HOME=$(/usr/libexec/java_home -v 21)`).

On the Portal: Settings > Debug > ADB on, plug in USB-C, accept "Allow USB debugging". ADB turns itself off on every
Portal reboot.

## Build, test, install

```bash
npm run test --workspace @bob/android            # JVM unit tests
npm run build --workspace @bob/android           # app/build/outputs/apk/debug/app-debug.apk
npm run portal:install --workspace @bob/android  # checked install that keeps pairing (below)
npm run install:device --workspace @bob/android  # adb install -r + launch; refuses a build without Hey Bob, clears link off
npm run logs --workspace @bob/android            # states and counts only
```

`test` and `build` run Gradle's wrapper jar on `JAVA_HOME`'s java through `scripts/gradlew.mjs`, without a shell, so they
work the same from cmd.exe on Windows (where npm cannot run `./gradlew`) and from a POSIX shell.

Point it at a dev server with `./gradlew assembleDebug -PbobServer=ws://<mac-ip>:7444/v2/cardputer` (debug builds allow
cleartext for this; release builds do not).

### See every screen without a device

The box screen follows the approved preview (`data/portal/preview/bob-portal.html`). `./gradlew bobScreens` renders every
state on the JVM (Paparazzi: Bob's stage in `app/src/test/.../ui/BoxScreenShots.kt`, Bob OS around him in
`ui/os/OsGalleryShots.kt`, `os-30` to `os-50` through the app's own root) at the Portal Go's 1280 x 800 / 160 dpi into
`app/build/bob-screens`, adds `contact-sheet.png` and a 3x `blink-strip.png`, and copies them to the git-ignored
`data/portal/qa/redesign` (`-PbobScreensOut=<dir>` from a worktree). Look at every PNG before a change ships. The renders
run in their own `bobScreensTest` task: Paparazzi's layoutlib replaces the mockable `android.jar`, so `testDebugUnitTest`
runs without it and without the `*Shots` classes. The renders do not run Compose's frame clock, so a render of Bob in
motion pins his loop clock (`LocalBobClock`).

On the Portal, `npm run logs` shows `ui frame p95=<ms> jank=<n> frames=<n>` once a minute while Bob is in front (frame
times from the window's FrameMetrics; jank is a frame over two refresh periods).

### Build with the wake models

The Hey Bob model and Vosk (below) are git-ignored, so only the checkout they were put in has them. A build without them
does not fail: it wakes on "Alexa", with no second stage, and says so (`WARNING: no Hey Bob wake model at ...`,
`WARNING: no Vosk model at ...`). In a fresh worktree, from its root:

```bash
mkdir -p data/vosk && cp -r <main checkout>/data/vosk/vosk-model-small-en-us-0.15 data/vosk/
npm run build --workspace @bob/android -- -PbobWakeModel=<main checkout>/data/wake-test/hey_bob.tflite
```

Copy `data/vosk` rather than linking it: deleting a worktree folder can follow a link and delete the main checkout's copy.

### Install on a Portal (`portal:install`)

```bash
npm run portal:install --workspace @bob/android -- --dry-run                    # print the adb commands; only the read-only device lookup (get-serialno, getprop ro.serialno) runs
npm run portal:install --workspace @bob/android                                 # the debug APK
npm run portal:install --workspace @bob/android -- --apk <file> --allow-fallback # an APK without the models
npm run portal:install --workspace @bob/android -- --release                    # release-like: for frame measurements (below)
```

`--release` is the release-like install that frame measurements need: `assembleRelease` through `scripts/gradlew.mjs`,
built unsigned (`BOB_ANDROID_KEYSTORE` is dropped for it), signed with this machine's debug key
(`~/.android/debug.keystore` and the SDK's `apksigner`) into `app/build/outputs/apk/release/app-release-debugkey.apk`,
then steps 1 to 3 below with `adb shell cmd package compile -m speed-profile -f org.openbob.box` before Bob restarts, so
the Baseline Profile applies. A release build is not debuggable, so a Bob signed by another machine's key is refused,
never uninstalled. `--dry-run` prints the build, the signing and the adb commands.

1. It lists what the APK carries and refuses one without `assets/wake/hey_bob.tflite` or `assets/vosk/` unless
   `--allow-fallback`.
2. `adb install -r`. Only on `INSTALL_FAILED_UPDATE_INCOMPATIBLE` (Bob there was signed by another machine's debug key,
   which only an uninstall gets past) it backs up Bob's settings, pairing and device token included, with
   `adb exec-out run-as org.openbob.box cat shared_prefs/bob-box.xml` to `data/portal/backup/<serial>-bob-box.xml`
   (git-ignored, never printed). It stops before uninstalling when that comes back empty or Bob is not debuggable.
   Then `adb uninstall org.openbob.box`, `adb install`, the settings back through `adb exec-in run-as`, `chmod 660`, and
   the mic grant back. If anything fails after the uninstall, the error names the backup and the command to put it
   back. An uninstall also switches off Bob's HOME alias: a provisioned Portal needs `portal:provision` again, and the
   script says so. `xyz.heybob.android` is never touched.
3. Always: the overlay grant crash relaunch needs (`appops set org.openbob.box SYSTEM_ALERT_WINDOW allow`), then Bob
   restarted: `am force-stop` and a HOME start when his HOME alias is on (provisioned), else `am start` of MainActivity.

## Bob OS (the shell around Bob)

The app's root is `BobOs` (`ui/os/BobOs.kt`): a status strip on top, a surface in the middle and a dock at the bottom,
around Bob's stage (`BoxView`, his conversation layer).

- **Home**: Bob beside the tiles of the apps that work on this box (`Catalog.working`: Timers, Settings, All apps; never
  a dead tile). A running timer counts down on the Timers tile; the Settings tile says how loud Bob is.
- **Apps**, each in the same frame with the same Back chevron and title: **Timers** (the running timers, soonest first,
  each with when it is done; "No timers running" otherwise), **Settings** (volume, do not disturb, night calm and the
  way out to Portal settings) and **All apps**. Bob peeks from the bottom right corner and is the talk button there.
- **Dock**: Home always, the pinned apps (Timers and Settings by default; a long-press on a tile pins or unpins it,
  once the grown-up gate's sum is answered), Recents. While a timer runs the Timers pin counts the soonest one down; in push to talk, inside an app, the dock
  carries a Talk button. **Recents**: the apps lately opened as cards, the newest first; a tap switches, the X closes.
- **One navigation model.** Every tile, pin, Home, Recents and Back is one event (`OsEvent.Go` with a catalog target, or
  `Back`) through `OsController`, which owns `OsModel` and steps it with the pure `OsMachine` (`os/`).
- **A tap talks only on Bob.** Tiles and the dock never start a turn. When a turn, a ring or a card starts, Bob comes
  centre stage and the surface makes way; the dock stays, so Home is one tap away. He goes back when it ends.
- **Moving decoration carries no semantics, and nothing moves a layer while the screen rests.** The Portal always runs
  Meta's two accessibility services (and Bob's own D24 service once provisioned), so Compose's accessibility delegate is live: every layer whose transform changes tells it,
  and it walks the semantics tree and sends events several times a second (18-20 % of Bob's main thread at rest,
  2026-11-29). Bob's figure is one draw node under the stage's one fixed semantics node; his frame loop redraws it
  without writing state (`BobState.tick`), and only a trip moves his placement's layer. Something that animates for as
  long as the screen shows draws its motion (as Bob does), never per-frame `graphicsLayer` transforms; a press, a
  surface change or a sheet may use layers, since they settle. `AccessibilityCostTest` and `StageRecompositionTest` hold it.
- **Nothing is stored twice.** Volume, do not disturb and the mode stay `BoxMachine`'s `DeviceSettings`: the shell asks
  through `BoxController.set` (the same path as a `device_control` from the web) and mirrors what the box then reports.
  The shell's own settings (pins and what later units add) are one JSON line under `os_settings` in the app's
  preferences (`OsStore`), read at start. Night calm is the box's `night_calm` preference.
- **The grown-up gate** (decision D28). A small child plays with Bob, so what is for grown-ups asks one times-table sum
  first: a card, "Grown-ups only", "What is 7 x 6?" and a number pad (0-9, a backspace, a close key), no hint. The second
  digit answers. Right: the move that waited runs and the box is unlocked for 2 minutes, fixed from the answer (a touch
  never extends it); the strip then shows an open padlock at the Wi-Fi glyph's left, and a tap on it locks at once. Wrong:
  the card closes and nothing else happens (no count, no lockout, a new sum next time). When the time ends, or on lock,
  an open Settings goes home. Never saved: every start is locked. Meta's own Portal settings, once opened, is a separate
  activity: Bob does not close it when the two minutes end. The window runs on the wall clock; a clock set back locks
  the box (a window that ends further away than two minutes is never honoured).
  - **Gated** (`Target.gated` in `Catalog`): `app:settings`, `portal` (Portal settings, the way out to Meta's own
    Settings; it has no phrase, so voice and the wire never name it), `qs:wifi`, `qs:mic`, `qs:camera`, `privacy`, `mode`,
    `pin` and `unpin` (a long-press on a tile: the dock is the household's), `guest`. **Open to everyone:** talking to
    Bob, stopping a ring, Home, Back, Recents, All apps, Timers and every other app (from its tile or its pin), the
    volume, the brightness, do not disturb, and `night`, `ambient` and `scene`.
  - **One rule** in `OsMachine.go`: a `Go` to a gated target from `TOUCH`, `GESTURE` or `VOICE` while locked sets
    `OsModel.gate` (the sum and the waiting move) instead of acting; `REMOTE` and `SYSTEM` skip it (the owner's phone and
    the web are signed in). A tile, a pin, All apps, a card in Recents and voice are all that same `Go`, so none goes
    around it (`GateTest`). It comes before the risky action's confirm.
  - **Bob's moments keep their rights.** A turn's start closes the card (in the machine); a ring, the selfie and the
    update's card close it too (`OsController.taken`), and a ring still stops at one tap with no sum. A card nobody
    answers closes after 30 s.
  - **Voice at the box.** A mode the server sets (`device_control`) while Bob is in a turn here was asked for by voice:
    `BoxMachine` neither applies nor holds it but hands it to Bob OS (`Effect.ModeByVoice`), so its `device_state` reports
    the mode unchanged. Locked, the card shows (over his turn) and the right answer applies it; unlocked, Bob OS asks for
    it straight back through `BoxController.set`. Outside a turn a `device_control` applies as it always has.
  - **Sums are seeded** (`Sums.next`, SplitMix64; `a` 4-9, `b` 3-9, so 12 to 81; never the answer just asked).
    `OsController` draws the seed from `SecureRandom` at the first move. A driven debug run (`portal:shots`, the link
    off) uses `OsController.DRIVEN_SEED` instead, so its sums are the same every run: 7 x 4, 6 x 7, 9 x 7, 8 x 9, 7 x 7,
    and a scenario answers by tapping the pad's keys (their places are `GatePad.box`).
- **Quick settings** (`ui/os/QuickSettings.kt`, plan section 5). A tap on the status strip or a swipe down from the top
  edge (from within the strip's 72 dp, at least 64 dp down) opens v2's paper sheet from the top; its X, a tap beside it,
  a drag up, Back and its Home close it (Home also leaves an app). No bottom-edge gesture: on the Portal that edge is
  Meta's own panel (D29). No left-edge Back either: it could not be proven reliable on the Portal in this unit, and the
  dock's Home and Back are always there. Opening and closing the sheet is never a step past Bob: a line he says
  meanwhile is still his when it closes. Rows, each a catalog target through `OsController.go`:
  - **Open to everyone:** the volume (0-10, the speaker as before), the brightness (0-100; the window's own brightness,
    never below night calm's floor; until one is set the slider shows the system's), do not disturb (its switch, and
    15 min, 1 hour, until morning: a timed one says "Ends 9:15" in the sheet and its end beside the strip's moon, and ends
    by itself), Home.
  - **For grown-ups** (`QS_GATED`, pinned to the catalog by `ShellTest`): the mic and the camera, privacy, the mode
    (Hands-free, Push to talk, Mic off, Silent) and Wi-Fi (connected or not, as an unprivileged app reads it: no network
    name, which needs the location permission; a tap opens Android's Wi-Fi panel, else the Portal's Settings). Announce
    only is not offered here: the Portal takes it as push to talk (`BoxMachine.honouredMode`), so its chip would never
    stay chosen. Under privacy the mic's and the camera's switches show off; a tap on one says, after the sum, "Privacy is
    on. Turn it off first".
- **The switches really act** (`OsSwitches`, wired in `MainActivity`). The mic (its switch, the Mic off mode, privacy):
  `BoxController`'s `Ears` closes the one microphone stream (`AudioIn`), so neither the wake word nor tap-to-talk hears
  anything, and reopens it on the way back (`mic open` / `mic closed` in the log); the privacy dot reads the same seam.
  Closing it also clears the preroll and resets the wake word, so nothing heard before survives. Mic off mid-turn ends the
  listening turn as one that heard nothing, closes the follow-up window, and lets an answer under way finish with no window
  after it; a tap on Bob says
  "My mic is off, so I can't hear you" on screen, and at rest he says "My mic is off" in place of his invitation. The
  camera off refuses a selfie kindly ("My camera is off, so no photo now") before the camera is ever asked for; once the
  photo is taken (its preview) the preview just ends, with no such line. Privacy
  on turns both off at once, the strip says "Privacy on" (only once both streams really are closed) and the edge breathes
  red once; off waits on the confirm card ("Turn privacy off? My mic and camera come back on.", Keep it on / Turn off).
  Silent: no chime and no voice (his reply's audio is dropped, the words show); a timer or alarm still rings. Hands-free
  and Push to talk are the wire's `wake` and `ptt`; Mic off and Silent keep the wire's last mode, so `device_state`
  reports the nearest wire mode, as before (`mic_off` and `silent` on the wire come with the `os_settings` unit).
  Saved (`OsStore`, applied at start before anyone touches anything): privacy, the camera switch, Mic off and Silent,
  the brightness (a drag is saved once, at the next second's tick), do not disturb's end (`dnd_until`: a timed one
  survives a restart, and one whose time ran out meanwhile ends at the first tick and tells the box); the unlock never.
- **The privacy dot** in the strip's corner shows whether Bob's own audio stream and camera session are open
  (`Live.sensed`), on every face but a blank screen; in the night's calm and under the camera it is all that is left of
  the shell. Mic off says so in words beside the slashed glyph; the strip's mode chip says Mic off (the mode or privacy)
  and Silent. It does not read the Portal's hardware privacy switch.
- **The idle slideshow** (`Surface.Ambient`, rows 2.1/2.2): on Home and at rest, `OsSettings.ambient.startAfterMs` after
  the last touch (two minutes by default), the whole screen becomes the household's photos and cards — the kinds and the
  slide length are the web's own saved settings, photos come from the app-private cache so it plays offline, and a ringing
  timer takes the screen. A tap pauses it and brings the strip and the dock back, a second one leaves it. At night, or
  over a pairing code or the link's loss, it waits.
- **Every effect of `OsMachine` has its runner**: the `when` in `OsController.run` is exhaustive, so the compiler refuses
  an effect that would be logged and dropped. A walk-up, for one, lights the edge and Bob glances up; never a sound.
- **Not there yet**, and so not on screen: Announce only on the Portal, the volume tick while dragging, a left-edge Back,
  voice navigation. Selfie has no tile: the server mints a selfie's id only for a voice turn or the companion app, so a
  tap on the box cannot start one that reaches the chat.

## Conversation timing

`portal:converse` speaks a multi-turn conversation to the Portal from a Windows PC and times every turn, the box's log and
the server's journal side by side (`scripts/converse.mjs`):

```bash
npm run portal:converse --workspace @bob/android -- --dry-run                    # the plan; runs nothing
npm run portal:converse --workspace @bob/android                                 # the three colour lines, prod, volume 60
npm run portal:converse --workspace @bob/android -- --server local --volume 25   # a local server, quietly
npm run portal:converse --workspace @bob/android -- --follow-up --turns "Hey Bob, my favourite colour is green.|What is it?"
```

1. The PC-Portal clock offset: three `adb shell 'echo $EPOCHREALTIME'`, the one with the shortest round trip.
2. `adb logcat -T 1 -v epoch -s BobBox` while it runs (stopped at the end).
3. Each line spoken with Windows SAPI (rate 0, `--volume` 60). Above 30 is refused from 21:00 to 08:00 unless
   `--force-loud`: the household sleeps. SAPI renders the line to a temporary WAV, which is played and deleted, so the
   voice's own start and end are known: `Speak()` returns only after ~0.8 s of trailing silence. Then it waits for the
   box's `-> Ready` (with `--follow-up`: for Bob to stop speaking) or 45 s, then `--gap-s` (1 s). Every line must start
   with "Hey Bob"; with `--follow-up` only the first must.
4. The server journal from the run's start: `--server prod` reads `railway logs -s bob --json`, retried for Railway's
   few seconds of lag, and `--server local` reads the newer of `apps/api/data/v2-journal.log` and `data/v2-journal.log`.
   A line meets the box turn whose capture ended nearest its speech end. A box turn meets the server turn that started
   nearest its Listening: the Portal and the server keep network time, and the PC may not. This one ran 0.63 s ahead.
5. Prints and writes `data/portal/qa/converse-<stamp>.md` (`--out`), with Bob's log beside it as `.log`. Two tables
   (ms, p50 and max) and a verdict against the latency targets. Timing: speech end ->
   EOT (capture end), the server's `first_audio_ms`, Thinking -> Speaking, speech end -> Bob speaking (the target,
   <= 1.5 s p50), speaking, wake -> Ready. Journal: audio, silence, STT, prep, model, agent, first token, first audio,
   speculation and its saving, reply length and tool calls. A follow-up window that heard nothing counts as the tail of
   the turn before it.

Only lengths, states and timings are printed or written, never a line, a transcript, reply text, an id or a URL. adb is
`$ADB`, else WinGet's platform-tools, else `ANDROID_HOME`'s, else `PATH`'s. railway is `$RAILWAY`, else the binary
behind npm's `railway.cmd`, which spawn cannot run without a shell.

Measured on a Portal Go 2026-11-26, prod, the three default lines: speech end -> Bob speaking 2.50-2.69 s (p50 2.67 s),
of which the end of turn takes 0.57-0.69 s (server silence 320-440 ms) and the server's first audio 1.64-1.80 s (prep
369-705 ms, model 804-1032 ms). Thinking -> Speaking on the box is 1.93-2.00 s, and a turn runs 21-25 s from wake to Ready.

## Validation tooling (`portal:shots`)

Drives every Bob screen on a Portal Go or the Android 10 emulator with no server, and keeps the evidence
(`scripts/os-shots.mjs`, scenarios in `scripts/scenarios/`):

```bash
npm run portal:shots --workspace @bob/android -- install                # npm run install:device, the mic on an emulator, a fresh Bob
npm run portal:shots --workspace @bob/android -- run speaking --record  # shots, Bob's log, index.md and a film of the steps
npm run portal:shots --workspace @bob/android -- frames ready           # a run that also judges every frame (exit 1 over budget)
npm run portal:shots --workspace @bob/android -- record 20              # 20 s of the live screen
npm run portal:shots --workspace @bob/android -- logs                   # Bob's log and crashes (logcat -d)
npm run portal:shots --workspace @bob/android -- link on                # Bob online again after an interrupted run
npm run portal:shots --workspace @bob/android -- walk tap:936,176 wait:1 shot:asks focus log  # a hand walk of the live Bob
```

`walk <step...>` walks the live Bob by hand over adb (his link stays on, nothing restarts him) and writes index.md with
each step, what it saw and the shots: `tap:x,y`, `hold:x,y,ms`, `swipe:x1,y1,x2,y2,ms`, `key:NAME`, `wait:seconds` (at
most 60), `shot:name` (whoever is in front, its time printed), `focus` (the `mCurrentFocus` line) and `log` (Bob's last 6
lines, without `ui frame`, `control` and `update check` lines). Every step is checked before the first reaches the
device. It cannot answer the grown-up gate: outside a driven run (a scenario's `run`, which pins the sums) the sum is
random, and `uiautomator dump` fails on the Portal ("could not get idle state"); tap the digits as the scenarios do.
Out: `data/portal/qa/os-walk-<yyyymmdd-hhmmss>/`.

Every command takes `--serial <id>` (else `ANDROID_SERIAL`) and refuses a device that is neither a Portal Go nor an
emulator unless `--any`. Out: `data/portal/qa/os-<scenario>-<yyyymmdd-hhmmss>/` (git-ignored), or `--out <dir>`. adb is
found as `portal:converse` finds it: `$ADB`, else WinGet's platform-tools, else `ANDROID_HOME`'s, else `PATH`'s.

- **The driver.** Debug builds carry `DebugDriver` (`app/src/debug`), an `am broadcast` receiver (action
  `org.openbob.box.DEBUG_DRIVE`) guarded by `android.permission.DUMP` like `DebugKnobs`: only adb's shell holds it. One
  extra per broadcast: `--es msg '<json>'` a server message, as if the socket brought it; `--es event <name>` one of tap,
  wake, speech_end, no_speech, playback_drained, brighten, socket_open, socket_closed; `--es os <command>` a Bob OS
  move, as a tap makes it: `go <target> [value]` with a catalog target (`go app:timers`, `go home`, `go recents`,
  `go qs:volume 3`; `go:home` is the same) or `back` (`OsController.command`; an unknown target is refused with why).
  All run on the main thread, and
  `am broadcast` prints the answer: `result=1` taken, `result=2` refused with why, `result=0` no driver (not a debug
  build). Release builds carry only the inert `DebugBus`.
- **Link off.** `--ez link_off true` keeps Bob's voice socket off from his next connect, so only driven messages reach
  him. No sample message reaches the server, stores or forgets his token or pairing, saves his settings or moves the
  system volume: a `device_control` changes him in memory only. What still goes out: a paired box keeps his control
  socket (`control/ControlService.kt`), so his status, update state, crash reports and answers to commands still go to
  the server, and his log when it asks; an unpaired box has none. Every install (`install:device`, so `portal:shots
  install` too, and `portal:install`) clears a switch an interrupted run left before Bob starts. Every `run` clears it
  first as well, then sets it and restarts Bob (a fresh Bob at Connecting); at the end, also after a failed
  step, it clears it and restarts him before it writes anything, so a log that cannot be read fails the run with Bob
  already back. `portal:install` never backs the switch up or puts it back, and it runs out after 30 minutes (his next
  restart then connects).
- `record` films the live screen; it refuses while a pairing code is showing. It refuses too when his log cannot tell
  what he shows: not knowing counts as not safe.
- **A run** waits until Bob takes input, runs the steps, and writes each shot (`adb exec-out screencap -p`), `bob.log`
  (`logcat -s BobBox:* AndroidRuntime:E` from the run's start) and `index.md` (the steps, each shot inline). `--record`
  films the steps (`screenrecord` at 4 Mbit/s, stopped with SIGINT, pulled as `screen.mp4`). `frames` resets
  `dumpsys gfxinfo org.openbob.box`, reads its framestats at least once a second (it keeps 120 frames) and writes
  `frames.json`: FrameCompleted - IntendedVsync per frame (flagged frames apart) as count, p50/p90/p95/p99, max, over
  16.7 and over 33 ms, the typical wait for a buffer (`dequeueP50`), and the dump's janky and slow-UI-thread/draw
  counts. PASS is p95 <= 16.7 ms and none over 33 ms. On the emulator a high dequeue with no slow UI thread or draw
  frames is its display holding the frames, not Bob.
- On an emulator, `install` and `run` pre-confirm immersive mode (`policy_control immersive.preconfirms=*`), so
  Android's "Viewing full screen" hint never covers a shot. A scenario that makes Bob chime or ring is refused from
  21:00 to 08:00 unless `--force-loud`.
- **Hardware runs.** A driven run holds the speaker (`DebugBus.heldWhileDriven`), so its volume proves Bob's model, not
  the speaker. A scenario with `"hardware": true` releases `Effect.ApplyAudio` for its run (the debug `real_audio` knob,
  which the link coming back on ends): before the run `portal:shots` reads the music stream's volume (`media volume
  --stream 3 --get`) and the screen brightness and its mode, and after it, before Bob restarts, puts them back, always
  (a run that cannot read the volume stops before the link goes off). The volume's tick sounds only in a hardware run,
  so a hardware run that moves the volume counts as a sound in quiet hours.

A scenario is `{"about": "...", "steps": [...]}`, one kind per step, all checked before anything reaches the device:
`{"msg": {"type": "welcome", "payload": {...}}}`, `{"event": "wake"}`, `{"os": "go app:timers"}`, `{"tap": [x, y]}`,
`{"swipe": [x1, y1, x2, y2, ms]}`, `{"key": "BACK"}`, `{"wait": ms}`, `{"shot": "name"}`, `{"over": "name"}` (a shot of
what Bob opened over himself, whoever is in front: the Wi-Fi panel, Settings with the privacy dot over it),
`{"note": "..."}`, and at the top `"hardware": true` (above). Sample data
only: no real names or codes. Today's: `ready`, `listening`, `thinking`, `speaking` (`playback_start`, `reply_text`,
then `playback_end` and `playback_drained`: no audio, and the speaker drains at once with no frames), `reply-hold`,
`timer-ring`, `offline`, `pairing`, and Bob OS's: `os-home` (the home, a timer on its tile, a tap beside Bob that talks
to nobody and one on him that does; Android's Back at home, which goes nowhere), `os-open-app` (Timers from its tile,
Back, Settings, Home from the dock), `os-recents` (the cards, a switch, two closes, the empty state), `os-gate-kid` (the
grown-up gate as a child meets it: the Settings tile, the dock's pin, All apps then Settings, mashed digits, the close
key, a tap beside the card, a long-press on a tile; nothing opens and the dock keeps its pins, then Timers opens freely and a tap on Bob talks) and `os-gate-adult` (the
right answer in two taps, Settings and the padlock, no sum while unlocked, the padlock locks, the gate asks again),
`os-quick-settings` (the sheet opened by the strip and by a swipe down from the top edge, the volume, the brightness,
do not disturb for 15 minutes, closed by its X, Back, a tap beside it and Home from inside Timers) and `os-privacy` (as
an adult: the mic off and on with the log's `mic closed`/`mic open`, a tap on Bob refused kindly, privacy on and off
through the confirm card; then locked, as a child every gated row brings the card and nothing changes). Phase A's,
one per row for the lead's Portal runs: `phase-a-4.1` (an unpin, its Undo banner, Undo, a second one let go),
`phase-a-4.2` (Home in an app while Bob listens, in Recents and in quick settings), `phase-a-5.1` (hardware: the volume
and brightness on the real speaker and backlight), `phase-a-5.4` (the Wi-Fi row opens the system panel), `phase-a-5.5`
(hardware: do not disturb for 15 minutes, its end in the sheet and the strip, then off), `phase-a-5.6` (privacy on, a
selfie refused on screen, privacy off through the confirm), `phase-a-6.1` (an adult's Silent chip, a turn with no chime
and words only, Push to talk, Hands-free again), `phase-a-13.1` (the privacy dot over Settings), `phase-a-14` (Bob takes
the screen back from the Settings he opened when the two minutes end; about two minutes) and `phase-a-18` (hardware:
night held on caps the volume, a silent wake with the edge light, the calm, Auto gives the volume back, Settings' night
row). A
scenario that opens Settings answers the gate's sum first: a driven run's sums are pinned (see the grown-up gate above).
A shot is taken only while Bob is in front (`dumpsys activity activities`): a step that closed him fails the run. No selfie countdown: the emulator has no front camera, so
the selfie ends at once with "My camera is feeling shy", and on a Portal the preview would film the room. `DebugBusTest`
plays every scenario through the real `BoxMachine` and `OsController`, turns each tap into what it lands on from the
layout's numbers (`OsLayout`, `GatePad`, quick settings' `QsSheetMap` and the dock's and Recents' sizes; the dock's gap, the Back chevron's box and
the padlock's place are copies in the test, the padlock's pinned by the gallery's measure), and checks the box's state, the shell's surface and whether Bob has the floor at every shot; the scenario files
are inputs of `testDebugUnitTest`, so a change to one alone reruns it.

### Testing on the Portal against a local server (`portal:local`)

Server work that production does not have yet is proven on the real Portal against this checkout's server on the PC
(decision D35), through a second, separate Bob: the local test build. The household's Bob (`org.openbob.box`), his
pairing, settings, HOME alias and grants are never touched.

```bash
npm run portal:local --workspace @bob/android -- up      # the local API, adb reverse, build + install + start Bob (local)
npm run portal:local --workspace @bob/android -- pair    # pairs him with dev@bob.local through the local server (once)
npm run portal:shots --workspace @bob/android -- run os-guest --package org.openbob.box.local --live
npm run portal:local --workspace @bob/android -- down    # Bob (local) stopped, HOME in front, the reverse removed
```

Each takes `--serial <id>` (the Portal on USB and on Wi-Fi are two serials: name one) and refuses a device that is
neither a Portal Go nor an emulator unless `--any`.

- **The local build** is `assembleDebug -PbobLocal=true` (`up` builds it, unless `--no-build`), written to
  `app/build-local` so its APK never stands where `install:device` and `portal:install` look. It is `org.openbob.box.local`,
  labelled "Bob (local)", on `ws://127.0.0.1:7444/v2/cardputer` (`-PbobServer` still overrides), with cleartext allowed
  to `127.0.0.1` and `localhost` only (`src/debug/res/xml/network_local.xml`; an ordinary debug build keeps cleartext to
  any dev server, and a release build sets no network config, so Android forbids cleartext: `ManifestTest`). None of
  production Bob's device roles: no HOME alias receiver, no boot, update or crash relaunch, no control service (so no
  screensaver guard, which acts only for a HOME Bob, and no remote control). Its grown-up gate always asks a driven
  run's sums, so a scenario can answer them with his link on.
- **`up`** checks that `http://127.0.0.1:7444/health` answers (else starts `npm run dev:offline` in the background,
  its output in `data/portal/local-api.log`, and waits up to 3 minutes), runs `adb reverse tcp:7444 tcp:7444`, checks
  the APK is `org.openbob.box.local` (aapt2), installs it with `-r` (his pairing survives), grants his mic and starts him
  in front. The household's Bob stays installed and HOME behind him.
- **`pair`** reads the code Bob (local) shows through his debug driver (`--ez pair_code true`, adb's shell only; never
  printed or written), signs `dev@bob.local` in on the local Supabase only (a fresh admin code, verified; the token
  stays in memory), approves the code with the local server's `POST /api/pair/lookup` and `/api/pair/approve`, then
  waits for his `device_state` with Bob OS's keys (`mic_off=… guest=…`): the server's welcome took `os_settings`. A Bob
  already paired shows no code, and `pair` just checks that line. Or pair by hand: the dev web's `/pair`
  (`http://localhost:5173/pair`, signed in with the code `dev:offline` prints) with the code on his screen.
- **`portal:shots --package org.openbob.box.local`** drives the local build (his own activity and driver; his log lines
  only, by his app's uid, since both Bobs log as `BobBox`). **`--live`** keeps his link on: the server's own messages
  reach him, the scenario's `msg` steps are skipped (and listed so), and the steps start only once his log says Ready
  after the restart (the server's welcome). A spoken turn on the local server spends the real AI Gateway key in `.env`.
- **`down`** force-stops Bob (local) (he stays installed and paired), starts HOME (the household's Bob when he is
  provisioned) and removes the reverse. Evidence from these runs says "local server at <sha>".

## Releases

Over-the-air updates: the box asks `GET /v2/app/android` for the newest version on its channel. `scripts/release.mjs`
builds one, checks it and publishes it to the channel's Supabase Storage bucket or to a GitHub Release:

```bash
npm run release:android --workspace @bob/android -- --channel dev --version-name 0.2.0-dev --debug-key --dry-run  # the plan only
npm run release:android --workspace @bob/android -- --channel dev --version-name 0.2.0-dev --debug-key            # local Supabase
doppler run --project bob --config prod -- npm run release:android --workspace @bob/android -- \
  --target prod --yes-prod --channel stable --version-name 0.2.0 --abi arm64-v8a --notes "Bob smiles more"
```

1. Builds `assembleRelease` with `-PbobVersionCode` and `-PbobVersionName` (`--abi <abi>` adds `-PbobAbi`, one ABI only),
   signed with the keystore that `BOB_ANDROID_KEYSTORE` (its absolute path), `BOB_ANDROID_KEYSTORE_PASSWORD`,
   `BOB_ANDROID_KEY_ALIAS` and `BOB_ANDROID_KEY_PASSWORD` name; it stops when one is unset. Only the environment
   holds them, never git. `--debug-key` builds `assembleDebug` instead, signed with this machine's debug key, and is
   refused with `--target prod`: production takes the release key. The wake
   models come from the checkout (above); in a worktree, `ORG_GRADLE_PROJECT_bobWakeModel=<main checkout>/data/wake-test/hey_bob.tflite`
   is Gradle's own way to pass `-PbobWakeModel`.
2. Refuses an APK without Hey Bob or a whole Vosk model, or whose `aapt2 dump badging` is not that version, then runs the
   SDK's `apksigner verify` and prints the signer certificate's SHA-256.
3. `--version-code` (default `git rev-list --count HEAD`) must be greater than the channel's current one, checked
   before the build and again before the upload.
4. Uploads to the private bucket `android-releases`: `<version_code>/bob-box-<version_name>.apk` with `x-upsert: false`
   (never overwritten), then `channels/<channel>.json` = `{version_code, version_name, size, sha256, path, notes}` last.

`--target local` (the default) is the stack from `npm run dev:offline`: URL and service key from
`npx supabase status -o env`, refused unless loopback, and the bucket is created private when missing. `--target prod`
reads `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) from the environment and needs
`--yes-prod`; it never creates the bucket, and prints the one SQL line that does. Keys are never printed.

### GitHub Releases (`--target github`)

The server can read the APK from a GitHub Release instead (the server's firmware OTA contract, `docs/secrets.md`).
`release.mjs` builds and checks the APK exactly as above, then:

```bash
# A debug-signed proof: the Portal's installed app is debug-signed, so its updater only installs a debug-key APK.
# The tag starts android-proof, which allows --debug-key without --proof.
npm run release:android --workspace @bob/android -- \
  --target github --channel dev --version-name 0.2.0-dev --version-code <n> --abi arm64-v8a --debug-key \
  --tag android-proof-{channel} --notes "Bob smiles more"

# The release-signed build the server offers.
npm run release:android --workspace @bob/android -- \
  --target github --channel stable --version-name 0.2.0 --version-code <n> --abi arm64-v8a \
  --tag 'android-{channel}' --notes "Bob smiles more"
```

**The proof tag is not the server's tag.** The server offers whatever release `BOB_OTA_GITHUB_TAG` names (for example
`android-{channel}`, the second command). The proof tag above (`android-proof-{channel}`) must stay separate: point the
server at a debug-key proof and every box is offered an APK it must refuse, while the real update stays hidden. Use a
proof tag no server reads.

**Debug vs release.** A `--debug-key` APK installs only on a box already signed with that same debug key (today's Portal
Go, installed from one machine). A production box, signed with the release key, refuses it. So release-sign with the
`BOB_ANDROID_KEY*` keystore anything the server offers, and use `--debug-key` only for an on-device proof — never
because the build is easier.

- `--tag` is required; `{channel}` becomes `--channel` (a fixed tag such as `bob-android` has no placeholder). `--repo`
  defaults to `BOB_OTA_GITHUB_REPO`, else `suzworx/openbob`. `--dry-run` prints the plan, resolves the tag and needs no
  token.
- The token is `GITHUB_TOKEN` or `GH_TOKEN` with **Contents: write** on that repository: CI's automatic token
  (`permissions: contents: write`) or a local fine-grained token. It is held in memory, never printed. The server's
  `GITHUB_RELEASES_TOKEN` is a different, read-only credential (Contents: read) in Doppler `bob/prod`.
- The release is created when the tag has none (a tag starting `android-proof` as a prerelease), pinned to the local
  `HEAD` commit (`target_commitish`), not to GitHub's default branch; otherwise the APK is uploaded to the existing
  release. The one asset is `bob-box-<version_code>-<version_name>.apk`, with the APK's real `versionCode` (`aapt2`
  checked).
- GitHub's asset `digest` must be `sha256:<the APK's>`. GitHub hashes an uploaded asset asynchronously, so after the
  upload the script reads the asset back up to three times over about a second, and fails without claiming success when
  the digest is still missing or is different.
- `--version-code` is checked before the build and again before the upload: it must be greater than the APK already on
  the tag. GitHub never overwrites an asset, so a 422 means that file is already there; a 409 or a 5xx is reported with
  nothing published. The script never deletes anything: the server reads exactly one APK per release, so to move a fixed
  tag to a newer version, delete its old APK asset in GitHub deliberately first (or release a fresh tag).
- `--target prod --debug-key` stays refused. A debug-key build is accepted only for a tag starting `android-proof` or
  with an explicit `--proof`; the box installs only an APK signed like the Bob it runs.
- There is no CI release job: the Hey Bob and Vosk models are git-ignored and the build refuses an APK without them, so
  run the proof from a checkout that has them (above).

### Roll forward after a bad build (row 27.1, D18)

Android 10 refuses a downgrade for a non-debuggable app, so a bad build is replaced by the last good code re-released
with a **higher version code** (a roll-forward), never a lower one. The flow:

1. **The box checks its own health** after an overnight install: it must connect the control channel and report Bob in
   front within 2 minutes, and record no crash for 10 minutes (`update.health`: `checking` | `ok` | `failed` with
   `welcome_timeout` | `crash`). The control service keeps the window across a restart in `files/update-health.json`.
   A verdict is repeated on every reconnect while the control process holds it; after a control-process restart (a
   reboot included) it is re-reported only while the install is under 20 minutes old (`RESUME_REPORT_MS`). A box that
   restarts and stays offline past about half an hour after the install is therefore never marked automatically; the
   operator halts it by hand.
2. **A failed check marks the installed build bad on its channel automatically** (the server records it from the box's
   report; the box is never the only authority, and it cannot clear a marker). Only the build the box is actually
   running counts (`current_version_code`, state `installed`): a report whose target differs from the current build is
   ignored. A box report never overwrites the operator's reason or last good pointer for the same code. The server then
   answers the box's next check with **204** until a newer release exists, so the bad build is never offered again.
   A clear records its code as a floor: the same code's stale `failed` report is ignored until a new `checking` window
   re-opens it.
3. **The operator sees the marker** at `GET /api/operator/firmware/android` and records/overrides it (with the last good
   build a roll-forward starts from) or clears it:

   ```bash
   # Mark stable's 1500 bad and name the last good build (1500 + 1 is the roll-forward's code).
   curl -X POST "$BOB_API/api/operator/firmware/android/halt" \
     -H "Authorization: Bearer <operator account JWT>" -H 'content-type: application/json' \
     -d '{"channel":"stable","halted":true,"version_code":1500,"reason":"health_failed","last_good_version_code":1499,"last_good_version_name":"0.2.0"}'
   # Clear it (the channel offers its current release again).
   curl -X POST "$BOB_API/api/operator/firmware/android/halt" \
     -H "Authorization: Bearer <operator account JWT>" -H 'content-type: application/json' \
     -d '{"channel":"stable","halted":false}'
   ```

   The route is behind the same operator gate as the Cardputer OTA routes; a non-operator answers 404. The body is
   strict: the last good code and name go together, and the code must be lower than the bad one (a stale or wrong code
   is 400). The marker holds a channel, version codes/names and a bounded reason only, never a device id or a message.
4. **Re-release the last good commit with a higher code** (an operator/CI action; the server never writes a release):

   ```bash
   # GitHub Releases (the same tag the server reads; delete the bad APK asset from the release first, because the server
   # reads exactly one APK per release and a GitHub asset is never overwritten).
   GITHUB_TOKEN=<Contents: write token> npm run release:android --workspace @bob/android -- \
     --target github --channel stable --tag 'android-{channel}' \
     --roll-forward <last-good-sha> --version-code 1501 --version-name 0.2.1-rf1 --abi arm64-v8a --notes 'Roll-forward: back to the last good build'

   # Supabase Storage (no delete needed: the channel file is replaced; the old APK stays unreferenced).
   doppler run --project bob --config prod -- npm run release:android --workspace @bob/android -- \
     --target prod --yes-prod --channel stable \
     --roll-forward <last-good-sha> --version-code 1501 --version-name 0.2.1-rf1 --abi arm64-v8a
   ```

   `--ref <sha>` is the same option. It builds that commit in a temporary git worktree and copies the git-ignored
   wake/Vosk models into it from this checkout (or from the main worktree, which has `data/`): a ref from before this
   build's `-PbobRepo` property reads its models from its own root, so the copy is what makes an older last-good build
   release the same way. A missing model is never published: the APK check refuses it, as for any release. The
   temporary worktree's APK is pinned to that ref commit in a new GitHub release (`target_commitish`), so the tag
   carries the last good build, not the roll-forward tooling. The script checks the APK and signs it like any release.
   `--version-code` is required: it must be greater than the channel's current (bad) one, checked before the build and
   again before the publish, so a code at or below the bad one is refused. Use `--dry-run` to print the plan first.

**Token split.** The server holds `GITHUB_RELEASES_TOKEN`, a fine-grained **Contents: read** token in Doppler
`bob/prod` (it only reads the release and streams the APK). The roll-forward runs with `GITHUB_TOKEN` or `GH_TOKEN`
(**Contents: write**), in the operator's shell or CI, and is never configured on the server. Do not give the server a
write token: the box's own health report marks a build bad, and a person or CI decides what replaces it.

A box installs an update only when it is signed with the same certificate as the Bob it runs. A debug build is signed
with its machine's own debug key, so a box installed from one gets only that machine's `--debug-key` releases; moving
it to the release key takes one uninstall, which loses its pairing.

Size: hosted Supabase's Free plan caps one upload at 50 MB. Measured 2026-11-26 with Hey Bob and Vosk: debug all ABIs
121.4 MB, `arm64-v8a` 94.8 MB, `armeabi-v7a` 92.5 MB; release `arm64-v8a` 86.3 MB (Vosk 41 MB, dex 29 MB stored
uncompressed, native libraries 14 MB). None fits 50 MB. The local stack takes them (its upload limit is 50 GB).

## Always on

Bob opens by himself after every power-on or restart (`BOOT_COMPLETED`), after an app update (`MY_PACKAGE_REPLACED`),
and a few seconds after a crash (`BobApp` asks for a relaunch ~3 s out; the alarm is inexact, so Android may defer it,
most on an idle or battery-restricted device). Pairing survives all of them: the device token, pairing claim
and settings live in the app's private storage, which only uninstalling or `adb shell pm clear org.openbob.box` erases.
Android 10 lets an app come to the front from the background only with "display over other apps", granted by
`npm run portal:install` and `install:device` (`adb shell appops set org.openbob.box SYSTEM_ALERT_WINDOW allow`; it
survives reboots).
Measured on a Portal Go 2026-11-25: after `adb reboot` Bob was in front ~25 s after boot and Ready, paired, 7 s later;
after `adb shell am crash` he was back and Ready in ~7 s. ADB stayed enabled across the reboot on this unit.
Meta's launcher stays the Portal's home screen unless you provision Bob as home (below).

Limits: on a tablet with a PIN or pattern lock, Android sends `BOOT_COMPLETED` only after the first unlock (Bob's token
lives in credential-encrypted storage, unavailable before it), so Bob opens once someone unlocks; the Portal Go has no
lock. Crash relaunch covers Kotlin/Java crashes; a fatal signal in native code ends the process without a relaunch.

### Prove it with a reboot (`portal.mjs reboot`)

```bash
cd apps/android && node scripts/portal.mjs reboot --serial <usb-serial> --dry-run   # the before values and the plan; nothing reboots
cd apps/android && node scripts/portal.mjs reboot --serial <usb-serial>             # reboot and record until Bob is in front
```

USB only: a reboot turns Wi-Fi adb off, so a `host:port` serial is refused. It records the focus, HOME, Bob's version,
the music volume, the brightness and the Wi-Fi IP; runs `adb reboot`; then about once a second for up to 4 minutes the
adb state, `sys.boot_completed`, the focused window and a screenshot, until Bob's window is in front (only after the
Portal went down, so the Bob of before never counts); three more shots 3 s apart; then the focus, volume and brightness
again and Bob's autostart, state, night and paired lines, waiting up to 60 s for
`autostart why=android.intent.action.BOOT_COMPLETED home=true` and his `state Connecting -> Ready`. Last it turns Wi-Fi
adb back on (`adb tcpip 5555`, `adb connect <ip>:5555`). Out: `data/portal/qa/reboot-<yyyymmdd-hhmmss>/` with
`before.md`, `timeline.md` (a table of seconds, state, boot_completed, focus and shot, ending "Bob in front at N s;
Ready at M s", Ready on the device's clock), `after.md` and the shots. Exit 1 when Bob is not in front within the 4
minutes. The Wi-Fi address goes into `before.md` only, never the console.

## Bob as the home screen (opt-in)

Installing Bob never takes over HOME: his `.HomeAlias` (HOME + DEFAULT) ships disabled. With ADB on:

```bash
npm run portal:provision --workspace @bob/android -- --dry-run          # print the adb commands; only the read-only device lookup (get-serialno, getprop ro.serialno) runs
npm run portal:provision --workspace @bob/android                       # Bob becomes HOME
npm run portal:provision --workspace @bob/android -- --disable-meta-apps # also pm disable-user META_APPS
npm run portal:provision --workspace @bob/android -- --block-ota        # also stop Meta OS updates (no security patches)
npm run portal:restore   --workspace @bob/android                       # Meta's launcher is HOME again
```

`provision` first records the stock state in `data/portal/<serial>-provision.json` (git-ignored, in the checkout it
runs from): the HOME activity, the disabled packages, five screen settings (secure `screensaver_enabled`,
`screensaver_components`, `screensaver_activate_on_sleep`, `screensaver_activate_on_dock`, system
`screen_off_timeout`), global `adb_allowed_connection_time`, and with `--block-ota` global
`ota_disable_automatic_update`. An existing snapshot for that serial is the stock state and is kept (a re-run only
fills in missing fields, and settings it never recorded, such as the adb timeout on a snapshot from before it was
added); a Portal whose HOME is already Bob is never snapshotted as stock, so provision then needs the first
snapshot (`--snapshot <file>`, also accepted by restore) or a restore first. Then it grants Bob
`WRITE_SECURE_SETTINGS` (he can turn Meta's screensaver back off): a development permission that only `pm grant`
gives, and only to a build whose manifest asks for it. It comes first, so an older Bob stops provision before anything
changes, with one line saying to run `portal:install` with a current build first. Bob also keeps his own accessibility
service (D24, decision O8/O26) enabled: on every app start he appends
`org.openbob.box/org.openbob.box.access.BobAccessibilityService` to secure `enabled_accessibility_services` and sets
`accessibility_enabled` to 1, preserving every existing entry (Meta's `TouchEventAccessibilityService` stays). The
service reads the foreground package/class and the call audio mode, and window content only through row 27.1's installer
clicker (Android's own installer, `android:id/button1`, only inside the boot-bound 20 s after Bob committed a signed
update); it never reads text or keys, and performs Home, Back or Recents only when Bob is asked (the control channel's
nav targets and the Back to Bob button). Next it asks Bob to enable the alias
(`am broadcast -n org.openbob.box/.HomeAliasReceiver -a org.openbob.box.action.SET_HOME --ez enabled true`: Android 10's
shell may enable or disable only whole packages, so `pm enable org.openbob.box/.HomeAlias` is refused; the receiver
needs `android.permission.DUMP`, which only the shell holds), checks the HOME list (`cmd package query-activities`)
shows it, runs `cmd package set-home-activity org.openbob.box/.HomeAlias`, sets `screensaver_enabled 0` (Meta's
screensaver would otherwise cover Bob, who keeps the screen on himself) and `adb_allowed_connection_time 0` (where
Android expires adb keys, it forgets this PC's after 7 days unused and the Portal asks to allow debugging again; 0
never does; OpenPortal applies the same; not yet confirmed on the Portal's Android 10 build). `--disable-meta-apps`
disables only the short `META_APPS` list in `scripts/portal.mjs`, and only the ones installed and enabled; a guard
refuses anything outside Meta's consumer app namespaces, Meta's launcher and Settings, `devicesetup`, the package
verifier, the WebView, Meta's presence service, Bob and `xyz.heybob.android`.

`--block-ota` is opt-in and never the default, because it gives up Meta's security patches: it sets
`ota_disable_automatic_update 1` and disables `com.facebook.aloha.alohaotasetup` and `com.facebook.aloha.otaui`,
again only the ones installed and enabled. The guard allows these two OTA packages by name, and no other.

`restore` is the exact inverse: the snapshot's HOME back (Meta's launcher if it has none), the alias off
(`--ez enabled false`, checked the same way), each grant the snapshot recorded revoked (`READ_LOGS` too on a snapshot
from an older provision; before the settings go back, so Bob cannot turn the screensaver off again; a grant Bob cannot
have, because he is uninstalled or his build never asked for it, counts as revoked), the install app-op back to
`default` and Bob's DeviceIdle whitelist entry removed, each setting provision changed
back to its recorded value (deleted when it was unset; the other four screen settings are recorded for reference
only), Bob's accessibility component removed from secure `enabled_accessibility_services` (only his; Meta's service
always stays), `pm default-state --user 0` for exactly the packages provision disabled, then HOME. It tries every step even
when one fails or a snapshot entry is bad, says which, and keeps the snapshot until all succeed. Nothing is ever uninstalled. `--serial <id>` (or `ANDROID_SERIAL`) picks the
device.

Provision also re-grants Bob "display over other apps" (`appops set org.openbob.box SYSTEM_ALERT_WINDOW allow`, which a
reinstall without `portal:install` loses and crash relaunch needs); restore leaves it, as it is Bob's own grant. For
overnight updates (row 27.1) it gives Bob the two things Android refuses or defers without: "allow this app to install
unknown apps" as an app-op (`appops set org.openbob.box REQUEST_INSTALL_PACKAGES allow`; a runtime `pm grant` cannot give
it) and a DeviceIdle whitelist entry (`dumpsys deviceidle whitelist +org.openbob.box`) so Doze does not hold his work
until morning. Unlike the overlay grant, restore takes both back (`REQUEST_INSTALL_PACKAGES default`, the whitelist
entry removed), because both have a stock state. `--dry-run` prints every one of these commands and changes nothing.
Once Bob is HOME there is only ever one Bob, in the home task: provision ends by force-stopping him and starting HOME
(so a Bob started earlier in an ordinary task does not live on), boot, update and crash relaunches open him through the
HOME intent, and any other launch (the app icon, `am start -n org.openbob.box/.MainActivity`) is forwarded to HOME
(`forwarded to home` in the log).
The way out: **Settings** (its tile on the home, or its pin in the dock, which is there mid-turn too), then **Portal
settings**. It opens Meta's Settings (Debug > ADB), falling back to its launcher entry, then any system Settings, and
stays reachable while Bob is offline or unpaired: the dock stays under him, and opening Settings steps past his offline
or pairing screen. Only a ringing timer (one tap stops it), the night's calm (one tap lifts it), the selfie's few
seconds and the update's sheet (Later puts it away) take the dock for a moment.

Screensaver guard: a provisioned Bob (HOME alias on) with `WRITE_SECURE_SETTINGS` sets secure `screensaver_enabled` to
0 on every start when it is not already 0 (`screensaver guard applied`), so a Portal update or Meta's Settings cannot
put the screensaver back over him. An ordinary install, or one without the grant, never touches it.

## Control channel (the companion app manages the box)

The owner checks on and manages the box from the companion app, through the server, without adb.
`control/ControlService.kt` is a foreground service in its own process, `org.openbob.box:control`, so a crash of Bob's
screen (process `org.openbob.box`) never takes it down. It opens no port: it holds one outbound WebSocket to the voice
socket's origin at `/v2/device/control` (`wss://api.heybob.xyz/v2/device/control`, or the `-PbobServer` host), with the
same device token as Bearer and a ping every 20 s. A small low-importance notification says "Bob control: connected"
or "Bob control: reconnecting". It never writes Bob's settings and changes no Meta setting.

- **Starts:** at power-on and after an app update (`BootReceiver`), and whenever Bob's screen opens (`MainActivity`).
  It is `START_STICKY`, so Android restarts it a few seconds after its process dies.
- **Token:** read fresh from Bob's prefs file (`shared_prefs/bob-box.xml`) on every connect attempt, since
  SharedPreferences in another process keeps serving its first read. No token yet: it waits 60 s and looks again; so
  does a token the server refuses (401) until Bob's screen re-pairs.
- **Reconnects** after 1, 2, 4 ... s up to 60 s (+-20 % jitter), from 1 s again after 30 s connected, and at once when
  the network comes back.
- **Status** goes up on connect, on any change (checked every 5 s) and at least every 30 s: app version, Bob in front,
  screen on (display awake and Bob not blanked), volume (0..10), battery, mic and camera grants, Wi-Fi RSSI and level.
- **Commands**, one ack each: `ping` (uptime since boot), `bring_to_front`, `restart_bob` (acks, ends only Bob's screen
  process, opens him again 1.5 s later), `take_selfie` (wakes the display, brings Bob forward, and starts the same
  selfie as "Bob, take a selfie" under the server's id), `set_volume`, and `screen` off (black, backlight at its lowest,
  the panel kept on: Android 10 Portals give the mic only to the app in front, so Bob stays in front and still listens
  for his name) or on (wakes the display). A voice turn lights the black screen for the turn and its follow-up window,
  then it goes black again (the setting, and the status's screen on, never move); a tap on the black screen brings Bob
  back for good, as does a touch while a turn has it lit. Commands reach Bob's screen as an ordered broadcast pinned to his package, to a
  receiver that is not exported (below Android 13, androidx guards it with Bob's own signature permission).
  Remote debugging and updates add `logs_start`, `logs_stop`, `collect_diagnostics` and `check_update` (below).

### Logs (`logs_start` / `logs_stop`)

The service runs `logcat -v time -T <now>` from its own process. Bob never asks for `READ_LOGS` (`ManifestTest`), so
Android gives him only his own UID's entries: both of Bob's processes, nothing of any other app. Each line is redacted
first (`bobd_` tokens, `Bearer ...`, http(s)/ws(s) URLs and e-mail addresses become `[redacted]`), then cut to 512
characters, and lines go up in `log` frames of at most 4096 bytes (seq 0, 1, 2 ...; waiting lines at least every
second). A stream ends once, with a `log` frame that has `done:true` and its reason: `stopped` (logs_stop), `time`
(`max_seconds`, default 300), `bytes` (before a line would pass `max_bytes`, default 256 KiB of line text) or `error`
(logcat ended). A second logs_start starts the caps and seq over on the same logcat. Only one logcat child ever runs;
it is killed on stop, at a cap, when the socket closes, when the service ends and when the control process crashes
(killed outright, it dies on its next write). Logs: `control logs start max_s= max_bytes=`,
`control logs done reason= lines= bytes=`.

### Crash records

Both processes' uncaught-exception handlers (`BobApp`) write a small JSON record to `files/crashes/` (`at`, `process`
ui or control, the exception's simple class name, Bob's first `org.openbob.box` frame; never the message) and keep the
newest 10. The service sends `crashes` on every connect and when a new record appears (read with the 5 s status
check). Native crashes never reach a handler and Android 10 does not report them to an app.

### Diagnostics (`collect_diagnostics`)

Acks as soon as the upload starts (busy while the last one is still going), then on its own thread builds one bundle,
`created_at`, `app_version`, `version_code`, the current status payload, the crash records and the last 4000 redacted
lines of `logcat -d` (oldest dropped first to stay under 2 MiB), and posts it to `<api origin>/v2/device/diagnostics`
with the device token. It never throws. Log: `control diagnostics status= ms=`.

### Updates (`check_update`, and the "Bob update ready" prompt)

`control/Updater.kt` runs in the control process: a check on the first connect after the service starts, every 6 h
and on `check_update`, as `GET <api origin>/v2/app/android?version_code=<this build>` with the device token (204:
nothing newer; an offer for the same or an older build is nothing too). A 503, the server's `releases_unavailable`
until release storage is set up, and a 5xx or no answer at all mean the check could not run: the state is
`unavailable`, never `idle`/up to date, with `update check unavailable` in the log once per check and no install; the
6 h schedule is unaffected. A 4xx or a 200 that makes no sense is `failed` with `check_failed`. The check's answer
names the control caps it accepts (`X-Bob-Control-Caps: update_unavailable`); a server from before the phase sends
none, and the box then reports that state as `failed` with `check_failed` (see `ControlCodec.update`), because the old
server's strict schema would refuse the whole message. A newer build is streamed into the cache
(`bob-update.apk`, progress in 10 % steps) from the signed URL (without the device token), only with room for two
copies of it plus 16 MB (PackageInstaller stages its own copy; else `failed` with `no_space`), then checked twice: its
SHA-256 against the offer, and its signing certificates against the installed app's (SHA-256 of each certificate, the
same set). A failed download, a short file, a wrong hash or another signer deletes the file. Then `ready`, and Bob's
screen shows **Bob update ready** with Install and Later (at rest only; not over a turn, a selfie, a blank screen or
the night glow; again when his screen next opens or at the next check).

**Overnight (row 27.1, owner OTA a).** A verified build also installs by itself. `control/InstallWindow.kt` allows it
only from 02:00 up to (not including) 05:00 local, only while the box is idle (no turn, call, guest, ringing timer, a
selfie on screen or a pairing code: Bob's screen reports that, and the control service adds the call from the audio
mode itself), and only with safe power (on the charger, or over 50 %, and never under 20 %; an unknown reading never
installs). It installs at most once per window, remembers the window across a restart, and wakes the display first so
Android's confirmation does not land on a dark screen. A manual `check_update`, and the tap on Install at any hour, are
never held back by the window; a build that becomes ready outside it waits for the prompt or the next 02:00.

Install opens a PackageInstaller session (`REQUEST_INSTALL_PACKAGES`); Android then asks the person to confirm. Row
27.1 presses that confirmation for Bob inside a narrow bound: `access/InstallerClick.kt` reads window content only for
exactly two system installer packages (`com.android.packageinstaller`, `com.google.android.packageinstaller`) and only
while the control service's 20 s gate is open. Its one window query is
`root.findAccessibilityNodeInfosByViewId("android:id/button1")` on the active window's root, which returns every node
in that window whose view id is exactly `android:id/button1`; the clicker refuses unless exactly one comes back, it
belongs to the installer package, and it is enabled and clickable, then performs the one `ACTION_CLICK`. It reads no
event or node text, no content description and no keys, performs no gesture, and never opens another package's window.
The gate (`InstallerGate`) is a file in Bob's private storage holding the kernel boot id and an `elapsedRealtime`
deadline: it is open only on the same boot id and before that deadline; a different boot id (a previous boot's deadline
would otherwise still look like the future for hours or days after a reboot), and a missing, unreadable, garbage,
old-format or expired file, are closed. The control service opens it just before the commit, and it is closed by the
click, the install's end and the 10-minute give-up, and on every control-service start or stop and every
accessibility-service connect. Without `portal:provision`'s app-op the confirmation never appears and nothing is
pressed. The bound is package + id + time, not the PackageInstaller session or the APK: a second confirmation dialog
from one of the two installer packages inside those 20 s (a person installing another APK, a second session) can
receive the one click, the dialog is not checked to name Bob, and a click that returns false is retried a few times
inside the same window. So it is at most one successful click per opened gate, not proof that the dialog belongs to
Bob's update. Before
the session commits, `files/update-pending` holds the target version; the new version reports `installed` on its
first connect and clears it, and checks that find nothing newer keep reporting `installed` until a newer build is on
offer or the scheduled check 6 h after it started. Cancelled (`install_cancelled`) or failed (`install_failed`): the
installed app stays (Android installs are atomic) and the state is `failed`. An install with no status 10 minutes after
it began (the confirm dialog left with HOME sends none) is reported `failed` with `install_cancelled`, then the verified
build is `ready` again and Bob's screen offers it again. Each status names its session (`EXTRA_SESSION_ID`): only the
install under way is heard, so a late word from an attempt given up can neither end the next one nor show its dialog
(`current=false` in the log). If Android does not let Bob install apps ("Install unknown
apps" off for Bob), the state is `failed` with `install_failed` and "Allow Bob to install apps in the Portal's
settings", the prompt says the same, and Bob opens and changes no setting himself; `portal:provision` gives it for
good, or the owner allows it once
(Portal Settings, or `adb shell appops set org.openbob.box REQUEST_INSTALL_PACKAGES allow`). Every change goes up as an
`update` message, also on every connect.

**Health after the install (row 27.1):** the new version starts a bounded window the moment it reports `installed`:
within 2 minutes the control channel must be connected and Bob in front (the welcome), and for 10 minutes no new record
may appear in `crashes/`. The window is carried across a control-process restart or a reboot in
`files/update-health.json` (install time, welcome, the crash baseline and the verdict; timestamps and class names only).
The `update` message then carries `health: {state: checking|ok|failed, reason: welcome_timeout|crash|null}` — only to a
server whose caps name `update_health` (an older server's strict schema refuses an unknown key). The verdict is logged
as `control update … health=`, and the row's log lines add `update health start|welcome|ok|failed version=`.
Logs: `control update state= target= progress= error=`, `control install status= current=`, `update auto install`, and
on Bob's screen `update prompt`, `update install blocked=`.

### ADB over Wi-Fi (optional, dev only)

With the Portal on USB and ADB allowed: `adb tcpip 5555`, unplug, `adb connect <portal-ip>:5555`; `adb usb` goes back
to USB. Whether it survives a Portal reboot is to be measured on the Portal. The control channel never needs it.

To stop it: `adb shell am force-stop org.openbob.box` stops Bob and the service until Bob next opens or the box restarts
(it comes back by design; uninstalling removes it). Killing only its process
(`adb shell run-as org.openbob.box kill -9 <pid>`, the pid from `adb shell pidof org.openbob.box:control`, debug builds)
restarts it a few seconds later.

Logs (`npm run logs`, never the token or URLs): `control connected`, `control closed code=<c>` (the close code, or the
HTTP status of a refused upgrade, 1006 for a dropped connection), `control retry in_ms=<n>`,
`control command name=<n> ok=<b> ms=<ms>`, and on Bob's screen `screen blank=<b>` (the setting) and `screen dark=<b>`
(black or not right now).

## Wire fixtures

`app/src/test/resources/wire/` holds every client message the app sends. `MessagesTest` fails when they drift; refresh
them with `UPDATE_WIRE_FIXTURES=1 ./gradlew testDebugUnitTest` (then put back the ones that changed only their random
`id`). `apps/api/tests/contract/android-wire.test.ts` checks the server still accepts each one.
`app/src/test/resources/control/` does the same for the control channel: the box's `status*.json`, `ack-*.json`,
`log.json`, `log-done.json`, `crashes.json`, `update-ready.json`, `update-failed.json`, `update-unavailable.json` and the diagnostics body
`diagnostics.json` (written by the codec, dispatcher, log stream and diagnostics tests), and the server's
`command-<name>.json`, written by hand from the contract, which the tests parse.

## Layout

| Path | What |
| --- | --- |
| `wire/Bob2.kt`, `wire/Messages.kt` | BOB2 frames and control messages (`apps/api/src/voice/protocol.ts`) |
| `BoxMachine.kt` | pure state machine: (model, event) -> (model, effects) |
| `BoxController.kt` | runs the effects: socket, mic, speaker, storage |
| `audio/AudioIn.kt` | the one always-on 16 kHz mic stream (10 ms chunks) |
| `audio/TurnCapture.kt`, `audio/Endpointer.kt` | a turn's 100 ms audio_up frames, speech end and no-speech |
| `FollowUp.kt`, `audio/FollowUpListener.kt` | the follow-up window's policy (pure); its ear on the audio thread |
| `audio/WakeWord.kt`, `audio/WakeDetector.kt`, `audio/WakeFrontend.kt`, `cpp/` | the wake word, stage one (below) |
| `audio/Barge.kt` | the wake word's stricter cutoff while Bob speaks (barge-in, pure; below) |
| `audio/WakeVerifier.kt` | the wake word, stage two (below) |
| `audio/Speaker.kt`, `audio/Mp3Frames.kt` | streamed MP3 -> MediaCodec -> AudioTrack, flushed on barge-in |
| `audio/RingTone.kt` | a timer or alarm ringing: the boxes' cabin chime on RingDance's beat, looped until stopped (below) |
| `audio/Levels.kt`, `audio/PlayedLevels.kt` | loudness 0..1 and its follower; Bob's voice level at the frame being heard (pure) |
| `BoxVisuals.kt` | what Bob's body follows frame to frame (`BoxController.visuals`): the levels, the follow-up window, the wake |
| `net/DeviceLink.kt` | OkHttp WebSocket with the device token (the voice socket and the control socket) |
| `control/ControlService.kt` | the control channel's foreground service, process `:control` (above) |
| `control/ControlDispatcher.kt`, `control/ControlCodec.kt` | commands -> one ack each; the control wire (pure) |
| `control/Backoff.kt`, `control/StatusGate.kt`, `control/TokenFile.kt` | reconnect waits, when status goes up, the token read fresh (pure) |
| `control/ControlBridge.kt` | the service's selfie, screen and update-prompt hand-offs to Bob's screen |
| `control/LogStream.kt`, `control/Logcat.kt` | redaction, log batching and caps (pure); the one logcat child |
| `control/CrashLog.kt`, `control/Diagnostics.kt` | crash records (newest 10); the diagnostics bundle |
| `control/Updater.kt`, `control/UpdateHttp.kt`, `control/PackageUpdates.kt` | the update flow (pure); its HTTP; PackageManager and PackageInstaller |
| `control/InstallWindow.kt` | row 27.1's overnight rule: 02:00-05:00 local, idle, safe power, once per window (pure) |
| `access/BobAccessibilityService.kt`, `access/InstallerClick.kt` | D24's one service; row 27.1's installer clicker and its boot-bound 20 s gate (pure rule + the one file) |
| `net/DeviceHttp.kt` | the box's HTTP beside its sockets: the selfie, diagnostics and update check URLs and POST |
| `NightCalm.kt` | night calm and DND dim: when the backlight goes down, and how far (pure, thresholds named once) |
| `ui/BoxScreen.kt` | Bob's stage (`BoxView`): the Waveshare states on a landscape screen, his line and cards, the selfie overlay; framed by Bob OS |
| `os/Catalog.kt`, `os/OsModel.kt`, `os/OsMachine.kt`, `os/OsStore.kt` | Bob OS's navigation: the catalog of targets, the pure machine, its settings' saved line |
| `OsController.kt` | owns `OsModel`: taps, ticks and what the box reports in, effects out through `BoxController` |
| `ui/os/BobOs.kt`, `ui/os/Surfaces.kt`, `ui/os/Apps.kt` | Bob OS on screen: the strip, the home's tiles, Recents, the dock; the Timers, Settings and All apps screens |
| `ui/os/OsTokens.kt`, `ui/os/OsIcons.kt`, `ui/os/components/` | Bob OS's design system |
| `SelfieCamera.kt`, `SelfieUpload.kt` | the selfie: CameraX front camera and still JPEG; the 1 MiB fit and the POST (below) |
| `ui/WindowBrightness.kt` | holds the window's backlight at `NightCalm.brightness` (a scrim cannot dim an LCD) |
| `PortalSettings.kt` | the Settings app's way out to the Portal's own Settings |
| `HomeAliasReceiver.kt` | switches `.HomeAlias` on request from the shell (DUMP-guarded) |
| `DebugBus.kt`, `DebugDriver.kt` (`app/src/debug`) | adb drives Bob with no server, debug builds only (DUMP-guarded; `portal:shots`) |
| `ScreensaverGuard.kt` | keeps Meta's screensaver off while Bob is HOME |
| `scripts/portal.mjs` | `portal:install` (checked, keeps pairing; `--release` for frame measurements), `portal:provision` / `portal:restore` (Bob as HOME, reversible), `reboot` (timed, USB) |
| `scripts/os-shots.mjs`, `scripts/scenarios/` | `portal:shots`: scenarios driven with no server; shots, film, frame times, log; `walk` by hand |

## Follow-up window

After a voice turn (the wake word, or speech in a window after one) Bob keeps listening without the wake word: the
Cardputer's follow-up policy (`apps/cardputer/include/follow_up.h`, ported in `FollowUp.kt`) with the Portal's 8 s.

- It opens once the reply has played out (never while Bob speaks), after a 250 ms guard so the mic never hears his last
  word, and lasts 8 s. Only in Always awake without Do not disturb; a tapped turn has none and goes straight back to
  Ready (the 8 s reply hold is gone; the screen times its own caption).
- `FollowUpListener` hears it on the audio thread: the endpointer's speech start (250 ms of voice) opens the next turn,
  with the onset and 300 ms before it as pre-roll (never reaching back into the guard); a voiced run still short of
  that at the deadline gets 300 ms more. Nothing is sent until then.
- The turn goes out as every turn does (the Cardputer's too): `turn_start` with `assistant_name`, no chime. The server
  needs no follow-up flag; the device's active conversation carries on. A turn from the window (speech, a tap or the
  wake word) sends `cancel` for the reply's turn first: the server saves the reply after `status idle`, refuses
  `turn_start` until it has, and sends nothing when it is done, but its `cancel` waits for that save and it takes
  messages in order, so the turn and its audio are taken the moment the server is ready.
- At most two follow-ups per wake word, and none after a turn that failed or that the server heard as nothing (an
  empty `heard`), so a TV cannot keep answering Bob. A tap or the wake word in the window starts a turn as at Ready.
- Logs: `followup open ms=8000`, `followup turn preroll_ms=<ms>`, `followup closed reason=<r>`: `silence`, `tap`,
  `wake`, `new_turn` (speech started the turn), or the box's own `disconnect`, `mode` (DND or push-to-talk from the
  web) and `ended` (an error, a selfie or an update took over). The state lines read `Speaking -> Reply`, then
  `Reply -> Listening` or `Reply -> Ready`.

## What Bob's body follows (`BoxVisuals`)

`BoxController.visuals` is one small snapshot the screen reads in its draw phase: the follow-up window's end
(`followUpUntil`, above), the wake (`wakeCandidateAt` when stage one hears "Hey Bob" and Bob could take it, for an ear
prick before the ~130 ms check; `wakeAckAt` when the check passes and the turn starts, for the perk; a rejected
candidate gets no ack), and two levels, both 0..1 on one loudness scale
(−45 dBFS and below 0, −10 dBFS and above 1, soft at both ends) and smoothed, and both 0 when nothing is heard:
`micLevel` from every 10 ms of the mic while Bob listens (attack 50 ms, release 200 ms), and `speakLevel`, Bob's voice
as it is heard (attack 30 ms, release 120 ms). The speaker records each 20 ms window's loudness by its frames as they
are written to the AudioTrack, and a small thread reads it back about 60 times a second at the track's audible frame
(its timestamp, moved on by the clock), so the talk motion no longer runs the track's ~0.5 s buffer ahead of the voice.
Each reply logs how far ahead that was: `speaker lead_ms=<mean while streaming> max_ms=<max>`. The same thread says how
much of his voice has been heard (`heardMs`, to the audible frame; a starved track stops where its audio ran out, so a
stall adds nothing): the captions follow it, since a streamed reply's words land after he began, sometimes after a gap.

## Selfie

"Bob, take a selfie": the agent's tool sends `selfie` (payload `selfie_id`, `countdown_s`, `preview_s`; hello carries the
`selfie` cap). Bob finishes speaking first (the selfie waits through the reply, or starts at once at Ready), then:

1. CAMERA, asked for on the first selfie only (provision never grants it). No grant: a kind caption for 3 s, no photo.
2. A full-screen live, mirrored front-camera preview (the front camera with the lowest id: `0`, the free 1280x720 one, on
   a Portal Go; `1` is held by Meta's aiservice) with a big 3, 2, 1. A tap cancels; the wake word sleeps through it.
   CameraX starts with the cameras its first check finds (`SelfieCamera.cameraXConfig`, handed over by `BobApp`): a
   Portal says it has a back camera but shows an app only camera `0`, and CameraX's default retried that for 6 s, past
   the countdown. It sees every camera: limited to front cameras, it drops `0` whenever `1` reads as front.
3. One JPEG, not mirrored, at about 1280x720 (preview too; else the closest size), and the camera is released; a shot
   not back within 8 s ends the selfie kindly. It is sent as is when upright and at most 1 MiB, else turned and
   re-encoded until it fits: `POST /v2/device/selfie/<id>` on the socket's origin (`wss` -> `https`), the device token,
   one retry on no answer or a 5xx.
4. The photo for `preview_s` with "Saved to Photos!" (201) or a gentle failure, then Ready. A selfie not started within
   the server's 120 s is dropped; so is a pending one when a new turn starts.

Logs (`npm run logs`): `selfie pending`, `selfie countdown camera=<id>`, `selfie captured bytes= w= h=`,
`selfie upload status= ms=`, `selfie dropped reason=<permission|tap|new_turn|expired|stopped|camera|busy>`,
`selfie camera init failed cause=<class>` (CameraX did not start: the selfie ends with the camera caption).

## Timer ring

A timer or alarm going off reaches the box as `announce` with `ring: true` and no audio
(`apps/api/src/workflows/workflow-timer-ring.ts`). Hello carries the `announce` cap, though the server sends announcements
to every ready device that is not in Do not disturb. The Portal rings it as the other Bob boxes do:

- Once Bob is free (Ready, the follow-up window or an error; never over a turn or a selfie on screen), the ringing card
  stands beside him: "Pasta timer done" (an alarm by its name), the TimerRing full at 0:00 and swelling on each note, and
  Stop. Bob dances to it (RingDance), at Ready: a ring keeps night calm away and lights a screen the companion app turned
  off. One that lands mid-turn waits for the reply and takes the follow-up window's place.
- The sound is the boxes' cabin chime (`apps/cardputer/include/ring_policy.h`, classic): the timer's D5 B4 D5 going
  down, the alarm's going up, one note every three of RingDance's 400 ms beats, then quiet to the end of a 6 s cycle so
  the wake word is heard. It plays on Bob's voice stream, so his volume and mute are its volume and mute. Do not disturb
  or mute coming on never holds a ring already on the box (a timer the person set is wanted): as on the Cardputer, DND
  quiets only the wake chime (the server holds new announcements), and mute or volume 0 only the sound.
- A tap anywhere (Stop, Bob, the ground) stops it: `announce_ack` with `dismissed`. A tap within 400 ms of a ring
  starting or stopping is the same touch: a double tap on Stop stops one ring, never the next one too, and starts no turn
  after the last. The wake word stops it too, then listens (the Waveshare's barge-in). The ring can mask the "hey" for
  the wake word's second stage, so a hit that stage rejects still stops it (`dismissed`), but starts no turn: a false
  one can only stop a ring. With nobody there it stops after 30 s (`ring_seconds`' default) with `missed`, and Bob says
  "Your Pasta timer went off" under him for 5 minutes. Another missed while that line is up joins it, the first by its
  name and the rest counted ("Your Pasta timer and 1 more went off").
- Two at once ring one after the other. The server replays an unacked one on a reconnect: one ringing is not rung twice,
  and one stopped while the socket was down is acked again. One whose `expires_at` (a timer's 15 minutes) passes while it
  waits on the box, behind a long turn or the rings before it, never rings: it is acked `missed` and joins the missed
  line. The server sends only live ones and the box has no offset to its clock, so one that already reads as expired on
  arrival means the box's clock runs ahead: it rings, with no expiry. Reminders and notices (the web's Speaker test too)
  are not the Portal's yet: they are left unacked for the boxes that show them.

Logs: `announce kind=<kind> ring=<b> rings=<n>`, `ring started alarm=<b>`,
`ring stopped reason=<tap|wake|missed|stopped|expired> ms=<ms>` (expired never rang: 0 ms); and, should the speaker
refuse it, `ring sound failed: <class>` (no sound, the card and the dance still ring) or `ring loop refused` (one 6 s
cycle, then quiet).

## Wake word

The Waveshare's microWakeWord pipeline, unchanged: TensorFlow's microfrontend (vendored C in `app/src/main/cpp`, built
with the NDK, the firmware's exact settings and int8 quantisation) feeds the model on TensorFlow Lite, and
`WakeDetector` applies ESPHome's rule (5-probability window sum > cutoff x 5, 102-slice cooldown).

- **Hey Bob** is used when `data/wake-test/hey_bob.tflite` (git-ignored, private tests only, reuse rights unclear)
  exists at build time, or `-PbobWakeModel=<path>`. Never commit it.
- Otherwise the build falls back to the Apache-2.0 **Alexa** model from `apps/cardputer/lib/wake_models`.
- Armed in Ready, the follow-up window and Error, and while Bob speaks; not while he thinks, nor while he listens except
  to a follow-up turn (a "Hey Bob" there starts the count over). A wake chimes and starts a turn with 300 ms of audio
  from before the detection.
- **Barge-in** (row 30, the Waveshare's `apps/cardputer/include/barge_policy.h`, ported in `audio/Barge.kt`): while
  Bob speaks (Always awake, mic on, no selfie waiting) the window must pass a stricter cutoff, half the headroom left
  below 255 (Hey Bob 247 -> 251, Alexa 229 -> 242), and the check still runs: the model saturates on near-misses, so
  the check, more than the cutoff, keeps his own voice from stopping him. A verified one stops him as a tap over him
  does (silence and `cancel`), then listens as a wake at rest does (the chime and a new conversation). The mic stream
  carries the platform's echo canceller where one attaches: `mic on source=<n> effects=<n> aec=<state>`, the state
  `attached`, `available` (the platform has one that did not attach) or `none`. Logs: each stage-one hit over his
  voice `barge aec=<state> score=<window mean, rounded up> threshold=<stricter cutoff>`, then the check's
  `wake verify` and `wake word heard` lines; a barge reads `state Speaking -> Listening`. A driven `wake` (the debug
  driver's) counts as sure, so it barges too.
- **Second stage** (`WakeVerifier`): stage one alone also fires on "Hey Rob" and "I bought a new bowl", at cutoff 247
  and 251 alike (the model saturates at 255). Each hit is re-checked by Vosk's offline recogniser on the 1.6 s behind it,
  restricted to a grammar of the phrase and its decoys; only "hey bob" (or "hey bobby") passes (over a ring a rejected
  hit still stops the ring: Timer ring, above). ~140 ms on a Portal Go.
  The model is Vosk's small English model (Apache-2.0), git-ignored at `data/vosk/vosk-model-small-en-us-0.15`
  (unzip `https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip` there); builds without it run stage one only.
  Bob unpacks it once into `files/vosk-<key>`, the key from its files' paths and sizes, so a build with another model
  unpacks afresh (a debug build's versionCode is always 1) and any other model's folder is deleted.
- Measured on a Portal Go 2026-11-25 with the Mac's "Samantha" voice from ~1 m, both stages: "Hey Bob" and "Hey Bobby"
  4/4 woke; "I bought a new bowl" x2 and "Hey Rob" x2 rejected by stage two; "The weather is nice today" and "Bob is here"
  never reach stage two. Stage one alone had woken "Hey Bob" 15/15 over three earlier runs.
- Debug builds take tuning from adb only (a receiver guarded by `android.permission.DUMP`, which no other app holds):
  `adb shell am broadcast -a org.openbob.box.DEBUG_KNOBS -n org.openbob.box/.DebugKnobs --ei wake_cutoff 251 --ei mic_source 1`
  (`wake_cutoff 0` = the model's own), applied on the next launch.

Build tools for the native part: `sdkmanager "ndk;27.2.12479018" "cmake;3.22.1"`.
