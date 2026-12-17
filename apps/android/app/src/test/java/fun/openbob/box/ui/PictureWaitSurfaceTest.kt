package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Row 42.1 B3: the wait surface's one sweep is drawn only when the screen is not in reduced motion. The surface itself
 * (ground, corner Bob, reply pill) is rendered by PictureReplyTest and the Paparazzi shots; this pins the freeze.
 */
class PictureWaitSurfaceTest {
    @Test
    fun reducedMotionLeavesTheWaitStill() {
        assertNull(pictureSweep(reduced = true, progress = 0f))
        assertNull(pictureSweep(reduced = true, progress = 0.4f))
        assertNull(pictureSweep(reduced = true, progress = 1f))
    }

    @Test
    fun normalMotionMovesTheSweep() {
        assertEquals(0f, pictureSweep(reduced = false, progress = 0f)!!, 0f)
        assertEquals(0.4f, pictureSweep(reduced = false, progress = 0.4f)!!, 0f)
        assertEquals(1f, pictureSweep(reduced = false, progress = 1f)!!, 0f)
    }
}
