package `fun`.openbob.box

import `fun`.openbob.box.os.KitchenSignal
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * E-9.2-b3: the kitchen signal wired into OsController. Fake clock only ([now], [tick]): no wall time, no sleeps, and
 * no microphone anywhere near it. The default scene is "conversation" ([OsModel.scene]).
 */
class OsControllerSceneSignalTest {
    private val zone = ZoneId.of("America/Los_Angeles")
    private val logs = mutableListOf<String>()
    private var now = at(15)

    /** [hour]:30 local on one fixed day, so the hour under test is the one the test picked. */
    private fun at(hour: Int) = ZonedDateTime.of(2026, 12, 3, hour, 30, 0, 0, zone).toInstant().toEpochMilli()

    /** The local minute of the day [at] names, the argument the box's own tick takes. */
    private fun minute(hour: Int) = hour * 60 + 30

    private fun controller(load: () -> String? = { null }, room: () -> Float? = { null }) =
        OsController(load = load, save = {}, setBox = { _, _, _ -> }, log = { logs += it }, now = { now }, roomLevel = room)

    /** A box with running cooking timers ([ids]), each still to fire at [firesAtMs] (default: six hours out). */
    private fun box(vararg ids: String, firesAtMs: Long = now + 6 * 60 * 60_000L, settings: DeviceSettings = DeviceSettings()) =
        BoxModel(screen = Screen.Ready, welcomed = true, settings = settings, timers = ids.map { TimerChip(it, "timer", "pasta", firesAtMs) })

    /** How many automatic scene switches the box was asked for: [SceneCall.Auto] logs one line each time it sends. */
    private fun autos() = logs.count { "scene signal auto" in it }

