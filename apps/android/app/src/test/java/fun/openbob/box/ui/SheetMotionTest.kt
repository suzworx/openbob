package `fun`.openbob.box.ui

import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.TargetBasedAnimation
import androidx.compose.animation.core.VectorConverter
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.components.GlassSheet
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 32.1 and motion.md: a sheet (v2's paper, quick settings' glass) comes in on the shell's surface spring, leaves
 * quicker and without a bounce (OsMotion.exit), and under reduced motion only fades. Checked on the clock: the slide's
 * value frame by frame against the spring's, the way out done inside SHEET_OUT_MS and never past its ends, the reduced
 * fade done inside FADE_MS both ways.
 */
class SheetMotionTest {
    private val looks = listOf("paper" to SheetLook.PAPER, "glass" to GlassSheet)

    @Test fun aSheetComesInOnTheSurfaceSpring() = looks.forEach { (name, look) ->
        val spring = OsMotion.surface<Float>()
        for (ms in FRAMES) assertEquals("$name at $ms ms", at(spring, 0f, 1f, ms), at(sheetMotion(look, open = true, reduced = false), 0f, 1f, ms), 1e-4f)
    }

    @Test fun aSheetLeavesQuicklyAndNeverBounces() = looks.forEach { (name, look) ->
        val out = sheetMotion(look, open = false, reduced = false)
        assertTrue("$name is gone inside ${OsMotion.SHEET_OUT_MS} ms", doneBy(out, 1f, 0f) <= OsMotion.SHEET_OUT_MS)
        for (ms in 0..OsMotion.SHEET_OUT_MS step 4) assertTrue("$name stays between its ends at $ms ms", at(out, 1f, 0f, ms) in 0f..1f)
    }

    @Test fun reducedMotionOnlyFadesBothWays() = looks.forEach { (name, look) ->
        assertTrue("$name fades in inside ${OsMotion.FADE_MS} ms", doneBy(sheetMotion(look, open = true, reduced = true), 0f, 1f) <= OsMotion.FADE_MS)
        assertTrue("$name fades out inside ${OsMotion.FADE_MS} ms", doneBy(sheetMotion(look, open = false, reduced = true), 1f, 0f) <= OsMotion.FADE_MS)
    }

    private fun anim(spec: FiniteAnimationSpec<Float>, from: Float, to: Float) = TargetBasedAnimation(spec, Float.VectorConverter, from, to)

    private fun at(spec: FiniteAnimationSpec<Float>, from: Float, to: Float, ms: Int): Float = anim(spec, from, to).getValueFromNanos(ms * 1_000_000L)

    private fun doneBy(spec: FiniteAnimationSpec<Float>, from: Float, to: Float): Long = anim(spec, from, to).durationNanos / 1_000_000L

    private companion object {
        val FRAMES = listOf(16, 50, 100, 150, 200, 300)
    }
}
