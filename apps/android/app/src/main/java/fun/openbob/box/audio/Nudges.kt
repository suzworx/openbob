package `fun`.openbob.box.audio

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Bob's nudges (plan section 35, decision O61: the box only): one small family in one voice, warm, round and under a
 * second, made here from sines with a bell's tail like [RingTone] and [Chime], no samples. Each clip starts and ends at
 * 0 (no click). [fun.openbob.box.os.NudgeRunner] plays them (E-35-b), under OsMachine's night and quiet rules.
 */
enum class Nudge(
    /** The notes in order (Hz). */
    val hz: DoubleArray,
    /** Each note's length (s); the next note starts as this one's tail ends. */
    val noteS: Double,
    /** The clip's peak, a share of full scale; the person's volume does the rest. */
    val level: Double,
    /** How long the bell rings out (s): short is crisp, long is warm. */
    val tailS: Double,
    /** A touch of the octave so a call carries across a room without a buzz (urgent only). */
    val octave: Double = 0.0,
) {
    /** "Got it": the Bob Design System's `done`, a falling chime (E6 to A5, 220 ms), when something a person asked for lands. */
    DONE(doubleArrayOf(1318.51, 880.0), 0.11, 0.30, 0.09),
    /** Something failed: one low, soft note (D4) that falls away, kind and never a buzz. */
    OOPS(doubleArrayOf(293.66), 0.28, 0.26, 0.12),
    /** An info banner: a single soft note (A5). */
    INFO(doubleArrayOf(880.0), 0.22, 0.24, 0.08),
    /** Urgent: a firm two-note call (C#6 down to A5), clear but not harsh for a home: pure tones, a little octave. */
    URGENT(doubleArrayOf(1108.73, 880.0), 0.20, 0.50, 0.12, octave = 0.25),
    /** Baby: three gentle notes rising low (E3, A3, C#4), the lowest and softest of the family, never harsh. */
    BABY(doubleArrayOf(164.81, 220.0, 277.18), 0.20, 0.20, 0.10);

    /** The clip at [RATE], 16-bit mono, made once. */
    val pcm: ShortArray by lazy { render(this) }

    companion object {
        /** As [Chime] and [RingTone]. */
        const val RATE = 24_000
        private const val ATTACK_S = 0.008
        private const val RELEASE_S = 0.03

        private fun render(n: Nudge): ShortArray {
            val per = (n.noteS * RATE).toInt()
            val wave = DoubleArray(per * n.hz.size)
            for ((k, hz) in n.hz.withIndex()) {
                for (i in 0 until per) {
                    val t = i.toDouble() / RATE
                    val attack = sin(min(1.0, t / ATTACK_S) * PI / 2).pow(2)
                    val release = min(1.0, (per - 1 - i) / (RATE * RELEASE_S))
                    val tone = sin(2 * PI * hz * t) + n.octave * sin(4 * PI * hz * t)
                    wave[k * per + i] = attack * exp(-t / n.tailS) * release * tone
                }
            }
            // Scaled so the clip's peak is exactly its level, whatever the octave adds.
            val scale = n.level * Short.MAX_VALUE / wave.maxOf { abs(it) }
            return ShortArray(wave.size) { (wave[it] * scale).roundToInt().toShort() }
        }
    }
}
