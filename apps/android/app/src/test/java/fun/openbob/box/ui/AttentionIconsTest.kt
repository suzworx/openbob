package `fun`.openbob.box.ui

import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.UpdatePrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * AttentionIcons (data/bob-ds-v2 AttentionIcons): status by exception, from what the box already knows. Nothing when all
 * is well; at most three bare glyphs, the most serious in the corner; coral only for off or wrong, sky for the live mic,
 * paper at the icon opacity for the quiet states; every glyph with words for a screen reader.
 */
class AttentionIconsTest {
    private val ready = Screen.Ready
    private val fine = DeviceSettings()
    private val home = Live(batteryPct = 82)

    private fun icons(s: Screen = ready, settings: DeviceSettings = fine, live: Live = home) = attentionFor(s, settings, live)

    @Test fun allIsWellShowsNothing() {
        assertEquals(emptyList<Attention>(), icons())
        // A full battery, a charging one and an unknown one are all fine.
        assertEquals(emptyList<Attention>(), icons(live = home.copy(batteryPct = 9, charging = true)))
        assertEquals(emptyList<Attention>(), icons(live = Live()))
    }

    @Test fun eachExceptionShowsItsGlyph() {
        assertEquals(listOf(Attention.OFFLINE), icons(s = Screen.Offline(0)))
        assertEquals(listOf(Attention.SOUND_OFF), icons(settings = fine.copy(muted = true)))
        assertEquals(listOf(Attention.SOUND_OFF), icons(settings = fine.copy(volume = 0)))
        assertEquals(listOf(Attention.DND), icons(settings = fine.copy(dnd = true)))
        assertEquals(listOf(Attention.BATTERY_LOW), icons(live = home.copy(batteryPct = 14)))
        assertEquals(emptyList<Attention>(), icons(live = home.copy(batteryPct = 15)))
    }

    @Test fun theMicShowsWhileBobHearsYouAndOnlyThen() {
        assertEquals(listOf(Attention.MIC_ON), icons(s = Screen.Listening))
        // The follow-up window listens without the wake word: the mic on screen stays true there too.
        assertEquals(listOf(Attention.MIC_ON), icons(s = Screen.Reply(1_000L)))
        for (s in listOf(Screen.Thinking, Screen.Speaking, Screen.Ready, Screen.Error("x", 0))) assertEquals("$s", emptyList<Attention>(), icons(s = s))
    }

    @Test fun anUpdateWaitsInTheCornerOnlyAfterLater() {
        // Offered: the sheet asks; no glyph yet. After Later: the glyph waits.
        assertEquals(emptyList<Attention>(), icons(live = home.copy(update = UpdatePrompt("0.2.0"))))
        assertEquals(listOf(Attention.UPDATE), icons(live = home.copy(update = UpdatePrompt("0.2.0", later = true))))
    }

    @Test fun atMostThreeTheMostSeriousInTheCorner() {
        val everything = icons(s = Screen.Offline(0), settings = fine.copy(muted = true, dnd = true),
            live = home.copy(batteryPct = 5, update = UpdatePrompt("0.2.0", later = true)))
        assertEquals(listOf(Attention.OFFLINE, Attention.SOUND_OFF, Attention.DND), everything)
        // The live mic outranks the quiet states; a fourth waits until one clears.
        assertEquals(listOf(Attention.MIC_ON, Attention.SOUND_OFF, Attention.DND),
            icons(s = Screen.Listening, settings = fine.copy(muted = true, dnd = true), live = home.copy(batteryPct = 5)))
    }

    @Test fun coralMeansOffOrWrongSkyTheLiveMicPaperTheRest() {
        assertEquals(Bob.coral, Attention.OFFLINE.ink)
        assertEquals(Bob.sky, Attention.MIC_ON.ink)
        for (quiet in listOf(Attention.SOUND_OFF, Attention.DND, Attention.BATTERY_LOW, Attention.UPDATE)) {
            assertEquals(Bob.paper.copy(alpha = 0.62f), quiet.ink)
        }
    }

    @Test fun everyGlyphHasWords() {
        assertEquals(listOf("Offline", "Microphone is on", "Sound is off", "Do not disturb", "Battery low", "An update is ready"),
            Attention.entries.map { it.label })
    }

    @Test fun theRowStandsOnTheSafeMarginCentredOnTheClocksFigures() {
        // 32 px glyphs 24 px apart, right-aligned to x 1232, centred on y 82: slot 0 is the corner.
        assertEquals(listOf(0, 56, 112), (0 until MAX_ICONS).map { slotOffset(it) })
        assertTrue(MAX_ICONS == 3)
        assertEquals(82 - 16, ICONS_TOP)
    }
}
