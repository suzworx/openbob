package `fun`.openbob.box.ui

import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.wire.DeviceMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The rules of the shell's frame, not a frame-time test: it measures no frames (FrameStatsTest and portal:shots' `frames`
 * do). How Bob OS frames Bob's stage (BoxView's [Frame]): what the shell may show around him ([chromeFor]), where he stands
 * ([spotFor]), which taps reach him ([tapReaches]) and what he says under himself at rest ([lineFor]).
 */
class FrameTest {
    private fun chrome(forward: Boolean = false, calm: Boolean = false, camera: Boolean = false, ringing: Boolean = false,
        sheet: Boolean = false, blank: Boolean = false) = chromeFor(forward, calm, camera, ringing, sheet, blank)

    /**
     * D-40.4-e2: an immersive page (the slideshow with its controls gone) has the whole screen: no strip, no dock, only the
     * privacy dot over it. A ring, a sheet, a banner (immersive is off then) or Bob taking the floor bring the chrome back.
     */
    @Test fun anImmersivePageHidesTheStripAndTheDockAndKeepsThePrivacyDot() {
        val full = Chrome(surface = true, dock = true, strip = true, dot = true)
        assertEquals(Chrome(surface = true, dock = false, strip = false, dot = true, immersive = true),
            chromeFor(false, calm = false, camera = false, ringing = false, sheet = false, blank = false, immersive = true))
        assertEquals(full, chromeFor(false, calm = false, camera = false, ringing = false, sheet = false, blank = false, immersive = false))
        assertEquals(chrome(ringing = true), chromeFor(false, calm = false, camera = false, ringing = true, sheet = false, blank = false, immersive = true))
        assertEquals(chrome(sheet = true), chromeFor(false, calm = false, camera = false, ringing = false, sheet = true, blank = false, immersive = true))
        assertEquals(chrome(forward = true), chromeFor(true, calm = false, camera = false, ringing = false, sheet = false, blank = false, immersive = true))
    }

    @Test fun atRestTheShellShowsItsSurfaceItsDockAndItsStrip() {
        assertEquals(Chrome(surface = true, dock = true, strip = true, dot = true), chrome())
    }

    /** Bob has the floor: the surface makes way, and the dock stays, so Home is never more than one move away. */
    @Test fun whileBobHasTheFloorTheSurfaceMakesWayAndTheDockStays() {
        assertEquals(Chrome(surface = false, dock = true, strip = true, dot = true), chrome(forward = true))
    }

    /** A ring wants any tap, and its card is as tall as the screen: the dock goes, the strip stays. */
    @Test fun aRingTakesTheWholeScreenUnderTheStrip() {
        assertEquals(Chrome(surface = false, dock = false, strip = true, dot = true), chrome(forward = true, ringing = true))
        assertEquals(chrome(forward = true, ringing = true), chrome(forward = false, ringing = true))
    }

    /** A sheet from the bottom (the update) covers the dock; the surface stays, dimmed under it. */
    @Test fun aBottomSheetCoversTheDock() {
        assertEquals(Chrome(surface = true, dock = false, strip = true, dot = true), chrome(sheet = true))
    }

    /** The privacy dot is on every face that shows anything: alone in the night's calm and over the selfie's camera. */
    @Test fun atNightAndUnderTheCameraOnlyThePrivacyDotStays() {
        val dotOnly = Chrome(surface = false, dock = false, strip = false, dot = true)
        assertEquals(dotOnly, chrome(calm = true))
        assertEquals(dotOnly, chrome(camera = true))
        assertEquals(dotOnly, chrome(forward = true, camera = true))
        assertEquals("a blank screen still listens, so the dot stays (row 13.1)", dotOnly, chrome(blank = true))
        for (forward in listOf(true, false)) for (calm in listOf(true, false)) for (camera in listOf(true, false)) for (ringing in listOf(true, false)) {
            for (sheet in listOf(true, false)) for (blank in listOf(true, false)) assertTrue(chrome(forward, calm, camera, ringing, sheet, blank).dot)
        }
    }

