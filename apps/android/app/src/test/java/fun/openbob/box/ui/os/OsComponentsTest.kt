package `fun`.openbob.box.ui.os

import `fun`.openbob.box.ui.Attention
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.CLOSE_INSET
import `fun`.openbob.box.ui.LOW_BATTERY
import `fun`.openbob.box.ui.SheetEdge
import `fun`.openbob.box.ui.os.components.BatteryState
import `fun`.openbob.box.ui.os.components.MAX_PINS
import `fun`.openbob.box.ui.os.components.OFFLINE_LINE
import `fun`.openbob.box.ui.os.components.PrivacyState
import `fun`.openbob.box.ui.os.components.SHEET_CLOSE_TARGET
import `fun`.openbob.box.ui.os.components.WifiState
import `fun`.openbob.box.ui.os.components.discColors
import `fun`.openbob.box.ui.os.components.moreLabel
import `fun`.openbob.box.ui.os.components.pinLabel
import `fun`.openbob.box.ui.os.components.privacyLabel
import `fun`.openbob.box.ui.os.components.pulseFor
import `fun`.openbob.box.ui.os.components.fitRemoteLine
import `fun`.openbob.box.ui.os.components.remoteLine
import `fun`.openbob.box.ui.os.components.sliderFraction
import `fun`.openbob.box.ui.os.components.sliderValueAt
import `fun`.openbob.box.ui.os.components.stripSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The shell components' rules that need no screen: what the privacy dot and the strip say to a screen reader, when the
 * battery shows, how a slider maps a finger to a value, how each tone's light breathes, a tile's disc, a banner's
 * "+N more", and the notices' words.
 */
class OsComponentsTest {
    @Test fun thePrivacyDotAlwaysSaysBothSensorsOrThatPrivacyIsOn() {
        assertEquals("Microphone on, camera off", privacyLabel(PrivacyState(micOn = true, cameraOn = false)))
        assertEquals("Microphone on, camera on", privacyLabel(PrivacyState(micOn = true, cameraOn = true)))
        assertEquals("Microphone off, camera off", privacyLabel(PrivacyState(micOn = false, cameraOn = false)))
        // The switch wins over whatever the sensors last said.
        assertEquals("Privacy on: microphone and camera off", privacyLabel(PrivacyState(micOn = true, cameraOn = true, killed = true)))
    }

    @Test fun theBatteryShowsOnlyWhenLowOrCharging() {
        assertTrue(BatteryState(LOW_BATTERY - 1, charging = false).shown)
        assertFalse(BatteryState(LOW_BATTERY, charging = false).shown)
        assertFalse(BatteryState(82, charging = false).shown)
        assertTrue(BatteryState(82, charging = true).shown)
    }

    @Test fun quickSettingsHangFromTheTopAndGoUpWhileBobsSheetsStayAsTheyWere() {
        // Bob's own sheets (v2, unchanged): they follow a drag down only, and go past 120 px or a 1,200 px/s fling down.
        val bob = SheetEdge.BOTTOM
        assertEquals(0f, bob.follow(-50f))
        assertEquals(80f, bob.follow(80f))
        assertTrue(bob.dismisses(121f, 0f))
        assertFalse(bob.dismisses(119f, 0f))
        assertTrue(bob.dismisses(0f, 1_201f))
        assertFalse(bob.dismisses(-300f, -5_000f))
        assertEquals(500, bob.offscreen(500))
        // Quick settings, the same sheet mirrored: up only, and it slides in from above.
        val qs = SheetEdge.TOP
        assertEquals(0f, qs.follow(50f))
        assertEquals(-80f, qs.follow(-80f))
        assertTrue(qs.dismisses(-121f, 0f))
        assertFalse(qs.dismisses(-119f, 0f))
        assertTrue(qs.dismisses(0f, -1_201f))
        assertFalse(qs.dismisses(300f, 5_000f))
        assertEquals(-500, qs.offscreen(500))
    }

    @Test fun quickSettingsXIsAFullTargetInItsOwnRoom() {
        // It is quick settings' only close button, so the shell's floor, not v2's 56.
        assertEquals(OsLayout.TARGET, SHEET_CLOSE_TARGET)
        // The row at the sheet's foot holds it whole, CLOSE_INSET in from the edge: it never reaches the last row.
        assertTrue(SheetEdge.TOP.grabberRow(SHEET_CLOSE_TARGET) - CLOSE_INSET >= SHEET_CLOSE_TARGET)
        // Bob's own sheets keep their row whatever the X (it reaches into their first row, as it always has).
        assertEquals(SheetEdge.BOTTOM.grabberRow(null), SheetEdge.BOTTOM.grabberRow(OsLayout.TARGET))
        assertEquals(SheetEdge.TOP.grabberRow(null), SheetEdge.BOTTOM.grabberRow(null))
    }

    @Test fun aTilesLongPressSaysWhatItWillDo() {
        assertEquals("Pin", pinLabel(pinned = false))
        assertEquals("Unpin", pinLabel(pinned = true))
    }

