package `fun`.openbob.box.audio

import android.content.Context
import android.util.Log
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File

/**
 * The wake word's second stage. microWakeWord's Hey Bob model also fires on near-misses ("Hey Rob",
 * "Hey Mom", "Okay Bob") at any cutoff it allows, so each hit is re-checked: the ~1.6 s of audio
 * behind it goes through Vosk's offline recogniser restricted to the phrase and the measured
 * near-misses, and only "hey bob" passes, or in a noisy room a "bob" whose "hey" the noise took
 * ([WakeVerdict.Reason.MASKED]).
 *
 * The grammar must name the near-misses: with "hey bob" but no "mom"/"okay", Vosk forces "Hey Mom"
 * and "Okay Bob" onto "hey bob" at high confidence, so the verifier accepts the very near-misses it
 * exists to reject (measured on the Portal, 2026-12-05: "Hey Mom" 1.00/1.00 and "Okay Bob"
 * 0.81/1.00/1.00). A free-form recogniser fixes the words but costs 1-2 s per check and missed some
 * low-level true phrases, so the grammar carries the measured names and stays fast (~130 ms).
 * Runs on-device; nothing is sent anywhere. Each check is a fresh recogniser, so one check never
 * leans on another.
 */
class WakeVerifier internal constructor(private val model: Model) : AutoCloseable {
    /**
     * The one Vosk model this box loaded, for the command ear (D-7.4-a): the command recogniser shares it rather than
     * loading a second (a model is tens of MB). Closed with the verifier.
     */
    internal val shared: Model get() = model

    /**
     * True when [pcm] (16 kHz mono, the wake phrase at its end) says "hey bob" ([WakeVerdict.ok]). Logs why first, as
     * codes and numbers only ([WakeVerdict.fields]), on the line before the caller's `wake word heard`.
     */
    fun verify(pcm: ShortArray): Boolean = check(pcm).also { Log.i(TAG, "wake verify ${it.fields}") }.ok

    /**
     * Checks [pcm]. A rejection is decoded once more for its best path, for the log only ([WakeVerdict.best]); a
     * recogniser that fails lets the wake through, as stage one alone would.
     */
    fun check(pcm: ShortArray): WakeVerdict = try {
        val heard = recognise(pcm, alternatives = 0)
        WakeVerdict.of(heard, pcm).takeIf { it.ok }
            ?: WakeVerdict.of(heard, pcm, runCatching { WakeVerdict.reasonOf(recognise(pcm, alternatives = 1)) }.getOrNull())
    } catch (e: Throwable) {
        Log.w(TAG, "verify failed: ${e.javaClass.simpleName}")
        WakeVerdict.failed(pcm)
    }

    /**
     * Vosk's final result for [pcm]: the decision's (word confidences and times on), or with [alternatives] its best paths.
     * The grammar names the phrase and the near-misses measured on the Portal, so a near-miss decodes to itself rather
     * than being forced onto "hey bob".
     */
    private fun recognise(pcm: ShortArray, alternatives: Int): String = Recognizer(model, 16_000f, GRAMMAR).use { r ->
        if (alternatives > 0) r.setMaxAlternatives(alternatives) else r.setWords(true)
        r.acceptWaveForm(pcm, pcm.size)
        r.finalResult
    }

    override fun close() = model.close()

    companion object {
        private const val TAG = "BobBox"
        private const val ASSET_DIR = "vosk"
        const val WINDOW_MS = 1600
        /** The only phrase this verifier knows. */
        const val PHRASE = "Hey Bob"

        /**
         * The phrase, the near-misses measured on the Portal (2026-12-05: "Hey Mom", "Okay Bob", "Hey Rob",
         * "Hello Bob"), and Vosk's catch-all. The names are load-bearing: a grammar without "mom"/"okay" makes
         * the closed decoder force those near-misses onto "hey bob" at high confidence. Keep this list short:
         * every extra name also makes the decoder confuse a noisy true "Hey Bob" with that name (the offline
         * portal noise eval fell to 75% with a broad name list; the measured four keep it at the bar).
         */
        val GRAMMAR: String = listOf(
            "hey bob", "hey bobby", "hey rob", "hey mom", "hey dad",
            "okay bob", "hello bob",
            "bob", "rob", "bowl", "bought", "a new bowl", "hey", "[unk]",
        ).joinToString(",", "[", "]") { "\"$it\"" }

        /**
         * The decision, pure: the recogniser's best path must contain the phrase, or in a [noisy] room end on a "bob"
         * whose "hey" the noise took ([WakeVerdict.Reason.of]).
         */
        fun accepts(text: String, noisy: Boolean = false): Boolean =
            WakeVerdict.Reason.of(WakeVerdict.words(text), noisy).let { it == WakeVerdict.Reason.MATCH || it == WakeVerdict.Reason.MASKED }

        /** Unpacks the model from the APK once per bundled model ([unpackDir]), then loads it. Null when the build has none. */
        fun load(context: Context): WakeVerifier? {
            val names = try { context.assets.list(ASSET_DIR) } catch (_: Exception) { null }
            if (names.isNullOrEmpty()) {
                Log.i(TAG, "no wake verifier in this build")
                return null
            }
            return try {
                val dir = unpackDir(context.filesDir, assetFiles(context, ASSET_DIR))
                if (!File(dir, ".done").exists()) {
                    dir.deleteRecursively()
                    copyAssets(context, ASSET_DIR, dir)
                    File(dir, ".done").writeText("ok")
                }
                WakeVerifier(Model(dir.absolutePath)).also { Log.i(TAG, "wake verifier ready") }
            } catch (e: Throwable) {
                Log.w(TAG, "wake verifier failed: ${e.javaClass.simpleName}")
                null
            }
        }

        /**
         * Where the bundled model ([files]: each asset's path and size) unpacks under [filesDir]: a dir named by them, so
         * a build with another model unpacks afresh (a debug build's versionCode is always 1). Every other model's dir
         * is deleted, an earlier build's `vosk-<versionCode>` too.
         */
        fun unpackDir(filesDir: File, files: List<Pair<String, Long>>): File {
            val key = files.sortedBy { it.first }.joinToString("\n") { "${it.first} ${it.second}" }
            val dir = File(filesDir, "vosk-%08x".format(key.hashCode()))
            filesDir.listFiles { f -> f.isDirectory && f.name.startsWith("vosk-") && f.name != dir.name }
                ?.forEach { it.deleteRecursively() }
            return dir
        }

        /** Every file under [path] in the APK's assets with its size, read without unpacking it. */
        private fun assetFiles(context: Context, path: String): List<Pair<String, Long>> {
            val children = context.assets.list(path).orEmpty()
            if (children.isEmpty()) return listOf(path to context.assets.open(path).use { it.available().toLong() })
            return children.flatMap { assetFiles(context, "$path/$it") }
        }

        private fun copyAssets(context: Context, path: String, into: File) {
            val children = context.assets.list(path).orEmpty()
            if (children.isEmpty()) {
                into.parentFile?.mkdirs()
                context.assets.open(path).use { input -> into.outputStream().use { input.copyTo(it) } }
                return
            }
            into.mkdirs()
            for (child in children) copyAssets(context, "$path/$child", File(into, child))
        }
    }
}
