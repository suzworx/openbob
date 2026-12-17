package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FrameStatsTest {
    private val ms = 1_000_000L

    @Test fun p95AndJankOverOneMinute() {
        val s = FrameStats(refreshNs = 16_666_667L)
        var at = 0L
        repeat(95) { assertNull(s.add(10 * ms, at)); at += 16 * ms }
        repeat(5) { assertNull(s.add(50 * ms, at)); at += 16 * ms }
        // The minute closes on the first frame past it: that frame counts in the next minute.
        assertEquals("ui frame p95=10.5 jank=5 frames=100", s.add(12 * ms, 60_000 * ms))
        assertEquals("ui frame p95=12.5 jank=0 frames=1", s.add(8 * ms, 120_000 * ms))
    }

    @Test fun aFrameUnderTwoRefreshPeriodsIsNotJank() {
        val s = FrameStats(refreshNs = 16_666_667L)
        s.add(33 * ms, 0)
        s.add(34 * ms, 1)
        assertEquals("ui frame p95=34.5 jank=1 frames=2", s.add(1 * ms, 60_000 * ms))
    }

    @Test fun verySlowFramesLandInTheLastBucket() {
        val s = FrameStats()
        s.add(900 * ms, 0)
        assertEquals("ui frame p95=100.0 jank=1 frames=1", s.add(1 * ms, 60_000 * ms))
    }
}
