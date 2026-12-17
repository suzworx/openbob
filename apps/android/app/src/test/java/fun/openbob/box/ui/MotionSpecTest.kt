package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Bob's moves as motion.md gives them: the breath, the hop's anticipation, squash and stretch, follow-through, the giggle. */
class MotionSpecTest {
    @Test fun heBreathesTwoPercentOverFourSeconds() {
        assertEquals(4_000, BobDirector.BREATH_MS)
        assertEquals(0.02f, BobDirector.BREATH)
    }

    @Test fun theHopCrouchesFirstIn80MsTo094() {
        assertEquals(1f, hopSy(0))
        assertEquals(0.94f, hopSy(HOP_CROUCH_MS - 1), 0.005f)
        // Still on the ground while he crouches.
        assertEquals(0f, hopLift(HOP_CROUCH_MS - 1))
    }

    @Test fun heStretchesAsHeLeavesAndSquashesAsHeLands() {
        val rise = HOP_CROUCH_MS + 40
        assertTrue("narrower in the air", hopSx(rise) < 1f)
        assertTrue("up", hopLift(HOP_CROUCH_MS + HOP_AIR_MS / 2) < -13f)
        // The landing squash, about 0.94, then a loose spring back to 1.
        val land = (HOP_CROUCH_MS + HOP_AIR_MS + 1..HOP_CROUCH_MS + HOP_AIR_MS + 200).minOf { hopSy(it) }
        assertEquals(0.94f, land, 0.01f)
        assertEquals(1f, hopSy(HOP_MS), 0.01f)
        assertTrue("never taller than his pixels", (0..HOP_MS).all { hopSy(it) <= 1f && hopSx(it) <= 1f })
    }

    @Test fun theButtonTrailsTheBodyBy40MsAndOvershoots() {
        assertEquals(40L, BUTTON_LAG_MS)
        // Rising, the button lags below the body (positive y); falling, it lags above (negative): an overshoot both ways.
        val rising = hopLift(HOP_CROUCH_MS + 60 - BUTTON_LAG_MS) - hopLift(HOP_CROUCH_MS + 60)
        val falling = hopLift(HOP_CROUCH_MS + HOP_AIR_MS - 60 - BUTTON_LAG_MS) - hopLift(HOP_CROUCH_MS + HOP_AIR_MS - 60)
        assertTrue("$rising", rising > 0f)
        assertTrue("$falling", falling < 0f)
        assertTrue("a few px", BUTTON_LAG_GAIN * kotlin.math.abs(rising) in 1f..8f)
    }

    @Test fun aTouchedGiggleIsThreeQuickTurnsOfFourDegreesAndASquint() {
        val p = RigPose()
        var most = 0f
        var turns = 0
        var last = 0f
        for (u in 0L..1_000L step 5) {
            p.rootDeg = 0f
            val squint = giggle(u, p)
            if (u < 400) assertEquals("happy squint", 1f, squint)
            if (p.rootDeg != 0f && kotlin.math.sign(p.rootDeg) != kotlin.math.sign(last) && last != 0f) turns++
            if (p.rootDeg != 0f) last = p.rootDeg
            most = maxOf(most, kotlin.math.abs(p.rootDeg))
        }
        assertTrue("about 4 degrees: $most", most in 3f..4f)
        assertTrue("three wiggles back and forth: $turns", turns in 4..6)
    }
}
