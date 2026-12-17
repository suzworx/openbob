package `fun`.openbob.box.ui.os

import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.LINK_MOMENT
import `fun`.openbob.box.Live
import `fun`.openbob.box.Moment
import `fun`.openbob.box.Screen
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.UpdatePrompt
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Confirm
import `fun`.openbob.box.os.EdgeCommit
import `fun`.openbob.box.os.Gate
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.NightSettings
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Sum
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.os.TargetKind
import `fun`.openbob.box.ui.Attention
import `fun`.openbob.box.ui.Spot
import `fun`.openbob.box.ui.os.apps.TaskRow
import `fun`.openbob.box.ui.os.apps.taskRows
import `fun`.openbob.box.ui.os.apps.tasksHeader
import `fun`.openbob.box.ui.os.components.MAX_PINS
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Personality
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What Bob OS's shell shows (BobOs.kt): when Bob comes forward, where he rests, the dock, the tiles' live lines. */
class ShellTest {
    private val now = 1_800_000_000_000L
    private val ready = BoxModel(screen = Screen.Ready)
    private fun timer(label: String, inS: Long, kind: String = "timer") = TimerChip("t_$label$inS", kind, label, now + inS * 1_000)
    private fun go(m: OsModel, target: String, value: String? = null): OsModel = OsMachine.step(m, OsEvent.Go(target, value, Source.TOUCH), now).model

    @Test fun bobComesForwardForHisMomentUntilAPersonStepsPastIt() {
        assertFalse(forward(null, null))
        assertFalse("nothing to come forward for", forward(null, Moment("turn:1")))
        assertTrue(forward(Moment("turn:1"), null))
        assertFalse("they navigated during it", forward(Moment("turn:1"), Moment("turn:1")))
        assertTrue("his next moment", forward(Moment("turn:2"), Moment("turn:1")))
        // A ring and the selfie hold the floor whatever was stepped past.
        assertTrue(forward(Moment("ring:a", holds = true), Moment("ring:a", holds = true)))
    }

    /**
     * Rows 2.1/17: over the cached slideshow the link being down or coming up leaves the floor to the show, so the photos
     * keep playing under the offline banner; on Home (and every other moment on the show) Bob comes forward as before.
     */
    @Test fun theCachedShowKeepsTheStageWhileTheLinkIsDown() {
        val ambient = OsModel(stack = listOf(Surface.Home, Surface.Ambient))
        val link = Moment(LINK_MOMENT, stays = true)
        // The one exception: the surface stays, Bob peeks, and the banner is the one line.
        assertFalse(shellForward(ambient, link, null))
        assertTrue(shellQuiet(ambient, link))
        // On the home the link's moment is Bob's face, with its line, as it was.
        assertTrue(shellForward(OsModel(), link, null))
        assertFalse(shellQuiet(OsModel(), link))
        // Every other moment still takes the floor over the show; none of them keeps it quiet.
        for (m in listOf(Moment("ring:a", holds = true), Moment("selfie:s", holds = true), Moment("turn:1"), Moment("pairing", stays = true),
            Moment("update", stays = true))) {
            assertTrue("$m comes forward over the show", shellForward(ambient, m, null))
            assertFalse("$m is not quiet", shellQuiet(ambient, m))
        }
        // With no moment he rests, as forward says; a step past the link leaves it past.
        assertFalse(shellForward(ambient, null, null))
        assertFalse(shellForward(ambient, link, link))
    }

    /** E-11.2-a: a banner takes its kind's one tone; the remote notice keeps a colour of its own, no alert's (O11). */
    @Test fun aBannerTakesItsKindsToneAndTheRemoteNoticeKeepsItsOwnColour() {
        for (kind in AlertKind.entries) {
            assertEquals(kind.name, kind.tone, alertBanner(Alert("a", kind, "Hi"), NotificationPrivacy.FULL).tone)
        }
        for (p in listOf(OsPalette.DAY, OsPalette.NIGHT)) {
            val alertColours = AlertKind.entries.map { it.tone.color() }
            assertFalse(p.id, remoteCard(p) in alertColours)
        }
    }

