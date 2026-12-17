package `fun`.openbob.box.ui.motion

import `fun`.openbob.box.ui.BobDirector
import `fun`.openbob.box.ui.spring
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sqrt

/** The real-time spring: exact at any frame time, interruptible, never NaN, the house's feel, allocation-free. */
class SpringsTest {
    /** [s] from rest at 0 toward 1, stepped [dtMs] at a time, sampled every [every] steps until [ms]. */
    private fun response(s: Spring, dtMs: Float, ms: Float, every: Int = 1): FloatArray {
        s.snap(0f)
        s.target = 1f
        val n = (ms / dtMs).toInt()
        val out = FloatArray(n / every + 1)
        out[0] = s.value
        for (i in 1..n) {
            s.step(dtMs)
            if (i % every == 0) out[i / every] = s.value
        }
        return out
    }

    /**
     * At rest a spring does no work, whatever the frame time (frames come 16 and 17 ms apart at 60 Hz, so a cache of one
     * frame time misses every other frame): no exp, sin or cos. Moving, it settles exactly on its target and stops working.
     */
    @Test fun aSpringAtRestDoesNoWork() {
        val s = Spring(Feel.FOLLOW)
        s.snap(3f)
        for (dt in floatArrayOf(16f, 17f, 16f, 33f)) s.step(dt)
        assertEquals("a still spring computed a transition", -1f, s.cachedStepMs, 0f)
        s.target = 0f
        for (i in 0 until 200) s.step(if (i % 2 == 0) 16f else 17f)
        assertEquals("settled exactly", 0f, s.value, 0f)
        assertEquals(0f, s.velocity, 0f)
        val cached = s.cachedStepMs
        s.step(if (cached == 16f) 17f else 16f)
        assertEquals("a settled spring computed a transition", cached, s.cachedStepMs, 0f)
    }

    @Test fun itSettlesOnItsTarget() {
        for (spec in listOf(Feel.BODY, Feel.FOLLOW, Feel.FIRM, SpringTuning(30f, 1f), SpringTuning(200f, 1.6f))) {
            val s = Spring(spec)
            response(s, 16f, 4_000f)
            assertEquals(1f, s.value, 1e-4f)
            assertEquals(0f, s.velocity, 1e-3f)
            assertTrue(s.isAtRest())
        }
    }

    @Test fun itOvershootsAsItsDampingRatioSays() {
        for (z in listOf(0.3f, 0.45f, 0.6f, 0.72f, 0.9f)) {
            for (k in listOf(150f, 300f, 420f)) {
                val peak = response(Spring(k, z), 1f, 1_500f).max()
                val expected = exp(-PI * z / sqrt(1.0 - z * z)).toFloat()
                assertEquals("z=$z k=$k", expected, peak - 1f, 0.003f)
            }
        }
        // The body's about 4 % over, the follow spring's about 20 %; the firm one and an overdamped one never pass 1.
        assertEquals(0.038f, response(Spring(Feel.BODY), 1f, 1_500f).max() - 1f, 0.002f)
        assertEquals(0.205f, response(Spring(Feel.FOLLOW), 1f, 1_500f).max() - 1f, 0.003f)
        assertTrue(response(Spring(Feel.FIRM), 1f, 1_500f).all { it <= 1f + 1e-6f })
        assertTrue(response(Spring(300f, 1.8f), 1f, 1_500f).all { it <= 1f + 1e-6f })
    }

    @Test fun theSameTrajectoryAt30And60And120Fps() {
        // A fixed target: the exact solution lands on the same values whatever the frame time (sampled every 100 ms).
        for (spec in listOf(Feel.BODY, Feel.FOLLOW, Feel.FIRM)) {
            val at30 = response(Spring(spec), 1_000f / 30f, 1_200f, every = 3)
            val at60 = response(Spring(spec), 1_000f / 60f, 1_200f, every = 6)
            val at120 = response(Spring(spec), 1_000f / 120f, 1_200f, every = 12)
            for (i in at30.indices) {
                assertEquals("$i", at60[i], at30[i], 1e-4f)
                assertEquals("$i", at60[i], at120[i], 1e-4f)
            }
        }
        // A target that moves every frame (a 300 ms ramp): the frame rate only changes how often it is sampled.
        fun ramp(fps: Int): FloatArray {
            val s = Spring(Feel.BODY)
            val dt = 1_000f / fps
            val out = FloatArray(13)
            var t = 0f
            for (i in 1..(1_200 * fps / 1_000)) {
                t += dt
                s.target = (t / 300f).coerceAtMost(1f)
                s.step(dt)
                if (i % (fps / 10) == 0) out[i / (fps / 10)] = s.value
            }
            return out
        }
        val r60 = ramp(60)
        for ((fps, r) in listOf(30 to ramp(30), 120 to ramp(120))) {
            for (i in r60.indices) assertEquals("$fps fps at ${i * 100} ms", r60[i], r[i], 0.04f)
        }
    }

    @Test fun itIsStableAtEveryFrameTimeFrom4To50Ms() {
        val exact = response(Spring(Feel.FOLLOW), 1f, 1_000f)
        for (dt in listOf(4f, 8f, 16.667f, 33.333f, 50f)) {
            val s = Spring(Feel.FOLLOW)
            s.snap(0f)
            s.target = 1f
            var t = 0f
            while (t < 1_000f) {
                s.step(dt)
                t += dt
                val i = t.toInt().coerceAtMost(exact.size - 2)
                // Between the two 1 ms samples of the exact curve the frame lands between.
                val lo = minOf(exact[i], exact[i + 1])
                val hi = maxOf(exact[i], exact[i + 1])
                assertTrue("dt=$dt t=$t ${s.value} not in $lo..$hi", s.value >= lo - 1e-3f && s.value <= hi + 1e-3f)
            }
        }
    }

