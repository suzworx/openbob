package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Row 14: Bob takes the screen back from the Settings he opened for a grown-up when the unlocked minutes end (D28, D36). */
class ReclaimTest {
    private val now = 1_800_000_000_000L

    @Test
    fun theScreenComesBackWhenTheUnlockedMinutesEnd() {
        assertEquals(90_000L, Reclaim.dueIn(now + 90_000, now))
        assertNull("locked (the owner from afar, a driven run): nothing to end", Reclaim.dueIn(0, now))
    }

    /** D36: never sooner than a minute after Bob opened it, so a grown-up typing a Wi-Fi password is not pulled out. */
    @Test
    fun neverSoonerThanAMinuteAfterItOpened() {
        assertEquals(Reclaim.MIN_MS, Reclaim.dueIn(now + 5_000, now))
        assertEquals("already ended: still a minute", Reclaim.MIN_MS, Reclaim.dueIn(now - 1, now))
        assertEquals(60_000L, Reclaim.MIN_MS)
    }

    @Test
    fun onlyWhatBobOpenedOnlyWhileItIsStillInFrontAndNeverOverACall() {
        assertTrue(Reclaim.takesBack(opened = true, bobInFront = false, inCall = false))
        assertFalse("the grown-up came back to Bob already", Reclaim.takesBack(opened = true, bobInFront = true, inCall = false))
        assertFalse("a Meta surface Bob did not open (a call) is never taken back", Reclaim.takesBack(opened = false, bobInFront = false, inCall = false))
        assertFalse("a call started over the panel is never covered", Reclaim.takesBack(opened = true, bobInFront = false, inCall = true))
    }
}