    @Test fun heRestsBesideTheTilesOnHomeAndPeeksFromEveryOtherSurface() {
        assertEquals(Spot.HOME, restSpot(Surface.Home))
        assertEquals(Spot.PEEK, restSpot(Surface.App("app:time:timers")))
        assertEquals(Spot.PEEK, restSpot(Surface.Recents))
        // The slideshow has the screen: he rests small in the corner.
        assertEquals(Spot.PEEK, restSpot(Surface.Ambient))
        // E-9.1-f: in the Call scene he stays small in the corner even at home, out of the call's way.
        assertEquals(Spot.PEEK, restSpot(Surface.Home, OsMachine.CALL))
        assertEquals(Spot.HOME, restSpot(Surface.Home, "conversation"))
    }

    /** The dock's pins, in the model's order, each by its catalog label and glyph; the open app's is raised. */
    @Test fun theDockShowsThePinsAndRaisesTheOpenApps() {
        val home = OsModel()
        assertEquals(listOf("app:time:timers" to false, "app:settings" to false), dockItems(home).map { it.id to it.active })
        assertEquals(listOf("Timers", "Settings"), dockItems(home).map { it.label })
        val inTimers = go(home, "app:time:timers")
        assertEquals(listOf("app:time:timers" to true, "app:settings" to false), dockItems(inTimers).map { it.id to it.active })
        val inApps = go(home, "app:apps") // open, but not pinned: nothing is raised
        assertTrue(dockItems(inApps).none { it.active })
        // Recents over an app raises nothing either: the dock says where a tap will go, and Recents is on top.
        assertTrue(dockItems(go(inTimers, "recents")).none { it.active })
        assertTrue(dockItems(OsModel(enabledApps = Catalog.appIds, pins = Catalog.appIds.toList())).size <= MAX_PINS)
    }

    /** Every app the catalog knows has a glyph of its own, so no two tiles or pins look alike. */
    @Test fun everyAppHasItsOwnGlyph() {
        val apps = Catalog.all.filter { it.kind == TargetKind.APP }.map { it.id }
        assertEquals(apps.size, apps.map(::appIcon).toSet().size)
    }

    /** The home's live lines: the soonest timer counting down, and how loud Bob is. Nothing made up. */
    @Test fun theTimersTileCountsTheSoonestTimerDownAndSettingsSaysTheVolume() {
        assertNull(tileLine("app:time:timers", ready, now))
        val two = ready.copy(timers = listOf(timer("Tea", 754), timer("Pasta", 252)))
        assertEquals(TileLine("Pasta 4:12", Tone.TIMER), tileLine("app:time:timers", two, now))
        assertEquals(TileLine("Timer 0:59", Tone.TIMER), tileLine("app:time:timers", ready.copy(timers = listOf(timer("", 59))), now))
        assertEquals(TileLine("Alarm 9:00", Tone.TIMER), tileLine("app:time:timers", ready.copy(timers = listOf(timer(" ", 540, "alarm"))), now))
        // A long name would push the time off the tile's 11 characters: the time goes first, so the ellipsis eats the name.
        assertEquals(TileLine("12:45 Sourdough", Tone.TIMER), tileLine("app:time:timers", ready.copy(timers = listOf(timer("Sourdough", 765))), now))
        assertEquals(TileLine("Volume 5"), tileLine("app:settings", ready, now))
        assertEquals(TileLine("Sound off"), tileLine("app:settings", ready.copy(settings = DeviceSettings(volume = 7, muted = true)), now))
        assertEquals(TileLine("Sound off"), tileLine("app:settings", ready.copy(settings = DeviceSettings(volume = 0)), now))
        assertNull(tileLine("app:apps", two, now))
    }

    /**
     * What the bare stage's corner icons said, the strip says too: the sound off (or Bob talks and nobody hears why), Bob's
     * server out of reach while the Wi-Fi is up (with no Wi-Fi the slashed glyph already says it), an update waiting after
     * "Later". Nothing when all is well.
     */
    @Test fun theStripKeepsTheSoundOffTheServerOutOfReachAndAWaitingUpdate() {
        val live = Live(wakePhrase = "Hey Bob")
        assertEquals(emptyList<Attention>(), stripNotes(Screen.Ready, DeviceSettings(), live))
        assertEquals(listOf(Attention.SOUND_OFF), stripNotes(Screen.Ready, DeviceSettings(volume = 7, muted = true), live))
        assertEquals(listOf(Attention.SOUND_OFF), stripNotes(Screen.Speaking, DeviceSettings(volume = 0), live))
        assertEquals(listOf(Attention.OFFLINE), stripNotes(Screen.Offline(now), DeviceSettings(), live))
        assertEquals("no Wi-Fi: its own glyph says so", emptyList<Attention>(), stripNotes(Screen.Offline(now), DeviceSettings(), live.copy(online = false)))
        assertEquals(listOf(Attention.UPDATE), stripNotes(Screen.Ready, DeviceSettings(), live.copy(update = UpdatePrompt("0.2.0", later = true))))
        assertEquals("the update's sheet is asking: nothing waits yet", emptyList<Attention>(),
            stripNotes(Screen.Ready, DeviceSettings(), live.copy(update = UpdatePrompt("0.2.0"))))
        assertEquals(listOf(Attention.OFFLINE, Attention.SOUND_OFF, Attention.UPDATE), stripNotes(Screen.Offline(now), DeviceSettings(muted = true),
            live.copy(update = UpdatePrompt("0.2.0", later = true))))
    }

