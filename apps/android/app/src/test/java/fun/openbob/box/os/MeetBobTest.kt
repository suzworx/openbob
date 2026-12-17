package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Meet Bob (plan section 34): the first-run tour — its state, its `seen` flag, its catalog targets and its 20 s per
 * card. The cards themselves are the shell's to draw (E-34-b); everything here is the machine's, on the machine's own
 * clock, so a JVM test drives it with a fake one.
 */
class MeetBobTest {
    private var model = OsModel(enabledApps = Catalog.appIds, night = NightSettings(scheduleOn = false))
    private var now = 1_000_000L
    private lateinit var fx: List<OsEffect>

    private fun on(e: OsEvent): OsModel {
        val step = OsMachine.step(model, e, now)
        model = step.model
        fx = step.effects
        return model
    }

    private fun go(target: String, value: String? = null, source: Source = Source.TOUCH): OsModel = on(OsEvent.Go(target, value, source))
    private fun tick(minute: Int = NOON): OsModel = on(OsEvent.Tick(minute))

    /** Every sound or motion the last step asked for: Bob's line and his move for the card (never the words themselves). */
    private fun said(): List<String> = fx.filterIsInstance<OsEffect.Say>().map { it.text }

    /** The greeting, started the way the box starts it: this socket's first welcome after pairing. */
    private fun welcomed(): OsModel = on(OsEvent.Welcomed)

    /** The card the tour is on, or null when it is not running. */
    private fun card(): Int? = model.meetBob?.card

    // The tour's own moves, as catalog targets

    @Test
    fun theThreeTourMovesAreCatalogTargetsWithTheirPhrasesAndNothingGuardingThem() {
        for ((id, phrase) in listOf(Catalog.MEET to "show me around", Catalog.MEET_NEXT to "next", Catalog.MEET_SKIP to "skip")) {
            val t = Catalog.find(id)!!
            assertEquals(id, TargetKind.NAV, t.kind)
            assertEquals(id, listOf(phrase), t.phrases.map { Catalog.normalise(it) })
            assertFalse("$id is no setting: the plan asks nothing of the grown-up gate", t.gated)
            assertEquals(id, Risk.NONE, t.risk)
            assertNull("$id takes no value", t.value)
        }
        // The tour is Bob's greeting, not a household thing: a guest standing at the box may still skip it. But it is
        // never on the wire's guest list (Catalog.guestTargets is what a guest's *turn* may name).
        assertFalse(Catalog.MEET in Catalog.guestTargets)
        assertEquals("meet" to null, match("Bob, show me around"))
        assertEquals("meet:next" to null, match("next"))
        assertEquals("meet:skip" to null, match("skip"))
    }

    private fun match(said: String): Pair<String, String?>? =
        Catalog.match(said, Catalog.targets(Catalog.appIds))?.let { it.target.id to it.value }

    // Starting and not starting again

    @Test
    fun theFirstWelcomeAfterPairingStartsTheTourWithoutMarkingItSeen() {
        welcomed()
        assertEquals(0, card())
        assertFalse("not seen while it runs: a box killed now tours again", model.seen)
        assertEquals(listOf(OsMachine.MEET_CARDS[0]), said())
        assertEquals(listOf(OsEffect.TourMove(0)), fx.filterIsInstance<OsEffect.TourMove>())
        // ... and nothing claims it has met Bob: no seen flag is on its way to disk with the greeting.
        assertTrue("no seen is saved yet", fx.none { it is OsEffect.Persist && it.settings.seen })
    }

    @Test
    fun aSecondWelcomeDoesNotRestartTheTourItHasAlreadySeen() {
        welcomed()
        go(Catalog.MEET_SKIP)
        assertNull(card())
        assertTrue(model.seen)
        val tour = model.meetBob
        welcomed()
        assertEquals(tour, model.meetBob)
        assertNull(card())
        assertTrue(model.seen)
    }

    @Test
    fun aTourAlreadyRunningIsNotRestartedByAReconnectsWelcome() {
        welcomed()
        go(Catalog.MEET_NEXT)
        val running = model.meetBob
        welcomed()
        assertEquals("still on its second card", running, model.meetBob)
    }

    @Test
    fun showMeAroundStartsTheTourWheneverAskedEvenAfterItsSeen() {
        welcomed()
        go(Catalog.MEET_SKIP)
        assertNull(card())
        go(Catalog.MEET, source = Source.VOICE)
        assertEquals(0, card())
        assertTrue(model.seen)
    }

    // Advancing and ending

    @Test
    fun touchingBobFinishesTheGreetingAndHisTurnsEndMovesNothing() {
        welcomed()
        assertEquals(0, card())
        on(OsEvent.BobBusy(true))
        assertEquals("the touch is card 0's own move", 1, card())
        assertEquals(listOf(OsMachine.MEET_CARDS[1]), said())
        on(OsEvent.BobBusy(false))
        assertEquals("his turn ending moves nothing", 1, card())
    }

