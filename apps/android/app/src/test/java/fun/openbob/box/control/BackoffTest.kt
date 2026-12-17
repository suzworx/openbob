package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackoffTest {
    private fun waits(random: Double, n: Int): List<Long> = Backoff { random }.let { b -> List(n) { b.next() } }

    @Test
    fun doublesFromOneSecondUpToTheCap() {
        assertEquals(listOf(1_000L, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000), waits(0.5, 9))
    }

    @Test
    fun jitterStaysWithinTwentyPercentAndNeverPassesTheCap() {
        assertEquals(listOf(800L, 1_600, 3_200, 6_400, 12_800, 25_600, 48_000, 48_000), waits(0.0, 8))
        assertEquals(listOf(1_200L, 2_400, 4_800, 9_600, 19_200, 38_400, 60_000, 60_000), waits(1.0, 8))
        val b = Backoff()
        repeat(200) { i ->
            val base = minOf(Backoff.CAP_MS, Backoff.BASE_MS shl minOf(i, 6))
            val wait = b.next()
            assertTrue("try $i waited $wait", wait >= base * 8 / 10 && wait <= minOf(Backoff.CAP_MS, base * 12 / 10))
        }
    }

    @Test
    fun thirtySecondsConnectedStartsOverAtOneSecond() {
        val b = Backoff { 0.5 }
        repeat(5) { b.next() }
        b.opened(nowMs = 100_000)
        b.closed(nowMs = 130_000)
        assertEquals(1_000L, b.next())
    }

    @Test
    fun aShortConnectionKeepsBackingOff() {
        val b = Backoff { 0.5 }
        repeat(3) { b.next() }
        b.opened(nowMs = 100_000)
        b.closed(nowMs = 129_999)
        assertEquals(8_000L, b.next())
        // A failed upgrade never opened: it counts as a try.
        b.closed(nowMs = 200_000)
        assertEquals(16_000L, b.next())
    }

    @Test
    fun theNetworkComingBackStartsOver() {
        val b = Backoff { 0.5 }
        repeat(8) { b.next() }
        b.reset()
        assertEquals(1_000L, b.next())
    }

    @Test
    fun unpairedWaitsTheSlowestWait() {
        assertEquals(60_000L, Backoff.SLOW_MS)
    }
}
