package `fun`.openbob.box

import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.WalkUp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 3.3 (E-3.3-b): Bob OS's walk-up, as the controller feeds it. A jump in the light, a voice in the room and a touch
 * on the slideshow are scored by the one [fun.openbob.box.os.WalkUp]; the machine's answer only ever brightens the screen,
 * never a sound. The screen's own brightness change (quick settings, the night's calm) is not a person.
 */
class OsControllerPresenceTest {
    private var saved: String? = null
    private var now = 1_800_000_000_000L
    private val asked = ArrayList<String>()
    private val logs = ArrayList<String>()

    private val switches = object : OsSwitches {
        override fun say(text: String) { asked += "say" }
        override fun brightness(percent: Int?) { asked += "brightness=$percent" }
        override fun tick() { asked += "tick" }
        override fun nudge(n: Nudge) { asked += "nudge" }
        override fun night(cap: Int?, night: Boolean, hushed: Boolean) { asked += "night=$cap" }
    }

    private fun controller() = OsController(load = { saved }, save = { saved = it }, setBox = { _, _, _ -> }, log = { logs += it },
        now = { now }, switches = switches)

    /** Everything the box would make a sound for: his words, a nudge, a tick. A walk-up is never one of these. */
    private fun sounds(): List<String> = asked.filter { it == "say" || it == "nudge" || it == "tick" }

    /** A light jump and a voice together: someone came in and said hello. */
    @Test
    fun aLightJumpAndAVoiceAreAWalkUp() {
        val os = controller()
        os.live(Live(lux = 40f))
        assertEquals("the first reading is only the baseline", 0L, os.presenceAt)
        now += 1_000
        os.live(Live(lux = 40f, speechAt = now))
        assertEquals("voice alone (the TV) is not presence", 0L, os.presenceAt)
        now += 500
        os.live(Live(lux = 140f, speechAt = now))
        assertEquals(now, os.presenceAt)
    }

    /** A lone light jump (the cat, a cloud) and a lone voice (the TV) each stay under the threshold. */
    @Test
    fun aLoneLightJumpOrALoneVoiceIsNotPresence() {
        val light = controller()
        light.live(Live(lux = 20f))
        now += 1_000
        light.live(Live(lux = 500f))
        assertEquals("a light jump alone", 0L, light.presenceAt)

        val voice = controller()
        voice.live(Live(lux = 20f))
        repeat(3) {
            now += 500
            voice.live(Live(lux = 20f, speechAt = now))
        }
        assertEquals("a voice alone", 0L, voice.presenceAt)
    }

    /** The screen's own brightness change lights the room: those readings are the screen, not someone walking up. */
    @Test
    fun theScreensOwnBrightnessChangeIsNotAWalkUp() {
        val os = controller()
        os.live(Live(lux = 5f))
        os.go("qs:brightness", "80", Source.TOUCH)
        assertTrue("the screen was lit", asked.contains("brightness=80"))
        now += 200
        os.live(Live(lux = 900f))
        assertEquals("the screen's own light", 0L, os.presenceAt)
        now += 1_000
        os.live(Live(lux = 900f))
        assertEquals("and its step is the new baseline", 0L, os.presenceAt)
    }

    /** A touch on the show is a person there; the answer brightens the screen (a dark room's glow) and makes no sound. */
    @Test
    fun aWalkUpOnlyEverBrightensAndNeverSounds() {
        val os = controller()
        os.live(Live(dark = true, lux = 5f))
        asked.clear()
        now += 1_000
        os.touched()
        assertTrue("presence started", os.presenceAt > 0)
        assertEquals("no word, no nudge, no tick", emptyList<String>(), sounds())
        assertTrue("no banner", os.model.value.alerts.isEmpty())
    }

    /** E-3.3-c: the glow has its runner: one ask, one timestamp on the shell's flow (the edge's light and his glance). */
    @Test
    fun theWalkUpGlowReachesTheShell() {
        val os = controller()
        os.live(Live(dark = true, lux = 5f))
        assertEquals("nothing before a walk-up", 0L, os.glow.value)
        now += 1_000
        os.touched()
        assertEquals(now, os.glow.value)
    }

    /** A stream that closes reports no voice: 0 is silence, never a signal (closeMic). */
    @Test
    fun aClosedMicIsSilence() {
        val os = controller()
        os.live(Live(lux = 20f, speechAt = now))
        now += 500
        os.live(Live(lux = 20f, speechAt = 0))
        assertEquals("a closed stream is not a voice", 0L, os.presenceAt)
    }

    /**
     * E-3.3-b: the window's own backlight is never a person. The night's calm, the idle dim under do not disturb, a blank
     * screen and the walk-up's own glow all change the room's light; each is guarded, so a jump right after one — with a
     * voice beside it, which a lone jump needs — does not start presence.
     */
    @Test
    fun theScreensOwnDimsAndTheGlowAreNeverAWalkUp() {
        // The window's edges: the calm comes down, the idle dim under DND, a blank screen. Each with a voice beside its light.
        for (edge in listOf(Live(lux = 5f, calm = true), Live(lux = 5f, idle = true), Live(lux = 5f, blank = true))) {
            val os = controller()
            os.live(Live(lux = 5f))
            now += 1_000
            os.live(edge)
            now += 200
            os.live(edge.copy(lux = 400f, speechAt = now))
            assertEquals("a window edge: $edge", 0L, os.presenceAt)
        }
        // Do not disturb at rest dims it too (OsModel.dnd, with the window's idle edge).
        val dnd = controller()
        dnd.live(Live(lux = 5f, idle = true))
        now += 1_000
        dnd.go("dnd", "on")
        now += 200
        dnd.live(Live(lux = 400f, idle = true, speechAt = now))
        assertEquals("the DND dim", 0L, dnd.presenceAt)
        // The walk-up's glow coming on lights the edge...
        val start = controller()
        start.live(Live(lux = 5f))
        now += 1_000
        start.run(OsEffect.Glow(AlertKind.INFO))
        now += 200
        start.live(Live(lux = 90f, speechAt = now))
        assertEquals("the glow's arrival", 0L, start.presenceAt)
        // ...and going dark leaves it again, after the presence it answered has timed out.
        val glow = controller()
        glow.live(Live(dark = true, lux = 5f))
        now += 1_000
        glow.touched()
        val walked = glow.presenceAt
        assertTrue("the touch walked up", walked > 0)
        now += 200
        glow.live(Live(dark = true, lux = 90f)) // the glow's light in the room: the new baseline
        now += WalkUp.GLOW_MS
        glow.tick(12 * 60) // the tick guards the glow's end a second early
        now += 200
        glow.live(Live(dark = true, lux = 5f, speechAt = now))
        assertEquals("the glow's going", walked, glow.presenceAt)
    }
}