    @Test
    fun aMinuteTickWithATimerAtAMealHourSwitchesToKitchen() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        assertEquals("kitchen", os.model.value.sceneSuggest) // a timer alone off-hour: the chip
        assertEquals("conversation", os.model.value.scene)
        now = at(18)
        os.tick(minute(18)) // the next minute at dinner: timer + meal hour is sure
        assertEquals("kitchen", os.model.value.scene)
        assertNull(os.model.value.sceneSuggest)
        assertEquals(1, autos())
    }

    @Test
    fun autoSwitchesThroughTheSystemSourceSoTheSceneStaysUnpinned() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        now = at(18)
        os.tick(minute(18))
        assertEquals("kitchen", os.model.value.scene)
        // A touch would have pinned it (Source.TOUCH); the system switch never does, so the next signal may still move it.
        assertFalse(os.model.value.sceneManual)
        os.go("scene", "game")
        assertTrue(os.model.value.sceneManual)
    }

    @Test
    fun aPinnedSceneIsNeverSwitchedByTheSignal() {
        val os = controller()
        os.tick(minute(15))
        os.go("scene", "video_call")
        os.box(box("t1"))
        assertNull(os.model.value.sceneSuggest) // a pin silences the chip as well as the switch
        now = at(18)
        os.tick(minute(18))
        assertEquals("video_call", os.model.value.scene)
        assertTrue(os.model.value.sceneManual)
        assertEquals(0, autos())
    }

    /**
     * Review fix (D24/E-9.2-d): a real call holds the Call scene against the kitchen signal. A timer at dinner would
     * otherwise score 0.8 and auto-switch to kitchen, leaving the Call scene and lifting its do not disturb mid-call.
     */
    @Test
    fun aCallHoldsAgainstTheKitchenAutoSwitch() {
        val os = controller()
        os.tick(minute(15))
        // The box has reported its own settings once, as it does before a call: the later reports keep them.
        os.box(box())
        os.call(true)
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue(os.model.value.dnd)
        os.box(box("t1"))
        now = at(18)
        os.tick(minute(18)) // timer + dinner: the kitchen signal would be Auto if the call were not holding
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue("the call's do not disturb stays", os.model.value.dnd)
        assertEquals("no automatic scene switch during a call", 0, autos())
    }

    /**
     * Review fix: a restart mid-call has no signal yet (the accessibility service has not rebound). The saved automatic
     * Call scene and its DND are held until a real non-call signal, so the kitchen signal must not take them.
     */
    @Test
    fun aSavedCallSceneHoldsTheKitchenSignalUntilARealSignal() {
        val saved = OsSettings(scene = OsMachine.CALL, sceneManual = false, dndUntilMs = Long.MAX_VALUE, callDndBefore = 0)
        val os = controller(load = { OsStore.encode(saved) })
        val callDnd = DeviceSettings(dnd = true)
        os.tick(minute(15))
        os.box(box("t1", settings = callDnd))
        now = at(18)
        os.tick(minute(18))
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue(os.model.value.dnd)
        assertEquals(0, autos())
    }

    @Test
    fun aMealHourWithoutATimerDoesNothing() {
        now = at(18)
        val os = controller()
        os.tick(minute(18))
        os.box(box())
        assertEquals("conversation", os.model.value.scene)
        assertNull(os.model.value.sceneSuggest)
        assertEquals(0, autos())
    }

    @Test
    fun theChipGoesWhenAPersonPicksAScene() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        assertEquals("kitchen", os.model.value.sceneSuggest)
        os.go("scene", "game")
        assertNull(os.model.value.sceneSuggest)
        assertEquals("game", os.model.value.scene)
    }

    @Test
    fun theChipsYesTakesTheSceneAsAPersonsOwnPick() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        os.sceneSuggestAnswer(true)
        assertEquals("kitchen", os.model.value.scene)
        assertTrue(os.model.value.sceneManual) // their pick, so the signal stays quiet from then on
        assertNull(os.model.value.sceneSuggest)
        now = at(18)
        os.tick(minute(18))
        assertEquals(0, autos())
    }

    @Test
    fun theChipGoesOnNotNow() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        assertEquals("kitchen", os.model.value.sceneSuggest)
        os.sceneSuggestAnswer(false)
        assertNull(os.model.value.sceneSuggest)
        assertEquals("conversation", os.model.value.scene) // dropped, not taken
        assertFalse(os.model.value.sceneManual)
    }

    @Test
    fun theChipGoesWhenTheSignalStops() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1", firesAtMs = now + 60_000))
        assertEquals("kitchen", os.model.value.sceneSuggest)
        now += 120_000 // 15:32: the timer has fired, so there is nothing running any more
        os.box(box("t1", firesAtMs = now - 1_000))
        assertNull(os.model.value.sceneSuggest)
        assertEquals("conversation", os.model.value.scene)
    }

    /** With no room meter wired (the default), the call passes null and the noise term is left out. */
    @Test
    fun theSignalWorksWithNoRoomMeter() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        assertEquals("kitchen", os.model.value.sceneSuggest) // the timer alone still earns the chip
        now = at(18)
        os.tick(minute(18))
        assertEquals("kitchen", os.model.value.scene) // and the meal hour still makes it sure
    }

    /**
     * E-9.2-b5: the room meter's number reaches the kitchen signal. A timer alone off-hour scores 0.6; a room at the
     * busy bar adds the noise term (0.75), and one under the bar adds nothing. The call stays the chip either way
     * off-hour, so the score is read back (numbers only) rather than a scene change.
     */
    @Test
    fun theRoomMeterFeedsTheKitchenSignal() {
        var room: Float? = null
        val os = controller { room }
        os.tick(minute(15))
        os.box(box("t1"))
        assertEquals("a timer alone", KitchenSignal.TIMER, os.lastSceneScore!!, 1e-9)
        assertEquals("kitchen", os.model.value.sceneSuggest)
        room = KitchenSignal.BUSY_ROOM
        now += 60_000
        os.tick(minute(15) + 1)
        assertEquals("a busy room adds the noise term", KitchenSignal.TIMER + KitchenSignal.NOISE, os.lastSceneScore!!, 1e-9)
        assertEquals("still the chip off-hour", "kitchen", os.model.value.sceneSuggest)
        assertEquals("conversation", os.model.value.scene)
        room = KitchenSignal.BUSY_ROOM - 0.01f
        now += 60_000
        os.tick(minute(15) + 2)
        assertEquals("under the busy bar adds nothing", KitchenSignal.TIMER, os.lastSceneScore!!, 1e-9)
    }

    @Test
    fun twoMinutesInARowDoNotSendTheSameSwitchAgain() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        now = at(18)
        os.tick(minute(18))
        assertEquals(1, autos())
        now += 60_000 // 18:31, and again 18:32: still dinner, still cooking, already in the kitchen
        os.tick(minute(18) + 1)
        now += 60_000
        os.tick(minute(18) + 2)
        assertEquals("kitchen", os.model.value.scene)
        assertEquals(1, autos())
    }

    /** The signal runs on the minute's turn only: the same minute again is no second call, whatever the clock says. */
    @Test
    fun theSignalRunsOnceAMinute() {
        val os = controller()
        os.tick(minute(15))
        os.box(box("t1"))
        assertEquals("kitchen", os.model.value.sceneSuggest)
        now = at(18)
        os.tick(minute(15)) // the same minute, an hour later on the machine's clock: not a new minute
        assertEquals("conversation", os.model.value.scene)
        assertEquals("kitchen", os.model.value.sceneSuggest)
        os.tick(minute(18)) // a new minute: it runs
        assertEquals("kitchen", os.model.value.scene)
    }
}
