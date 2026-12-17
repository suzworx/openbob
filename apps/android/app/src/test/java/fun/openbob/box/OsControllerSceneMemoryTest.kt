package `fun`.openbob.box

import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.SceneCall
import `fun`.openbob.box.os.SceneMemory
import `fun`.openbob.box.os.Scenes
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * E-9.2-b4: what a person tells Bob about automatic scenes reaches [Scenes] memory and is honoured by the signal.
 * Fake clock only ([now], [tick]): no wall time, no sleeps and no microphone. The default scene is "conversation".
 *
 * The two moves under test: "Back to normal" holds *that* scene for an hour ([Scenes.backToNormal]), and the chip's
 * "Not now" snoozes its scene until the evening ends ([Scenes.notNow]). Neither is ever saved.
 */
class OsControllerSceneMemoryTest {
    /** The box's own local zone, the one [OsController] snoozes in: the tests then read "4 a.m." as the box's own. */
    private val zone = ZoneId.systemDefault()
    private val logs = mutableListOf<String>()
    private var now = at(3, 15)

    /** [day] December 2026, [hour]:[minute] local, so the hour under test is the one the test picked. */
    private fun at(day: Int, hour: Int, minute: Int = 30) =
        ZonedDateTime.of(2026, 12, day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()

    /** The local minute of the day [at] names, the argument the box's own tick takes. */
    private fun minuteOfDay(hour: Int, minute: Int = 30) = hour * 60 + minute

    private fun controller(onSave: (String) -> Unit = {}) =
        OsController(load = { null }, save = onSave, setBox = { _, _, _ -> }, log = { logs += it }, now = { now })

    /** A box with a running cooking timer ([id]), still to fire at [firesAtMs] (default: six hours out). */
    private fun box(id: String = "t1", firesAtMs: Long = now + 6 * 60 * 60_000L) =
        BoxModel(screen = Screen.Ready, welcomed = true, timers = listOf(TimerChip(id, "timer", "pasta", firesAtMs)))

    /** How many automatic scene switches the box was asked for: [SceneCall.Auto] logs one line each time it sends. */
    private fun autos() = logs.count { "scene signal auto" in it }

    /** The keys a settings line has, as the store writes them: the shape [OsSettings] has today. */
    private fun keys(settings: OsSettings) = (Json.parseToJsonElement(OsStore.encode(settings)) as JsonObject).keys

    private fun keys(json: String) = (Json.parseToJsonElement(json) as JsonObject).keys

    /** The kitchen signal at a meal hour with a timer: sure enough to auto-switch ([Scenes.AUTO]). */
    private fun dinner(os: OsController) {
        os.tick(minuteOfDay(15))
        os.box(box())
        now = at(3, 18)
        os.tick(minuteOfDay(18))
        assertEquals("kitchen", os.model.value.scene)
        assertEquals(1, autos())
    }

    /** The plan's exact failure case: one tap on "Back to normal" and Bob does not put that scene back for an hour. */
    @Test
    fun backToNormalHoldsThatSceneForAnHourAndLeavesTheOthersFree() {
        val os = controller()
        dinner(os)

        os.go("scene", "normal")
        val memory = os.model.value.sceneMemory
        assertEquals("conversation", os.model.value.scene)
        assertFalse(os.model.value.sceneManual)
        assertEquals(mapOf("kitchen" to (now + Scenes.HOLD_MS)), memory.heldUntil) // that scene, and only that one
        assertEquals(emptyMap<String, Long>(), memory.snoozedUntil)

        // Half an hour later the timer and the meal hour are still sure, and the hold says no.
        now += 30 * 60_000L
        os.tick(minuteOfDay(19, 0))
        assertEquals("conversation", os.model.value.scene)
        assertEquals(1, autos())

        // The others are free: the hold is per scene, so a different scene still auto-switches out of this memory.
        assertEquals(
            SceneCall.Auto("game"),
            Scenes.decide(mapOf("kitchen" to 0.9, "game" to 0.9), now, memory, "conversation", manual = false),
        )
    }

    /** The hour ends exactly on the hold's own time ([ScenesTest] pins the boundary): then the signal may switch again. */
    @Test
    fun afterTheHourTheAutoSwitchWorksAgain() {
        val os = controller()
        dinner(os)
        val left = now

        os.go("scene", "normal")
        now = left + Scenes.HOLD_MS - 1
        os.tick(minuteOfDay(19) - 1)
        assertEquals("conversation", os.model.value.scene)
        assertEquals(1, autos())

        now = left + Scenes.HOLD_MS
        os.tick(minuteOfDay(19))
        assertEquals("kitchen", os.model.value.scene)
        assertEquals(2, autos())
    }

    /** A "Not now" at 2 a.m. lasts until 4 a.m. the same night, and not one moment past it. */
    @Test
    fun notNowAtTwoAmSnoozesUntilFourAmTheSameNight() {
        val twoAm = at(4, 2)
        now = twoAm
        val os = controller()
        os.tick(minuteOfDay(2))
        os.box(box())
        assertEquals("kitchen", os.model.value.sceneSuggest) // a running timer alone still earns the chip

        os.sceneSuggestAnswer(false)
        assertNull(os.model.value.sceneSuggest) // the chip goes, as it did before
        assertEquals("conversation", os.model.value.scene) // dropped, not taken
        val fourAm = at(4, 4, 0)
        assertEquals(fourAm, os.model.value.sceneMemory.snoozedUntil["kitchen"])

        // A minute before four: still the same night, so neither offered nor switched.
        now = fourAm - 1
        os.tick(minuteOfDay(3, 59))
        assertNull(os.model.value.sceneSuggest)
        assertEquals("conversation", os.model.value.scene)
        assertEquals(0, autos())

        // Four o'clock exactly: the evening is over and the signal may offer it again.
        now = fourAm
        os.tick(minuteOfDay(4))
        assertEquals("kitchen", os.model.value.sceneSuggest)
    }

    /** A snoozed scene is neither offered (the chip) nor auto-switched, however sure the score is. */
    @Test
    fun aSnoozedSceneIsNeitherOfferedNorAutoSwitchedWhileSnoozed() {
        val os = controller()
        os.tick(minuteOfDay(15))
        os.box(box())
        assertEquals("kitchen", os.model.value.sceneSuggest)
        os.sceneSuggestAnswer(false)

        // Off-hour: the timer alone would suggest it again. Snoozed, it does not.
        now += 60_000L
        os.tick(minuteOfDay(15) + 1)
        assertNull(os.model.value.sceneSuggest)
        assertEquals(0, autos())

        // Dinner: timer plus meal hour would be a sure auto-switch. Snoozed, it is neither.
        now = at(3, 18)
        os.tick(minuteOfDay(18))
        assertNull(os.model.value.sceneSuggest)
        assertEquals("conversation", os.model.value.scene)
        assertEquals(0, autos())
        assertTrue(os.model.value.sceneMemory.snoozedUntil.containsKey("kitchen"))
    }

    /** Neither move adds a field to the saved settings: [OsSettings] keeps the shape it has, and every line written does. */
    @Test
    fun nothingAboutTheSceneMemoryIsWrittenToSettings() {
        val saved = mutableListOf<String>()
        val os = controller(onSave = { saved += it })
        os.tick(minuteOfDay(15))
        os.box(box())

        os.sceneSuggestAnswer(false) // "Not now": memory only
        assertEquals(keys(OsSettings()), keys(os.model.value.settings))

        os.go("scene", "kitchen") // a scene to leave, so "Back to normal" has one to hold
        os.go("scene", "normal")
        assertEquals(keys(OsSettings()), keys(os.model.value.settings))

        assertTrue(saved.isNotEmpty()) // the scene changes were written ...
        saved.forEach { assertEquals(keys(OsSettings()), keys(it)) } // ... and none of them gained a memory field
        assertFalse(keys(os.model.value.settings).any { "memory" in it || "snooz" in it || "hold" in it })
    }

    /** "Back to normal" with nothing on screen holds nothing: conversation was never suggested by anybody. */
    @Test
    fun backToNormalWhileNothingIsShowingCreatesNoHold() {
        val os = controller()
        os.tick(minuteOfDay(15))
        assertEquals("conversation", os.model.value.scene)
        assertNull(os.model.value.sceneSuggest)

        os.go("scene", "normal")
        assertEquals(SceneMemory(), os.model.value.sceneMemory)
        assertEquals(emptyMap<String, Long>(), os.model.value.sceneMemory.heldUntil)
    }

    /** With no chip up the answer has nothing to act on: no snooze, no chip, no hold. */
    @Test
    fun notNowWithoutAChipDoesNothing() {
        val os = controller()
        os.tick(minuteOfDay(15))
        os.sceneSuggestAnswer(false)
        assertEquals(SceneMemory(), os.model.value.sceneMemory)
        assertEquals("conversation", os.model.value.scene)
    }
}
