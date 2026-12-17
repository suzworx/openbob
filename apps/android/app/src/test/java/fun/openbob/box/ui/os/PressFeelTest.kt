package `fun`.openbob.box.ui.os

import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.TweenSpec
import `fun`.openbob.box.ui.os.components.PressFeel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** touch.md's press: in on motion-press inside the first frames, back on motion-release, the glass step and the glow. */
class PressFeelTest {
    @Test fun pressInIsMotionPressAndStartsMovingOnTheFirstFrame() {
        val spec = PressFeel.spec(pressed = true) as TweenSpec<Float>
        assertEquals(90, spec.durationMillis)
        assertEquals(0, spec.delay)
        // By the end of the first 16.7 ms frame the give is already well under way (ease-out).
        val k = EaseOut.transform(16.7f / 90f)
        assertTrue("$k", k > 0.3f)
        assertTrue(PressFeel.scale(k) < 0.99f)
    }

    @Test fun releaseIsMotionReleaseASpring() {
        val spec = PressFeel.spec(pressed = false) as SpringSpec<Float>
        assertEquals(0.7f, spec.dampingRatio)
        assertEquals(800f, spec.stiffness)
    }

    @Test fun theGiveIsToNinetySevenPercent() {
        assertEquals(1f, PressFeel.scale(0f))
        assertEquals(0.97f, PressFeel.scale(1f), 1e-6f)
        assertEquals(0.92f, PressFeel.scale(1f, 0.92f), 1e-6f)
    }

    @Test fun thePressStepsTheSurfaceUpOneGlassLayer() {
        // glass-1 with the press's step over it is glass-2's alpha.
        val step = OsColor.pressLight.alpha
        assertEquals(OsColor.glass2.alpha, OsColor.glass1.alpha + step, 0.01f)
    }

    @Test fun theGlowGrowsTo96AndFadesIn240() {
        assertEquals(240, PressFeel.GLOW_MS)
        assertEquals(48f, PressFeel.glowRadius(1f), 1e-3f)
        assertTrue(PressFeel.glowRadius(0f) < PressFeel.glowRadius(0.5f))
        assertEquals(1f, PressFeel.glowAlpha(0f))
        assertEquals(0f, PressFeel.glowAlpha(1f))
        // Sky at 12 %.
        assertEquals(0.12f, OsColor.glow.alpha, 0.005f)
        assertEquals(OsColor.sky.copy(alpha = 1f), OsColor.glow.copy(alpha = 1f))
    }
}
