package `fun`.openbob.box

import `fun`.openbob.box.audio.Endpointer
import `fun`.openbob.box.audio.WakeVerdict
import `fun`.openbob.box.audio.WakeVerifier
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.vosk.LibVosk
import org.vosk.LogLevel
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.Random
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * "Hey Bob" in a noisy room, offline. On a Portal Go (2026-11-27), with pink noise from the PC speaker (window floor
 * 0.007-0.010 under speech peaks of 0.13-0.18: a logged SNR of about 25 dB), stage one heard "Hey Bob" 3/3 and the
 * second stage rejected it 3/3 with `reason=no_hey`: Vosk kept "bob" and lost the "hey" (in quiet: `match`).
 *
 * This plays SAPI clips of the phrase, of decoys and of talk (`npm run wake:eval-clips --workspace @bob/android`)
 * through the real [WakeVerifier] with seeded noise, and counts what passes before (the strict rule: `reason=match`)
 * and after ([WakeVerdict.ok]). The window is the verifier's: 1.6 s ending 40-200 ms after the word stage one fires on,
 * its loudest frame at 0.15 of full scale (the Portal's gain-controlled peaks). Conditions are named by the mix's SNR
 * (active speech over noise); the report also gives the SNR the box would log (peak over floor). A plain mix keeps
 * the "hey" down to 15 dB: the box's loss needs its mic's processing, so `portal` runs pink noise at 5 dB through a
 * phone's noise suppressor (the logged SNR lands near the box's 25 dB, and Vosk hears "a bob" or "new bob"), and
 * `hey lost` takes everything before the key word 30 dB down (Vosk hears "bob" alone, as in two of the box's logs).
 * Decoys are grouped as the clip script groups them: `measured` (the near-misses that woke stage one on the Portal),
 * `alike`, `name` (Bob without "hey") and `assistant`.
 *
 * Needs the git-ignored Vosk model (data/vosk) and clips; skipped without them. Desktop Vosk 0.3.45 stands in for the
 * Portal's 0.3.75, and its decodes vary a little from run to run, so the checks are bounds. The table it prints is
 * also written to app/build/wake-eval/wake-noise-eval.txt.
 */
class WakeNoiseEvalTest {
    private val repo = File(System.getProperty("bob.repo") ?: "../../..")
    private val clipsDir = File(repo, "data/wake-test/noise-eval")
    private val modelDir = File(repo, "data/vosk/vosk-model-small-en-us-0.15")

    private class Clip(val kind: String, val group: String, val file: String, val key: Int, val pcm: ShortArray)

    /** Noise at a mix SNR (dB), maybe through the suppressor or with everything before the key word [lostDb] down. */
    private class Condition(val name: String, val noise: String, val snrDb: Double, val suppressor: Boolean = false, val lostDb: Double = 0.0)

    private class Judged(val condition: String, val clip: Clip, val before: Boolean, val after: Boolean, val snrDb: Double, val fields: String)

    private val conditions = listOf(
        Condition("quiet", "pink", 40.0), // the box's quiet room: a floor over 40 dB under the phrase
        Condition("pink 30", "pink", 30.0), Condition("pink 20", "pink", 20.0), Condition("pink 15", "pink", 15.0),
        Condition("babble 30", "babble", 30.0), Condition("babble 20", "babble", 20.0), Condition("babble 15", "babble", 15.0),
        Condition("portal", "pink", 5.0, suppressor = true),
        Condition("hey lost", "pink", 20.0, lostDb = 30.0),
    )

    @Test
    fun heyBobPassesInNoiseAndTheDecoysTheVerifierWasBuiltForStayOut() {
        val manifest = File(clipsDir, "manifest.json")
        assumeTrue("no Vosk model or clips (apps/android/scripts/wake-eval-clips.mjs)", modelDir.isDirectory && manifest.isFile)
        LibVosk.setLogLevel(LogLevel.WARNINGS)
        val all = Json.parseToJsonElement(manifest.readText()).jsonArray.map {
            val o = it.jsonObject
            fun s(k: String) = o.getValue(k).jsonPrimitive.content
            Clip(s("kind"), s("group"), s("file"), o.getValue("key").jsonPrimitive.int, readWav(File(clipsDir, s("file"))))
        }
        val talkers = all.filter { it.kind == "babble" }.map { it.pcm }
        val judged = Model(modelDir.path).use { model ->
            val verifier = WakeVerifier(model)
            val pool = Executors.newFixedThreadPool(Runtime.getRuntime().availableProcessors())
            try {
                pool.invokeAll(all.filter { it.kind != "babble" }.map { clip -> Callable { judge(model, verifier, clip, talkers) } })
                    .flatMap { it.get() }
            } finally {
                pool.shutdown()
            }
        }
        val report = report(judged)
        println(report)
        File(repo, "apps/android/app/build/wake-eval").apply { mkdirs() }.resolve("wake-noise-eval.txt").writeText(report)

        fun of(condition: String, kind: String, group: String? = null) =
            judged.filter { it.condition == condition && it.clip.kind == kind && (group == null || it.clip.group == group) }
        // Quiet: not one window is judged differently.
        assertTrue("quiet changed", of("quiet", "wake").plus(of("quiet", "decoy")).plus(of("quiet", "talk")).all { it.before == it.after })
        for (c in conditions) {
            assertTrue("${c.name}: lost a wake", of(c.name, "wake").all { !it.before || it.after })
            // The near-misses the verifier was built for gain nothing, and talk next to nothing. (Vosk's own decodes vary
            // a little from run to run, so the rest is bounds, not exact counts.)
            val measured = of(c.name, "decoy", "measured")
            assertEquals("${c.name}: measured near-misses", measured.count { it.before }, measured.count { it.after })
            val talk = of(c.name, "talk")
            assertTrue("${c.name}: talk", talk.count { it.after } <= talk.count { it.before } + 2)
        }
        for (name in listOf("pink 20", "babble 20", "portal", "hey lost")) {
            val wakes = of(name, "wake")
            assertTrue("$name: ${wakes.count { it.after }}/${wakes.size} woke", wakes.count { it.after } >= 0.9 * wakes.size)
        }
    }

    /** [clip] under every condition: a phrase at its key word, talk every 400 ms. */
    private fun judge(model: Model, verifier: WakeVerifier, clip: Clip, talkers: List<ShortArray>): List<Judged> {
        val words = if (clip.kind == "talk") emptyList() else words(model, clip.pcm)
        val key = (if (clip.kind == "wake") words.firstOrNull { it.word == "bob" || it.word == "bobby" } else null) ?: words.getOrNull(clip.key)
        val ends = if (clip.kind == "talk") (1_000..clip.pcm.size / 16 - 100 step 400).map { it.toDouble() }
            else listOf((key?.endMs ?: clip.pcm.size / 16.0))
        return conditions.flatMap { c ->
            ends.mapIndexed { i, endMs ->
                val rnd = Random(clip.file.hashCode() * 31L + c.name.hashCode() * 7L + i * 104_729L)
                val firesMs = if (clip.kind == "talk") 0 else 40 + rnd.nextInt(161) // stage one fires 40-200 ms after the word
                val pcm = window(clip, endMs + firesMs, key?.startMs ?: 0.0, c, rnd, talkers)
                val verdict = verifier.check(pcm)
                val before = verdict.reason == WakeVerdict.Reason.MATCH || verdict.reason == WakeVerdict.Reason.ERROR
                Judged(c.name, clip, before, verdict.ok, 20 * log10(verdict.levels.peak / max(verdict.levels.floor, 1e-9f).toDouble()), verdict.fields)
            }
        }
    }

    /** The verifier's window of [clip] ending at [endMs], under [c]. */
    private fun window(clip: Clip, endMs: Double, keyStartMs: Double, c: Condition, rnd: Random, talkers: List<ShortArray>): ShortArray {
        val n = WakeVerifier.WINDOW_MS * 16
        val end = (endMs * 16).roundToInt()
        val lost = 10.0.pow(-c.lostDb / 20)
        val keyStart = (keyStartMs * 16).roundToInt()
        val speech = highPass(DoubleArray(n) { i ->
            val at = end - n + i
            if (at in clip.pcm.indices) clip.pcm[at] * (if (at < keyStart) lost else 1.0) else 0.0
        })
        val shape = if (c.noise == "pink") highPass(pink(n, rnd)) else babble(n, rnd, talkers)
        val noiseGain = sqrt(activePower(speech) / 10.0.pow(c.snrDb / 10) / meanPower(shape))
        val noise = DoubleArray(n) { shape[it] * noiseGain }
        val mix = DoubleArray(n) { speech[it] + noise[it] }.let { if (c.suppressor) suppress(it, noise) else it }
        val fs = Endpointer.FRAME_SAMPLES
        val peak = (0 until n / fs).maxOf { f -> sqrt((f * fs until (f + 1) * fs).sumOf { mix[it] * mix[it] } / fs) }
        val level = 0.15 * 32_768 / peak
        return ShortArray(n) { (mix[it] * level).roundToInt().coerceIn(-32_768, 32_767).toShort() }
    }

    private fun report(judged: List<Judged>): String = buildString {
        appendLine("wake check in noise: before (reason=match) -> after (ok), accepted/windows; snr = the logged peak/floor, median dB")
        appendLine(String.format(Locale.ROOT, "%-10s %5s  %-15s %-15s %-13s %-13s %-13s %-13s", "condition", "snr", "wake", "decoys",
            "measured", "alike", "name", "talk"))
        for (c in conditions) {
            val rows = judged.filter { it.condition == c.name }
            fun cell(kind: String, group: String? = null): String {
                val r = rows.filter { it.clip.kind == kind && (group == null || it.clip.group == group) }
                return "${r.count { it.before }}->${r.count { it.after }}/${r.size}"
            }
            val snr = rows.map { it.snrDb }.sorted().let { it[it.size / 2] }
            appendLine(String.format(Locale.ROOT, "%-10s %5.1f  %-15s %-15s %-13s %-13s %-13s %-13s", c.name, min(snr, 99.0), cell("wake"), cell("decoy"),
                cell("decoy", "measured"), cell("decoy", "alike"), cell("decoy", "name"), cell("talk")))
        }
        appendLine("let in only after:")
        for (j in judged.filter { it.after && !it.before && it.clip.kind != "wake" }) appendLine("  ${j.condition}: ${j.clip.file} ${j.fields}")
    }

    private class Word(val word: String, val startMs: Double, val endMs: Double)

    /** Where each word of a clean clip lies (Vosk's free decoding), to find the key word. */
    private fun words(model: Model, pcm: ShortArray): List<Word> = Recognizer(model, 16_000f).use { r ->
        r.setWords(true)
        r.acceptWaveForm(pcm, pcm.size)
        (Json.parseToJsonElement(r.finalResult).jsonObject["result"] as? JsonArray).orEmpty().map {
            val o = it.jsonObject
            fun ms(k: String) = (o.getValue(k).jsonPrimitive.doubleOrNull ?: 0.0) * 1000
            Word(o.getValue("word").jsonPrimitive.content, ms("start"), ms("end"))
        }
    }

    private fun readWav(file: File): ShortArray {
        val b = ByteBuffer.wrap(file.readBytes()).order(ByteOrder.LITTLE_ENDIAN).also { it.position(12) }
        while (b.remaining() >= 8) {
            val id = String(ByteArray(4).also { b.get(it) })
            val size = b.int
            if (id == "data") return ShortArray(min(size, b.remaining()) / 2) { b.short }
            b.position(b.position() + size + (size and 1))
        }
        error("no audio in ${file.name}")
    }

    /** Pink noise (Paul Kellet's filter over seeded white noise). */
    private fun pink(n: Int, rnd: Random): DoubleArray {
        val b = DoubleArray(7)
        return DoubleArray(n) {
            val w = rnd.nextGaussian()
            b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.96900 * b[2] + w * 0.1538520
            b[3] = 0.86650 * b[3] + w * 0.3104856; b[4] = 0.55000 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.0168980
            (b.sum() + w * 0.5362).also { b[6] = w * 0.115926 }
        }
    }

    /** Four talkers at seeded offsets: a TV across the room. */
    private fun babble(n: Int, rnd: Random, talkers: List<ShortArray>): DoubleArray {
        val x = DoubleArray(n)
        repeat(4) {
            val t = talkers[rnd.nextInt(talkers.size)]
            val from = rnd.nextInt(max(1, t.size - n))
            for (i in 0 until n) x[i] += t[(from + i) % t.size].toDouble()
        }
        return x
    }

    /** A small speaker's bass roll-off: a 100 Hz Butterworth high-pass. */
    private fun highPass(x: DoubleArray): DoubleArray {
        val w0 = 2 * Math.PI * 100 / 16_000
        val alpha = sin(w0) / (2 * 0.7071)
        val a0 = 1 + alpha
        val (b0, b1, a1, a2) = listOf((1 + cos(w0)) / 2 / a0, -(1 + cos(w0)) / a0, -2 * cos(w0) / a0, (1 - alpha) / a0)
        var x1 = 0.0; var x2 = 0.0; var y1 = 0.0; var y2 = 0.0
        return DoubleArray(x.size) { i ->
            (b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2).also { x2 = x1; x1 = x[i]; y2 = y1; y1 = it }
        }
    }

    private fun meanPower(x: DoubleArray): Double = x.sumOf { it * it } / x.size

    /** The power of the speech's 10 ms frames within 20 dB of its loudest (its active level). */
    private fun activePower(x: DoubleArray): Double {
        val power = (0 until x.size / 160).map { f -> (f * 160 until (f + 1) * 160).sumOf { x[it] * x[it] } / 160 }
        val active = power.filter { it > power.max() / 100 }
        return active.sum() / active.size
    }

    /**
     * A phone's noise suppressor (AudioIn turns on the platform's): a decision-directed Wiener filter (Ephraim-Malah) over
     * 256-point sqrt-Hann frames at 50 % overlap, the noise's own spectrum as its settled estimate, gains floored at -15 dB.
     */
    private fun suppress(x: DoubleArray, noise: DoubleArray): DoubleArray {
        val n = 256
        val hop = n / 2
        val win = DoubleArray(n) { sqrt(0.5 - 0.5 * cos(2 * Math.PI * it / n)) }
        fun spectrum(signal: DoubleArray, at: Int) = Pair(DoubleArray(n) { signal[at + it] * win[it] }, DoubleArray(n)).also { fft(it.first, it.second, false) }
        val lambda = DoubleArray(n)
        val starts = (0..x.size - n step hop).toList()
        for (at in starts) spectrum(noise, at).let { (re, im) -> for (k in 0 until n) lambda[k] += (re[k] * re[k] + im[k] * im[k]) / starts.size }
        val floor = 10.0.pow(-15.0 / 20)
        val last = DoubleArray(n)
        val y = DoubleArray(x.size)
        for (at in starts) {
            val (re, im) = spectrum(x, at)
            for (k in 0 until n) {
                val power = re[k] * re[k] + im[k] * im[k]
                val noisePower = lambda[k] + 1e-9
                val xi = max(0.98 * last[k] / noisePower + 0.02 * max(power / noisePower - 1, 0.0), 1e-3)
                val g = max(xi / (1 + xi), floor)
                re[k] *= g; im[k] *= g
                last[k] = g * g * power
            }
            fft(re, im, true)
            for (i in 0 until n) y[at + i] += re[i] * win[i]
        }
        return y
    }

    /** In-place radix-2 FFT; [inverse] scales by 1/n. */
    private fun fft(re: DoubleArray, im: DoubleArray, inverse: Boolean) {
        val n = re.size
        var j = 0
        for (i in 1 until n) {
            var bit = n shr 1
            while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
            j = j xor bit
            if (i < j) { re[i] = re[j].also { re[j] = re[i] }; im[i] = im[j].also { im[j] = im[i] } }
        }
        var len = 2
        while (len <= n) {
            val ang = 2 * Math.PI / len * (if (inverse) 1 else -1)
            for (i in 0 until n step len) for (k in 0 until len / 2) {
                val wr = cos(ang * k); val wi = sin(ang * k)
                val u = i + k; val v = u + len / 2
                val br = re[v] * wr - im[v] * wi; val bi = re[v] * wi + im[v] * wr
                re[v] = re[u] - br; im[v] = im[u] - bi; re[u] += br; im[u] += bi
            }
            len = len shl 1
        }
        if (inverse) for (i in 0 until n) { re[i] /= n; im[i] /= n }
    }
}
