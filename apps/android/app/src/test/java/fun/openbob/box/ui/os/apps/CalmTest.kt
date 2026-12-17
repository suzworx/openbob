package `fun`.openbob.box.ui.os.apps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Calm's timeline (row 39.9): 4 s in, 4 s out, about a minute, then a happy Bob; reduced motion keeps Bob still. */
class CalmTest {
    @Test fun itBreathesInForFourSecondsThenOutForFour() {
        assertEquals(4_000L, Calm.IN_MS)
        assertEquals(4_000L, Calm.OUT_MS)
        val start = Calm.at(0)
        assertEquals(BreathPhase.IN, start.phase)
        assertEquals(0f, start.fill, 1e-4f)
        assertEquals(0, start.round)
        val half = Calm.at(2_000)
        assertEquals(BreathPhase.IN, half.phase)
        assertEquals(0.5f, half.fill, 1e-3f)
        val top = Calm.at(4_000)
        assertEquals(BreathPhase.OUT, top.phase)
        assertEquals(1f, top.fill, 1e-4f)
        assertEquals(0.5f, Calm.at(6_000).fill, 1e-3f)
        val next = Calm.at(8_000)
        assertEquals(BreathPhase.IN, next.phase)
        assertEquals(1, next.round)
        assertEquals(0f, next.fill, 1e-4f)
    }

    @Test fun theFillEasesInAndOutSoTheBodyNeverJerks() {
        // Slow at both ends, quickest in the middle.
        val early = Calm.at(400).fill
        val middle = Calm.at(2_200).fill - Calm.at(1_800).fill
        assertTrue(early < 0.05f)
        assertTrue(middle > early)
        for (ms in 0L until Calm.TOTAL_MS step 100) assertTrue(Calm.at(ms).fill in 0f..1f)
    }

    @Test fun itLastsAboutAMinuteThenEndsHappy() {
        assertEquals(Calm.ROUNDS * (Calm.IN_MS + Calm.OUT_MS), Calm.TOTAL_MS)
        assertTrue(Calm.TOTAL_MS in 50_000L..64_000L)
        assertEquals(BreathPhase.OUT, Calm.at(Calm.TOTAL_MS - 1).phase)
        val done = Calm.at(Calm.TOTAL_MS)
        assertEquals(BreathPhase.DONE, done.phase)
        assertEquals(0f, done.fill, 1e-4f)
        assertEquals(BreathPhase.DONE, Calm.at(Calm.TOTAL_MS * 3).phase)
    }

    @Test fun theWordsFollowTheBreath() {
        assertEquals("Breathe in", Calm.words(BreathPhase.IN))
        assertEquals("Breathe out", Calm.words(BreathPhase.OUT))
        assertEquals("Well done!", Calm.words(BreathPhase.DONE))
    }

    @Test fun bobGrowsWithTheBreathUnlessMotionIsReduced() {
        assertEquals(1f, Calm.scale(0f, reduced = false), 1e-4f)
        assertEquals(1f + Calm.GROW, Calm.scale(1f, reduced = false), 1e-4f)
        assertEquals(1f, Calm.scale(1f, reduced = true), 1e-4f)
        assertTrue(Calm.GROW in 0.05f..0.2f)
    }
}
