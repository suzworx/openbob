package `fun`.openbob.box.ui.os.apps

import kotlin.math.PI
import kotlin.math.cos

/** Where a breath is: in, out, or the exercise is over. */
internal enum class BreathPhase { IN, OUT, DONE }

/** The breath at a moment: its [phase], how full (0 empty .. 1 full, eased) and which [round] (from 0). */
internal data class Breath(val phase: BreathPhase, val fill: Float, val round: Int)

/**
 * Calm's timeline (row 39.9): [ROUNDS] breaths of 4 s in and 4 s out, about a minute, then a happy Bob. Pure, so the
 * screen only asks it for the moment and draws.
 */
internal object Calm {
    const val IN_MS = 4_000L
    const val OUT_MS = 4_000L
    const val ROUNDS = 7
    const val TOTAL_MS = ROUNDS * (IN_MS + OUT_MS)
    /** How much bigger Bob's body is at the top of the in-breath. */
    const val GROW = 0.12f

    fun at(ms: Long): Breath {
        if (ms >= TOTAL_MS) return Breath(BreathPhase.DONE, 0f, ROUNDS)
        val t = ms.coerceAtLeast(0)
        val round = (t / (IN_MS + OUT_MS)).toInt()
        val u = t % (IN_MS + OUT_MS)
        return if (u < IN_MS) Breath(BreathPhase.IN, ease(u / IN_MS.toFloat()), round)
        else Breath(BreathPhase.OUT, 1f - ease((u - IN_MS) / OUT_MS.toFloat()), round)
    }

    /** Bob's body's scale at [fill]; still under reduced motion (the words and the circle's light carry the breath). */
    fun scale(fill: Float, reduced: Boolean): Float = if (reduced) 1f else 1f + GROW * fill

    fun words(phase: BreathPhase): String = when (phase) {
        BreathPhase.IN -> "Breathe in"
        BreathPhase.OUT -> "Breathe out"
        BreathPhase.DONE -> "Well done!"
    }

    /** Sine in-out: slow at both ends, so the body never jerks at the turn of a breath. */
    private fun ease(u: Float): Float = ((1 - cos(PI * u.coerceIn(0f, 1f))) / 2).toFloat()
}