    @Test fun theStripReadsAsOneButtonWithEverythingItShowsInOrder() {
        val quiet = stripSummary("8:38", null, "Hands-free", PrivacyState(micOn = true, cameraOn = false), WifiState.CONNECTED, null,
            BatteryState(82, false), null, noisy = false)
        assertEquals("8:38, Hands-free, Wi-Fi connected, Microphone on, camera off", quiet)
        val busy = stripSummary("8:38", "Kitchen", "Silent", PrivacyState(micOn = false, cameraOn = false, killed = true), WifiState.OFF,
            "7:00", BatteryState(9, true), "Guest Grandma", noisy = true)
        assertEquals("8:38, Kitchen, Silent, Guest Grandma, Noisy room, Battery 9 %, charging, Do not disturb until 7:00, No Wi-Fi, " +
            "Privacy on: microphone and camera off", busy)
        // Do not disturb with no end.
        assertTrue(stripSummary("8:38", null, "Hands-free", PrivacyState(true, false), WifiState.CONNECTED, "", null, null, false)
            .contains(", Do not disturb, "))
        // What the corner icons used to say: Bob's server out of reach, the sound off, an update waiting. Each in words.
        val notes = stripSummary("8:38", null, "Hands-free", PrivacyState(true, false), WifiState.CONNECTED, null, null, null, false,
            notes = listOf(Attention.OFFLINE, Attention.SOUND_OFF, Attention.UPDATE))
        assertEquals("8:38, Hands-free, Offline, Sound is off, An update is ready, Wi-Fi connected, Microphone on, camera off", notes)
        // Row 26.1: the household person picked on the box, before a guest's chip (the two never show together).
        val who = stripSummary("8:38", null, "Hands-free", PrivacyState(true, false), WifiState.CONNECTED, null, null, null, false,
            who = "Grandma")
        assertTrue(who, who.contains("You: Grandma"))
    }

    @Test fun aSliderFollowsTheFingerAndEndsAtTheRangesEnds() {
        val range = 0..10
        // A 600 px track with a 64 px knob: its centre runs from 32 to 568.
        assertEquals(0, sliderValueAt(0f, 600f, 64f, range))
        assertEquals(0, sliderValueAt(32f, 600f, 64f, range))
        assertEquals(5, sliderValueAt(300f, 600f, 64f, range))
        assertEquals(10, sliderValueAt(568f, 600f, 64f, range))
        assertEquals(10, sliderValueAt(900f, 600f, 64f, range))
        // Rounds to the nearest step, never truncates.
        assertEquals(6, sliderValueAt(32f + 536f * 0.56f, 600f, 64f, range))
        assertEquals(0f, sliderFraction(0, range))
        assertEquals(0.6f, sliderFraction(6, range), 1e-6f)
        assertEquals(1f, sliderFraction(10, range))
        // A range that does not start at 0 (brightness from 1), and values outside it clamp.
        assertEquals(1, sliderValueAt(0f, 600f, 64f, 1..10))
        assertEquals(0f, sliderFraction(1, 1..10))
        assertEquals(1f, sliderFraction(40, 1..10))
    }

    @Test fun eachToneBreathesItsOwnWay() {
        val info = pulseFor(Tone.INFO)
        val urgent = pulseFor(Tone.URGENT)
        val baby = pulseFor(Tone.BABY)
        assertEquals(info, pulseFor(Tone.TIMER))
        // Urgent pulses fastest, the baby breathes slowest (Bob's night breath), the wake's sky as Bob at rest.
        assertTrue(urgent.periodMs < info.periodMs && info.periodMs < baby.periodMs)
        assertEquals(5_000, baby.periodMs)
        assertEquals(`fun`.openbob.box.ui.BobDirector.BREATH_MS, pulseFor(Tone.NEUTRAL).periodMs)
        for (t in Tone.entries) pulseFor(t).let { assertTrue("$t", it.low > 0f && it.low < it.high && it.high <= 1f) }
    }

    @Test fun aCalmTileIsQuietAndAToneColoursItsGlyph() {
        // No disc in the glass design: a calm tile's glyph is the text colour, a toned one its tone.
        val (disc, glyph) = discColors(Tone.NEUTRAL)
        assertEquals(OsColor.disc, disc)
        assertEquals(OsColor.text, glyph)
        for (t in Tone.entries.filter { it != Tone.NEUTRAL }) assertEquals(t.color(), discColors(t).second)
    }

    @Test fun moreWaitingBehindABanner() {
        assertNull(moreLabel(0))
        assertEquals("+1 more", moreLabel(1))
        assertEquals("+2 more", moreLabel(2))
    }

    @Test fun theNoticesWords() {
        assertEquals("Sam is controlling Bob remotely", remoteLine("Sam"))
        assertEquals("Offline — timers and photos still work", OFFLINE_LINE)
        assertEquals(4, MAX_PINS)
    }

    @Test fun aLongNameIsTrimmedNeverTheWords() {
        // Row 15.4: a 60-character name shortens with "…"; "is controlling Bob remotely" always shows whole.
        val name = "Grandma Josephine-Marguerite Featherstonehaugh on the iPhone"
        assertEquals(60, name.length)
        val fits = { line: String -> line.length <= 48 }
        val line = fitRemoteLine(name, fits)
        assertTrue(line, line.endsWith("… is controlling Bob remotely"))
        assertTrue(line, fits(line))
        assertTrue(line, name.startsWith(line.substringBefore("…")))
        // A name that fits is untouched; one that cannot fit at all still keeps the words.
        assertEquals("Sam is controlling Bob remotely", fitRemoteLine("Sam", fits))
        assertTrue(fitRemoteLine(name) { false }.endsWith("controlling Bob remotely"))
    }
}