    /** Each working app has its screen, and nothing else does: a tile never opens an empty frame (D10). */
    @Test fun everyWorkingAppHasItsScreen() {
        assertEquals(Catalog.working + Catalog.TASKS, appScreens.keys)
    }

    /** Row 4.1: the Tasks tile counts what is left to do, and cheers when nothing is. */
    @Test fun theTasksTileCountsWhatIsLeft() {
        val two = listOf(TaskItem("t1", "Water the plants", null), TaskItem("t2", "Call Grandma", "2026-12-02"))
        assertEquals(TileLine("2 to do"), tileLine(Catalog.TASKS, ready, now, two))
        assertEquals(TileLine("1 to do"), tileLine(Catalog.TASKS, ready, now, two.take(1)))
        assertEquals(TileLine("All done"), tileLine(Catalog.TASKS, ready, now, emptyList()))
    }

    /** Row 4.1 (D10): opening Tasks with two tasks shows both titles, the due day when there is one, and logs neither. */
    @Test fun openingTasksShowsBothTitlesAndNeverLogsThem() {
        val two = listOf(TaskItem("t1", "Water the plants", null), TaskItem("t2", "Call Grandma", "2026-12-02"))
        val fed = OsMachine.step(OsModel(), OsEvent.TasksIn(two), now)
        val opened = OsMachine.step(fed.model, OsEvent.Go(Catalog.TASKS, null, Source.TOUCH), now)
        assertEquals(Surface.App(Catalog.TASKS), opened.model.top)
        assertTrue(Catalog.TASKS in appScreens)
        val today = java.time.LocalDate.of(2026, 12, 1)
        assertEquals(listOf(TaskRow("Water the plants", null, false), TaskRow("Call Grandma", "Due Dec 2", false)),
            taskRows(opened.model.tasks, today))
        assertEquals(TaskRow("Call Grandma", "Was due Dec 2", true), taskRows(two, today.plusDays(2))[1])
        assertEquals(listOf("All done for now", "1 thing to do", "2 things to do"), (0..2).map(::tasksHeader))
        val said = (fed.effects + opened.effects).toString()
        assertFalse(said.contains("Water the plants") || said.contains("Call Grandma"))
    }

    /** A running timer is in sight from inside any app: the dock's Timers pin counts the soonest one down. */
    @Test fun theDocksTimersPinCountsTheSoonestTimerDown() {
        val os = go(OsModel(), "app:apps")
        val timers = listOf(timer("Tea", 754), timer("Pasta", 252))
        val pin = dockItems(os, timers, now).single { it.id == "app:time:timers" }
        assertEquals("4:12", pin.label)
        assertEquals("Timers, 4 minutes 12 seconds left", pin.says)
        assertEquals("Settings" to null, dockItems(os, timers, now).single { it.id == "app:settings" }.let { it.label to it.says })
        // None running: its own word, and nothing else to say.
        assertEquals("Timers" to null, dockItems(os, emptyList(), now).single { it.id == "app:time:timers" }.let { it.label to it.says })
    }

    /** In push to talk, inside an app, the dock carries Talk: the small Bob in the corner alone invites nobody. */
    @Test fun theDockCarriesTalkInPushToTalkInsideAnApp() {
        val timers = Surface.App("app:time:timers")
        assertTrue(talkInDock(Mode.PUSH_TO_TALK, timers))
        assertTrue(talkInDock(Mode.PUSH_TO_TALK, Surface.Recents))
        assertFalse("at home Bob himself is the button", talkInDock(Mode.PUSH_TO_TALK, Surface.Home))
        assertFalse("hands-free: his name is the invitation", talkInDock(Mode.HANDS_FREE, timers))
        // C-4.1-g: an app's empty state has the stage (the corner Bob steps out): Talk shows in every mode.
        assertTrue("empty state, hands-free: Talk stands in for the corner Bob", talkInDock(Mode.HANDS_FREE, timers, stage = true))
        assertFalse("at home Bob is never hidden", talkInDock(Mode.HANDS_FREE, Surface.Home, stage = true))
    }

