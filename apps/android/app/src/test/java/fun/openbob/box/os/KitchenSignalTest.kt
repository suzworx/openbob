package `fun`.openbob.box.os

import `fun`.openbob.box.TimerChip
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** E-9.2-b (plan 9.2): timers + hour + room level scored for "kitchen", at the auto and suggest thresholds. */
class KitchenSignalTest {
    private val zone = ZoneId.of("America/Los_Angeles")
    private fun at(hour: Int) = ZonedDateTime.of(2026, 12, 3, hour, 30, 0, 0, zone).toInstant().toEpochMilli()
    private val now = at(18)
    private val pasta = TimerChip("t1", "timer", "pasta", now + 5 * 60_000)

    private fun score(timers: List<TimerChip>, hour: Int, level: Float? = null) = KitchenSignal.score(timers, now, hour, level)

    @Test
    fun aTimerAtAMealHourIsSure() {
        assertTrue(score(listOf(pasta), 18) >= Scenes.AUTO)
        assertTrue(score(listOf(pasta), 7) >= Scenes.AUTO)
        assertTrue(score(listOf(pasta), 12, level = 0.9f) <= 1.0)
    }

    @Test
    fun aTimerAloneAtAnotherHourSuggests() {
        val alone = score(listOf(pasta), 15)
        assertTrue(alone >= Scenes.SUGGEST && alone < Scenes.AUTO)
        val busy = score(listOf(pasta), 15, level = KitchenSignal.BUSY_ROOM)
        assertTrue(busy > alone && busy < Scenes.AUTO)
        assertEquals(alone, score(listOf(pasta), 15, level = KitchenSignal.BUSY_ROOM - 0.01f), 0.0)
    }

    @Test
    fun nothingRunningIsLowEvenAtDinnerInABusyRoom() {
        assertEquals(0.0, score(emptyList(), 15), 0.0)
        assertTrue(score(emptyList(), 18, level = 1f) < Scenes.SUGGEST)
    }

    @Test
    fun onlyRunningCookingTimersCount() {
        val fired = pasta.copy(firesAtMs = now)
        val alarm = pasta.copy(kind = "alarm")
        assertEquals(score(emptyList(), 18), score(listOf(fired, alarm), 18), 0.0)
    }

    @Test
    fun callFeedsDecideWithTheLocalHour() {
        val call = { nowMs: Long, memory: SceneMemory ->
            KitchenSignal.call(listOf(pasta.copy(firesAtMs = nowMs + 60_000)), nowMs, zone, null, memory, "conversation", manual = false)
        }
        assertEquals(SceneCall.Auto("kitchen"), call(at(18), SceneMemory()))
        assertEquals(SceneCall.Suggest("kitchen"), call(at(15), SceneMemory()))
        assertEquals(SceneCall.None, call(at(18), Scenes.backToNormal(SceneMemory(), "kitchen", at(18))))
    }
}
