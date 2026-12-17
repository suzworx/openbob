package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The grown-up gate (decision D28, plan section 36): one rule in OsMachine. A 4-year-old plays with Bob; nothing he taps
 * or says reaches the settings or the privacy switches, and an adult is through in two taps.
 */
class GateTest {
    private var model = LOCKED
    private var now = 1_000_000L
    private var fx: List<OsEffect> = emptyList()

    private fun on(e: OsEvent): OsModel {
        val step = OsMachine.step(model, e, now)
        model = step.model
        fx = step.effects
        return model
    }

    private fun go(target: String, value: String? = null, source: Source = Source.TOUCH): OsModel = on(OsEvent.Go(target, value, source))
    private fun type(number: Int) = "%02d".format(number).forEach { on(OsEvent.GateDigit(it.digitToInt())) }
    private fun answer() = type(model.gate!!.sum.answer)
    private fun wrong() = type((model.gate!!.sum.answer + 1) % 100)
    /** The model with the gate's own fields (and the touch clock) left out: what a gated move must leave as it was. */
    private fun OsModel.untouched(): OsModel = copy(gate = null, gateSeed = 0, lastSum = null, lastTouchMs = 0)

    @Test
    fun theGrownUpTargetsAreSettingsTheSystemPanelsThePrivacySwitchesGuestModeTheModeAndTheDocksPins() {
        assertEquals(GATED.keys.toList(), Catalog.all.filter { it.gated }.map { it.id })
        // Talking, timers, home, Recents, All apps, and the volume, the brightness and do not disturb stay everyone's.
        for (id in OPEN.keys) assertFalse(id, Catalog.find(id)!!.gated)
        assertEquals(Catalog.all.map { it.id }.toSet(), GATED.keys + OPEN.keys + OTHER)
    }

    /** Every gated target, from every source: a finger, a gesture and a voice in the room are asked; the phone and the box are not. */
    @Test
    fun everyGatedTargetAsksEverySourceAtTheBoxAndNeverTheOwnersPhoneOrTheBoxItself() {
        for ((target, value) in GATED) for (source in Source.entries) {
            model = LOCKED
            val before = model
            go(target, value, source)
            val name = "$target from $source"
            if (source.atTheBox) {
                val gate = model.gate
                assertNotNull(name, gate)
                assertEquals(name, Triple(target, value, source), Triple(gate!!.target, gate.value, gate.source))
                assertEquals(name, "", gate.typed)
                assertEquals("$name: nothing else moved", before.untouched(), model.untouched())
                assertFalse(name, model.unlocked)
                // By voice Bob says where to answer; a tap needs no words.
                assertEquals(name, if (source == Source.VOICE) listOf(OsEffect.Say(OsMachine.SAY_GROWN_UP)) else emptyList(), fx)
            } else {
                assertNull(name, model.gate)
                assertTrue("$name: it acted", before.untouched() != model.untouched() || fx.isNotEmpty())
            }
        }
    }

    /** A child's long-press on a tile is a pin or an unpin: the dock is the household's, so it asks, and nothing changes. */
    @Test
    fun aLongPressOnATileCannotChangeTheDockWithoutTheSum() {
        val pins = model.pins
        go("unpin", "app:time:timers")
        assertNotNull(model.gate)
        assertEquals(pins, model.pins)
        wrong()
        assertEquals(pins, model.pins)
        go("pin", "app:music")
        assertNotNull(model.gate)
        on(OsEvent.GateClose)
        assertEquals(pins, model.pins)
        assertTrue("nothing was saved", fx.none { it is OsEffect.Persist })
        // A grown-up's long-press: the sum, then the pin lands.
        go("pin", "app:music")
        answer()
        assertEquals(pins + "app:music", model.pins)
        assertTrue(fx.toString(), fx.any { it is OsEffect.Persist })
    }

    /** The same Go from every way in: the home's tile, the dock's pin, All apps, a card in Recents and voice cannot differ. */
    @Test
    fun allAppsAndACardInRecentsCannotGoAroundTheGate() {
        go("app:apps")
        assertEquals(Surface.App("app:apps"), model.top)
        go("app:settings")
        assertNotNull(model.gate)
        assertEquals(Surface.App("app:apps"), model.top)
        // An adult opens Settings and locks again: its card stays in Recents, and asks like any other way in.
        answer()
        assertEquals(Surface.App("app:settings"), model.top)
        on(OsEvent.Lock)
        assertEquals(listOf("app:settings", "app:apps"), model.recents)
        go("recents")
        go("app:settings")
        assertNotNull(model.gate)
        assertEquals(Surface.Recents, model.top)
        assertFalse(model.stack.any { it == Surface.App("app:settings") })
    }

