package `fun`.openbob.box.audio

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import java.util.Locale
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * What one second-stage check decided and why, for the log line. [WakeVerifier] builds it from Vosk's final result and
 * the window it judged: a [reason] about the phrase's two words, each word's confidence and the span they cover, the
 * window's [levels] and, for a rejection, what the recogniser's best path said ([best]). It keeps no word, so [fields]
 * cannot carry one (Bob logs never hold a transcript). Pure, so the JVM tests own every rule.
 */
class WakeVerdict private constructor(
    val reason: Reason,
    /** How many words the recogniser put out, its catch-all included. */
    private val words: Int,
    /** Per word in order: its confidence and where it lies in the window. */
    private val spans: List<Span>,
    val levels: Levels,
    val best: Reason?,
) {
    /**
     * The wake goes through: the phrase was heard, or in a noisy room its "bob" without the "hey" the noise took
     * ([Reason.MASKED]), or the recogniser failed (stage one alone then decides, as before).
     */
    val ok: Boolean get() = reason == Reason.MATCH || reason == Reason.MASKED || reason == Reason.ERROR

    /** The log line's tail, codes and numbers only: `reason= words= [conf= span_ms=] peak= floor= clip= [best=]`. */
    val fields: String get() = buildList {
        add("reason=${reason.code}")
        add("words=$words")
        if (spans.isNotEmpty()) {
            add("conf=" + spans.joinToString("/") { String.format(Locale.ROOT, "%.2f", it.conf) })
            add("span_ms=${spans.first().startMs}-${spans.last().endMs}")
        }
        add(String.format(Locale.ROOT, "peak=%.4f floor=%.4f clip=%d", levels.peak, levels.floor, levels.clipped))
        best?.let { add("best=${it.code}") }
    }.joinToString(" ")

    /** One word's confidence (Vosk's, 0..1) and its start and end in ms from the window's start. */
    private class Span(val conf: Double, val startMs: Int, val endMs: Int)

    /** Why a check passed or not: a code about the phrase's two words, never what else was said. */
    enum class Reason(val code: String) {
        /** "hey" right before "bob" (or "bobby"): the phrase. */
        MATCH("match"),
        /**
         * A noisy room ([Levels.noisy]) and "bob" (or "bobby") at the end, more likely than not (confidence 0.5 or more),
         * with nothing before it but "a" or "new": the phrase, its "hey" taken by the noise. Noise, and the mic's noise
         * suppressor, take a "hey"'s breathy h first, and what is left decodes as "a" or "new" (the grammar has them
         * for "a new bowl") or as nothing. Measured offline (WakeNoiseEvalTest); a quiet room never gets it.
         */
        MASKED("masked"),
        /** Nothing at all. */
        EMPTY("empty"),
        /** Only the recogniser's catch-all: speech outside the grammar, or noise. */
        FILLER("filler"),
        /** "bob" without "hey" right before it. */
        NO_HEY("no_hey"),
        /** "hey" without "bob" right after it: "hey rob", or the phrase cut short. */
        NO_BOB("no_bob"),
        /** Both, never side by side. */
        APART("apart"),
        /** Only the decoys' other words ("bought", "a new bowl", "rob"). */
        DECOY("decoy"),
        /** The recogniser failed; the wake goes through. */
        ERROR("error");

        companion object {
            private const val HEY = "hey"
            private val BOB = setOf("bob", "bobby")
            /** What is left of a "hey" once noise takes its h. */
            private val MASKED_HEY = setOf("a", "new")
            private const val CATCH_ALL = "[unk]"

            /**
             * The decision, pure: the recogniser's [words] in order say the phrase (in a [noisy] room, maybe with its
             * "hey" masked, when the last word's confidence is [lastConf]), or which part of it was missing.
             */
            fun of(words: List<String>, noisy: Boolean = false, lastConf: Double = 1.0): Reason {
                val w = words.map { it.lowercase() }
                val bob = w.any { it in BOB }
                return when {
                    w.windowed(2).any { (a, b) -> a == HEY && b in BOB } -> MATCH
                    noisy && lastConf >= 0.5 && w.isNotEmpty() && w.last() in BOB && w.dropLast(1).all { it in MASKED_HEY } -> MASKED
                    w.isEmpty() -> EMPTY
                    HEY in w && bob -> APART
                    bob -> NO_HEY
                    HEY in w -> NO_BOB
                    w.all { it == CATCH_ALL } -> FILLER
                    else -> DECOY
                }
            }
        }
    }

    /**
     * The window's loudness on the turn capture's scale (its `peak=`, [TurnCapture.peakLevel]: a 32 ms frame's RMS,
     * 0..1 of full scale): the loudest and the quietest frame, and how many samples hit full scale.
     */
    data class Levels(val peak: Float, val floor: Float, val clipped: Int) {
        /**
         * A noisy room: the loudest frame at most [NOISY_DB] over the quietest. On the Portal (2026-11-27) a room with
         * pink noise logged 25-26 dB, and a quiet room's floor of 0.0011 sits over 40 dB under the same peaks; a silent
         * floor is no noise.
         */
        val noisy: Boolean get() = floor > 0f && peak <= floor * NOISY_RATIO

        companion object {
            private const val NOISY_DB = 32
            private val NOISY_RATIO = 10.0.pow(NOISY_DB / 20.0).toFloat()

            fun of(pcm: ShortArray): Levels {
                val size = Endpointer.FRAME_SAMPLES
                var peak = 0f
                var floor = Float.MAX_VALUE
                var from = 0
                do {
                    val rms = Endpointer.rms(pcm.copyOfRange(from, minOf(pcm.size, from + size)))
                    peak = maxOf(peak, rms)
                    floor = minOf(floor, rms)
                    from += size
                } while (from + size <= pcm.size)
                return Levels(peak, floor, pcm.count { it >= Short.MAX_VALUE || it <= -Short.MAX_VALUE })
            }
        }
    }

    companion object {
        /** From Vosk's final result ([json], words on) for [pcm]; [best] is a rejection's best path, for the log only. */
        fun of(json: String, pcm: ShortArray, best: Reason? = null): WakeVerdict {
            val decoded = decode(json)
            val levels = Levels.of(pcm)
            val lastConf = if (decoded.spans.size == decoded.words.size) decoded.spans.lastOrNull()?.conf ?: 0.0 else 0.0
            return WakeVerdict(Reason.of(decoded.words, levels.noisy, lastConf), decoded.words.size, decoded.spans, levels, best)
        }

        /** The recogniser failed on [pcm]. */
        fun failed(pcm: ShortArray): WakeVerdict = WakeVerdict(Reason.ERROR, 0, emptyList(), Levels.of(pcm), null)

        /** The reason in a result: Vosk's final result, or its first alternative when alternatives were asked for. */
        fun reasonOf(json: String): Reason = Reason.of(decode(json).words)

        /** The recogniser's words in [text], as the decision has always split them. */
        fun words(text: String): List<String> = text.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }

        private class Decoded(val words: List<String>, val spans: List<Span>)

        private fun decode(json: String): Decoded {
            val root = Json.parseToJsonElement(json).jsonObject
            val picked = (root["alternatives"] as? JsonArray)?.firstOrNull() as? JsonObject ?: root
            val text = (picked["text"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            val spans = (picked["result"] as? JsonArray).orEmpty().mapNotNull { entry ->
                val word = entry as? JsonObject ?: return@mapNotNull null
                val conf = word.number("conf") ?: return@mapNotNull null
                val start = word.number("start") ?: return@mapNotNull null
                val end = word.number("end") ?: return@mapNotNull null
                Span(conf, (start * 1000).roundToInt(), (end * 1000).roundToInt())
            }
            return Decoded(words(text), spans)
        }

        private fun JsonObject.number(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull
    }
}