    /**
     * C-4.1-m: the corner Bob steps out only for the top app's own stage. An exiting Tasks (empty, still drawn while
     * AnimatedContent plays it out) never hides Timers' Bob, and once the app is left he is back.
     */
    @Test fun theCornerBobHidesOnlyForTheTopAppsStage() {
        val tasks = Surface.App(Catalog.TASKS)
        val timers = Surface.App("app:time:timers")
        val exitingTasks = mapOf(Catalog.TASKS to 1)
        assertTrue("empty Tasks on top has the stage", stageHeld(tasks, exitingTasks))
        assertFalse("empty Tasks -> Timers keeps Timers' corner Bob", stageHeld(timers, exitingTasks))
        assertFalse("back home Bob is never hidden", stageHeld(Surface.Home, exitingTasks))
        assertFalse("Recents is not an app", stageHeld(Surface.Recents, exitingTasks))
        assertFalse("Tasks left: its holder gone, Bob comes back", stageHeld(tasks, mapOf(Catalog.TASKS to 0)))
        assertFalse(stageHeld(tasks, emptyMap()))
    }

    @Test fun theStripSaysTheModeInWords() {
        assertEquals(listOf("Hands-free", "Push to talk", "Announce only", "Mic off", "Silent"), Mode.entries.map(::modeLabel))
    }

    /** The strip names the mode the box is really in, not one a model wishes for: hands-free only while a wake word listens. */
    @Test fun theStripSaysTheModeTheBoxIsReallyIn() {
        assertEquals(Mode.HANDS_FREE, modeNow(DeviceSettings(mode = DeviceMode.WAKE), "Hey Bob"))
        assertEquals("a build with no wake word takes taps", Mode.PUSH_TO_TALK, modeNow(DeviceSettings(mode = DeviceMode.WAKE), null))
        assertEquals(Mode.PUSH_TO_TALK, modeNow(DeviceSettings(mode = DeviceMode.PTT), "Hey Bob"))
    }

    // Quick settings (S2a)

    /** The sheet's rows behind the gate are exactly the catalog's gated ones, and its open rows are open to everyone. */
    @Test fun quickSettingsGateExactlyTheCatalogsGrownUpRows() {
        for (id in QS_GATED) assertTrue("$id is for grown-ups", Catalog.find(id)!!.gated)
        for (id in QS_OPEN) assertFalse("$id is everyone's", Catalog.find(id)!!.gated)
        // Every setting in the catalog that quick settings could hold is in one list or the other.
        val qs = Catalog.all.filter { it.id.startsWith("qs") }.map { it.id }.toSet()
        assertEquals(emptySet<String>(), qs - QS_GATED.toSet() - QS_OPEN.toSet())
    }

    /** A child's tap (TOUCH, locked) on every gated row brings the card and changes nothing; the sheet stays under it. */
    @Test fun everyGatedRowFromTouchAsksAndChangesNothing() {
        val open = go(OsModel(guestServer = true), "qs")
        val values = mapOf("qs:mic" to "off", "qs:camera" to "off", "privacy" to "on", "mode" to "mic_off", "qs:wifi" to null, "guest" to "on")
        assertEquals(QS_GATED.toSet(), values.keys)
        for ((id, value) in values) {
            val step = OsMachine.step(open, OsEvent.Go(id, value, Source.TOUCH), now)
            assertEquals(id, step.model.gate?.target)
            assertTrue(step.model.quickSettings)
            assertEquals(open.settings, step.model.settings)
            assertEquals("$id $value: nothing ran", emptyList<Any>(), step.effects.filterNot { it is `fun`.openbob.box.os.OsEffect.Persist })
        }
    }

    /** Every open row goes straight through, never asking, locked or not. */
    @Test fun theOpenRowsNeverAsk() {
        var m = go(OsModel(), "qs")
        for ((id, value) in listOf("qs:volume" to "3", "qs:brightness" to "40", "dnd" to "15", "dnd" to "off", "dnd" to "morning",
            "qs:close" to null, "qs" to null, "home" to null)) {
            m = go(m, id, value)
            assertNull("$id asked", m.gate)
        }
        assertEquals(3, m.volume)
        assertEquals(40, m.brightness)
        assertFalse("Home closed the sheet", m.quickSettings)
    }

