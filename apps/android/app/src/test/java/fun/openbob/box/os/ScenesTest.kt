package `fun`.openbob.box.os

import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Test

/** E-9.2-a (plan 9.2): scores to Auto / Suggest / None, the hour's hold after "Back to normal", "Not now", the pin. */
class ScenesTest {
    private val zone = ZoneId.of("America/Los_Angeles")
    private val dinner = ZonedDateTime.of(2026, 12, 3, 18, 30, 0, 0, zone).toInstant().toEpochMilli()

    private fun call(scores: Map<String, Double>, memory: SceneMemory = SceneMemory(), now: Long = dinner, manual: Boolean = false) =
        Scenes.decide(scores, now, memory, current = "conversation", manual = manual)

    @Test
    fun thresholds() {
        assertEquals(SceneCall.Auto("kitchen"), call(mapOf("kitchen" to 0.8)))
        assertEquals(SceneCall.Suggest("kitchen"), call(mapOf("kitchen" to 0.79)))
        assertEquals(SceneCall.Suggest("kitchen"), call(mapOf("kitchen" to 0.5)))
        assertEquals(SceneCall.None, call(mapOf("kitchen" to 0.49)))
        assertEquals(SceneCall.None, call(emptyMap()))
    }

    @Test
    fun theHigherScoreWins() {
        assertEquals(SceneCall.Auto("game"), call(mapOf("kitchen" to 0.6, "game" to 0.9)))
        assertEquals(SceneCall.Suggest("kitchen"), call(mapOf("kitchen" to 0.7, "game" to 0.3)))
    }

    @Test
    fun theCurrentSceneIsNotOfferedAgain() {
        assertEquals(SceneCall.None, Scenes.decide(mapOf("kitchen" to 0.95), dinner, SceneMemory(), "kitchen", manual = false))
    }

    @Test
    fun backToNormalHoldsThatSceneForOneHourThenFrees() {
        // Plan 9.2 wording wins over the E-9.2-a brief: the hold is per scene ("to that scene"), not every scene.
        val held = Scenes.backToNormal(SceneMemory(), "kitchen", dinner)
        val sure = mapOf("kitchen" to 0.9)
        assertEquals(SceneCall.None, call(sure, held, dinner + Scenes.HOLD_MS - 1))
        assertEquals(SceneCall.None, call(mapOf("kitchen" to 0.6), held, dinner + 30 * 60_000))
        assertEquals(SceneCall.Auto("kitchen"), call(sure, held, dinner + Scenes.HOLD_MS))
    }

    @Test
    fun backToNormalLeavesOtherScenesFree() {
        val held = Scenes.backToNormal(SceneMemory(), "kitchen", dinner)
        assertEquals(SceneCall.Auto("game"), call(mapOf("kitchen" to 0.95, "game" to 0.9), held, dinner + 60_000))
        assertEquals(SceneCall.Suggest("game"), call(mapOf("game" to 0.6), held, dinner + 60_000))
    }

    @Test
    fun notNowSnoozesThatSceneUntilTheEveningEnds() {
        val snoozed = Scenes.notNow(SceneMemory(), "kitchen", dinner, zone)
        val fourAm = ZonedDateTime.of(2026, 12, 4, 4, 0, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals(fourAm, snoozed.snoozedUntil["kitchen"])
        assertEquals(SceneCall.None, call(mapOf("kitchen" to 0.6), snoozed, fourAm - 1))
        assertEquals(SceneCall.Suggest("game"), call(mapOf("kitchen" to 0.9, "game" to 0.6), snoozed, dinner))
        assertEquals(SceneCall.Suggest("kitchen"), call(mapOf("kitchen" to 0.6), snoozed, fourAm))
    }

    @Test
    fun eveningEndAfterMidnightIsTheSameNight() {
        val twoAm = ZonedDateTime.of(2026, 12, 4, 2, 0, 0, 0, zone).toInstant().toEpochMilli()
        val fourAm = ZonedDateTime.of(2026, 12, 4, 4, 0, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals(fourAm, Scenes.eveningEnd(twoAm, zone))
    }

    @Test
    fun aManualPinBlocksAutoAndSuggest() {
        assertEquals(SceneCall.None, call(mapOf("kitchen" to 0.95), manual = true))
        assertEquals(SceneCall.None, call(mapOf("kitchen" to 0.6), manual = true))
    }
}
