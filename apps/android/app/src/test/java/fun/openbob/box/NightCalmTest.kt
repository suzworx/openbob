package `fun`.openbob.box

import `fun`.openbob.box.NightCalm.FLOOR
import `fun`.openbob.box.NightCalm.IDLE_MS
import `fun`.openbob.box.NightCalm.NO_OVERRIDE
import `fun`.openbob.box.NightCalm.brightness
import `fun`.openbob.box.NightCalm.calm
import `fun`.openbob.box.NightCalm.dark
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NightCalmTest {
    @Test
    fun aRoomTurnsDarkAtTenLuxAndLightAgainAtThirtyAndHoldsInBetween() {
        assertTrue(dark(0f, null))
        assertTrue(dark(10f, false))
        assertFalse(dark(10.5f, false))
        assertTrue(dark(29.9f, true))
        assertFalse(dark(30f, true))
        assertFalse(dark(500f, null))
        // The Portal Go's reading in an unlit room at night (measured 2026-11-26) counts as dark.
        assertTrue(dark(6f, null))
        // A first reading in the band is not dark: dim only when the room is clearly dark.
        assertFalse(dark(20f, null))
    }

    /** Night is Bob OS's (the schedule or a dark room): the calm comes after a minute at rest in it, never by day. */
    @Test
    fun calmAfterAMinuteAtRestAtNight() {
        assertFalse(calm(true, IDLE_MS - 1, night = true))
        assertTrue(calm(true, IDLE_MS, night = true))
        assertFalse(calm(false, 10 * IDLE_MS, night = true)) // listening, thinking, speaking, a reply
        assertFalse(calm(true, 10 * IDLE_MS, night = false)) // day, a lit room outside the schedule
    }

    /** Plan section 18: night caps Bob's voice at the cap, and the morning gives the household's volume back. */
    @Test
    fun nightCapsTheVolumeAndTheMorningGivesItBack() {
        assertEquals(3, NightCalm.capped(volume = 7, muted = false, cap = 3))
        assertNull("already quiet enough", NightCalm.capped(volume = 3, muted = false, cap = 3))
        assertNull(NightCalm.capped(volume = 2, muted = false, cap = 3))
        assertNull("muted: nothing to lower", NightCalm.capped(volume = 9, muted = true, cap = 3))
        assertEquals(7, NightCalm.givenBack(volume = 3, cappedTo = 3, before = 7))
        assertNull("turned up in the night: theirs", NightCalm.givenBack(volume = 5, cappedTo = 3, before = 7))
        assertNull("turned down in the night: theirs", NightCalm.givenBack(volume = 1, cappedTo = 3, before = 7))
        assertNull("nothing was capped", NightCalm.givenBack(volume = 3, cappedTo = null, before = null))
    }

    /** Nobody is using the box: at Ready and untouched for the idle minute. Do not disturb dims only then. */
    @Test
    fun idleIsAMinuteUntouchedAtReady() {
        assertFalse(NightCalm.idle(true, IDLE_MS - 1))
        assertTrue(NightCalm.idle(true, IDLE_MS))
        assertFalse(NightCalm.idle(false, 10 * IDLE_MS))
        // A person using the box (not resting) keeps the system's own brightness under do not disturb.
        assertEquals(NO_OVERRIDE, brightness(calm = false, dnd = true, resting = false, system = 0.8f), 0f)
    }

    /** Settings' Night calm switch: off, Bob never dims to the glow, in a dark room or by the clock. */
    @Test
    fun switchedOffHeNeverDimsToTheGlow() {
        assertFalse(calm(true, 10 * IDLE_MS, night = true, on = false))
        assertTrue(calm(true, 10 * IDLE_MS, night = true, on = true))
    }

    @Test
    fun calmDimsToTheFloorDndDimsReadyAndEverythingElseIsTheSystems() {
        assertEquals(FLOOR, brightness(calm = true, dnd = true, resting = true, system = 0.8f), 0f)
        assertEquals(FLOOR, brightness(calm = true, dnd = false, resting = true, system = 0.8f), 0f)
        assertEquals(0.8f * NightCalm.DND_DIM, brightness(calm = false, dnd = true, resting = true, system = 0.8f), 1e-6f)
        assertEquals(NO_OVERRIDE, brightness(calm = false, dnd = true, resting = false, system = 0.8f), 0f) // a turn in DND is bright
        assertEquals(NO_OVERRIDE, brightness(calm = false, dnd = false, resting = true, system = 0.8f), 0f)
        assertEquals(FLOOR, brightness(calm = false, dnd = true, resting = true, system = 0.02f), 0f) // never below the floor
    }

    /**
     * The brightness a person set in quick settings is the window's own; the night's calm still takes it to the floor, do
     * not disturb still dims an idle home from it, and with none set the system's stays in charge.
     */
    @Test
    fun theBrightnessAPersonSetHoldsExceptUnderTheNightsCalm() {
        assertEquals(0.4f, brightness(calm = false, dnd = false, resting = false, system = 0.8f, own = 0.4f), 0f)
        assertEquals(0.4f, brightness(calm = false, dnd = true, resting = false, system = 0.8f, own = 0.4f), 0f)
        assertEquals(0.4f * NightCalm.DND_DIM, brightness(calm = false, dnd = true, resting = true, system = 0.8f, own = 0.4f), 1e-6f)
        assertEquals(FLOOR, brightness(calm = true, dnd = false, resting = true, system = 0.8f, own = 1f), 0f)
        assertEquals("never below the floor: 0 is the dimmest, not off", FLOOR, brightness(calm = false, dnd = false, resting = false, system = 0.8f, own = 0f), 0f)
        assertEquals(NightCalm.BLANK, brightness(calm = false, dnd = false, resting = false, system = 0.8f, blank = true, own = 0.4f), 0f)
        assertEquals(NO_OVERRIDE, brightness(calm = false, dnd = false, resting = false, system = 0.8f, own = null), 0f)
    }

    /**
     * Review of row 39.7: the dawn (the day in a still-dark room) holds the night's floor only while nobody uses the box
     * (the calm's own idle rule) and only while the person has not set their own brightness.
     */
    @Test
    fun theDawnHoldsTheFloorOnlyIdleAndOnlyWithoutTheirOwnBrightness() {
        assertEquals(FLOOR, brightness(calm = false, dnd = false, resting = true, system = 0.8f, dawn = true, idle = true), 0f)
        assertEquals("in use: the normal light", NO_OVERRIDE, brightness(calm = false, dnd = false, resting = false, system = 0.8f, dawn = true, idle = false), 0f)
        assertEquals("their own brightness holds", 0.4f, brightness(calm = false, dnd = false, resting = true, system = 0.8f, own = 0.4f, dawn = true, idle = true), 0f)
        assertEquals("no dawn: the normal light", NO_OVERRIDE, brightness(calm = false, dnd = false, resting = true, system = 0.8f, idle = true), 0f)
    }

    /** The control channel's screen off: the backlight as low as the panel goes, whatever else holds. */
    @Test
    fun blankTakesTheBacklightToItsMinimum() {
        assertEquals(0f, NightCalm.BLANK, 0f) // WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_OFF: the panel's lowest
        for (calm in listOf(true, false)) for (dnd in listOf(true, false)) for (ready in listOf(true, false)) {
            assertEquals(NightCalm.BLANK, brightness(calm, dnd, ready, system = 0.8f, blank = true), 0f)
        }
        assertEquals(NO_OVERRIDE, brightness(calm = false, dnd = false, resting = true, system = 0.8f, blank = false), 0f)
    }
}
