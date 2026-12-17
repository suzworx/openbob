package `fun`.openbob.box.ui.os

import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.VectorConverter
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.TextStyle
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.BobLayout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/**
 * The design system's tokens on the box (docs/design/bob-os/tokens.json): Bob's palette names, the day and night themes
 * and how one is picked, every text pair at 4.5:1 and every glyph at 3:1 on the glass it sits on in both themes, the
 * type scale (nothing under 14), the frame, and the motion tokens as motion.md gives them.
 */
class OsTokensTest {
    @After fun day() {
        OsTheme.palette = OsPalette.DAY
    }

    @Test fun nightThemeOnlyWhileItIsNightAndTheCalmIsOn() {
        assertSame(OsPalette.DAY, paletteFor(night = false, nightCalm = true))
        assertSame(OsPalette.DAY, paletteFor(night = true, nightCalm = false))
        assertSame(OsPalette.DAY, paletteFor(night = false, nightCalm = false))
        assertSame(OsPalette.NIGHT, paletteFor(night = true, nightCalm = true))
    }

    @Test fun theTokensFollowTheThemeInForce() {
        assertEquals(OsPalette.DAY.ground, OsColor.ground)
        assertEquals(OsPalette.DAY.text, OsType.label.color)
        OsTheme.palette = OsPalette.NIGHT
        assertEquals(OsPalette.NIGHT.ground, OsColor.ground)
        assertEquals(OsPalette.NIGHT.text, OsType.label.color)
        assertEquals(OsPalette.NIGHT.textMuted, OsType.caption.color)
    }

    @Test fun bobsPaletteByDayAndAWarmerDimmerOneAtNight() {
        val d = OsPalette.DAY
        assertEquals(Bob.yellow, d.yellow)
        assertEquals(Bob.sky, d.sky)
        assertEquals(Bob.grass, d.grass)
        assertEquals(Bob.coral, d.coral)
        assertEquals(Bob.paper, d.text)
        // The ground is a deep ink: darker than Bob's ink, never black.
        assertTrue(d.ground.luminance() < Bob.ink.luminance() && d.ground.luminance() > 0f)
        // Glass is white at the spec's low alphas, one step up each layer.
        for ((a, want) in listOf(d.glass1.alpha to 0.06f, d.glass2.alpha to 0.11f, d.glass3.alpha to 0.18f)) assertEquals(want, a, 0.005f)
        // Night: every colour dimmer than its day twin.
        val n = OsPalette.NIGHT
        for ((a, b) in listOf(d.ground to n.ground, d.text to n.text, d.yellow to n.yellow, d.sky to n.sky, d.coral to n.coral)) {
            assertTrue(n.id, b.luminance() < a.luminance())
        }
    }

    @Test fun theAlertTonesAreD7sAndApart() {
        val alerts = Tone.entries.filter { it != Tone.NEUTRAL }
        for ((i, a) in alerts.withIndex()) for (b in alerts.drop(i + 1)) {
            assertTrue("$a and $b", abs(a.color().luminance() - b.color().luminance()) >= 0.08f)
        }
        assertEquals(Bob.sky, Tone.NEUTRAL.color())
    }

    @Test fun everyTextPairReadsAtFourAndAHalfAndEveryGlyphAtThreeInBothThemes() {
        for (p in listOf(OsPalette.DAY, OsPalette.NIGHT)) {
            val pairs = pairs(p)
            println(pairs.joinToString("\n", "| ${p.id} | Ratio | Needs |\n| --- | --- | --- |\n") { "| ${it.name} | ${"%.2f".format(it.ratio)} | ${it.min} |" })
            val failures = pairs.filter { it.ratio < it.min }
            assertTrue(failures.joinToString { "${p.id} ${it.name} ${"%.2f".format(it.ratio)} < ${it.min}" }, failures.isEmpty())
        }
    }

    @Test fun theTypeScaleAndNothingUnderSeventeen() {
        assertEquals(listOf(120f, 56f, 32f, 22f, 22f, 17f, 96f, 40f),
            listOf(OsType.displayXl, OsType.display, OsType.title, OsType.body, OsType.label, OsType.caption, OsType.numericXl, OsType.numeric)
                .map { it.fontSize.value })
        val all: List<TextStyle> = listOf(OsType.displayXl, OsType.display, OsType.title, OsType.body, OsType.label, OsType.caption,
            OsType.numericXl, OsType.numeric, OsType.numericS, OsType.stripTime, OsType.stripText, OsType.stripStatus, OsType.tileTitle,
            OsType.tileLine, OsType.appTitle, OsType.timerValue, OsType.dockLabel, OsType.bannerTitle, OsType.bannerBody, OsType.qsLabel,
            OsType.qsValue, OsType.chip, OsType.confirm, OsType.notice, OsType.buttonSmall)
        for (s in all) {
            assertTrue("${s.fontSize}", s.fontSize.value >= 17f)
            assertTrue("${s.fontSize} in ${s.lineHeight}", s.lineHeight.value >= s.fontSize.value)
        }
        // Words in the sans, changing numbers in the mono with tabular figures.
        for (s in listOf(OsType.numericXl, OsType.numeric, OsType.numericS)) {
            assertEquals(MonoFamily, s.fontFamily)
            assertEquals("tnum", s.fontFeatureSettings)
        }
        for (s in listOf(OsType.display, OsType.title, OsType.label)) assertEquals(SansFamily, s.fontFamily)
    }