    @Test
    fun aRightAnswerInTwoTapsRunsTheWaitingMoveAndUnlocksTheBox() {
        go("app:settings", "sound")
        val sum = model.gate!!.sum
        on(OsEvent.GateDigit(sum.answer / 10))
        assertEquals("one digit answers nothing", "${sum.answer / 10}", model.gate!!.typed)
        assertEquals(HOME, model.stack)
        on(OsEvent.GateDigit(sum.answer % 10))
        assertNull(model.gate)
        assertEquals(Surface.App("app:settings", listOf("sound")), model.top)
        assertEquals(now + OsMachine.UNLOCK_MS, model.unlockedUntilMs)
        assertTrue(model.unlocked)
        // Unlocked, the next grown-up thing opens with no sum, whatever it is.
        go("home")
        for ((target, value) in GATED) {
            go(target, value)
            assertNull(target, model.gate)
        }
    }

    @Test
    fun aWrongAnswerClosesTheCardOpensNothingAndTheNextTryHasANewSum() {
        go("app:settings")
        val first = model.gate!!.sum
        wrong()
        assertNull(model.gate)
        assertEquals(HOME, model.stack)
        assertFalse(model.unlocked)
        assertTrue("nothing scolds", fx.isEmpty())
        assertNull(model.lastRefusal)
        go("app:settings")
        assertNotEquals(first.answer, model.gate!!.sum.answer)
    }

    /** No lockout and no count: a hundred wrong tries cost nothing, and the right answer still opens. */
    @Test
    fun aHundredWrongTriesThenARightOneOpens() {
        repeat(100) {
            go("app:settings")
            wrong()
            assertNull(model.gate)
            assertEquals(HOME, model.stack)
            assertFalse(model.unlocked)
        }
        go("app:settings")
        answer()
        assertEquals(Surface.App("app:settings"), model.top)
        assertTrue(model.unlocked)
    }

    @Test
    fun thePadsBackspaceAndCloseKeyAndBackAndAnyOtherMoveAnswerNothing() {
        go("app:settings")
        val sum = model.gate!!.sum
        on(OsEvent.GateDigit((sum.answer / 10 + 1) % 10)) // a slip of the finger
        on(OsEvent.GateErase)
        assertEquals("", model.gate!!.typed)
        on(OsEvent.GateErase) // nothing to erase
        on(OsEvent.GateDigit(12)) // not a key
        assertEquals("", model.gate!!.typed)
        answer()
        assertEquals(Surface.App("app:settings"), model.top)
        on(OsEvent.Lock)
        // The close key.
        go("app:settings")
        on(OsEvent.GateClose)
        assertNull(model.gate)
        assertEquals(HOME, model.stack)
        // Back closes the card and goes nowhere else.
        go("app:time:timers")
        go("app:settings")
        on(OsEvent.Back(Source.TOUCH))
        assertNull(model.gate)
        assertEquals(Surface.App("app:time:timers"), model.top)
        // Any other move takes its place.
        go("app:settings")
        go("home")
        assertNull(model.gate)
        assertEquals(HOME, model.stack)
        assertFalse(model.unlocked)
        // A digit with no card is nothing.
        val still = model
        on(OsEvent.GateDigit(4))
        on(OsEvent.GateDigit(2))
        assertEquals(still.untouched(), model.untouched())
    }

    /** Two minutes, fixed from the right answer: nothing a person does in between makes it longer. */
    @Test
    fun theWindowIsExactlyTwoMinutesAndATouchDoesNotExtendIt() {
        assertEquals(120_000L, OsMachine.UNLOCK_MS)
        go("app:settings")
        answer()
        val t0 = now
        now = t0 + 60_000
        on(OsEvent.Touched)
        go("qs:volume", "4")
        on(OsEvent.Tick(NOON))
        assertEquals(t0 + OsMachine.UNLOCK_MS, model.unlockedUntilMs)
        now = t0 + OsMachine.UNLOCK_MS - 1
        on(OsEvent.Tick(NOON))
        go("qs:camera", "off")
        assertNull("still unlocked in the last millisecond", model.gate)
        assertFalse(model.camera)
        now = t0 + OsMachine.UNLOCK_MS
        go("qs:camera", "on")
        assertNotNull("locked when the time is up, even before the clock's next tick", model.gate)
        assertFalse(model.camera)
        on(OsEvent.GateClose)
        on(OsEvent.Tick(NOON))
        assertFalse(model.unlocked)
        assertEquals(0L, model.unlockedUntilMs)
    }