    @Test
    fun homeFinishesTheHomeCardAndQuickSettingsTheLast() {
        welcomed()
        go(Catalog.MEET_NEXT)
        assertEquals(1, card())
        go("home")
        assertEquals("Home is the Home card's own move", 2, card())
        go("qs")
        assertNull("quick settings finish the last card", card())
        assertTrue("and the tour that ran to its end is seen", model.seen)
    }

    @Test
    fun backFinishesTheLastCardAsItsWordsAskAndSoDoesTheBackTarget() {
        welcomed()
        go(Catalog.MEET_NEXT)
        go("home")
        assertEquals(2, card())
        on(OsEvent.Back(Source.TOUCH))
        assertNull(card())
        assertTrue(model.seen)
        // The same move said as the catalog's back target ("go back") finishes it too.
        go(Catalog.MEET)
        go(Catalog.MEET_NEXT)
        go("home")
        assertEquals(2, card())
        go(Catalog.BACK)
        assertNull(card())
        assertTrue(model.seen)
    }

    @Test
    fun onlyTheCardsOwnMoveFinishesIt() {
        welcomed()
        // Card 0 asks for a touch: Home, quick settings and Back leave it where it is.
        for (e in listOf<OsEvent>(OsEvent.Go("home", null, Source.TOUCH), OsEvent.Go("qs", null, Source.TOUCH), OsEvent.Back(Source.TOUCH))) {
            on(e)
            assertEquals("$e is not card 0's move", 0, card())
        }
        // Card 1 asks for Home: a touch, quick settings and Back leave it.
        go(Catalog.MEET_NEXT)
        for (e in listOf<OsEvent>(OsEvent.BobBusy(true), OsEvent.Go("qs", null, Source.TOUCH), OsEvent.Back(Source.TOUCH))) {
            on(e)
            assertEquals("$e is not card 1's move", 1, card())
        }
        // Card 2 asks for Back or quick settings: a touch and Home leave it; Back finishes it.
        go("home")
        assertEquals(2, card())
        on(OsEvent.BobBusy(false))
        on(OsEvent.BobBusy(true))
        assertEquals("a touch is not card 2's move", 2, card())
        go("home")
        assertEquals("Home is not card 2's move", 2, card())
        on(OsEvent.Back(Source.TOUCH))
        assertNull(card())
        assertTrue(model.seen)
    }

    @Test
    fun aMoveHeldByAWaitingCardFinishesNothingAndTheTourStays() {
        welcomed()
        go(Catalog.MEET_NEXT)
        go("home")
        assertEquals(2, card())
        // Privacy on asks before it comes off: the confirm card waits, and a control Back is held by it (security review F4).
        model = model.copy(privacy = true, unlockedUntilMs = now + OsMachine.UNLOCK_MS)
        go("privacy", "off")
        assertNotNull("a confirm card waits", model.confirm)
        val held = OsMachine.step(model, OsEvent.Back(Source.CONTROL), now).model
        assertEquals("the card moved nothing, so the tour did not move on", 2, held.meetBob?.card)
        assertNotNull("the confirm still waits", held.confirm)
    }

    @Test
    fun nextAdvancesOneCardSkipEndsTheTourAndNeitherNeedsItRunning() {
        welcomed()
        assertEquals(0, card())
        go(Catalog.MEET_NEXT)
        assertEquals(1, card())
        go(Catalog.MEET_NEXT)
        assertEquals(2, card())
        go(Catalog.MEET_SKIP)
        assertNull(card())
        assertTrue(model.seen)
        // With none running: next changes nothing, skip is nothing at all.
        go(Catalog.MEET_NEXT)
        assertNull(card())
        go(Catalog.MEET_SKIP)
        assertNull(card())
        assertTrue(model.seen)
    }

    @Test
    fun twentySecondsOfSilenceMovesTheTourOnAndTheLastCardEndsIt() {
        welcomed()
        assertEquals(0, card())
        now += OsMachine.MEET_MS - 1
        tick()
        assertEquals("a hair early is still this card", 0, card())
        now += 1
        tick()
        assertEquals(1, card())
        now += OsMachine.MEET_MS
        tick()
        assertEquals(2, card())
        now += OsMachine.MEET_MS
        tick()
        assertNull("the last card's move on ends the tour", card())
        assertTrue("and it is marked seen when the tour ends", model.seen)
    }

    @Test
    fun theClockAloneNeverAdvancesItOnlyTicksDo() {
        welcomed()
        now += 3 * OsMachine.MEET_MS
        assertEquals("the machine has no timer thread of its own", 0, card())
        tick()
        assertEquals("one Tick moves it on one card, however long the gap", 1, card())
    }

