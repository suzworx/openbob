package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Row 3.3 (D25): the walk-up score's thresholds, its 20 s time-out and the screen's own light never counting. */
class WalkUpTest {
    private fun settled(lux: Float = 20f): WalkUp = WalkUp().also { it.lux(lux, 0) }

    // Thresholds

    @Test fun `a touch alone is presence`() {
        val w = WalkUp()
        assertTrue(w.touch(1_000))
        assertTrue(w.present(1_000))
    }

    @Test fun `a light jump alone is not presence (the cat)`() {
        val w = settled()
        assertFalse(w.lux(60f, 1_000))
        assertFalse(w.present(1_000))
    }

    @Test fun `voice alone is not presence (the TV)`() {
        val w = WalkUp()
        assertFalse(w.voice(1_000))
        assertFalse(w.voice(2_000))
        assertFalse(w.present(2_000))
    }

    @Test fun `a light jump and voice together are presence`() {
        val w = settled()
        assertFalse(w.lux(60f, 1_000))
        assertTrue(w.voice(3_000))
        assertTrue(w.present(3_000))
    }

    @Test fun `a shadow (light dropping) counts as a jump`() {
        val w = settled(40f)
        w.voice(1_000)
        assertTrue(w.lux(10f, 1_500))
    }

    @Test fun `signals further apart than the window do not add up`() {
        val w = settled()
        w.lux(60f, 1_000)
        assertFalse(w.voice(6_000))
        assertEquals(0.5f, w.score(6_000), 0.001f)
    }

    @Test fun `a small light change is not a jump`() {
        val w = settled(20f)
        w.voice(1_000)
        assertFalse(w.lux(27f, 1_500)) // under the 8 lux minimum
        val bright = settled(200f)
        bright.voice(1_000)
        assertFalse(bright.lux(290f, 1_500)) // 90 lux is under half of 200
        assertTrue(bright.lux(450f, 2_000)) // 160 lux is over half of 290
    }

    @Test fun `a slow drift never jumps`() {
        val w = settled(10f)
        w.voice(500)
        var lux = 10f
        for (t in 1_000L..4_000L step 500) {
            lux += 4f
            assertFalse(w.lux(lux, t))
        }
    }

    @Test fun `the first reading has no baseline and never counts`() {
        val w = WalkUp()
        w.voice(500)
        assertFalse(w.lux(500f, 1_000))
    }

    @Test fun `presence starts once and later signals do not repeat it`() {
        val w = WalkUp()
        assertTrue(w.touch(1_000))
        assertFalse(w.touch(2_000))
        assertFalse(w.voice(3_000))
    }

    // Time-out

    @Test fun `presence times out 20 s after the last signal`() {
        val w = WalkUp()
        w.touch(1_000)
        assertTrue(w.present(20_999))
        assertFalse(w.present(21_000))
    }

    @Test fun `a signal while present extends the time-out`() {
        val w = WalkUp()
        w.touch(1_000)
        w.voice(15_000)
        assertTrue(w.present(34_999))
        assertFalse(w.present(35_000))
    }

    @Test fun `after the time-out a new walk-up starts presence again`() {
        val w = WalkUp()
        w.touch(1_000)
        assertFalse(w.present(21_000))
        assertTrue(w.touch(30_000))
    }

    // Self-light

    @Test fun `the screen's own brightness change never counts as a jump`() {
        val w = settled(5f)
        w.voice(1_000)
        w.brightnessChanged(1_200)
        assertFalse(w.lux(80f, 1_400))
        assertFalse(w.lux(90f, 3_200)) // the end of the window, still the screen
        assertFalse(w.present(3_200))
    }

    @Test fun `the step the screen caused is the new baseline after the window`() {
        val w = settled(5f)
        w.brightnessChanged(1_000)
        w.lux(80f, 1_500)
        w.voice(3_500)
        assertFalse(w.lux(82f, 3_600)) // the brighter room, not a jump from the old 5 lux
        assertTrue(w.lux(10f, 4_000)) // a shadow after the window does count
    }

    @Test fun `the glow brightening the screen after presence does not extend it`() {
        val w = WalkUp()
        w.lux(5f, 0)
        assertTrue(w.touch(1_000))
        w.brightnessChanged(1_050) // the caller's glow
        w.lux(80f, 1_200)
        assertFalse(w.present(21_000))
    }

    @Test fun `a touch during the self-light window still counts`() {
        val w = settled(5f)
        w.brightnessChanged(1_000)
        assertTrue(w.touch(1_100))
    }
}
