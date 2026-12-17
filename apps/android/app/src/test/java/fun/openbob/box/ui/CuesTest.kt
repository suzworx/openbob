package `fun`.openbob.box.ui

import `fun`.openbob.box.Pose
import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.TourCue
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * What the screen tells Bob ([cues]): each moment once, as it begins or ends, never again while it lasts. The update
 * sheet rising is his Gift (BobDirector.gift): he presents the fresh Bob like a present.
 */
class CuesTest {
    private val none = emptyList<Cue>()

    @Test fun nothingNewSaysNothing() {
        assertEquals(none, cues(Moments(), Moments()))
        val busy = Moments(pose = Pose.CURIOUS, card = Card.Scene(SceneCard("weather_sun", null, 21, 9_000)), update = true)
        assertEquals(none, cues(busy, busy))
    }

    @Test fun bobPresentsTheUpdateOnceAsItsSheetRises() {
        assertEquals(listOf(Cue.Gift), cues(Moments(), Moments(update = true)))
        assertEquals(none, cues(Moments(update = true), Moments(update = true)))
        // The sheet going needs no cue (the gift plays out); offered again, a new gift.
        assertEquals(none, cues(Moments(update = true), Moments()))
    }

    /** RingDance (BobDirector.ring) while a timer rings, the thank-you (ringDone) as it stops; the next one dances anew. */
    @Test fun aRingStartsTheDanceAndItsStopTheThankYou() {
        assertEquals(listOf(Cue.Ring), cues(Moments(), Moments(ring = "tm_0123456789")))
        assertEquals(none, cues(Moments(ring = "tm_0123456789"), Moments(ring = "tm_0123456789")))
        assertEquals(listOf(Cue.RingDone), cues(Moments(ring = "tm_0123456789"), Moments()))
        assertEquals(listOf(Cue.RingDone, Cue.Ring), cues(Moments(ring = "tm_0123456789"), Moments(ring = "tm_9876543210")))
    }

    @Test fun eachOtherMomentCuesOnceAsItBegins() {
        assertEquals(listOf(Cue.Express(Pose.PLAYFUL)), cues(Moments(), Moments(pose = Pose.PLAYFUL)))
        assertEquals(listOf(Cue.Express(null)), cues(Moments(pose = Pose.PLAYFUL), Moments()))
        val success = SceneCard("success", null, null, 9_000)
        assertEquals(listOf(Cue.Cheer(celebrate = true)), cues(Moments(), Moments(scene = success)))
        assertEquals(listOf(Cue.Cheer(celebrate = false)), cues(Moments(), Moments(scene = success.copy(scene = "task_added"))))
        // A weather card earns a glance, not a cheer.
        val weather = SceneCard("weather_sun", null, 21, 9_000)
        assertEquals(listOf(Cue.Glance), cues(Moments(), Moments(scene = weather, card = Card.Scene(weather))))
        assertEquals(listOf(Cue.Glance), cues(Moments(), Moments(print = true)))
        assertEquals(listOf(Cue.Selfie), cues(Moments(), Moments(camera = true)))
        assertEquals(listOf(Cue.SelfieDone, Cue.Glance), cues(Moments(camera = true), Moments(print = true)).sortedBy { it is Cue.Glance })
    }

    /** Row 32.1: a new banner (its id) has Bob point at it once, toward the side it is on from where he stands (BobDirector.pointAt). */
    @Test fun aNewBannerMakesBobPointAtItOnce() {
        assertEquals(listOf(Cue.Point(1f)), cues(Moments(), Moments(banner = "undo:timers", bannerSide = 1f)))
        assertEquals(listOf(Cue.Point(-1f)), cues(Moments(), Moments(banner = "undo:timers", bannerSide = -1f)))
        // Another banner in its place is new: he points again.
        assertEquals(listOf(Cue.Point(1f)), cues(Moments(banner = "undo:timers"), Moments(banner = "undo:weather")))
    }

