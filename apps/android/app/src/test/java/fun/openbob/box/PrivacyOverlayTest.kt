package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Row 13.1: over another app the dot says what the box's microphone and cameras do, whoever uses them. */
class PrivacyOverlayTest {
    @Test
    fun anyRecordingIsTheMicOnAndAnyCameraHeldOpenIsTheCameraOn() {
        assertEquals(PrivacyOverlay.State(micOn = false, cameraOn = false), PrivacyOverlay.stateOf(recordings = 0, camerasInUse = 0))
        assertEquals(PrivacyOverlay.State(micOn = true, cameraOn = false), PrivacyOverlay.stateOf(recordings = 1, camerasInUse = 0))
        assertEquals(PrivacyOverlay.State(micOn = false, cameraOn = true), PrivacyOverlay.stateOf(recordings = 0, camerasInUse = 1))
        assertEquals(PrivacyOverlay.State(micOn = true, cameraOn = true), PrivacyOverlay.stateOf(recordings = 2, camerasInUse = 2))
    }

    /**
     * Only the box's own Bob, its HOME, puts the pill over other apps: a Bob that is not HOME (a dev install, the local
     * build beside the household's) is just an app another app may cover, and the pill would follow it everywhere.
     */
    @Test
    fun onlyTheHomeBobShowsItAndNeverWhileGoingOrTurning() {
        assertTrue(PrivacyOverlay.shows(home = true, local = false, finishing = false, changing = false))
        assertFalse("not HOME", PrivacyOverlay.shows(home = false, local = false, finishing = false, changing = false))
        assertFalse("the local build", PrivacyOverlay.shows(home = true, local = true, finishing = false, changing = false))
        assertFalse("finishing", PrivacyOverlay.shows(home = true, local = false, finishing = true, changing = false))
        assertFalse("a rotation", PrivacyOverlay.shows(home = true, local = false, finishing = false, changing = true))
    }
}