    /**
     * E-9.1-b: quick settings' Scene row offers the catalog's five in the words the box says, the scene chosen; a scene
     * changes no protection, so the row is open to everyone, and the strip names the scene it is in.
     */
    @Test fun theSceneRowOffersEverySceneAndTheStripNamesIt() {
        assertEquals(Catalog.SCENES, QS_SCENES.map { it.id })
        assertEquals(listOf("Talk", "Game", "Call", "Selfie", "Kitchen"), QS_SCENES.map { it.label })
        assertFalse("the scene is no protection: everyone may pick one", Catalog.find("scene")!!.gated)
        assertTrue("the scene row is open to everyone", "scene" in QS_OPEN)
        assertEquals("Kitchen", sceneLabel("kitchen"))
        assertEquals("Talk", sceneLabel("conversation"))
        assertEquals("Call", sceneLabel("video_call"))
        assertEquals("Scene", sceneLabel("nonsense"))
        // A tap on Kitchen is the scene target's own value, a person's pick (it pins), with no card in the way.
        val open = go(OsModel(), "qs")
        val picked = go(open, "scene", "kitchen")
        assertNull(picked.gate)
        assertEquals("kitchen", picked.scene)
        assertTrue(picked.sceneManual)
        assertTrue("the sheet stays open under the pick", picked.quickSettings)
    }

    /**
     * Row 16: the Personality row offers the wire's four as chips (Cheerful, Calm, Playful, Gentle), open to everyone; a
     * child's tap on Playful (TOUCH, locked) moves Bob to playful straight away, the sheet staying open, and the chip shows it.
     */
    @Test fun tappingPlayfulInQuickSettingsMakesBobPlayful() {
        assertEquals(listOf("Cheerful", "Calm", "Playful", "Gentle"), QS_PERSONALITIES.map { it.label })
        assertEquals(Personality.entries.map { it.wire }, QS_PERSONALITIES.map { it.id })
        assertTrue(Catalog.PERSONALITY in QS_OPEN)
        val open = go(OsModel(), "qs")
        assertNull("nothing chosen until one is set", qsPersonality(open))
        val tapped = go(open, Catalog.PERSONALITY, QsSheetMap.PERSONALITIES.keys.single { it == "playful" })
        assertNull("no gate", tapped.gate)
        assertEquals(Personality.PLAYFUL, tapped.personality)
        assertTrue("the sheet stays open", tapped.quickSettings)
        assertEquals("playful", qsPersonality(tapped))
    }

    /** Announce only is not offered here (the Portal takes it as push to talk), and the row then shows push to talk. */
    @Test fun theModeRowOffersWhatTheBoxReallyDoes() {
        assertEquals(listOf(Mode.HANDS_FREE, Mode.PUSH_TO_TALK, Mode.MIC_OFF, Mode.SILENT), QS_MODES)
        assertEquals(Mode.PUSH_TO_TALK, qsMode(OsModel(mode = Mode.ANNOUNCE_ONLY)))
        for (mode in QS_MODES) assertEquals(mode, qsMode(OsModel(mode = mode)))
        assertEquals(listOf("15", "60", "morning"), DND_LENGTHS.map { it.id })
    }

    /**
     * One truth for the sheet and the strip (audit, rows 5.2 and 5.3): under privacy the strip says "Mic off", so the Mode
     * row shows Mic off chosen too, whatever mode waits under it; privacy off, both show that mode again.
     */
    @Test fun underPrivacyTheModeRowAndTheStripBothSayMicOff() {
        val settings = DeviceSettings(mode = DeviceMode.WAKE)
        for (mode in listOf(Mode.HANDS_FREE, Mode.PUSH_TO_TALK, Mode.SILENT, Mode.MIC_OFF)) {
            val wire = mode.wire(Mode.WAKE)
            val box = DeviceSettings(mode = DeviceMode.of(wire) ?: DeviceMode.WAKE)
            val private = OsModel(mode = mode, wireMode = wire, privacy = true)
            assertEquals("$mode under privacy: the sheet", Mode.MIC_OFF, qsMode(private))
            assertEquals("$mode under privacy: the strip", Mode.MIC_OFF, stripMode(private.strip(), box, "hey bob"))
            val open = private.copy(privacy = false)
            assertEquals("$mode: the sheet and the strip agree", stripMode(open.strip(), box, "hey bob"), qsMode(open))
        }
        assertEquals(Mode.MIC_OFF, stripMode(OsModel(privacy = true).strip(), settings, "hey bob"))
    }