    /** The same banner on every recomposition (or Bob moving under it) says nothing; its going needs no cue. */
    @Test fun aBannerThatStaysNeverPointsAgain() {
        val up = Moments(banner = "undo:timers", bannerSide = 1f)
        assertEquals(none, cues(up, up))
        assertEquals(none, cues(up, up.copy(bannerSide = -1f)))
        assertEquals(none, cues(up, Moments()))
    }

    /** With the system's animations off he does not point at all. */
    @Test fun noPointUnderReducedMotion() {
        assertEquals(none, cues(Moments(), Moments(banner = "undo:timers"), reduced = true))
    }

    /** Asleep (the night's calm, Act.ASLEEP) a banner does not wake him to point. */
    @Test fun noPointWhileAsleep() {
        assertEquals(none, cues(Moments(asleep = true), Moments(asleep = true, banner = "undo:timers")))
    }

    /** At night (Spot.NIGHT, the same calm) a banner arriving as he falls asleep does not make him point either. */
    @Test fun noPointAtNight() {
        assertEquals(none, cues(Moments(), Moments(asleep = true, banner = "undo:timers")))
    }

    /** C-19-j: while it is night (live.night), even with the calm off or woken, a banner does not make him point. */
    @Test fun noPointWhileItIsNightEvenAwake() {
        assertEquals(none, cues(Moments(night = true), Moments(night = true, banner = "b1")))
    }

    /** While a timer or alarm rings he dances (RingDance); a banner does not add a lean to it. */
    @Test fun noPointWhileRinging() {
        val ring = Moments(ring = "tm_0123456789")
        assertEquals(none, cues(ring, ring.copy(banner = "undo:timers")))
    }

    /** The same banner id back after it was dismissed is new again: he points again (intended). */
    @Test fun theSameBannerBackAfterADismissPointsAgain() {
        val up = Moments(banner = "undo:timers", bannerSide = 1f)
        assertEquals(none, cues(up, Moments()))
        assertEquals(listOf(Cue.Point(1f)), cues(Moments(), up))
    }

    /** The banner sits top centre: to his right where he stands left of centre (Home, beside a card), to his left peeking from the right. */
    @Test fun theBannerIsToTheSideAwayFromWhereHeStands() {
        assertEquals(1f, bannerSide(Spot.HOME))
        assertEquals(1f, bannerSide(Spot.BESIDE))
        assertEquals(-1f, bannerSide(Spot.PEEK))
    }

    /**
     * E-34-c: every Meet Bob card the box asks a move for is one cue, even the same card again after a replay (its time
     * is new); the tour's end says nothing and lets the last move play out.
     */
    @Test fun eachMeetBobCardIsOneMoveAndAReplayIsANewAsk() {
        val first = TourCue(0, 1_000)
        assertEquals(listOf(Cue.Tour(0)), cues(Moments(), Moments(tour = first)))
        assertEquals(none, cues(Moments(tour = first), Moments(tour = first)))
        assertEquals(listOf(Cue.Tour(1)), cues(Moments(tour = first), Moments(tour = TourCue(1, 2_000))))
        assertEquals(listOf(Cue.Tour(0)), cues(Moments(tour = first), Moments(tour = first.copy(atMs = 5_000))))
        assertEquals(none, cues(Moments(tour = first), Moments()))
    }

    /**
     * E-3.3-c: a walk-up's light makes him glance up once, however often the shell recomposes while it lasts; the same
     * glow never cues twice, a new one does, and its going needs no cue.
     */
    @Test fun aWalkUpIsOneGlance() {
        assertEquals(listOf(Cue.WalkUp), cues(Moments(), Moments(glow = 42L)))
        assertEquals(none, cues(Moments(glow = 42L), Moments(glow = 42L)))
        assertEquals(listOf(Cue.WalkUp), cues(Moments(glow = 42L), Moments(glow = 43L)))
        assertEquals(none, cues(Moments(glow = 42L), Moments()))
    }
}
