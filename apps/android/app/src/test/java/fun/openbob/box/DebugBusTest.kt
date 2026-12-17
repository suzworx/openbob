package `fun`.openbob.box

import android.content.SharedPreferences
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.ui.os.QsSheetMap
import `fun`.openbob.box.ui.os.QsSheetMap.has
import `fun`.openbob.box.ui.os.UndoBannerMap
import `fun`.openbob.box.os.EdgeCommit
import `fun`.openbob.box.os.EdgeDrag
import `fun`.openbob.box.os.EdgeGestures
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Sum
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.cardFor
import `fun`.openbob.box.ui.chromeFor
import `fun`.openbob.box.ui.dockLift
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.RECENT_H
import `fun`.openbob.box.ui.os.RECENT_W
import `fun`.openbob.box.ui.os.components.DOCK_ITEM_W
import `fun`.openbob.box.ui.os.PADLOCK_X
import `fun`.openbob.box.ui.os.components.GateKey
import `fun`.openbob.box.ui.os.components.GatePad
import `fun`.openbob.box.ui.os.components.TITLE_ROW_H
import `fun`.openbob.box.ui.os.restSpot
import `fun`.openbob.box.ui.os.shellForward
import `fun`.openbob.box.ui.spotFor
import `fun`.openbob.box.ui.tapReaches
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.OsReport
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The adb driver's way into Bob (DebugBus), and os-shots' scenarios run through the real machine. */
class DebugBusTest {
    private val driven = mutableListOf<BoxEvent>()
    private val commands = mutableListOf<String>()

    @After
    fun unregister() {
        DebugBus.box = null
        DebugBus.os = null
        DebugBus.model = null
    }

    /** portal:local's `pair` reads the code Bob shows, and nothing at any other screen or before Bob starts. */
    @Test
    fun thePairingCodeIsTheOneBobShowsAndNothingElse() {
        assertNull(DebugBus.pairCode())
        val showing = BoxModel(screen = Screen.Pairing("ABCD-2345", "https://heybob.xyz/pair"))
        DebugBus.model = { showing }
        assertEquals("ABCD-2345", DebugBus.pairCode())
        assertNull(DebugBus.pairCode(showing.copy(screen = Screen.Pairing(null, null))))
        assertNull(DebugBus.pairCode(BoxModel()))
    }

    @Test
    fun eachEventNameDrivesItsEventAndTheNamesAreTheOnesOsShotsSends() {
        DebugBus.box = { driven += it }
        assertEquals(listOf("tap", "wake", "speech_end", "no_speech", "playback_drained", "brighten", "socket_open", "socket_closed"),
            DebugBus.EVENTS.keys.toList())
        for (name in DebugBus.EVENTS.keys) assertNull(DebugBus.drive(null, name, null))
        assertEquals(listOf(BoxEvent.Tap, BoxEvent.Wake(), BoxEvent.SpeechEnded, BoxEvent.NoSpeech, BoxEvent.PlaybackDrained,
            BoxEvent.Brighten, BoxEvent.SocketOpened, BoxEvent.SocketClosed()), driven)
    }

    @Test
    fun aServerMessageArrivesAsIfTheSocketBroughtIt() {
        DebugBus.box = { driven += it }
        assertNull(DebugBus.drive("""{"type":"welcome","payload":{"assistant_name":true,"device":{"name":"Bob"}}}""", null, null))
        assertEquals(listOf(BoxEvent.Message(Server.Welcome(assistantName = true, deviceName = "Bob"))), driven)
    }

    @Test
    fun whatBobCannotTakeIsRefusedWithWhyAndNothingHappens() {
        DebugBus.box = { driven += it }
        val refused = listOf(
            DebugBus.drive("not json", null, null),
            DebugBus.drive("""{"payload":{}}""", null, null),
            DebugBus.drive("""{"type":"no_such_message"}""", null, null),
            DebugBus.drive("""{"type":"selfie","payload":{"selfie_id":"not-a-selfie-id"}}""", null, null),
            DebugBus.drive(null, "dance", null),
            DebugBus.drive(null, null, null),
            DebugBus.drive("""{"type":"welcome"}""", "tap", null),
        )
        refused.forEach { assertNotNull(it) }
        assertTrue(refused[2].orEmpty().contains("no_such_message"))
        assertTrue(refused[4].orEmpty().contains("speech_end"))
        assertEquals(emptyList<BoxEvent>(), driven)
        DebugBus.box = null
        assertEquals("Bob is not started", DebugBus.drive(null, "tap", null))
    }

    @Test
    fun osCommandsWaitForTheShellToRegisterAndNeverReachBob() {
        DebugBus.box = { driven += it }
        assertEquals("no Bob OS shell is registered", DebugBus.drive(null, null, "go:home"))
        DebugBus.os = { commands += it; null }
        assertNull(DebugBus.drive(null, null, "go:app:time:timers"))
        assertEquals(listOf("go:app:time:timers"), commands)
        assertEquals(emptyList<BoxEvent>(), driven)
    }

    /** The shell says why it cannot take a command, and adb's broadcast result carries that. */
    @Test
    fun anOsCommandTheShellRefusesComesBackWithWhy() {
        val os = OsController(load = { null }, save = {}, setBox = { _, _, _ -> })
        DebugBus.os = os::command
        assertNull(DebugBus.drive(null, null, "go app:time:timers"))
        assertEquals("unknown target app:teleport", DebugBus.drive(null, null, "go app:teleport"))
        assertEquals("unknown os command dance: go <target> [value] or back", DebugBus.drive(null, null, "dance"))
    }