    /** Settings' night row: Auto (the schedule or a dark room) unless a person held it on or off, and what Auto means. */
    @Test fun settingsSaysHowNightComes() {
        assertEquals("auto", nightChoice(OsModel()))
        assertEquals("on", nightChoice(OsModel(nightForced = true)))
        assertEquals("off", nightChoice(OsModel(nightForced = false)))
        assertEquals(listOf("auto", "on", "off"), NIGHT_CHOICES.map { it.id })
        assertTrue("each is a value of the night target", NIGHT_CHOICES.all { it.id in Catalog.find("night")!!.value!!.words })
        assertEquals("Auto: from 22:00 to 7:00, or in a dark room", nightLine(NightSettings()))
        assertEquals("Auto: in a dark room", nightLine(NightSettings(scheduleOn = false)))
        var m = OsModel()
        for (choice in NIGHT_CHOICES) {
            m = OsMachine.step(m, OsEvent.Go("night", choice.id, Source.TOUCH), now).model
            assertEquals(choice.id, nightChoice(m))
        }
    }

    /** A timed do not disturb says when it ends, in the sheet and in the strip; one with no end shows the moon alone. */
    @Test fun doNotDisturbShowsWhenItEnds() {
        val hm = { ms: Long -> "t${(ms - now) / 60_000}" }
        val off = OsModel()
        assertNull(dndEnds(off, hm))
        assertNull(dndUntil(off.strip(), DeviceSettings(), hm))
        val timed = go(off.copy(minute = 600), "dnd", "15")
        assertEquals("Ends t15", dndEnds(timed, hm))
        assertEquals("t15", dndUntil(timed.strip(), DeviceSettings(dnd = true), hm))
        val endless = go(off, "dnd", "on")
        assertNull(dndEnds(endless, hm))
        assertEquals("", dndUntil(endless.strip(), DeviceSettings(dnd = true), hm))
        assertEquals("on from the web, before Bob OS heard of it", "", dndUntil(off.strip(), DeviceSettings(dnd = true), hm))
    }

    /** The strip's chip says Mic off and Silent as Bob OS holds them; otherwise the mode the box is really in. */
    @Test fun theStripSaysMicOffAndSilent() {
        val wake = DeviceSettings(mode = DeviceMode.WAKE)
        assertEquals(Mode.MIC_OFF, stripMode(OsModel(mode = Mode.MIC_OFF).strip(), wake, "Hey Bob"))
        assertEquals(Mode.SILENT, stripMode(OsModel(mode = Mode.SILENT).strip(), wake, "Hey Bob"))
        assertEquals("privacy closes the mic whatever the mode", Mode.MIC_OFF, stripMode(OsModel(mode = Mode.SILENT, privacy = true).strip(), wake, "Hey Bob"))
        assertEquals(Mode.HANDS_FREE, stripMode(OsModel().strip(), wake, "Hey Bob"))
        assertEquals("no wake word: taps", Mode.PUSH_TO_TALK, stripMode(OsModel().strip(), wake, null))
    }

    /** The dot is the truth: "Privacy on" only once both streams really are closed; until then it shows what is open. */
    @Test fun thePrivacyDotShowsWhatTheBoxReallyDoes() {
        val privacy = OsModel(privacy = true)
        assertEquals(PrivacyStateOf(mic = false, camera = false, killed = true), privacyState(privacy.strip(), Live(micOn = false, cameraOn = false)).let(::of))
        assertEquals("the stream not closed yet", PrivacyStateOf(mic = true, camera = false, killed = false),
            privacyState(privacy.strip(), Live(micOn = true)).let(::of))
        assertEquals(PrivacyStateOf(mic = false, camera = false, killed = false), privacyState(OsModel().strip(), Live(micOn = false)).let(::of))
        assertEquals(PrivacyStateOf(mic = true, camera = true, killed = false), privacyState(OsModel().strip(), Live(micOn = true, cameraOn = true)).let(::of))
    }

    private data class PrivacyStateOf(val mic: Boolean, val camera: Boolean, val killed: Boolean)
    private fun of(p: `fun`.openbob.box.ui.os.components.PrivacyState) = PrivacyStateOf(p.micOn, p.cameraOn, p.killed)

