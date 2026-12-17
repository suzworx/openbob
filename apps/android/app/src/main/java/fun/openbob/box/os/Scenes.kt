package `fun`.openbob.box.os

import java.time.Instant
import java.time.ZoneId

/** What [Scenes.decide] says to do with the scene: switch now, offer the chip, or nothing. */
sealed interface SceneCall {
    /** Switch to [scene] through the system scene path (`Source.SYSTEM`), which leaves a person's pin alone. */
    data class Auto(val scene: String) : SceneCall
    /** Offer the "Kitchen mode?" chip for [scene]: Yes / Not now. */
    data class Suggest(val scene: String) : SceneCall
    data object None : SceneCall
}

/**
 * What the person told Bob about automatic scenes: after "Back to normal" on a scene Bob does not auto-switch to that
 * scene until its time in [heldUntil] (plan 9.2: "that scene", so other scenes still switch), and each "Not now" scene is
 * quiet until its time in [snoozedUntil]. Kept in memory only: a restart forgets it, which is kind.
 */
data class SceneMemory(val heldUntil: Map<String, Long> = emptyMap(), val snoozedUntil: Map<String, Long> = emptyMap())

/**
 * Plan section 9.2: scene signals scored into a confidence per scene, then one call. Pure: the caller passes the scores,
 * the time and the memory; nothing here reads a clock.
 */
object Scenes {
    const val AUTO = 0.8
    const val SUGGEST = 0.5
    const val HOLD_MS = 60 * 60 * 1000L
    /** The evening ends at 4 a.m. local: a "Not now" at dinner lasts the night but not into the next day. */
    const val EVENING_END_HOUR = 4

    /**
     * The call for [scores] (scene to confidence, 0..1) at [nowMs]. A person's pin ([manual]) blocks both auto and
     * suggest: they chose, so Bob does not nag. The highest-scoring scene that is not [current], not held and not
     * snoozed wins.
     */
    fun decide(scores: Map<String, Double>, nowMs: Long, memory: SceneMemory, current: String, manual: Boolean): SceneCall {
        if (manual) return SceneCall.None
        val best = scores.filter { (scene, _) ->
            scene != current && nowMs >= (memory.heldUntil[scene] ?: 0) && nowMs >= (memory.snoozedUntil[scene] ?: 0)
        }.maxByOrNull { it.value } ?: return SceneCall.None
        return when {
            best.value >= AUTO -> SceneCall.Auto(best.key)
            best.value >= SUGGEST -> SceneCall.Suggest(best.key)
            else -> SceneCall.None
        }
    }

    /** "Back to normal" / "normal mode" out of [scene]: no automatic [scene] for an hour; other scenes are unaffected. */
    fun backToNormal(memory: SceneMemory, scene: String, nowMs: Long): SceneMemory =
        memory.copy(heldUntil = memory.heldUntil + (scene to nowMs + HOLD_MS))

    /** "Not now" on [scene]'s chip: no more of its suggestions (or auto switches) until the evening ends. */
    fun notNow(memory: SceneMemory, scene: String, nowMs: Long, zone: ZoneId): SceneMemory =
        memory.copy(snoozedUntil = memory.snoozedUntil + (scene to eveningEnd(nowMs, zone)))

    /** The next [EVENING_END_HOUR] o'clock in [zone] after [nowMs]. */
    fun eveningEnd(nowMs: Long, zone: ZoneId): Long {
        val now = Instant.ofEpochMilli(nowMs).atZone(zone)
        val today = now.toLocalDate().atTime(EVENING_END_HOUR, 0).atZone(zone)
        return (if (today.isAfter(now)) today else today.plusDays(1)).toInstant().toEpochMilli()
    }
}