    /** BoxController skips what the bus holds while driven: a sample device_control changes Bob in memory only. */
    @Test
    fun aDrivenDeviceControlChangesBobInMemoryOnlyNoSettingsSaveNoSystemVolume() {
        val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef")
        var model = BoxModel()
        val effects = mutableListOf<Effect>()
        DebugBus.box = { event -> machine.step(model, event, 1_800_000_000_000L).let { model = it.model; effects += it.effects } }
        assertNull(DebugBus.drive("""{"type":"welcome","payload":{"assistant_name":true}}""", null, null))
        effects.clear()
        assertNull(DebugBus.drive("""{"type":"device_control","payload":{"volume":7,"muted":true}}""", null, null))
        assertEquals(7 to true, model.settings.volume to model.settings.muted)
        assertTrue("$effects", effects.any { it is Effect.StoreSettings } && effects.any { it is Effect.ApplyAudio })
        val carriedOut = effects.filterNot(DebugBus::heldWhileDriven)
        assertTrue("$carriedOut", carriedOut.none { it is Effect.StoreSettings || it is Effect.ApplyAudio })
        assertTrue(listOf(Effect.StoreToken("t"), Effect.ForgetToken, Effect.StorePairing(StoredPairing("p", "KRTV-MBQZ", null, 1))).all(DebugBus::heldWhileDriven))
    }

    /**
     * A scenario marked "hardware" moves the real speaker (rows 5.1, 5.5): the knob releases ApplyAudio only, never the
     * saves, and runs out as the link's does.
     */
    @Test
    fun theRealAudioKnobReleasesOnlyTheSpeakerUntilItRunsOut() {
        val now = 1_800_000_000_000L
        assertFalse(DebugBus.realAudio(Prefs(emptyMap()), now))
        val on = Prefs(mapOf(DebugBus.KEY_REAL_AUDIO_UNTIL to now + DebugBus.LINK_OFF_MAX_MS))
        assertTrue(DebugBus.realAudio(on, now))
        assertFalse(DebugBus.realAudio(on, now + DebugBus.LINK_OFF_MAX_MS))
        assertTrue(DebugBus.heldWhileDriven(Effect.ApplyAudio(4, false)))
        assertFalse(DebugBus.heldWhileDriven(Effect.ApplyAudio(4, false), realAudio = true))
        val saves = listOf(Effect.StoreToken("t"), Effect.ForgetToken, Effect.StorePairing(StoredPairing("p", "KRTV-MBQZ", null, 1)), Effect.StoreSettings(DeviceSettings()))
        assertTrue("saves stay held", saves.all { DebugBus.heldWhileDriven(it, realAudio = true) })
    }

    @Test
    fun theLinkIsOffOnlyUntilTheKnobRunsOut() {
        val now = 1_800_000_000_000L
        assertFalse(DebugBus.linkOff(Prefs(emptyMap()), now))
        val off = Prefs(mapOf(DebugBus.KEY_LINK_OFF_UNTIL to now + DebugBus.LINK_OFF_MAX_MS))
        assertTrue(DebugBus.linkOff(off, now))
        assertFalse(DebugBus.linkOff(off, now + DebugBus.LINK_OFF_MAX_MS))
    }