    // Night and Silent: words only

    @Test
    fun atNightTheTourStillRunsButSaysNothingAndMovesNothing() {
        model = model.copy(nightForced = true)
        welcomed()
        assertEquals(0, card())
        assertEquals("no voice at night: the card's own words are the words", emptyList<String>(), said())
        assertTrue("no motion at night", fx.none { it is OsEffect.TourMove })
        now += OsMachine.MEET_MS
        tick()
        assertEquals("the tour runs all the same", 1, card())
        assertEquals(emptyList<String>(), said())
        assertTrue(fx.none { it is OsEffect.TourMove })
    }

    @Test
    fun inSilentModeTheTourStillRunsButSaysNothingAndMovesNothing() {
        model = model.copy(mode = Mode.SILENT)
        welcomed()
        assertEquals(0, card())
        assertEquals(emptyList<String>(), said())
        assertTrue(fx.none { it is OsEffect.TourMove })
        go(Catalog.MEET_NEXT)
        assertEquals(1, card())
        assertEquals(emptyList<String>(), said())
        assertTrue(fx.none { it is OsEffect.TourMove })
    }

    // A guest's one card, and Settings' replay

    @Test
    fun aGuestsWholeTourIsTheOneGuestCard() {
        assertEquals(OsMachine.MEET_CARDS, OsMachine.meetCards(MeetBob(0, now)))
        assertEquals(listOf(OsMachine.MEET_GUEST_CARD), OsMachine.meetCards(MeetBob(0, now, guest = true)))
        guestIn()
        welcomed()
        assertEquals(0, card())
        assertTrue("a guest sees the guest's list", model.meetBob!!.guest)
        assertEquals(listOf(OsMachine.MEET_GUEST_CARD), said())
        assertEquals(listOf(OsEffect.TourMove(0)), fx.filterIsInstance<OsEffect.TourMove>())
        // The guest's card asks for the touch, as the greeting does: its own move finishes the whole tour.
        on(OsEvent.BobBusy(true))
        assertNull("one card is the whole tour", card())
        assertTrue(model.seen)
    }

    @Test
    fun settingsMeetBobReplaysTheTourWithNoGrownUpSum() {
        // Settings open by a grown-up (its own target is gated); the replay itself asks for nothing.
        model = model.copy(unlockedUntilMs = now + OsMachine.UNLOCK_MS)
        go("app:settings")
        assertEquals(Surface.App("app:settings"), model.top)
        val step = OsMachine.step(model, OsEvent.Go(Catalog.MEET, null, Source.TOUCH), now)
        assertNull("the tour changes nothing, so no sum asks for it", step.model.gate)
        assertEquals(0, step.model.meetBob?.card)
        assertEquals("and no setting changes with it", model.settings, step.model.settings)
        assertTrue(step.effects.contains(OsEffect.Say(OsMachine.MEET_CARDS[0])))
    }

    /** Guest mode entered by a grown-up at the box (the sum answered, then the confirm's yes), as the shell starts it. */
    private fun guestIn(name: String = "Grandma"): OsModel {
        model = model.copy(guestServer = true, unlockedUntilMs = now + OsMachine.UNLOCK_MS)
        go(Catalog.GUEST, name)
        on(OsEvent.ConfirmAnswer(true))
        assertEquals(name, model.guest)
        return model
    }

    // The settings it keeps

    @Test
    fun seenLivesInTheSettingsAndSurvivesARestart() {
        welcomed()
        assertFalse("a running tour has not been seen yet", model.settings.seen)
        go(Catalog.MEET_SKIP)
        assertTrue("Skip ends it, so seen is set", model.settings.seen)
        val saved = OsStore.encode(model.settings)
        val again = OsMachine.step(OsModel(enabledApps = Catalog.appIds), OsEvent.SettingsLoaded(OsStore.decode(saved)), now)
        assertTrue(again.model.seen)
        assertNull("a restart on a seen box waits for nothing", again.model.meetBob)
        // A box killed mid-tour saved seen = false: its next welcome starts the tour again at card 0, not half way.
        val killed = OsMachine.step(OsModel(enabledApps = Catalog.appIds), OsEvent.SettingsLoaded(OsSettings()), now)
        assertFalse(killed.model.seen)
        assertNull("a restart never resumes a tour", killed.model.meetBob)
        val resumed = OsMachine.step(killed.model, OsEvent.Welcomed, now)
        assertEquals("so it runs again from the first card", 0, resumed.model.meetBob?.card)
        assertFalse("and it is still not seen while it runs", resumed.model.seen)
        assertFalse("a box with nothing saved has not met Bob", OsStore.decode(null).seen)
        assertFalse("nor one whose line is only {}", OsStore.decode("{}").seen)
    }

    private companion object {
        const val NOON = 12 * 60
    }
}