    /** The strip reads only what it shows: a touch (which stamps lastTouchMs) leaves what it reads the same, so it skips. */
    @Test fun theStripIgnoresATouch() {
        val m = OsModel()
        assertEquals(m.strip(), m.copy(lastTouchMs = 123).strip())
    }

    /** E-4.3-c: a committed edge drag is the very event the same move makes by tap, with Source.GESTURE to tell them apart. */
    @Test fun anEdgeDragIsTheSameMoveAsATapWithItsOwnSource() {
        assertEquals(OsEvent.Go("qs", source = Source.GESTURE), edgeCommit(EdgeCommit.QuickSettings))
        assertEquals(OsEvent.Back(Source.GESTURE), edgeCommit(EdgeCommit.Back))
        assertNull("nothing was committed: nothing is sent", edgeCommit(EdgeCommit.None))
        // The detector stands down entirely while quick settings, the gate's card or a confirm is up.
        assertTrue(edgesOn(OsModel()))
        assertFalse("quick settings up", edgesOn(OsModel(quickSettings = true)))
        assertFalse("the gate's card up", edgesOn(OsModel(gate = Gate(Sum(4, 3), "qs", null, Source.TOUCH, Long.MAX_VALUE))))
        assertFalse("a confirm up", edgesOn(OsModel(confirm = Confirm("privacy", "on", Long.MAX_VALUE))))
    }

    /**
     * Row 26.3 (C-26.3-b): Guest mode offers the guests the box has met, most recent first, then a new one; picking
     * Grandma (behind the gate and the confirm, as today) starts guest mode with her saved name, and Bob welcomes her back.
     */
    @Test fun guestModeOffersThePastGuestsThenANewGuest() {
        val known = OsModel(guestServer = true, pastGuests = listOf("Grandma", "Sam"))
        assertEquals(listOf("Grandma", "Sam", GUEST_NEW, GUEST_PLAIN, GUEST_FORGET_ALL), guestPicks(known).map { it.label })
        assertEquals("New guest opens the name entry", GUEST_NEW_ID, guestPicks(known)[2].id)
        assertEquals("a plain Guest starts unnamed, as today", "on", guestPicks(known)[3].id)
        assertEquals("no names: New guest and Guest still (C-26.3-c)", listOf(GUEST_NEW, GUEST_PLAIN),
            guestPicks(OsModel(guestServer = true)).map { it.label })
        val open = go(known.copy(unlockedUntilMs = now + OsMachine.UNLOCK_MS), "qs") // a grown-up has passed the gate
        val asked = go(open, Catalog.GUEST, guestPicks(known).first().id)
        val step = OsMachine.step(asked, OsEvent.ConfirmAnswer(true), now)
        assertEquals("Grandma", step.model.guest)
        assertTrue(step.effects.contains(`fun`.openbob.box.os.OsEffect.Say("Hi Grandma, welcome back!")))
        // Asked for in another case (by voice), the saved spelling wins on screen and in the greeting.
        val lower = OsMachine.step(go(open, Catalog.GUEST, "grandma"), OsEvent.ConfirmAnswer(true), now)
        assertEquals("Grandma", lower.model.guest)
        assertTrue(lower.effects.contains(`fun`.openbob.box.os.OsEffect.Say("Hi Grandma, welcome back!")))
    }

    /**
     * Row 26.3 (C-26.3-h): the past guests' names stay behind the grown-up gate. Locked, Guest mode's tap asks the sum
     * first and starts nothing; once it is answered the picker opens. Already unlocked, it opens at once.
     */
    @Test fun guestModesPickerComesAfterTheGate() {
        val known = OsModel(guestServer = true, pastGuests = listOf("Grandma", "Sam"), quickSettings = true)
        assertEquals("locked: the tap asks for the gate", OsMachine.GUEST_PICK, guestTap(known))
        val gated = go(known, Catalog.GUEST, guestTap(known))
        assertTrue("the sum comes first", gated.gate != null)
        var m = gated
        "%02d".format(gated.gate!!.sum.answer).forEach { m = OsMachine.step(m, OsEvent.GateDigit(it.digitToInt()), now).model }
        assertTrue("answered: unlocked", m.unlocked)
        assertNull("no guest yet", m.guest)
        assertNull("no confirm card: the picker is next", m.confirm)
        assertTrue("the sheet stays for the picker", m.quickSettings)
        assertNull("unlocked: the picker opens at once", guestTap(m))
        assertEquals("no names: the gate, then New guest (C-26.3-c)", OsMachine.GUEST_PICK, guestTap(OsModel(guestServer = true)))
        assertEquals("a server that keeps no guest private: the tap says why", "on", guestTap(OsModel(guestServer = false)))
    }

