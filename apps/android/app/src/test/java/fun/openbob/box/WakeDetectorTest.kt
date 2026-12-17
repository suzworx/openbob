package `fun`.openbob.box

import `fun`.openbob.box.audio.Barge
import `fun`.openbob.box.audio.WakeDetector
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The firmware's rule (wake_models.h): window sum > cutoff x size, 102-slice cooldown. */
class WakeDetectorTest {
    @Test
    fun waitsOutTheStartCooldownThenFiresWhenTheWindowPassesTheCutoff() {
        val d = WakeDetector(cutoff = 247, size = 5, stride = 2) // Hey Bob: [1,2,40] input, 51 invokes of cooldown
        repeat(51) { assertFalse(d.push(255)) }
        assertTrue(d.push(255))
    }

    /** The mic closed: what it heard before is forgotten, and it waits out the start's cooldown again. */
    @Test
    fun aResetForgetsTheWindowAndWaitsOutTheCooldownAgain() {
        val d = WakeDetector(cutoff = 247, size = 5, stride = 102)
        d.push(0) // the single cooldown invoke
        repeat(4) { d.push(255) } // nearly there
        d.reset()
        assertFalse("the cooldown again", d.push(255))
        repeat(3) { assertFalse("an empty window fills again", d.push(255)) } // the cooldown's own value is in it
        assertTrue(d.push(255))
    }

    @Test
    fun theSumMustPassTheBarNotMeetIt() {
        val d = WakeDetector(cutoff = 247, size = 5, stride = 102)
        d.push(0) // the single cooldown invoke
        repeat(4) { assertFalse(d.push(247)) }
        assertFalse(d.push(247)) // 1235 is not > 1235
        assertTrue(d.push(248))
    }

    /**
     * No warm-up and no gate after the start cooldown: the same phrase fires on the same invoke every time. On the Portal
     * (2026-11-27) stage one fired at 255 on all ten lines; the four rejections at the start were the second stage's.
     */
    @Test
    fun theTenthPhraseIsJudgedLikeTheFirst() {
        val d = WakeDetector(cutoff = 247, size = 5, stride = 3) // 34 invokes of start cooldown
        repeat(34) { d.push(0) }
        val phrase = listOf(10, 40, 120, 230, 250, 255, 255, 255, 255, 255, 200, 90, 20)
        val firedAt = List(10) {
            var at = -1
            phrase.forEachIndexed { i, p -> if (d.push(p) && at < 0) at = i }
            repeat(500) { d.push(0) } // the quiet between two lines
            at
        }
        assertEquals(List(10) { 7 }, firedAt)
    }

    /**
     * Row 30: while Bob speaks (strict) only a window past the stricter cutoff fires, so the phrase that fires at rest on
     * its eighth invoke fires one invoke later: the window that passes only Hey Bob's own 247 is neither taken nor
     * cleared on the way to 251. The fire's [WakeDetector.score] is its window's mean, rounded up.
     */
    @Test
    fun overBobOnlyAWindowPastTheStricterCutoffFires() {
        val phrase = listOf(10, 40, 120, 230, 250, 255, 255, 255, 255, 255, 200, 90, 20)
        fun firstFire(strict: Boolean): Pair<Int, Int> {
            val d = WakeDetector(cutoff = 247, size = 5, stride = 3) // 34 invokes of start cooldown
            repeat(34) { d.push(0) }
            phrase.forEachIndexed { i, p -> if (d.push(p, strict)) return i to d.score }
            return -1 to 0
        }
        assertEquals(7 to 249, firstFire(strict = false)) // 1245 > 1235
        assertEquals(8 to 254, firstFire(strict = true)) // 1245 is not > 1255, 1270 is
    }

    /** The Waveshare's values (apps/cardputer/test/host/test_barge_policy.cpp). */
    @Test
    fun theStricterCutoffTakesHalfTheHeadroomLeft() {
        assertEquals(251, Barge.cutoff(247)) // Hey Bob
        assertEquals(242, Barge.cutoff(229)) // Alexa
        assertEquals(127, Barge.cutoff(0))
        assertEquals(255, Barge.cutoff(255))
    }

    @Test
    fun aDetectionClearsTheWindowAndStartsTheCooldown() {
        val d = WakeDetector(cutoff = 229, size = 5, stride = 3) // 34 invokes
        repeat(34) { d.push(0) }
        repeat(4) { d.push(255) }
        assertTrue(d.push(255))
        repeat(34) { assertFalse(d.push(255)) }
        assertEquals(255, d.takePeak())
        assertEquals(0, d.takePeak())
    }
}
