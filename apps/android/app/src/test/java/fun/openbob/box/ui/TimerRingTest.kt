package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The TimerRing (data/bob-ds-v2 TimerRing): the time left as m:ss (h:mm over an hour, never more than five glyphs, so it
 * fits inside the ring at the card's 128 px value), an arc that is the share of the time left, and the ring's geometry
 * (the card's full inner width; in 120 units a radius of 56, a track of 3 and an arc twice as wide).
 */
class TimerRingTest {
    private val now = 1_000_000L

    @Test fun aTimerCountsWholeSecondsUpToItsEnd() {
        assertEquals(462L, secondsLeft(now + 461_001, now))
        assertEquals(462L, secondsLeft(now + 462_000, now))
        assertEquals(1L, secondsLeft(now + 1, now))
        assertEquals(0L, secondsLeft(now, now))
        assertEquals(0L, secondsLeft(now - 5_000, now))
    }

    @Test fun theArcIsTheShareOfTheTimeLeftAndNeverSpills() {
        assertEquals(1f, ringLeft(600, 600), 0f)
        assertEquals(0.77f, ringLeft(462, 600), 0.001f)
        assertEquals(0.015f, ringLeft(9, 600), 0.001f)
        assertEquals(0f, ringLeft(0, 600), 0f)
        // A countdown read a moment before the card's own length (clock skew) stays full; no length reads as full.
        assertEquals(1f, ringLeft(601, 600), 0f)
        assertEquals(1f, ringLeft(5, 0), 0f)
    }

    @Test fun theTimeIsMinutesAndSecondsOrHoursAndMinutesOverAnHour() {
        assertEquals("7:42", ringTime(462))
        assertEquals("0:09", ringTime(9))
        assertEquals("0:00", ringTime(0))
        assertEquals("59:59", ringTime(3_599))
        assertEquals("1:00", ringTime(3_600))
        // Over an hour the minutes round up, as the seconds do: it never reads 1:00 with a minute still to go.
        assertEquals("1:01", ringTime(3_601))
        assertEquals("1:30", ringTime(5_400))
        for (s in listOf(0L, 9, 462, 3_599, 3_600, 5_400, 86_399)) assertTrue("${ringTime(s)} fits the ring", ringTime(s).length <= 5)
    }

    @Test fun theRingIsTheCardsInnerWidthWithAnArcTwiceTheTrack() {
        // 3 em of the 128 px value: the card's whole inner width (464 - 2 x 40).
        assertEquals(384, RING_DP)
        assertEquals(3 * Type.cardValue.fontSize.value.toInt(), RING_DP)
        assertEquals(Portal.CARD_W - 2 * Portal.CARD_PAD, RING_DP)
        val g = ringGeometry(384f)
        assertEquals(179.2f, g.radius, 0.01f)
        assertEquals(9.6f, g.track, 0.01f)
        assertEquals(2 * g.track, g.arc, 0.01f)
        // The arc's round edge stays inside the ring's box, and "12:45" (330 px at 128) inside the arc.
        assertTrue(g.radius + g.arc / 2 <= 192f)
        assertTrue(2 * (g.radius - g.arc / 2) >= 330f)
    }
}