    @Test
    fun theDriverAnswersOnlyAdbAndShipsOnlyInDebugBuilds() {
        val debug = File("src/debug/AndroidManifest.xml").readText()
        val receiver = Regex("""<receiver\s+android:name="\.DebugDriver"[\s\S]*?</receiver>""").find(debug)?.value.orEmpty()
        assertTrue(receiver, receiver.contains("""android:permission="android.permission.DUMP""""))
        assertTrue(receiver, receiver.contains("""<action android:name="fun.openbob.box.DEBUG_DRIVE" />"""))
        assertFalse(File("src/main/AndroidManifest.xml").readText().contains("DebugDriver"))
    }

    /**
     * Every scenario's driven steps are taken, and each of today's states is on the machines at its shot: the device run
     * shows the same models (the speaker's own drain on playback_end is the scenario's playback_drained here). A scenario's
     * taps land where the shell lays its targets out ([Played.touch]), so a scenario that taps beside its target fails here.
     */
    @Test
    fun everyScenarioReachesTheStateItsShotNames() {
        val shots = File("../scripts/scenarios").listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }
            .flatMap { file -> play(file).map { (shot, at) -> "${file.nameWithoutExtension}/$shot" to at } }.toMap()
        val home = listOf<Surface>(Surface.Home)
        val expected: Map<String, (At) -> Boolean> = mapOf(
            "ready/ready" to { at -> at.box.screen == Screen.Ready && at.box.ringing == null && at.os.stack == home && !at.forward },
            "listening/listening" to { at -> at.box.screen == Screen.Listening && at.forward },
            "thinking/thinking" to { at -> at.box.screen == Screen.Thinking },
            "speaking/speaking" to { at -> at.box.screen == Screen.Speaking && at.box.reply.isNotBlank() },
            "reply-hold/reply-hold" to { at -> at.box.screen is Screen.Reply },
            "timer-ring/timer-ring" to { at -> at.box.screen == Screen.Ready && at.box.ringing?.title == "Pasta" && at.forward },
            "timer-ring/timer-stopped" to { at -> at.box.screen == Screen.Ready && at.box.ringing == null },
            "offline/offline" to { at -> at.box.screen is Screen.Offline },
            // Rows 2.1/17: the socket drop leaves the cached show on top, playing under its banner (the shell keeps its surface).
            "offline-slideshow/socket-lost" to { at ->
                at.box.screen is Screen.Offline && at.os.top == Surface.Ambient && !at.forward
            },
            "pairing/pairing" to { at -> (at.box.screen as? Screen.Pairing)?.userCode == "TEST-CODE" && at.forward },
            // A step past the code to an app; a touch on Bob brings it back, and Home never hides it.
            "pairing/stepped-past" to { at -> at.os.top == Surface.App("app:time:timers") && !at.forward },
            "pairing/code-again" to { at -> at.box.screen is Screen.Pairing && at.forward },
            "pairing/home-keeps-the-code" to { at -> at.box.screen is Screen.Pairing && at.os.stack == home && at.forward },
            // Bob OS: the home, a tap beside Bob and on him.
            "os-home/home" to { at -> at.box.screen == Screen.Ready && at.os.stack == home && !at.forward },
            // Android's Back at home goes nowhere: Bob is the home.
            "os-home/back-at-home" to { at -> at.box.screen == Screen.Ready && at.os.stack == home && !at.forward },
            "os-home/home-timer" to { at -> at.box.timers.map { it.label } == listOf("Pasta") && !at.forward },
            "os-home/tap-beside-bob" to { at -> at.box.screen == Screen.Ready && at.os.stack == home },
            "os-home/tap-on-bob" to { at -> at.box.screen == Screen.Listening && at.forward },
            "os-home/home-again" to { at -> at.box.screen == Screen.Ready && at.box.lastNotice == null && !at.forward },
            // Opening apps: a tile, the Back chevron, a go, the dock's Home.
            "os-open-app/timers" to { at -> at.os.top == Surface.App("app:time:timers") && at.box.timers.size == 2 },
            "os-open-app/back-home" to { at -> at.os.stack == home },
            "os-open-app/settings" to { at -> at.os.top == Surface.App("app:settings") && at.os.unlocked },
            "os-open-app/home" to { at -> at.os.stack == home && at.os.recents == listOf("app:settings", "app:time:timers") },
            // Recents: the dock's button, a card, its X.
            "os-recents/recents" to { at -> at.os.top == Surface.Recents && at.os.recents == listOf("app:settings", "app:time:timers") },
            "os-recents/switched" to { at -> at.os.top == Surface.App("app:time:timers") },
            "os-recents/closed-one" to { at -> at.os.top == Surface.Recents && at.os.recents == listOf("app:settings") },
            "os-recents/empty" to { at -> at.os.top == Surface.Recents && at.os.recents.isEmpty() },
            "os-recents/home" to { at -> at.os.stack == home },
            // The grown-up gate as a child meets it: whatever he taps, nothing opens and home is home; the rest stays his.
            "os-gate-kid/tile-asks" to { at -> at.os.gate?.sum == Sum(7, 4) && at.os.stack == home },
            "os-gate-kid/tile-nothing-opened" to { at -> kept(at) && at.os.stack == home },
            "os-gate-kid/pin-asks" to { at -> at.os.gate?.sum == Sum(6, 7) && at.os.stack == home },
            "os-gate-kid/pin-nothing-opened" to { at -> kept(at) && at.os.stack == home },
            "os-gate-kid/all-apps-asks" to { at -> at.os.gate?.sum == Sum(9, 7) && at.os.top == Surface.App("app:apps") },
            "os-gate-kid/all-apps-nothing-opened" to { at -> kept(at) && at.os.top == Surface.App("app:apps") },
            "os-gate-kid/beside-nothing-opened" to { at -> kept(at) && at.os.stack == home && at.os.lastSum == Sum(8, 9) },
            "os-gate-kid/mash-nothing-opened" to { at -> kept(at) && at.os.stack == home && at.os.lastSum == Sum(7, 7) && at.box.screen == Screen.Ready },
            "os-gate-kid/hold-asks" to { at -> at.os.gate?.let { it.target == "unpin" && it.value == "app:time:timers" && it.sum == Sum(8, 9) } == true &&
                at.os.pins == OsSettings.DEFAULT_PINS && at.os.stack == home },
            "os-gate-kid/hold-nothing-changed" to { at -> kept(at) && at.os.pins == OsSettings.DEFAULT_PINS && at.os.stack == home },
            "os-gate-kid/timers-open" to { at -> kept(at) && at.os.top == Surface.App("app:time:timers") },
            "os-gate-kid/bob-listens" to { at -> at.box.screen == Screen.Listening && at.forward },
            "os-gate-kid/after" to { at -> kept(at) && at.box.screen == Screen.Ready },
            // And as an adult does: two taps, Settings, the padlock; no sum while unlocked; the padlock locks; it asks again.
            "os-gate-adult/asks" to { at -> at.os.gate?.sum == Sum(7, 4) && !at.os.unlocked },
            "os-gate-adult/one-digit" to { at -> at.os.gate?.typed == "2" && at.os.stack == home },
            "os-gate-adult/settings-open" to { at -> at.os.gate == null && at.os.unlocked && at.os.top == Surface.App("app:settings") },
            "os-gate-adult/home-unlocked" to { at -> at.os.unlocked && at.os.stack == home },
            "os-gate-adult/settings-again" to { at -> at.os.gate == null && at.os.unlocked && at.os.top == Surface.App("app:settings") },
            "os-gate-adult/locked-home" to { at -> kept(at) && at.os.stack == home },
            "os-gate-adult/asks-again" to { at -> at.os.gate?.sum == Sum(6, 7) && at.os.stack == home },
            "os-gate-adult/home" to { at -> kept(at) && at.os.stack == home },
            // Quick settings (S2a): open by the strip and the top swipe, everyone's rows, closed every way.
            "os-quick-settings/home" to { at -> at.os.stack == home && !at.os.quickSettings },
            "os-quick-settings/open-by-strip" to { at -> at.os.quickSettings && at.os.gate == null },
            "os-quick-settings/closed-by-x" to { at -> !at.os.quickSettings && at.os.stack == home },
            "os-quick-settings/open-by-swipe" to { at -> at.os.quickSettings },
            "os-quick-settings/volume-brightness" to { at -> at.os.volume == 3 && at.os.brightness == 38 && at.os.gate == null },
            "os-quick-settings/dnd-15" to { at -> at.os.quickSettings && at.os.dndUntilMs - at.now in 14 * 60_000L..15 * 60_000L },
            "os-quick-settings/closed-by-back" to { at -> !at.os.quickSettings && at.os.dnd && at.os.stack == home },
            "os-quick-settings/closed-by-outside" to { at -> !at.os.quickSettings },
            "os-quick-settings/open-over-timers" to { at -> at.os.quickSettings && at.os.top == Surface.App("app:time:timers") },
            "os-quick-settings/closed-by-home" to { at -> !at.os.quickSettings && at.os.stack == home },
            "os-quick-settings/dnd-off" to { at -> at.os.quickSettings && !at.os.dnd },
            "os-quick-settings/end" to { at -> !at.os.quickSettings && at.os.gate == null && !at.os.unlocked },
            // Privacy and the mic, as an adult and then as a child: the box itself (its ears, its camera) follows.
            "os-privacy/home-mic-live" to { at -> at.os.micOn && !at.box.micOff },
            "os-privacy/mic-asks" to { at -> at.os.gate?.let { it.target == "qs:mic" && it.sum == Sum(7, 4) } == true && !at.box.micOff },
            "os-privacy/mic-off-sheet" to { at -> at.os.unlocked && at.os.mode == Mode.MIC_OFF && at.box.micOff && at.os.quickSettings },
            "os-privacy/mic-off-home" to { at -> at.box.micOff && !at.os.quickSettings },
            "os-privacy/tap-refused" to { at -> at.box.screen == Screen.Ready && at.box.lastNotice == BoxMachine.MIC_OFF && at.forward },
            "os-privacy/mic-on-sheet" to { at -> at.os.micOn && !at.box.micOff && at.os.gate == null },
            "os-privacy/mic-on-home" to { at -> !at.box.micOff && at.box.lastNotice == OsMachine.SAY_HANDS_FREE && at.forward },
            "os-privacy/privacy-on-sheet" to { at -> at.os.privacy && at.box.micOff && at.box.cameraOff },
            "os-privacy/privacy-on-home" to { at -> at.os.privacy && !at.os.quickSettings },
            "os-privacy/privacy-confirm" to { at -> at.os.confirm?.target == "privacy" && at.os.privacy },
            "os-privacy/privacy-kept" to { at -> at.os.confirm == null && at.os.privacy && at.box.micOff },
            "os-privacy/privacy-off-sheet" to { at -> !at.os.privacy && !at.box.micOff && !at.box.cameraOff },
            "os-privacy/locked-home" to { at -> !at.os.unlocked && at.os.stack == home },
            "os-privacy/child-mic-asks" to { at -> at.os.gate?.target == "qs:mic" },
            "os-privacy/child-camera-asks" to { at -> at.os.gate?.target == "qs:camera" },
            "os-privacy/child-privacy-asks" to { at -> at.os.gate?.target == "privacy" },
            "os-privacy/child-mode-asks" to { at -> at.os.gate?.let { it.target == "mode" && it.value == "silent" } == true },
            "os-privacy/child-wifi-asks" to { at -> at.os.gate?.target == "qs:wifi" },
            "os-privacy/child-nothing-changed" to { at -> at.os.gate == null && !at.os.unlocked && at.os.quickSettings && at.os.micOn &&
                at.os.cameraOn && !at.os.privacy && at.os.mode == Mode.HANDS_FREE && !at.box.micOff && !at.box.cameraOff && !at.box.silent },
            // Guest mode (owner requirement 26): an adult starts it (the sum, the confirm), a child cannot leave it or reach
            // the household's things, an adult ends it. The box says guest in device_state throughout (welcome: os_settings).
            "os-guest/household-home" to { at -> at.os.guest == null && at.box.osSettings && at.box.osReport?.guest == false },
            "os-guest/household-sheet" to { at -> at.os.quickSettings && at.os.guest == null },
            "os-guest/guest-asks" to { at -> at.os.gate?.let { it.target == "guest" && it.sum == Sum(7, 4) } == true && at.os.guest == null },
            "os-guest/guest-confirm" to { at -> at.os.confirm?.target == "guest" && at.os.guest == null },
            "os-guest/guest-home" to { at -> at.os.guest == "" && !at.os.quickSettings && at.os.stack == home && at.os.tiles == listOf("app:time:timers", "app:media:gallery") &&
                at.os.dock == listOf("app:time:timers") && at.box.osReport?.guest == true && !at.os.unlocked },
            "os-guest/guest-locked" to { at -> !at.os.unlocked && at.os.guest == "" },
            "os-guest/child-no-settings" to { at -> at.os.stack == home && at.os.gate == null && at.os.guest == "" },
            "os-guest/guest-sheet" to { at -> at.os.quickSettings && at.os.guest == "" },
            "os-guest/child-end-asks" to { at -> at.os.gate?.let { it.target == "guest" && it.value == "off" && it.sum == Sum(6, 7) } == true },
            "os-guest/child-still-guest" to { at -> at.os.gate == null && at.os.guest == "" && at.os.quickSettings && at.box.osReport?.guest == true },
            "os-guest/end-confirm" to { at -> at.os.confirm?.let { it.target == "guest" && it.value == "off" } == true && at.os.guest == "" },
            "os-guest/household-back" to { at -> at.os.guest == null && !at.os.quickSettings && at.os.dock == OsSettings.DEFAULT_PINS &&
                at.box.osReport?.guest == false },
            // Phase A (the lead runs each on the Portal).
            "phase-a-4.1/unpin-asks" to { at -> at.os.gate?.let { it.target == "unpin" && it.value == "app:time:timers" && it.sum == Sum(7, 4) } == true },
            "phase-a-4.1/undo-banner" to { at -> at.os.undo?.app == "app:time:timers" && "app:time:timers" !in at.os.dock },
            "phase-a-4.1/undone" to { at -> at.os.undo == null && at.os.dock == OsSettings.DEFAULT_PINS },
            "phase-a-4.1/undo-again" to { at -> at.os.undo?.app == "app:time:timers" && at.os.gate == null },
            "phase-a-4.1/undo-gone" to { at -> at.os.undo == null && "app:time:timers" !in at.os.dock },
            "phase-a-4.1/pinned-again" to { at -> "app:time:timers" in at.os.dock },
            "phase-a-4.2/listening-in-app" to { at -> at.box.screen == Screen.Listening && at.forward && at.os.top == Surface.App("app:time:timers") &&
                chromeFor(at.forward, calm = false, camera = false, ringing = false, sheet = false, blank = false).dock },
            "phase-a-4.2/recents" to { at -> at.os.top == Surface.Recents },
            "phase-a-4.2/quick-settings-home" to { at -> at.os.quickSettings },
            "phase-a-4.2/home" to { at -> at.os.stack == home && !at.os.quickSettings },
            "phase-a-5.1/volume-3" to { at -> at.os.volume == 3 && at.os.quickSettings },
            "phase-a-5.1/volume-8" to { at -> at.os.volume == 8 },
            "phase-a-5.1/brightness-20" to { at -> at.os.brightness == 20 },
            "phase-a-5.1/brightness-auto" to { at -> at.os.brightness == null },
            "phase-a-5.4/wifi-asks" to { at -> at.os.gate?.target == "qs:wifi" },
            "phase-a-5.5/dnd-15-sheet" to { at -> at.os.dndUntilMs in at.now + 14 * 60_000..at.now + 15 * 60_000 && at.box.settings.dnd },
            "phase-a-5.5/dnd-strip" to { at -> at.os.dnd && !at.os.quickSettings },
            "phase-a-5.5/dnd-off-sheet" to { at -> !at.os.dnd && !at.box.settings.dnd },
            "phase-a-5.6/privacy-on-home" to { at -> at.os.privacy && !at.os.micOn && !at.os.cameraOn && at.box.cameraOff },
            "phase-a-5.6/camera-refused" to { at -> at.box.lastNotice == BoxMachine.SELFIE_CAMERA_OFF && at.box.selfie == null },
            "phase-a-5.6/privacy-confirm" to { at -> at.os.confirm?.target == "privacy" },
            "phase-a-5.6/privacy-off" to { at -> !at.os.privacy && at.os.micOn && at.os.cameraOn },
            "phase-a-6.1/silent-asks" to { at -> at.os.gate?.let { it.target == "mode" && it.value == "silent" } == true },
            "phase-a-6.1/silent-chosen" to { at -> at.os.mode == Mode.SILENT && at.box.silent },
            "phase-a-6.1/silent-words" to { at -> at.box.silent && at.box.screen == Screen.Speaking && at.box.reply.isNotBlank() },
            "phase-a-6.1/ptt-chosen" to { at -> at.os.mode == Mode.PUSH_TO_TALK && at.box.settings.mode == DeviceMode.PTT && !at.box.silent },
            "phase-a-6.1/hands-free-again" to { at -> at.os.mode == Mode.HANDS_FREE && at.box.settings.mode == DeviceMode.WAKE },
            "phase-a-13.1/portal-asks" to { at -> at.os.gate?.target == Catalog.PORTAL },
            "phase-a-18/night-capped" to { at -> at.os.nightNow && at.box.night },
            "phase-a-18/night-wake-light" to { at -> at.box.screen == Screen.Listening && at.box.wakeAckAt > 0 && at.box.night },
            "phase-a-18/morning" to { at -> !at.os.nightNow && !at.box.night },
            "phase-a-18/day" to { at -> at.os.nightForced == false && !at.box.night && at.os.volume == 6 },
            "phase-a-18/settings-night-row" to { at -> at.os.top == Surface.App("app:settings") && at.os.nightForced == false },
        )
        assertEquals(expected.keys, shots.keys.intersect(expected.keys))
        for ((shot, check) in expected) {
            val at = shots.getValue(shot)
            assertTrue("$shot: ${at.box.screen} on ${at.os.stack} recents ${at.os.recents} forward=${at.forward} gate=${at.os.gate} unlocked=${at.os.unlocked} " +
                "last sum ${at.os.lastSum}", check(at))
        }
    }

    /**
     * One device_state per change, with the values it ended with: a web control of Bob OS's keys (applied by Bob OS inside
     * the step that answers it) and a do not disturb set on the box (its mode, then its end) each go up once.
     */
    @Test
    fun eachChangeGoesUpAsOneDeviceStateWithItsValues() {
        val played = Played()
        assertNull(DebugBus.drive("""{"type":"welcome","payload":{"assistant_name":true,"os_settings":true}}""", null, null))
        assertEquals(listOf(DeviceSettings() to OsReport(micOff = false, silent = false, dndUntilMs = null, guest = false)), played.sent)
        played.sent.clear()
        assertNull(DebugBus.drive("""{"type":"device_control","payload":{"mic_off":true,"silent":true}}""", null, null))
        // Silent from afar never opens the mic the same control shut.
        assertEquals(listOf(DeviceSettings() to OsReport(micOff = true, silent = false, dndUntilMs = null, guest = false)), played.sent)
        played.sent.clear()
        played.os.go("dnd", "15")
        val end = played.now + 15 * 60_000L
        assertEquals(listOf(DeviceSettings(dnd = true) to OsReport(micOff = true, silent = false, dndUntilMs = end, guest = false)), played.sent)
        played.sent.clear()
        assertNull(DebugBus.drive("""{"type":"device_control","payload":{"dnd":true,"dnd_until":null}}""", null, null))
        assertEquals(listOf(DeviceSettings(dnd = true) to OsReport(micOff = true, silent = false, dndUntilMs = null, guest = false)), played.sent)
    }

    /** Locked, no card up, and no grown-up app anywhere on the stack: the gate kept it out. */
    private fun kept(at: At): Boolean = at.os.gate == null && !at.os.unlocked && at.os.stack.none { it == Surface.App("app:settings") }

    /** What the box and the shell hold at a shot, and whether Bob has the floor. */
    private class At(val box: BoxModel, val os: OsModel, val forward: Boolean, val now: Long = 0)

    /** Runs one scenario's steps through DebugBus into the real machines (ticking through waits); what they hold at its shots. */
    private fun play(file: File): List<Pair<String, At>> {
        val played = Played()
        val shots = mutableListOf<Pair<String, At>>()
        for (step in Json.parseToJsonElement(file.readText()).jsonObject.getValue("steps").jsonArray.map { it.jsonObject }) {
            val (kind, value) = step.entries.single()
            when (kind) {
                "msg" -> assertNull(file.name, DebugBus.drive(value.toString(), null, null))
                "event" -> assertNull(file.name, DebugBus.drive(null, value.jsonPrimitive.content, null))
                "os" -> assertNull(file.name, DebugBus.drive(null, null, value.jsonPrimitive.content))
                "tap" -> value.jsonArray.map { it.jsonPrimitive.int }.let { (x, y) -> played.touch(x, y) }
                // A finger held in one place is a long-press; a drag on an edge commits through the shell's own rule
                // (E-4.3-c: EdgeGestures, on the Portal's 1280 x 800 at 1 px = 1 dp, no peek box in a scenario); any
                // other swipe is nothing here.
                "swipe" -> value.jsonArray.map { it.jsonPrimitive.int }.let { (x1, y1, x2, y2, ms) ->
                    if (x1 == x2 && y1 == y2 && ms >= LONG_PRESS_MS) played.hold(x1, y1)
                    else when (EdgeGestures.commit(EdgeDrag(x1.toFloat(), y1.toFloat(), x2.toFloat(), y2.toFloat(),
                        BobLayout.REF_W.toFloat(), BobLayout.REF_H.toFloat(), 1f))) {
                        EdgeCommit.QuickSettings -> played.os.go("qs", null, Source.GESTURE)
                        EdgeCommit.Back -> played.os.back(Source.GESTURE)
                        EdgeCommit.None -> Unit
                    }
                }
                // Android's Back, as BobOs hands it on.
                "key" -> if (value.jsonPrimitive.content == "BACK") played.os.back()
                "wait" -> played.pass(value.jsonPrimitive.long)
                "shot" -> shots += value.jsonPrimitive.content to At(played.box, played.os.model.value, played.forward, played.now)
                // Another app over Bob: nothing of his changes.
                "over" -> Unit
            }
        }
        return shots
    }

    /**
     * Bob and his shell as a scenario plays them: the real BoxMachine and OsController on DebugBus, the box's ticks through
     * the waits, and a finger put where the shell lays its targets out on the Portal's 1280 x 800 (1 px = 1 dp).
     */
    private class Played {
        private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef")
        var now = 1_800_000_000_000L
            private set
        var box = BoxModel()
            private set
        /** Each device_state the box sent, as BoxController reports it (one per change, through [ReportGate]). */
        val sent = ArrayList<Pair<DeviceSettings, OsReport?>>()
        private val reports = ReportGate { sent += box.settings to box.osReport }
        /** Set once [os] is built: its own construction tells the box its saved settings before it can follow the box. */
        private var following = false
        // Driven, as portal:shots runs him (the link off): the gate's sums are the pinned ones the scenarios answer.
        // Quick settings' switches and the box's own settings act on the box as MainActivity wires them (the Wi-Fi panel and
        // the window are not here).
        val os = OsController(load = { null }, save = {}, driven = { true }, now = { now },
            setBox = { v, mode, dnd -> on(BoxEvent.Message(Server.DeviceControl(volume = v, muted = if (v != null && v > 0) false else null,
                mode = DeviceMode.of(mode), dnd = dnd), own = true)) },
            switches = object : OsSwitches {
                override fun mic(on: Boolean) = this@Played.on(BoxEvent.MicAllowed(on))
                override fun camera(on: Boolean) = this@Played.on(BoxEvent.CameraAllowed(on))
                override fun silent(on: Boolean) = this@Played.on(BoxEvent.Silent(on))
                override fun say(text: String) = this@Played.on(BoxEvent.Notice(text))
                override fun osState(guest: Boolean, dndUntilMs: Long?, personality: Personality?) =
                    this@Played.on(BoxEvent.OsState(guest, dndUntilMs, personality))
                override fun night(cap: Int?, night: Boolean, hushed: Boolean) = this@Played.on(BoxEvent.Night(hushed))
                override fun together(block: () -> Unit) = reports.held(block)
            })
        val forward: Boolean get() = shellForward(os.model.value, box.moment(), os.aside.value)

        init {
            DebugBus.box = ::on
            DebugBus.os = os::command
            following = true
            os.box(box)
        }

        /** As BoxController.dispatch: the step, its reports and a web control of Bob OS's keys, then the shell follows. */
        private fun on(event: BoxEvent) {
            val step = machine.step(box, event, now)
            box = step.model
            for (effect in step.effects) when (effect) {
                is Effect.ReportState -> reports.report()
                is Effect.OsControl -> reports.answered {
                    effect.control.let { c -> os.fromWeb(c.micOff, c.silent, c.dndUntilMs, c.dnd) }
                }
                else -> Unit
            }
            if (following) os.box(box)
        }

        fun pass(ms: Long) {
            repeat((ms / TICK_MS).toInt()) {
                now += TICK_MS
                on(BoxEvent.Tick)
                os.tick(NOON)
            }
            now += ms % TICK_MS
        }

        /** A finger at ([x], [y]): the dock, the surface on top, or Bob where he stands; anywhere else it does nothing. */
        fun touch(x: Int, y: Int) {
            val shell = os.model.value
            // The gate's card is over everything: a key, the card itself (nothing), or beside it (it closes).
            if (shell.gate != null) {
                val card = GatePad.card(W, H)
                when (val key = GatePad.keyAt(x, y, W, H)) {
                    null -> if (x !in card[0] until card[2] || y !in card[1] until card[3]) os.gateClose()
                    GateKey.ERASE -> os.gateErase()
                    GateKey.CLOSE -> os.gateClose()
                    else -> os.gateDigit(key.digit)
                }
                return
            }
            // The Undo banner under the strip (the gallery's os-67): its Undo, its X; the rest of it takes the tap.
            if (shell.undo != null && UndoBannerMap.BANNER.has(x, y)) {
                if (UndoBannerMap.UNDO.has(x, y)) os.undoUnpin(true)
                else if (x >= UndoBannerMap.UNDO[2]) os.undoUnpin(false)
                return
            }
            // The confirm card is over the sheet: its Yes, else a no (its No, or a tap beside it).
            if (shell.confirm != null) {
                os.confirm(QsSheetMap.CONFIRM_YES.has(x, y))
                return
            }
            if (shell.quickSettings) {
                sheet(x, y, shell)
                return
            }
            val chrome = chromeFor(forward, calm = false, camera = false, ringing = box.ringing != null, sheet = false, blank = false)
            val card = (forward || box.ringing != null) && cardFor(box.screen, box.scene, box.ringing) != null
            val spot = spotFor(calm = false, sheet = false, card = card, rest = restSpot(shell.top).takeIf { !forward })
            val bob = BobLayout.place(W, H, spot, lift = dockLift(chrome.dock, W, H)).hitBox(BobLayout.MIN_HIT)
            when {
                // The strip's open padlock, where the gallery measures it (a 64 dp target).
                shell.unlocked && chrome.strip && y < OsLayout.STRIP_H && x in PADLOCK_X - 32 until PADLOCK_X + 32 -> os.lock()
                // The rest of the strip is one button: quick settings.
                chrome.strip && y < OsLayout.STRIP_H -> os.go("qs")
                chrome.dock && y >= H - OsLayout.DOCK_H -> dock(x, shell)
                chrome.surface && surface(x, y, shell) -> Unit
                tapReaches(shell = true, onBob = bob.contains(x.toFloat(), y.toFloat()), ringing = box.ringing != null, calm = false) -> {
                    // As MainActivity wires Bob's tap: he comes forward, then the tap is his.
                    os.forward()
                    on(BoxEvent.Tap)
                }
            }
        }

        /** Quick settings, open: a row's target, its X, its Home, or beside the sheet (it closes); a slider takes the value under the finger. */
        private fun sheet(x: Int, y: Int, shell: OsModel) {
            val m = QsSheetMap
            fun onOff(on: Boolean) = if (on) "on" else "off"
            val toggle = m.TOGGLES.entries.firstOrNull { it.value.has(x, y) }?.key
            val mode = m.MODES.entries.firstOrNull { it.value.has(x, y) }?.key
            val length = m.LENGTHS.entries.firstOrNull { it.value.has(x, y) }?.key
            val personality = m.PERSONALITIES.entries.firstOrNull { it.value.has(x, y) }?.key
            val scene = m.SCENES.entries.firstOrNull { it.value.has(x, y) }?.key
            // A guest's sheet: the volume, the way out and Home; beside it, or its X, closes it.
            if (shell.guest != null) when {
                !m.GUEST_SHEET.has(x, y) || m.GUEST_CLOSE.has(x, y) -> os.go("qs:close")
                m.VOLUME.has(x, y) -> os.go("qs:volume", "${m.valueAt(m.VOLUME, x, 0..10)}")
                m.GUEST_OFF.has(x, y) -> os.go("guest", "off")
                m.GUEST_HOME.has(x, y) -> os.go("home")
            } else when {
                !m.SHEET.has(x, y) || m.CLOSE.has(x, y) -> os.go("qs:close")
                m.VOLUME.has(x, y) -> os.go("qs:volume", "${m.valueAt(m.VOLUME, x, 0..10)}")
                m.BRIGHTNESS.has(x, y) -> os.go("qs:brightness", "${m.valueAt(m.BRIGHTNESS, x, 0..100)}")
                toggle == "qs:mic" -> os.go(toggle, onOff(!shell.micOn))
                toggle == "qs:camera" -> os.go(toggle, onOff(!shell.cameraOn))
                toggle == "dnd" -> os.go(toggle, onOff(!shell.dnd))
                toggle == "privacy" -> os.go(toggle, onOff(!shell.privacy))
                mode != null -> os.go("mode", mode)
                length != null -> os.go("dnd", length)
                personality != null -> os.go("personality", personality)
                scene != null -> os.go("scene", scene)
                m.WIFI.has(x, y) -> os.go("qs:wifi")
                m.GUEST_ON.has(x, y) -> os.go("guest", "on")
                m.HOME.has(x, y) -> os.go("home")
            }
        }

        /** A finger held at ([x], [y]): on a home tile it pins or unpins the app (AppTile), where the household may. */
        fun hold(x: Int, y: Int) {
            val shell = os.model.value
            if (shell.gate != null || shell.top != Surface.Home || forward) return
            val app = tileAt(x, y, shell) ?: return
            if (shell.allowed("pin")) os.go(if (app in shell.pins) "unpin" else "pin", app)
        }

        /** The home's tile under ([x], [y]), or null. */
        private fun tileAt(x: Int, y: Int, shell: OsModel): String? = shell.tiles.indices.firstOrNull {
            x in OsLayout.tileX(it % OsLayout.GRID_COLS) until OsLayout.tileX(it % OsLayout.GRID_COLS) + OsLayout.TILE_W &&
                y in OsLayout.tileY(it / OsLayout.GRID_COLS) until OsLayout.tileY(it / OsLayout.GRID_COLS) + OsLayout.TILE_H
        }?.let { shell.tiles[it] }

        /** The dock: Home on the left, Recents on the right, the pins centred between them. */
        private fun dock(x: Int, shell: OsModel) {
            val pins = shell.dock
            val first = W / 2 - (pins.size * DOCK_ITEM_W + (pins.size - 1) * GAP) / 2
            val pin = pins.indices.firstOrNull { x in first + it * (DOCK_ITEM_W + GAP) until first + it * (DOCK_ITEM_W + GAP) + DOCK_ITEM_W }
            when {
                x in OsLayout.MARGIN until OsLayout.MARGIN + DOCK_ITEM_W -> os.go("home")
                x in W - OsLayout.MARGIN - DOCK_ITEM_W until W - OsLayout.MARGIN -> os.go("recents")
                pin != null -> os.go(pins[pin])
            }
        }

        /** The surface on top: a tile on the home's grid; in an app or Recents the Back chevron; a card in Recents, or its X. */
        private fun surface(x: Int, y: Int, shell: OsModel): Boolean {
            val top = shell.top
            if (top == Surface.Home) {
                os.go(tileAt(x, y, shell) ?: return false)
                return true
            }
            // The Back chevron: 72 round, in the 96 title row under the strip, from the safe margin.
            if (x in OsLayout.MARGIN until OsLayout.MARGIN + 72 && y in OsLayout.STRIP_H + 12 until OsLayout.STRIP_H + 84) {
                os.back()
                return true
            }
            val cardsTop = OsLayout.STRIP_H + TITLE_ROW_H + 8
            // All apps: the same tiles in a row from the safe margin, 20 apart.
            if (top == Surface.App(Catalog.APPS)) {
                val tile = shell.apps.indices.firstOrNull {
                    x in OsLayout.MARGIN + it * (OsLayout.TILE_W + OsLayout.GRID_GAP) until OsLayout.MARGIN + it * (OsLayout.TILE_W + OsLayout.GRID_GAP) + OsLayout.TILE_W &&
                        y in cardsTop until cardsTop + OsLayout.TILE_H
                } ?: return false
                os.go(shell.apps[tile])
                return true
            }
            if (top != Surface.Recents) return false
            val cards = shell.recents.filter(shell::allowed)
            val card = cards.indices.firstOrNull {
                x in OsLayout.MARGIN + it % 4 * (RECENT_W + 24) until OsLayout.MARGIN + it % 4 * (RECENT_W + 24) + RECENT_W &&
                    y in cardsTop + it / 4 * (RECENT_H + 24) until cardsTop + it / 4 * (RECENT_H + 24) + RECENT_H
            } ?: return false
            val right = OsLayout.MARGIN + card % 4 * (RECENT_W + 24) + RECENT_W
            val cardTop = cardsTop + card / 4 * (RECENT_H + 24)
            // Its X: a 64 dp target 4 in from the card's top right corner.
            if (x in right - 4 - OsLayout.TARGET until right - 4 && y in cardTop + 4 until cardTop + 4 + OsLayout.TARGET) os.closeRecent(cards[card])
            else os.go(cards[card])
            return true
        }

        private companion object {
            const val W = 1280
            const val H = 800
            const val NOON = 12 * 60
            /** Between the dock's pins. */
            const val GAP = 16
        }
    }

    /** Only what the bus reads; the rest is never called. */
    private class Prefs(private val longs: Map<String, Long>) : SharedPreferences {
        override fun getLong(key: String?, defValue: Long): Long = longs[key] ?: defValue
        override fun getAll(): MutableMap<String, *> = longs.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = defValue
        override fun getFloat(key: String?, defValue: Float): Float = defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = defValue
        override fun contains(key: String?): Boolean = longs.containsKey(key)
        override fun edit(): SharedPreferences.Editor = throw UnsupportedOperationException()
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
    }

    private companion object {
        /** The controller's ticker at rest. */
        const val TICK_MS = 500L
        /** A finger held this long is a long-press (Android's default is 400 ms). */
        const val LONG_PRESS_MS = 500
    }
}