    /** A new target mid-flight moves neither the value nor the velocity: the momentum carries into the next move. */
    @Test fun aNewTargetMidFlightKeepsItsValueAndItsVelocity() {
        val s = Spring(Feel.BODY)
        s.snap(0f)
        s.target = 1f
        repeat(8) { s.step(16f) }
        val value = s.value
        val velocity = s.velocity
        assertTrue("moving: $velocity", velocity > 1f)
        s.target = -0.5f
        assertEquals(value, s.value, 0f)
        assertEquals(velocity, s.velocity, 0f)
        // The next millisecond goes on the way it was going, and the speed changes only as fast as the spring pulls.
        s.step(1f)
        assertEquals(value + velocity / 1_000f, s.value, 0.002f)
        val pull = Feel.BODY_K * abs(value + 0.5f) + 2f * Feel.BODY_Z * sqrt(Feel.BODY_K) * abs(velocity)
        assertTrue(abs(s.velocity - velocity) <= pull / 1_000f * 1.05f)
        // And from there on it is exactly a spring let go from that state: interruptible by construction.
        val fresh = Spring(Feel.BODY)
        fresh.snap(value)
        fresh.velocity = velocity
        fresh.target = -0.5f
        fresh.step(1f)
        repeat(30) {
            s.step(16f)
            fresh.step(16f)
            assertEquals(fresh.value, s.value, 1e-5f)
        }
    }

    @Test fun neverNaNWhateverTheStep() {
        val s = Spring(Feel.FOLLOW)
        s.snap(0f)
        s.target = 3f
        s.kick(50f)
        for (dt in floatArrayOf(0f, -16f, Float.NaN, 16f, 4f, 50f, 1e6f, Float.MAX_VALUE, Float.POSITIVE_INFINITY, 16f)) {
            s.step(dt)
            assertTrue("dt=$dt value ${s.value}", s.value.isFinite() && s.velocity.isFinite())
        }
        // A huge step settles it on the target.
        s.kick(500f)
        s.step(1e9f)
        assertEquals(3f, s.value, 0f)
        assertEquals(0f, s.velocity, 0f)
        // A very stiff spring at a long frame and a very soft one at a short frame stay finite too.
        for ((k, dt) in listOf(1e6f to 50f, 0.01f to 4f)) {
            val x = Spring(k, 0.5f)
            x.target = 1f
            repeat(100) { x.step(dt) }
            assertTrue("k=$k ${x.value}", x.value.isFinite() && abs(x.value) < 10f)
        }
    }

    /** The presets are the director's springs: a real-time spring and a keyed gesture feel the same. */
    @Test fun thePresetsAreTheDirectorsSprings() {
        assertEquals(BobDirector.BODY_K, Feel.BODY.stiffness)
        assertEquals(BobDirector.BODY_Z, Feel.BODY.dampingRatio)
        assertEquals(BobDirector.LOOSE_K, Feel.FOLLOW.stiffness)
        assertEquals(BobDirector.LOOSE_Z, Feel.FOLLOW.dampingRatio)
        assertEquals(1f, Feel.FIRM.dampingRatio)
        for (spec in listOf(Feel.BODY, Feel.FOLLOW, Feel.FIRM)) {
            val live = response(Spring(spec), 1f, 1_200f)
            for (ms in live.indices) assertEquals("$ms ms", spring(ms / 1_000f, spec.dampingRatio, spec.stiffness), live[ms], 1e-4f)
        }
    }

    @Test fun aKickIsAnImpulse() {
        // A spring at rest kicked: out and back, overshooting the other way as much as its damping lets it.
        val s = Spring(Feel.FOLLOW)
        s.kick(100f)
        var high = 0f
        var low = 0f
        repeat(120) {
            s.step(8f)
            high = maxOf(high, s.value)
            low = minOf(low, s.value)
        }
        assertTrue("out $high", high > 2f)
        assertEquals(exp(-PI * Feel.FOLLOW_Z / sqrt(1.0 - Feel.FOLLOW_Z * Feel.FOLLOW_Z)).toFloat(), -low / high, 0.05f)
        assertTrue(s.isAtRest(0.01f))
    }

    @Test fun twoDimensionsSettleTogether() {
        val p = Spring2(Feel.BODY)
        p.snap(0f, 0f)
        p.target(10f, -4f)
        repeat(200) { p.step(16f) }
        assertEquals(10f, p.x.value, 1e-3f)
        assertEquals(-4f, p.y.value, 1e-3f)
        assertTrue(p.isAtRest())
    }

    @Test fun aStepAllocatesNothing() {
        val bean = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
        val counter = Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
        @Suppress("DEPRECATION") val id = Thread.currentThread().id
        fun allocated(): Long = counter.invoke(bean, id) as Long
        val springs = Array(20) { Spring(if (it % 2 == 0) Feel.BODY else Feel.FOLLOW) }
        fun run() {
            for (i in 0 until 10_000) {
                for (s in springs) {
                    s.target = (i % 50) / 50f
                    // Two frame times by turns: the transition is recomputed every step (exp, sin, cos), still nothing new.
                    s.step(if (i % 2 == 0) 16f else 17f)
                }
            }
        }
        run()
        val before = allocated()
        run()
        val bytes = allocated() - before
        assertTrue("$bytes bytes for 200 000 steps", bytes < 1_024)
    }
}