    /**
     * Row 4.2: Home is always on screen. On every surface and whether or not Bob has the floor the dock (Home on its left)
     * stays; it gives way only to the faces that take the whole screen and end at one tap: a ring (any tap stops it), the
     * update's sheet (its Later), the night's calm and a blank screen (a tap brightens), the selfie's camera (it ends itself).
     */
    @Test fun homeIsOnScreenOnEveryFaceButThoseThatEndAtOneTap() {
        for (forward in listOf(true, false)) assertTrue(chrome(forward = forward).dock)
        val takers = listOf(chrome(ringing = true), chrome(sheet = true), chrome(calm = true), chrome(blank = true), chrome(camera = true))
        assertTrue(takers.none { it.dock })
    }

    /**
     * Where he stands: on the bare screen as before; in the shell at Home beside the tiles and in an app peeking from the
     * corner, and centre stage when he has the floor. Night, a sheet and a card place him as they always did.
     */
    @Test fun heRestsAtHomeOrPeeksAndComesToTheMiddleForHisMoment() {
        fun spot(calm: Boolean = false, sheet: Boolean = false, card: Boolean = false, rest: Spot? = null) = spotFor(calm, sheet, card, rest)
        assertEquals(Spot.CENTRE, spot())
        assertEquals(Spot.HOME, spot(rest = Spot.HOME))
        assertEquals(Spot.PEEK, spot(rest = Spot.PEEK))
        assertEquals(Spot.BESIDE, spot(card = true))
        assertEquals(Spot.SHEET, spot(sheet = true, card = true, rest = Spot.PEEK))
        assertEquals(Spot.NIGHT, spot(calm = true, sheet = true, card = true, rest = Spot.HOME))
    }

    /**
     * D5 and D20: with tiles and a dock on the screen, a tap talks only when it lands on Bob. A ring still stops at any
     * tap, and the night's glow still lifts at any tap. The bare screen, with nothing else to tap, takes them all.
     */
    @Test fun aTapTalksOnlyWhenItLandsOnBob() {
        assertTrue(tapReaches(shell = true, onBob = true, ringing = false, calm = false))
        assertFalse("a tap on the ground beside him", tapReaches(shell = true, onBob = false, ringing = false, calm = false))
        assertTrue("a ring stops at any tap", tapReaches(shell = true, onBob = false, ringing = true, calm = false))
        assertTrue("the night's glow lifts at any tap", tapReaches(shell = true, onBob = false, ringing = false, calm = true))
        assertTrue(tapReaches(shell = false, onBob = false, ringing = false, calm = false))
    }

    /** A hold squishes Bob only when it is on him: a long-press on a tile (to pin it) or on the ground is not his. */
    @Test fun aHoldSquishesBobOnlyOnHim() {
        assertTrue(pressReaches(shell = true, onBob = true))
        assertFalse(pressReaches(shell = true, onBob = false))
        assertTrue("the bare stage is all his", pressReaches(shell = false, onBob = false))
    }

    /**
     * C-4.1-m: while an app's empty state has the stage the corner Bob is not there: a press or a tap on his corner is not
     * his, and the screen reader has no Bob node to land on. Back out of the app, he is all there again.
     */
    @Test fun aHiddenCornerBobTakesNoTapAndNoScreenReader() {
        assertFalse("a press on his empty corner", pressReaches(shell = true, onBob = onBob(away = true, hit = true)))
        assertFalse("a tap on his empty corner", tapReaches(shell = true, onBob = onBob(away = true, hit = true), ringing = false, calm = false))
        assertFalse("no semantics node for a hidden Bob", bobSpoken(away = true))
        assertTrue("left the app: a tap on him is his again", tapReaches(shell = true, onBob = onBob(away = false, hit = true), ringing = false, calm = false))
        assertTrue(pressReaches(shell = true, onBob = onBob(away = false, hit = true)))
        assertTrue("and the screen reader finds him", bobSpoken(away = false))
    }

