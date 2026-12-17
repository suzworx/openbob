package `fun`.openbob.box.audio

import kotlin.math.exp
import kotlin.math.log10

/**
 * Loudness for Bob's body (pure, JVM-tested): an RMS as 0..1, mapped by decibels so a whisper and a shout both move
 * him, with soft ends so the floor and the top never snap (data/bob-ds/critique-character.md, "Speech level").
 */
object Loudness {
    /** At and below this, 0. */
    const val FLOOR_DB = -45f
    /** At and above this, 1. */
    const val CEIL_DB = -10f

    /** [rms] (0..1 of full scale) as 0..1: [FLOOR_DB]..[CEIL_DB] eased at both ends (a smoothstep, the soft knee). */
    fun of(rms: Float): Float {
        if (rms <= 0f) return 0f
        val x = ((20f * log10(rms) - FLOOR_DB) / (CEIL_DB - FLOOR_DB)).coerceIn(0f, 1f)
        return x * x * (3f - 2f * x)
    }
}

/**
 * A level that follows its target, rising with time constant [attackMs] and falling with [releaseMs], whatever the
 * step: ten 10 ms steps land where one 100 ms step does. Below [SILENT] it is exactly 0, so a silent level stops
 * changing (and stops redrawing). Not thread-safe: one thread feeds it.
 */
class Follower(private val attackMs: Float, private val releaseMs: Float) {
    var value = 0f
        private set

    /** One step of [dtMs] toward [target]; the new value. */
    fun next(target: Float, dtMs: Float): Float {
        val tau = if (target > value) attackMs else releaseMs
        value += (target - value) * (1f - exp(-dtMs / tau))
        if (value < SILENT) value = 0f
        return value
    }

    fun reset() {
        value = 0f
    }

    companion object {
        const val SILENT = 0.001f
    }
}