    /**
     * The window is counted on the wall clock. A clock set back would stretch it, so a window that ends further away than
     * two minutes is a clock change: the box locks.
     */
    @Test
    fun aClockSetBackLocksTheBoxInsteadOfStretchingTheWindow() {
        go("app:settings")
        answer()
        val t0 = now
        now = t0 - 10 * 60_000
        go("home")
        go("qs:camera", "off")
        assertNotNull("the gate asks: the window would have lasted twelve minutes", model.gate)
        assertTrue(model.camera)
        on(OsEvent.GateClose)
        // And the clock's tick locks it, sending an open Settings home.
        model = LOCKED
        now = t0
        go("app:settings")
        answer()
        now = t0 - 10 * 60_000
        on(OsEvent.Tick(NOON))
        assertFalse(model.unlocked)
        assertEquals(HOME, model.stack)
        // A clock set forward only ends it sooner.
        go("app:settings")
        answer()
        now += 10 * 60_000
        go("qs:camera", "off")
        assertNotNull(model.gate)
    }

    @Test
    fun whenTheTimeEndsAnOpenSettingsGoesHome() {
        go("app:time:timers")
        go("app:settings")
        answer()
        assertEquals(listOf(Surface.Home, Surface.App("app:time:timers"), Surface.App("app:settings")), model.stack)
        now += OsMachine.UNLOCK_MS
        on(OsEvent.Tick(NOON))
        assertFalse(model.unlocked)
        assertEquals(HOME, model.stack)
        // Another app in front stays in front: only the grown-up one leaves.
        go("app:settings")
        answer()
        go("app:time:timers")
        now += OsMachine.UNLOCK_MS
        on(OsEvent.Tick(NOON))
        assertEquals(listOf(Surface.Home, Surface.App("app:time:timers")), model.stack)
    }

    @Test
    fun aTapOnThePadlockLocksAtOnceAndAnOpenSettingsGoesHome() {
        go("app:settings")
        answer()
        on(OsEvent.Lock)
        assertFalse(model.unlocked)
        assertEquals(HOME, model.stack)
        go("app:settings")
        assertNotNull("and the gate asks again", model.gate)
        // Recents over Settings: the card under it goes too.
        answer()
        go("recents")
        on(OsEvent.Lock)
        assertEquals(listOf(Surface.Home, Surface.Recents), model.stack)
        // Locking a locked box is nothing.
        val locked = model
        on(OsEvent.Lock)
        assertEquals(locked.untouched(), model.untouched())
    }

    /** Not saved: the settings that survive a restart carry no unlock, so every start is locked. */
    @Test
    fun aRestartStartsLocked() {
        go("app:settings")
        answer()
        val saved = model.settings
        model = LOCKED
        on(OsEvent.SettingsLoaded(saved))
        assertFalse(model.unlocked)
        assertEquals(HOME, model.stack)
        go("app:settings")
        assertNotNull(model.gate)
    }

    /** What a child may always do, from every source, on a locked box: none of it ever asks. */
    @Test
    fun talkingTimersHomeRecentsAllAppsAndTheOpenQuickSettingsAreNeverGated() {
        for ((target, value) in OPEN) for (source in Source.entries) {
            model = LOCKED
            go(target, value, source)
            assertNull("$target from $source", model.gate)
        }
        model = LOCKED
        for (e in listOf(OsEvent.Back(Source.TOUCH), OsEvent.Touched, OsEvent.BobBusy(true), OsEvent.BobBusy(false), OsEvent.CloseRecent("app:time:timers"),
            OsEvent.Tick(NOON), OsEvent.Presence)) {
            on(e)
            assertNull("$e", model.gate)
        }
    }

    /** The gate comes before the risky action's confirm: the sum first, then "are you sure". */
    @Test
    fun theGateComesBeforeTheConfirm() {
        go("privacy", "on", Source.REMOTE)
        assertTrue(model.privacy)
        go("privacy", "off")
        assertNotNull(model.gate)
        assertNull(model.confirm)
        answer()
        assertNull(model.gate)
        assertEquals(Confirm("privacy", "off", now + OsMachine.CONFIRM_MS), model.confirm)
        assertTrue("not off until the card says yes", model.privacy)
        on(OsEvent.ConfirmAnswer(true))
        assertFalse(model.privacy)
        // Locked while the confirm waits: the confirm goes with it.
        go("privacy", "on")
        go("privacy", "off")
        assertNotNull(model.confirm)
        on(OsEvent.Lock)
        assertNull(model.confirm)
        assertTrue(model.privacy)
    }

