package `fun`.openbob.box.ui.motion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Interruptions without a jump: the offset takes the jump, dies out on its spring, and leaves no trace. */
class InertiaTest {
    @Test fun aJumpStartsWhereItWasAndDiesOutToExactlyNothing() {
        val inertia = Inertia(arrayOf(Feel.BODY, Feel.FOLLOW))
        // The target jumps from 10 to 2 on channel 0: shown = target + offset starts at 10.
        inertia.absorb(0, 10f - 2f)
        assertEquals(10f, 2f + inertia.offset(0), 0f)
        assertTrue(!inertia.atRest(Inertia.EPS))
        var last = inertia.offset(0)
        var crossed = false
        repeat(150) {
            inertia.step(16f)
            val o = inertia.offset(0)
            // Never a jump: at most what the spring moves in a frame.
            assertTrue("step ${o - last}", kotlin.math.abs(o - last) < 3f)
            if (o < 0f) crossed = true
            last = o
        }
        // The body's spring carries it a little past the new target (about 4 %), then it is exactly gone.
        assertTrue("overshoot", crossed)
        assertEquals(0f, inertia.offset(0), 0f)
        assertTrue(inertia.atRest(Inertia.EPS))
    }

    @Test fun twoEvaluationsOfOneContinuousMoveAreNoJump() {
        val inertia = Inertia(arrayOf(Feel.BODY))
        inertia.absorb(0, Inertia.EPS / 2f)
        assertEquals(0f, inertia.offset(0), 0f)
        assertTrue(inertia.atRest(Inertia.EPS))
    }

    /**
     * Each channel settles on its own spring, as Feel says: the arms' and the button's (Feel.FOLLOW) about 20 % over and
     * settled (within 2 % to stay) in about 480 ms; the eyes' quick spring home in about 135 ms, well before them.
     */
    @Test fun eachChannelSettlesOnItsOwnSpring() {
        val inertia = Inertia(arrayOf(SpringTuning(1_200f, 0.9f), Feel.FOLLOW))
        inertia.absorb(0, 1f)
        inertia.absorb(1, 1f)
        val out = longArrayOf(0L, 0L)
        var over = 0f
        var t = 0L
        while (t < 2_000L) {
            inertia.step(1f)
            t++
            for (i in 0..1) if (kotlin.math.abs(inertia.offset(i)) > 0.02f) out[i] = t
            over = maxOf(over, -inertia.offset(1))
        }
        assertEquals("the arms' overshoot", 0.205f, over, 0.005f)
        assertTrue("the arms settle in about 480 ms: ${out[1]} ms", out[1] in 470L..495L)
        assertTrue("the eyes are home first, in about 135 ms: ${out[0]} ms", out[0] in 125L..145L)
        inertia.clear()
        assertTrue(inertia.atRest(Inertia.EPS))
    }
}