    @Test fun theFrame() {
        assertEquals(40, OsLayout.STRIP_H)
        assertEquals(88, OsLayout.DOCK_H)
        assertEquals(BobLayout.DOCK_H.toInt(), OsLayout.DOCK_H)
        assertEquals(72, OsLayout.TARGET)
        assertEquals(OsSpace.space7.value.toInt(), OsLayout.TARGET)
        // Three tiles a row ending at the safe margin, a space-4 apart, starting right of the middle (Bob's side is left).
        assertEquals(OsLayout.GRID_RIGHT, OsLayout.tileX(2) + OsLayout.TILE_W)
        assertEquals(OsSpace.space4.value.toInt(), OsLayout.GRID_GAP)
        assertTrue(OsLayout.GRID_LEFT >= OsLayout.WIDTH / 2 - 16)
        assertTrue(OsLayout.GRID_BOTTOM < OsLayout.HEIGHT - OsLayout.DOCK_H)
        assertEquals(OsLayout.STRIP_H + 8, OsLayout.BANNER_TOP)
    }

    @Test fun theMotionTokens() {
        fun settleMs(spec: androidx.compose.animation.core.SpringSpec<Float>): Long =
            spec.vectorize(Float.VectorConverter).getDurationNanos(AnimationVector1D(0f), AnimationVector1D(1f), AnimationVector1D(0f)) / 1_000_000
        assertEquals(90, OsMotion.pressIn<Float>().durationMillis)
        assertEquals(160, OsMotion.quick<Float>().durationMillis)
        assertEquals(220, (OsMotion.exit<Float>() as androidx.compose.animation.core.TweenSpec<Float>).durationMillis)
        assertEquals(0.7f, OsMotion.release<Float>().dampingRatio)
        assertEquals(800f, OsMotion.release<Float>().stiffness)
        assertEquals(0.85f, OsMotion.standard<Float>().dampingRatio)
        assertEquals(400f, OsMotion.standard<Float>().stiffness)
        assertEquals(0.97f, OsMotion.PRESS_SCALE)
        // The ease-out curve is (0.2, 0, 0, 1): past half way at a quarter of the time.
        assertTrue(EaseOut.transform(0.25f) > 0.5f)
        println("settle ms: release ${settleMs(OsMotion.release())}, standard ${settleMs(OsMotion.standard())}")
    }

    private class Contrast(val name: String, fg: Color, bg: Color, val min: Double) {
        val ratio: Double = contrast(fg, bg)
    }

    companion object {
        private const val TEXT = 4.5
        private const val GLYPH = 3.0

        fun contrast(fg: Color, bg: Color): Double {
            val f = if (fg.alpha < 1f) fg.compositeOver(bg) else fg
            val a = f.luminance() + 0.05
            val b = bg.luminance() + 0.05
            return maxOf(a, b) / minOf(a, b)
        }

        private fun pairs(p: OsPalette): List<Contrast> {
            val g = p.ground
            val g1 = p.glass1.compositeOver(g)
            val g2 = p.glass2.compositeOver(g)
            val g3 = p.glass3.compositeOver(g)
            val g3on2 = p.glass3.compositeOver(g2)
            return listOf(
                Contrast("text on ground", p.text, g, TEXT),
                Contrast("text-muted on ground", p.textMuted, g, TEXT),
                Contrast("text on glass-1 (a tile)", p.text, g1, TEXT),
                Contrast("text-muted on glass-1 (a tile's line)", p.textMuted, g1, TEXT),
                Contrast("text on glass-2 (a pressed tile, a sheet)", p.text, g2, TEXT),
                Contrast("text-muted on glass-2", p.textMuted, g2, TEXT),
                Contrast("text on glass-3 (selected)", p.text, g3, TEXT),
                Contrast("text on glass-3 inside a sheet", p.text, g3on2, TEXT),
                Contrast("on-yellow on yellow", p.onYellow, p.yellow, TEXT),
                Contrast("yellow glyph on glass-1", p.yellow, g1, GLYPH),
                Contrast("grass dot on glass-1", p.grass, g1, GLYPH),
                Contrast("coral glyph on glass-1", p.coral, g1, GLYPH),
                Contrast("sky glyph on glass-1", p.sky, g1, GLYPH),
                Contrast("a switch's ground knob on its text track", g, p.text, GLYPH),
                // Row 15.4 (O11): the remote notice's own info-blue glass, its paper words and sky glyph.
                Contrast("text on the remote notice", p.text, remoteCard(p), TEXT),
                Contrast("sky glyph on the remote notice", p.sky, remoteCard(p), GLYPH),
            )
        }
    }
}
