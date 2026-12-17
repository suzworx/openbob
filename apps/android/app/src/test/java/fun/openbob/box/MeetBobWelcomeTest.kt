package `fun`.openbob.box

import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Meet Bob (plan section 34) at the seam where the box learns it is paired: [OsController.box] reads the edges of what
 * the box reports — a fresh device token and this socket's first welcome after it — and hands them to the machine.
 * A restart on the token the box already had does neither.
 */
class MeetBobWelcomeTest {
    private var saved: String? = null
    private var now = 1_800_000_000_000L

    private fun controller(load: () -> String? = { saved }) =
        OsController(load = load, save = { saved = it }, setBox = { _, _, _ -> }, now = { now })

    /** The box as its model reports it: unpaired, paired but silent, then welcomed. */
    private fun box(os: OsController, hasToken: Boolean, welcomed: Boolean) =
        os.box(BoxModel(screen = if (welcomed) Screen.Ready else Screen.Connecting, hasToken = hasToken, welcomed = welcomed))

    @Test
    fun theTourStartsOnTheFirstWelcomeAfterTheBoxGotItsToken() {
        val os = controller()
        box(os, hasToken = false, welcomed = false)
        assertNull("nothing while unpaired", os.model.value.meetBob)
        box(os, hasToken = true, welcomed = false)
        assertNull("a token alone is not a welcome", os.model.value.meetBob)
        box(os, hasToken = true, welcomed = true)
        assertNotNull("the first welcome after pairing", os.model.value.meetBob)
        assertFalse("the tour is not seen until it ends, so a kill mid-tour tours again", os.model.value.seen)
    }

    @Test
    fun eachCardTheBoxMovesBobForReachesTheRigAndIsClearedWhenTheTourEnds() {
        val os = controller()
        box(os, hasToken = false, welcomed = false)
        box(os, hasToken = true, welcomed = false)
        box(os, hasToken = true, welcomed = true)
        assertEquals("the greeting is the rig's first move", TourCue(0, now), os.tour.value)
        os.go(Catalog.MEET_NEXT)
        assertEquals("the next card is a new move", TourCue(1, now), os.tour.value)
        os.go(Catalog.MEET_SKIP)
        assertNull("the tour is over: nothing asks him to point", os.tour.value)
        // A replay asks again, even for the card he moved for before (the StateFlow went back to its first ask).
        os.go(Catalog.MEET)
        assertEquals(TourCue(0, now), os.tour.value)
    }

    @Test
    fun aReconnectsWelcomeAndARestartDoNotTourABoxThatHasMetBob() {
        val os = controller()
        box(os, hasToken = false, welcomed = false)
        box(os, hasToken = true, welcomed = false)
        box(os, hasToken = true, welcomed = true)
        os.go(Catalog.MEET_SKIP)
        // The socket drops and comes back: welcomed falls, then rises again.
        box(os, hasToken = true, welcomed = false)
        box(os, hasToken = true, welcomed = true)
        assertNull(os.model.value.meetBob)
        assertTrue(os.model.value.seen)
        // A whole restart on the same token: the saved line says the box has met Bob.
        assertTrue(OsStore.decode(saved).seen)
        val again = controller()
        box(again, hasToken = true, welcomed = false)
        box(again, hasToken = true, welcomed = true)
        assertNull("seen persisted, so no second tour", again.model.value.meetBob)
    }

    @Test
    fun aFreshTokenClearsSeenSoTheNextWelcomeToursTheBoxAgain() {
        val os = controller()
        box(os, hasToken = false, welcomed = false)
        box(os, hasToken = true, welcomed = false)
        box(os, hasToken = true, welcomed = true)
        assertNotNull(os.model.value.meetBob)
        os.go(Catalog.MEET_SKIP)
        assertFalse(os.model.value.meetBob != null)
        assertTrue(os.model.value.seen)
        // The server refuses the token: the box forgets it, pairs again, gets a fresh one.
        box(os, hasToken = false, welcomed = false)
        box(os, hasToken = true, welcomed = false)
        assertFalse("a fresh token clears seen", os.model.value.seen)
        box(os, hasToken = true, welcomed = true)
        assertNotNull("so the next welcome tours it again", os.model.value.meetBob)
    }

    @Test
    fun aResetClearsSeenBecauseTheSettingsLineIsGone() {
        // A reset is the app's storage being erased (uninstall / `adb shell pm clear fun.openbob.box`, apps/android
        // README): the line Bob OS saves under OsController.KEY_SETTINGS is not there, so OsController's init decodes
        // OsStore's defaults — seen = false — and the next welcome tours the box again.
        saved = null
        val os = controller()
        assertFalse("the box that saved nothing has not met Bob", OsStore.decode(saved).seen)
        box(os, hasToken = false, welcomed = false)
        box(os, hasToken = true, welcomed = false)
        box(os, hasToken = true, welcomed = true)
        assertNotNull("so the tour runs", os.model.value.meetBob)
        assertFalse("and only its end marks the box seen", os.model.value.seen)
    }
}