    /**
     * Do not disturb dims the screen only while nobody uses the box: idle at Ready, on the home. Never in an app (a person
     * reading their timers), never in a turn or under the selfie, and never before the idle minute.
     */
    @Test fun doNotDisturbDimsOnlyAtRestOnTheHome() {
        assertTrue(restsAtHome(idle = true, Screen.Ready, selfie = false, rest = Spot.HOME))
        assertTrue("the bare stage has no apps", restsAtHome(idle = true, Screen.Ready, selfie = false, rest = null))
        assertFalse("someone is using the box", restsAtHome(idle = false, Screen.Ready, selfie = false, rest = Spot.HOME))
        assertFalse("inside an app", restsAtHome(idle = true, Screen.Ready, selfie = false, rest = Spot.PEEK))
        assertFalse(restsAtHome(idle = true, Screen.Speaking, selfie = false, rest = Spot.HOME))
        assertFalse(restsAtHome(idle = true, Screen.Ready, selfie = true, rest = Spot.HOME))
    }

    /** Bob's node carries a screen reader's action, named for what a tap on him does now. */
    @Test fun aScreenReadersActionOnBobSaysWhatATapDoes() {
        assertEquals("Talk to Bob", bobAction(Act.READY))
        assertEquals("Talk to Bob", bobAction(Act.FOLLOW_UP))
        assertEquals("Done talking", bobAction(Act.LISTENING))
        assertEquals("Stop Bob", bobAction(Act.THINKING))
        assertEquals("Stop Bob", bobAction(Act.SPEAKING))
        assertEquals("Wake Bob", bobAction(Act.ASLEEP))
        for (act in Act.entries) assertTrue("$act", bobAction(act).isNotBlank())
    }

    /** In the shell his tap target is where he stands: beside the tiles, and small in the corner of an app. */
    @Test fun hisTapTargetFollowsHimHomeAndIntoTheCorner() {
        val lift = BobLayout.DOCK_LIFT
        val home = BobLayout.place(1280, 800, Spot.HOME, lift = lift).hitBox(BobLayout.MIN_HIT)
        assertTrue(home.contains(384f, 400f))
        assertFalse("the clock's corner", home.contains(100f, 60f))
        assertFalse("a tile", home.contains(740f, 180f))
        assertFalse("the dock's Home button", home.contains(120f, 744f))
        val peek = BobLayout.hitBox(1280, 800, Spot.PEEK)
        assertTrue(peek.contains(1160f, 640f))
        assertFalse("the app's content", peek.contains(640f, 400f))
        assertFalse("the dock's Recents button under him", peek.contains(1160f, 760f))
    }

    /**
     * What he says under himself at rest in the shell: on Home only the invitation to talk (the Timers tile counts the
     * timer down, and a line he must say brings him forward instead); peeking in an app, nothing.
     */
    @Test fun atRestOnHomeHeOnlyInvitesATurnAndInAnAppHeSaysNothing() {
        val live = Live(wakePhrase = "Hey Bob", tappedDay = 1L)
        val ready = BoxModel(screen = Screen.Ready)
        fun line(m: BoxModel, rest: Spot?) = lineFor(m.screen, m, live, hidden = false, follow = false, now = 0L, rest = rest, today = 1L)
        assertEquals(Line.Say("Say “Hey Bob”", soft = true), line(ready, Spot.HOME))
        assertEquals(Line.Say("Tap to talk", soft = true), line(ready.copy(settings = DeviceSettings(mode = DeviceMode.PTT)), Spot.HOME))
        val timing = ready.copy(timers = listOf(TimerChip("t1", "timer", "Pasta", 2_000_000L)))
        assertEquals(Line.Say("Say “Hey Bob”", soft = true), line(timing, Spot.HOME))
        assertEquals(Line.Chip(timing.timers[0]), line(timing, null)) // the bare screen keeps the chip
        // A person stepped past his line (he is offline, say): he rests without it.
        assertNull(line(ready.copy(screen = Screen.Offline(0)), Spot.HOME))
        assertNull(line(ready.copy(lastNotice = "Your Pasta timer went off"), Spot.HOME))
        for (m in listOf(ready, timing, ready.copy(screen = Screen.Connecting))) assertNull(line(m, Spot.PEEK))
        // The mic off: he invites nobody to talk, at home or on the bare screen, and says softly why.
        val deaf = ready.copy(micOff = true)
        assertEquals(Line.Say(MIC_OFF_INVITE, soft = true), line(deaf, Spot.HOME))
        assertEquals(Line.Say(MIC_OFF_INVITE, soft = true), line(deaf, null))
    }
}