    /**
     * C-26.3-g: in the guest picker a long-press on a name asks to forget it, the New guest chip forgets nothing, and the
     * row ends with Forget all guests; the confirm card says it in Bob's words with Forget / Keep.
     */
    @Test fun theGuestPickerForgetsByLongPressAndForgetAll() {
        val known = OsModel(guestServer = true, pastGuests = listOf("Grandma", "Sam"))
        assertEquals(listOf("Grandma", "Sam", GUEST_NEW, GUEST_PLAIN, GUEST_FORGET_ALL), guestPicks(known).map { it.label })
        assertEquals(OsMachine.FORGET_GUEST to "Sam", guestLongPress("Sam"))
        assertNull("New guest is no name to forget", guestLongPress(GUEST_NEW_ID))
        assertNull("nor is a plain Guest", guestLongPress("on"))
        assertNull("nor is Forget all", guestLongPress(GUEST_FORGET_ALL_ID))
        val forgetAll = guestPicks(known).last()
        assertEquals(OsMachine.FORGET_GUEST to null, guestPick(forgetAll.id))
        assertEquals(Catalog.GUEST to "Grandma", guestPick("Grandma"))
        val m = OsMachine.step(known.copy(unlockedUntilMs = now + OsMachine.UNLOCK_MS), OsEvent.Go(OsMachine.FORGET_GUEST, "Sam", Source.TOUCH), now).model
        assertEquals("Sam", m.confirm?.value)
        assertEquals("Forget Sam?", confirmQuestion(OsMachine.FORGET_GUEST, "Sam"))
        assertEquals("Forget all guests?", confirmQuestion(OsMachine.FORGET_GUEST, null))
        assertEquals("Forget", confirmYes(OsMachine.FORGET_GUEST, "Sam"))
        assertEquals("Keep", confirmNo(OsMachine.FORGET_GUEST, "Sam"))
    }

    /** Privacy off asks in Bob's words, with its yes saying what it does. */
    @Test fun theConfirmAsksInBobsWords() {
        assertEquals("Turn privacy off? My mic and camera come back on.", confirmQuestion("privacy"))
        assertEquals("Turn off", confirmYes("privacy"))
        assertEquals("Keep it on", confirmNo("privacy", "off"))
        // A remote go may ask to turn privacy on: the card says so, never "Turn off".
        assertEquals("Turn privacy on? My mic and camera go off.", confirmQuestion("privacy", "on"))
        assertEquals("Turn on", confirmYes("privacy", "on"))
        assertEquals("Not now", confirmNo("privacy", "on"))
        assertEquals("No", confirmNo(Catalog.GUEST, "on"))
        assertEquals("End guest mode?", confirmQuestion(Catalog.GUEST))
        assertEquals("End it", confirmYes(Catalog.GUEST, "off"))
        // The start names what a guest gets on this box, from the catalog's guest apps it has.
        assertEquals("Start guest mode? Guests get only Timers and Photos.", confirmQuestion(Catalog.GUEST, "Grandma", guestApps(OsModel())))
        assertEquals("Start guest mode? Guests get only Timers, Photos and Music.",
            confirmQuestion(Catalog.GUEST, "on", guestApps(OsModel(enabledApps = Catalog.appIds))))
        assertEquals("Start guest mode? Guests get only a few apps.", confirmQuestion(Catalog.GUEST, "on"))
        assertEquals("Guest Grandmother Ros…", guestLabel("Grandmother Rosemary"))
        assertEquals("Guest Grandmother Rose", guestLabel(" Grandmother Rose "))
        assertEquals("Start it", confirmYes(Catalog.GUEST, "on"))
        // Row 26.1: forgetting the household's private names says exactly what it deletes, with Forget / Keep.
        assertEquals("Forget every name?", confirmQuestion(OsMachine.FORGET_PEOPLE))
        assertEquals("Forget", confirmYes(OsMachine.FORGET_PEOPLE))
        assertEquals("Keep", confirmNo(OsMachine.FORGET_PEOPLE))
        assertEquals("Guest", guestLabel(""))
        assertEquals("Guest Grandma", guestLabel("Grandma"))
        assertEquals(listOf("Connected", "Not connected"), listOf(wifiLine(true), wifiLine(false)))
    }
}
