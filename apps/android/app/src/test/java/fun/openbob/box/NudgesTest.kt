package `fun`.openbob.box

import `fun`.openbob.box.audio.Nudge
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** Bob's nudges (plan section 35): short, kind, baby the lowest and softest, the family small enough to ship. */
class NudgesTest {
    private fun peak(n: Nudge): Int = n.pcm.maxOf { abs(it.toInt()) }
    private fun seconds(n: Nudge): Double = n.pcm.size.toDouble() / Nudge.RATE

    @Test fun everyNudgeIsUnderASecondAndStartsAndEndsWithoutAClick() {
        for (n in Nudge.entries) {
            assertTrue("$n ${seconds(n)} s", seconds(n) in 0.1..0.99)
            assertEquals("$n starts at 0", 0, n.pcm.first().toInt())
            assertEquals("$n ends at 0", 0, n.pcm.last().toInt())
        }
    }

    @Test fun eachPeaksAtItsLevelAndUrgentIsClearButNeverHarsh() {
        for (n in Nudge.entries) assertEquals("$n peak", n.level * Short.MAX_VALUE, peak(n).toDouble(), 2.0)
        val urgent = peak(Nudge.URGENT)
        for (n in Nudge.entries - Nudge.URGENT) assertTrue("urgent louder than $n", urgent > peak(n))
        assertTrue("urgent leaves headroom: no clipping, no blare", urgent <= (0.5 * Short.MAX_VALUE).toInt() + 1)
    }

    @Test fun babyIsTheLowestAndSoftest() {
        for (n in Nudge.entries - Nudge.BABY) {
            assertTrue("baby softer than $n", peak(Nudge.BABY) < peak(n))
            assertTrue("baby's top note below $n's lowest", Nudge.BABY.hz.max() < n.hz.min())
        }
    }

    @Test fun doneIsTheDesignSystemsFallingChime() {
        // design/bob/system/sound.md: `done` is a falling chime, E6 to A5, 220 ms.
        assertTrue("E6 then A5", Nudge.DONE.hz.contentEquals(doubleArrayOf(1318.51, 880.0)))
        assertTrue("falls", Nudge.DONE.hz[0] > Nudge.DONE.hz[1])
        assertEquals("220 ms", 0.22, seconds(Nudge.DONE), 0.001)
    }

    @Test fun theWholeFamilyIsUnder100Kb() {
        val bytes = Nudge.entries.sumOf { it.pcm.size * 2 }
        assertTrue("$bytes bytes", bytes < 100_000)
    }
}
