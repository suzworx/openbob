package `fun`.openbob.box.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * The NightClock (data/bob-ds-v2 NightClock): warm, solid, larger than the day clock, centred above a sleeping Bob and
 * about 100 px clear of his head. Yellow (the night theme's text, 10.76:1 on the night ground), dimmed only by the
 * backlight, never by alpha; h:mm and nothing else.
 */
class NightClockTest {
    @Test fun itIsTheNightTextSolidLightAndLarge() {
        val style = Type.nightClock
        assertEquals(Bob.yellow, style.color)
        assertEquals(1f, style.color.alpha, 0f)
        assertEquals(168f, style.fontSize.value, 0f)
        assertEquals(300, style.fontWeight?.weight)
        assertEquals(-0.02f, style.letterSpacing.value, 0.0001f)
    }

    @Test fun itsFiguresStartOnNightClockYAndSleepingBobStaysAbout100PxUnderThem() {
        // Figures 0.705 em tall (Nunito's cap height) from y 96: their baseline at 214.
        assertEquals(96f + 0.705f * 168f, NIGHT_CLOCK_BASELINE, 0.5f)
        val bob = BobLayout.place(1280, 800, Spot.NIGHT)
        val clear = bob.headY - NIGHT_CLOCK_BASELINE
        assertTrue("$clear px between the figures and his head", clear in 90f..110f)
        assertEquals(0.86f, bob.scale, 0f)
        assertEquals(712f, bob.feetY, 1.5f)
    }

    @Test fun itShowsHoursAndMinutesInAtMostFiveGlyphs() {
        val format = SimpleDateFormat(CLOCK_FORMAT, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        for (minute in 0 until 24 * 60) {
            val text = format.format(Date(minute * 60_000L))
            assertTrue(text, text.length <= 5 && text.matches(Regex("\\d{1,2}:\\d{2}")))
        }
        assertEquals("12:00", format.format(Date(0)))
    }
}
