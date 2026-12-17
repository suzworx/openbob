package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** Bob's stage on the JVM: where he stands, and what a finger on him means to the screen. */
class BobStateTest {
    /** Bob at the middle of the Portal's 1280 x 800, and where he stands. */
    private fun centred(): Pair<BobState, Placement> {
        val bob = BobState(SEED, pinned = null)
        bob.aim(1280, 800, Spot.CENTRE, 800f, 0L)
        return bob to BobLayout.place(1280, 800, Spot.CENTRE)
    }

    /** A tap on Bob talks (D20); a drag or a rub on him never does, so rubbing him to tickle him starts no turn. */
    @Test fun aTapOnBobTalksAndARubNeverDoes() {
        val (bob, p) = centred()
        val x = p.left + 240f * p.scale
        val y = p.top + 320f * p.scale
        bob.touchDown(x, y)
        bob.touchUp()
        assertTrue("a tap talks", bob.tapped())
        bob.touchDown(x, y)
        var held = false
        for (i in 1..12) held = bob.touchMove(x + if (i % 2 == 0) 40f else -40f, y) || held
        bob.touchUp()
        assertTrue("the rub's finger is his: the screen leaves it alone", held)
        assertFalse("a rub never talks", bob.tapped())
        // The next tap talks again.
        bob.touchDown(x, y)
        bob.touchUp()
        assertTrue("the next tap talks", bob.tapped())
    }

    /**
     * He is the talk button where he stands now (D20): his body's box; small in the corner ([Spot.PEEK]) at least 96 px
     * each way about his middle; lifted by a sheet, where the sheet holds him.
     */
    @Test fun isOnBobWhereHeStandsNow() {
        val (bob, c) = centred()
        assertTrue("his belly", bob.isOnBob(c.bodyX, c.top + 300f * c.scale))
        assertFalse("the corner of the screen", bob.isOnBob(100f, 100f))
        val peek = BobState(SEED, pinned = null)
        peek.aim(1280, 800, Spot.PEEK, 800f, 0L)
        val box = BobLayout.hitBox(1280, 800, Spot.PEEK)
        assertTrue("inside his target, past his own body", peek.isOnBob(box.left + 1f, box.top + 1f))
        assertFalse("just outside it", peek.isOnBob(box.left - 2f, (box.top + box.bottom) / 2f))
        bob.sheetTop = SheetTopAt { 447f }
        val lifted = bob.placement()
        assertTrue("on the sheet, his belly", bob.isOnBob(lifted.bodyX, lifted.feetY - 100f))
        assertFalse("where his feet were before the sheet lifted him", bob.isOnBob(c.bodyX, c.feetY - 5f))
    }

    /**
     * A new spot mid-trip carries on without a jump: on its way to the corner he is sent back to the middle, and every
     * rendered offset (his place, the trip's arc, his lift, lean, body and feet) moves only a little each millisecond.
     */
    @Test fun aNewSpotMidTripCarriesOnWithoutAJump() {
        val bob = BobState(SEED, pinned = null)
        bob.director.quiet = true
        val start = 10_000L
        var t = start - 100
        bob.aim(1280, 800, Spot.CENTRE, 800f, t)
        while (t < start) bob.advance(t++, NoVisuals)
        bob.aim(1280, 800, Spot.PEEK, 800f, start)
        var last: FloatArray? = null
        var turned = false
        while (t <= start + 2_000) {
            if (t == start + 300) {
                assertTrue("still on his way", bob.travel.walking)
                bob.aim(1280, 800, Spot.CENTRE, 800f, t)
                turned = true
            }
            val p = bob.advance(t, NoVisuals)
            val tr = bob.travel
            val now = floatArrayOf(tr.left + Rig.BODY_X * tr.scale, tr.top + Rig.FEET_Y * tr.scale, tr.arc, p.liftY, p.rootDeg, p.rootY,
                p.footLY, p.footRY)
            last?.let { prev ->
                for (i in now.indices) assertTrue("${NAMES[i]} at ${t - start} ms: ${prev[i]} to ${now[i]}", abs(now[i] - prev[i]) < LIMITS[i])
            }
            last = now
            t++
        }
        assertTrue(turned)
        assertEquals(BobLayout.place(1280, 800, Spot.CENTRE).bodyX, bob.travel.left + Rig.BODY_X * bob.travel.scale, 0f)
    }

    /**
     * A closing sheet carries him down: the sheet (drawn over his feet) drops on the exit curve, a full screen in 350 ms,
     * and his feet ride its edge, never sinking behind it, until it is below his own place.
     */
    @Test fun aClosingSheetNeverSwallowsHisFeet() {
        val bob = BobState(SEED, pinned = null)
        bob.director.quiet = true
        val h = 800
        val top = 447f
        var edge = top
        bob.sheetTop = SheetTopAt { edge }
        var t = 10_000L
        // The stage aims him at his line and lets the sheet lift him.
        bob.aim(1280, h, Spot.SHEET, h.toFloat(), t)
        repeat(100) { bob.advance(t++, NoVisuals) }
        val gap = BobLayout.SHEET_GAP * BobLayout.unit(1280, h)
        assertEquals("on the sheet", top - gap, bob.placement().feetY, 0.5f)
        val close = t
        bob.aim(1280, h, Spot.CENTRE, h.toFloat(), close)
        var rode = 0
        while (t <= close + 600) {
            edge = top + h * In.transform(((t - close) / 350f).coerceIn(0f, 1f))
            bob.advance(t, NoVisuals)
            val feet = bob.placement().feetY
            assertTrue("feet at $feet, under the edge's ${edge - gap}, ${t - close} ms into the close", feet <= edge - gap + 0.01f)
            if (feet >= edge - gap - 0.01f) rode++
            t++
        }
        assertTrue("he rode the edge down ($rode ms)", rode > 50)
        assertEquals("home in the middle", BobLayout.place(1280, h, Spot.CENTRE).feetY, bob.placement().feetY, 0.5f)
    }

    /** A rising sheet lifts him once its edge reaches his feet, and he stands on it: his feet never sink behind it. */
    @Test fun aRisingSheetLiftsHim() {
        val bob = BobState(SEED, pinned = null)
        bob.director.quiet = true
        val h = 800
        val top = 447f
        var edge = h * 2f
        bob.sheetTop = SheetTopAt { edge }
        var t = 10_000L
        bob.aim(1280, h, Spot.CENTRE, h.toFloat(), t)
        repeat(100) { bob.advance(t++, NoVisuals) }
        val open = t
        bob.aim(1280, h, Spot.SHEET, h.toFloat(), open)
        val gap = BobLayout.SHEET_GAP * BobLayout.unit(1280, h)
        while (t <= open + 600) {
            edge = top + h * (1f - Out.transform(((t - open) / 350f).coerceIn(0f, 1f)))
            bob.advance(t, NoVisuals)
            val feet = bob.placement().feetY
            assertTrue("feet at $feet, under the edge's ${edge - gap}, ${t - open} ms into the rise", feet <= edge - gap + 0.01f)
            t++
        }
        assertEquals("on the sheet", top - gap, bob.placement().feetY, 0.01f)
        assertEquals(BobLayout.SHEET_SCALE, bob.travel.scale, 0.001f)
    }

    private companion object {
        const val SEED = 0x0B0B
        /** The offsets checked through a turn, and the most each may move in a millisecond (px, the lean in degrees). */
        val NAMES = arrayOf("x", "y", "arc", "lift", "lean", "body", "left foot", "right foot")
        val LIMITS = floatArrayOf(3.5f, 3.5f, 0.5f, 1f, 1f, 1f, 1f, 1f)
    }
}