    /** Bob's turn takes the screen: the card closes. One a voice asked for inside a turn stays up, to be typed. */
    @Test
    fun aTurnClosesTheCardButAVoiceInsideATurnPutsItUp() {
        go("app:settings")
        on(OsEvent.BobBusy(true))
        assertNull(model.gate)
        assertEquals(HOME, model.stack)
        go("mode", "push_to_talk", Source.VOICE)
        assertNotNull(model.gate)
        assertEquals(Mode.HANDS_FREE, model.mode)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_GROWN_UP)), fx)
        on(OsEvent.BobBusy(false))
        assertNotNull("it waits for the answer after his turn", model.gate)
        answer()
        assertEquals(Mode.PUSH_TO_TALK, model.mode)
        assertTrue(fx.toString(), OsEffect.ApplyBoxSettings(Mode.PTT, false) in fx)
    }

    @Test
    fun aCardNobodyAnswersClosesByItself() {
        go("app:settings")
        now += OsMachine.GATE_MS - 1
        on(OsEvent.Tick(NOON))
        assertNotNull(model.gate)
        now += 1
        on(OsEvent.Tick(NOON))
        assertNull(model.gate)
        assertEquals(HOME, model.stack)
        assertFalse(model.unlocked)
    }

    /** `a` 4..9 times `b` 3..9: always two digits, new each time, and the same seed gives the same sums. */
    @Test
    fun theSumsStayInRangeOverManySeedsAndConsecutiveOnesDiffer() {
        val seen = HashSet<Sum>()
        for (start in 0L until 2_000L) {
            var seed = start * 0x5DEECE66DL - 7
            var last: Sum? = null
            repeat(25) {
                val (sum, next) = Sums.next(seed, last)
                assertTrue("$sum", sum.a in 4..9 && sum.b in 3..9)
                assertTrue("$sum", sum.answer in 12..81 && "${sum.answer}".length == 2)
                assertNotEquals("seed $start", last?.answer, sum.answer)
                assertNotEquals(seed, next)
                seen += sum
                last = sum
                seed = next
            }
        }
        assertEquals("every sum of the table comes up", 6 * 7, seen.size)
        // Pinned: the same seed, the same sums; another seed, others.
        fun sums(seed: Long): List<Sum> {
            model = LOCKED
            on(OsEvent.GateSeed(seed))
            return List(8) {
                go("app:settings")
                model.gate!!.sum.also { on(OsEvent.GateClose) }
            }
        }
        assertEquals(sums(42), sums(42))
        assertNotEquals(sums(42), sums(43))
        assertEquals(8, sums(42).zipWithNext().count { (a, b) -> a.answer != b.answer } + 1)
    }

    private companion object {
        const val NOON = 12 * 60
        val HOME = listOf<Surface>(Surface.Home)
        /** A box with every app, locked, as every start is (no slideshow, as on the box today). */
        val LOCKED = OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false), guestServer = true,
            familyNotes = listOf(Note(1, "Dad", "Dinner is ready!")))
        /** Every gated target, with a value that changes something. */
        val GATED: Map<String, String?> = linkedMapOf("app:settings" to null, "qs:mic" to "off", "qs:camera" to "off", "qs:wifi" to null,
            "portal" to null, "privacy" to "on", "mode" to "push_to_talk", "pin" to "app:music", "unpin" to "app:time:timers", "guest" to "on",
            "photo:delete" to "msg_0123456789", WorldClocks.TARGET to "Europe/London", FamilyBoard.DELETE to "1",
            Catalog.BEDTIME to "1260", Catalog.WAKE to "390", Catalog.TOUCH_SOUNDS to "off", Catalog.HEAR to "done")
        /** What stays open to everyone. */
        val OPEN: Map<String, String?> = linkedMapOf("home" to null, "back" to null, "close" to null, "recents" to null, "qs" to null,
            "qs:close" to null, "cancel" to null, "app:time:timers" to null, "app:apps" to null, "app:play:games" to null,
            "qs:volume" to "4", "qs:brightness" to "40", "dnd" to "on",
            // Meet Bob's own three (plan section 34): no setting behind them, so no sum either.
            Catalog.MEET to null, Catalog.MEET_NEXT to null, Catalog.MEET_SKIP to null,
            FamilyBoard.ADD to "Dad\nDinner is ready!")
        /** The rest of the catalog: other apps and the household's own preferences, open as they were. */
        val OTHER = setOf("app:tasks", "app:calendar", "app:media:gallery", "app:music", "app:smarthome", "app:baby", "app:calls", "app:media:camera",
            "night", "ambient", "scene", "personality") + setOf("app:play:draw", "app:calm:breathe", "app:time:clock", "app:play:stories",
            "app:family:board", "app:info:weather")
    }
}
