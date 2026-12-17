package `fun`.openbob.box.os

import `fun`.openbob.box.TimerChip
import java.time.Instant
import java.time.ZoneId

/**
 * Plan 9.2's kitchen signal (E-9.2-b): running timers + the local hour + the room level scored into 0..1 for "kitchen".
 * Pure: the caller passes the box's timers, the time and the level; nothing here reads a clock or a microphone.
 *
 * The weights add up so a timer at a meal hour is sure (auto), a timer alone or a timer in a busy room at another hour
 * only suggests, and a meal hour or noise without a timer never even suggests.
 */
object KitchenSignal {
    const val SCENE = "kitchen"

    /** A running cooking timer is the strongest sign, but alone it only earns the "Kitchen mode?" chip (0.5..0.8). */
    const val TIMER = 0.6
    /** A timer at a meal hour is cooking: together they reach [Scenes.AUTO]. */
    const val MEAL_HOUR = 0.2
    /** Kitchen clatter adds a little; with a timer off-hour it still only suggests (0.75), without one it is nothing. */
    const val NOISE = 0.15
    /** Room level (0..1, `audio.Loudness` scale) at and above which the room counts as busy. */
    const val BUSY_ROOM = 0.3f

    /** Local hours (inclusive ranges) when people cook: breakfast, lunch, dinner. */
    val MEAL_HOURS: List<IntRange> = listOf(7..8, 11..13, 17..20)

    /**
     * The kitchen confidence at [nowMs]. Only `timer` chips that have not fired count (an alarm or reminder is not
     * cooking). [roomLevel] is null when the box has no room meter reading: the score then simply leaves noise out.
     */
    fun score(timers: List<TimerChip>, nowMs: Long, hour: Int, roomLevel: Float?): Double {
        val timing = timers.any { it.kind == "timer" && it.firesAtMs > nowMs }
        val total = (if (timing) TIMER else 0.0) +
            (if (hour.isMealHour()) MEAL_HOUR else 0.0) +
            (if (roomLevel.isBusy()) NOISE else 0.0)
        return total.coerceAtMost(1.0)
    }

    /** The scene call from the kitchen signal alone: [score] in [zone]'s local hour, fed to [Scenes.decide]. */
    fun call(
        timers: List<TimerChip>,
        nowMs: Long,
        zone: ZoneId,
        roomLevel: Float?,
        memory: SceneMemory,
        current: String,
        manual: Boolean,
    ): SceneCall {
        val hour = Instant.ofEpochMilli(nowMs).atZone(zone).hour
        return Scenes.decide(mapOf(SCENE to score(timers, nowMs, hour, roomLevel)), nowMs, memory, current, manual)
    }

    private fun Int.isMealHour(): Boolean = MEAL_HOURS.any { this in it }

    private fun Float?.isBusy(): Boolean = this != null && this >= BUSY_ROOM
}
