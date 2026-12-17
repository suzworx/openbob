package `fun`.openbob.box.ui.motion

import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.Rig
import `fun`.openbob.box.ui.Spot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.hypot

/** Bob's trips between spots on springs: a wind-up, a low arc, about 4 % over, a settle; never a jump, never upscaled. */
class TravelTest {
    private val w = 1280
    private val h = 800
    private val t0 = 1_000_000L

    private fun at(spot: Spot): Travel = Travel().also { it.aim(w, h, spot, h.toFloat(), t0) }

    private val Travel.bodyX: Float get() = left + Rig.BODY_X * scale
    private val Travel.feetY: Float get() = top + Rig.FEET_Y * scale

    /** One frame's placement, copied. */
    private class Frame(val t: Long, val x: Float, val y: Float, val s: Float, val arc: Float, val walking: Boolean, val k: Float)

    /** Steps [tr] every [step] ms from [from] for [ms], [on] each ms first (a new aim). */
    private fun Travel.run(from: Long, ms: Long, step: Long = 8, on: Travel.(Long) -> Unit = {}): List<Frame> {
        val out = ArrayList<Frame>()
        var t = from
        while (t <= from + ms) {
            on(t)
            step(t)
            out += Frame(t, bodyX, feetY, scale, arc, walking, progress)
            t += step
        }
        return out
    }

    @Test fun theFirstAimPlacesHimThereAtOnce() {
        val tr = Travel()
        assertEquals(Travel.Start.NONE, tr.aim(w, h, Spot.CENTRE, h.toFloat(), t0))
        val p = BobLayout.place(w, h, Spot.CENTRE)
        assertEquals(p.left, tr.left, 0f)
        assertEquals(p.top, tr.top, 0f)
        assertEquals(p.scale, tr.scale, 0f)
        assertFalse(tr.moving)
        // A new screen size places him at once too (not a trip).
        assertEquals(Travel.Start.NONE, tr.aim(1920, 1200, Spot.CENTRE, 1200f, t0 + 16))
        assertEquals(BobLayout.place(1920, 1200, Spot.CENTRE).left, tr.left, 0f)
    }

    @Test fun aGlideWindsUpThenOvershootsAboutFourPercentAndSettlesOnItsWholePixels() {
        val tr = at(Spot.CENTRE)
        val from = BobLayout.place(w, h, Spot.CENTRE)
        val to = BobLayout.place(w, h, Spot.BESIDE)
        assertEquals("a glide from a standstill winds up", Travel.Start.WIND_UP, tr.aim(w, h, Spot.BESIDE, h.toFloat(), t0))
        assertEquals(-1f, tr.dirX, 0f)
        val frames = tr.run(t0, 1_600)
        // The wind-up: his placement holds while he crouches.
        for (f in frames.filter { it.t < t0 + Travel.WIND_UP_MS }) {
            assertEquals(from.bodyX, f.x, 0f)
            assertFalse(f.walking)
        }
        // Then off: past BESIDE by about 4 % of the trip, and back.
        val trip = from.bodyX - to.bodyX
        val past = to.bodyX - frames.minOf { it.x }
        assertTrue("overshoot $past of $trip", past / trip in 0.02f..0.06f)
        assertTrue(frames.any { it.walking })
        // Landed: exactly the rest place (whole pixels, crisp), still, the trip over.
        val end = frames.last()
        assertEquals(to.bodyX, end.x, 0f)
        assertEquals(to.feetY, end.y, 0f)
        assertEquals(to.scale, end.s, 0f)
        assertFalse(tr.moving)
        val settled = frames.indices.first { i -> frames.drop(i).all { abs(it.x - to.bodyX) < 0.5f } }
        assertTrue("settled at ${frames[settled].t - t0} ms", frames[settled].t - t0 <= 1_200)
    }

    @Test fun hisScaleNeverOvershootsAndNeverGoesAboveOne() {
        for ((a, b) in listOf(Spot.CENTRE to Spot.PEEK, Spot.PEEK to Spot.CENTRE, Spot.CENTRE to Spot.BESIDE, Spot.NIGHT to Spot.CENTRE,
            Spot.CENTRE to Spot.SHEET)) {
            val tr = at(a)
            val sa = BobLayout.place(w, h, a, h * 0.5f).scale
            val sb = BobLayout.place(w, h, b, h * 0.5f).scale
            tr.aim(w, h, b, h * 0.5f, t0)
            for (f in tr.run(t0, 2_000)) {
                assertTrue("$a to $b ${f.s}", f.s <= 1f && f.s >= minOf(sa, sb) - 1e-4f && f.s <= maxOf(sa, sb) + 1e-4f)
            }
        }
    }

    @Test fun itArcsHighestHalfwayAndLandsWithoutAJump() {
        val tr = at(Spot.CENTRE)
        tr.aim(w, h, Spot.BESIDE, h.toFloat(), t0)
        val frames = tr.run(t0, 1_600, step = 1)
        val top = frames.maxBy { it.arc }
        assertTrue("arc ${top.arc}", top.arc > 5f && top.arc <= Travel.ARC_MAX)
        assertEquals(0.5f, top.k, 0.15f)
        assertEquals(0f, frames.first().arc, 0f)
        assertEquals(0f, frames.last().arc, 0f)
        // Never a jump, 1 ms apart: under 2 px (his fastest is about 1.3 px a ms), the arc under 0.5 px.
        for ((a, b) in frames.zipWithNext()) {
            assertTrue("x at ${b.t - t0}: ${b.x - a.x}", abs(b.x - a.x) < 2f)
            assertTrue("arc at ${b.t - t0}: ${b.arc - a.arc}", abs(b.arc - a.arc) < 0.5f)
        }
    }

    /** A spot that changes mid-trip retargets the springs where they are, at the speed they have. */
    @Test fun aNewSpotMidTripTurnsHimWithoutAJump() {
        val tr = at(Spot.CENTRE)
        tr.aim(w, h, Spot.PEEK, h.toFloat(), t0)
        val change = t0 + 300
        val frames = tr.run(t0, 2_000, step = 1) { t -> if (t == change) assertEquals("no second wind-up mid-flight", Travel.Start.AT_ONCE, aim(w, h, Spot.CENTRE, h.toFloat(), t)) }
        val i = frames.indexOfFirst { it.t == change }
        val before = frames[i].x - frames[i - 1].x
        val after = frames[i + 1].x - frames[i].x
        // Still heading on toward the corner the moment it turns back: the momentum carries on, then the spring pulls him home.
        assertTrue("before $before after $after", before > 0.5f && after > 0.5f && abs(after - before) < 0.15f)
        // Never a jump: 1 ms apart he moves at most what his fastest glide does (about 2.5 px a ms to the corner).
        for ((a, b) in frames.zipWithNext()) assertTrue("${b.t - t0}", hypot(b.x - a.x, b.y - a.y) < 3.5f)
        val home = BobLayout.place(w, h, Spot.CENTRE)
        assertEquals(home.bodyX, frames.last().x, 0f)
        assertEquals(home.scale, frames.last().s, 0f)
    }

    @Test fun ontoASheetHeRidesItFirmAndQuick() {
        val tr = at(Spot.CENTRE)
        val top = 420f
        assertEquals("no wind-up onto a sheet", Travel.Start.AT_ONCE, tr.aim(w, h, Spot.SHEET, top, t0))
        val to = BobLayout.place(w, h, Spot.SHEET, top)
        val frames = tr.run(t0, 1_000)
        // Firm: never past the sheet's edge; there within about 0.4 s.
        assertTrue("past the edge ${frames.minOf { it.y }} < ${to.feetY}", frames.all { it.y >= to.feetY - 1e-3f })
        val there = frames.first { abs(it.y - to.feetY) < 1f }.t - t0
        assertTrue("there at $there ms (from ${BobLayout.place(w, h, Spot.CENTRE).feetY} to ${to.feetY})", there <= 400)
        assertTrue("walking onto a sheet", frames.none { it.walking })
    }

    @Test fun intoTheNightSlowlyAndFirmly() {
        val tr = at(Spot.CENTRE)
        assertEquals(Travel.Start.AT_ONCE, tr.aim(w, h, Spot.NIGHT, h.toFloat(), t0))
        val to = BobLayout.place(w, h, Spot.NIGHT)
        val frames = tr.run(t0, 3_000)
        assertTrue(frames.all { it.y <= to.feetY + 1e-3f })
        val there = frames.first { abs(it.y - to.feetY) < 1f }.t - t0
        assertTrue("there at $there ms", there in 700L..1_600L)
    }

    /** With the system's animations off (animator scale 0, reduce motion) a trip snaps, as before: he is there at once. */
    @Test fun withAnimationsOffATripSnaps() {
        val tr = at(Spot.CENTRE)
        tr.reduced = true
        assertEquals("placed at once", Travel.Start.NONE, tr.aim(w, h, Spot.BESIDE, h.toFloat(), t0))
        val to = BobLayout.place(w, h, Spot.BESIDE)
        assertEquals(to.bodyX, tr.bodyX, 0f)
        assertEquals(to.feetY, tr.feetY, 0f)
        assertEquals(to.scale, tr.scale, 0f)
        assertFalse(tr.moving)
        assertEquals(0f, tr.arc, 0f)
    }

    @Test fun heArrivesOncePerTrip() {
        val tr = at(Spot.CENTRE)
        tr.aim(w, h, Spot.BESIDE, h.toFloat(), t0)
        var arrivals = 0
        var t = t0
        while (t < t0 + 2_000) {
            if (tr.step(t)) arrivals++
            t += 16
        }
        assertEquals(1, arrivals)
        tr.aim(w, h, Spot.CENTRE, h.toFloat(), t)
        while (t < t0 + 4_000) {
            if (tr.step(t)) arrivals++
            t += 16
        }
        assertEquals(2, arrivals)
    }

    @Test fun toTheCornerAndBackHeStaysOnTheScreen() {
        val tr = at(Spot.CENTRE)
        tr.aim(w, h, Spot.PEEK, h.toFloat(), t0)
        val frames = tr.run(t0, 1_500) + tr.run(t0 + 1_508, 1_500) { t -> if (t == t0 + 1_508) aim(w, h, Spot.CENTRE, h.toFloat(), t) }
        for (f in frames) {
            val right = f.x + (Rig.BODY_RIGHT - Rig.BODY_X) * f.s
            val bottom = f.y + (Rig.BODY_BOTTOM - Rig.FEET_Y) * f.s
            assertTrue("${f.t - t0}: right $right", right < w)
            assertTrue("${f.t - t0}: bottom $bottom", bottom < h)
        }
    }

    @Test fun theSameTripAt30And60And120Fps() {
        fun trip(step: Long): List<Frame> = at(Spot.CENTRE).let { it.aim(w, h, Spot.BESIDE, h.toFloat(), t0); it.run(t0, 1_200, step) }
        val at60 = trip(16).associateBy { it.t }
        for (step in listOf(32L, 8L)) {
            for (f in trip(step)) {
                val ref = at60[f.t] ?: continue
                assertEquals("$step ms frames at ${f.t - t0}", ref.x, f.x, 0.5f)
                assertEquals("$step ms frames at ${f.t - t0}", ref.s, f.s, 1e-3f)
            }
        }
    }
}
