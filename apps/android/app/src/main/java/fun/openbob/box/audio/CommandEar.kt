package `fun`.openbob.box.audio

import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Match
import `fun`.openbob.box.os.Target
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import org.vosk.Model
import org.vosk.Recognizer

/** One word of a final result, as Vosk prints it: the word and its 0..1 confidence. */
data class HeardWord(val text: String, val conf: Float)

/**
 * One turn's command ear (D-7.4-a): created when the box starts capturing, fed the turn's audio while it captures, and
 * asked once for its final words. A fresh [Recognizer] per turn on the model the wake verifier already loaded (the model
 * itself is never loaded twice), so one turn's decode never leans on another. [finish] closes it: nothing is fed after.
 */
interface CommandEar : AutoCloseable {
    fun listen(pcm: ShortArray, count: Int)

    /** The final words heard, and the ear is done (closed): [] when it heard none. */
    fun finish(): List<HeardWord>
}

/** The words in Vosk's final result ([json]), each with its confidence; [] when it carries none (never guessed). */
object HeardWords {
    fun of(json: String): List<HeardWord> {
        val root = runCatching { Json.parseToJsonElement(json).jsonObject }.getOrNull() ?: return emptyList()
        val result = root["result"] as? JsonArray ?: return emptyList()
        return result.mapNotNull { entry ->
            val word = entry as? JsonObject ?: return@mapNotNull null
            val text = (word["word"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            val conf = (word["conf"] as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
            if (text.isBlank()) null else HeardWord(text, conf.toFloat())
        }
    }
}

/**
 * The text in Vosk's streaming partial result ([json]): `{"partial": "show me a sea otter"}`, no words and no
 * confidences, so it is the text alone; "" when the result carries none yet. The grammar recognizer emits these every
 * few chunks while the person speaks (the box never asks Vosk for partial words: `setPartialWords` silences them on this
 * build).
 */
object PartialWords {
    fun of(json: String): String {
        val root = runCatching { Json.parseToJsonElement(json).jsonObject }.getOrNull() ?: return ""
        return (root["partial"] as? JsonPrimitive)?.contentOrNull.orEmpty()
    }
}

/**
 * The box's command recogniser: the shared wake [Model] and the catalog's grammar ([CommandGrammar]), its final result in
 * words with confidences and, while the person speaks, Vosk's streaming partial text. Thread-safe: the audio thread feeds
 * it while the main thread may be finishing the turn, and a feed after [finish] or [close] is a no-op (never a closed
 * recogniser). [onPartial]/[onSegment] are the picture ask's two ears (row 42.1 B1): a partial text every few chunks, and
 * the words of a segment Vosk closed by itself while the capture is still open. They read the same recogniser; no second
 * model or thread is created.
 */
class VoskEar private constructor(
    private val recognizer: Recognizer,
    private val onPartial: ((String) -> Unit)? = null,
    private val onSegment: ((List<HeardWord>) -> Unit)? = null,
) : CommandEar {
    private var open = true
    /** The words of every segment Vosk closed during the turn (its own endpointer may split a long utterance). */
    private val words = ArrayList<HeardWord>()

    /** Samples fed since the last partial read: a 50 ms cadence, whatever the audio chunk size. */
    private var partialSamples = 0

    @Synchronized
    override fun listen(pcm: ShortArray, count: Int) {
        if (!open) return
        // A segment Vosk ended on its own is kept: its final result alone would hold only the last one. A segment final
        // is also the ask's confidence fallback while the capture is open (the words carry their 0.80 confidences).
        if (recognizer.acceptWaveForm(pcm, count)) {
            val segment = runCatching { HeardWords.of(recognizer.result) }.getOrDefault(emptyList())
            words += segment
            onSegment?.let { listener -> runCatching { listener(segment) } }
        }
        // The streaming text, never disturbing the final result: the same recogniser's own lattice, read (not reset) by
        // partialResult. Throttled by audio time: the JSON is formatted on each call and Vosk moves it about every
        // 100 ms, so a 50 ms cadence catches every update without reading it per 10 ms frame.
        if (!open || onPartial == null) return
        partialSamples += count
        if (partialSamples < PARTIAL_POLL_SAMPLES) return
        partialSamples = 0
        val partial = runCatching { PartialWords.of(recognizer.partialResult) }.getOrDefault("")
        // A blank partial is passed too: it resets a candidate whose words the recogniser withdrew, so a revision
        // cannot send the older, shorter subject.
        runCatching { onPartial(partial) }
    }

    @Synchronized
    override fun finish(): List<HeardWord> {
        if (!open) return emptyList()
        open = false
        return try {
            words += runCatching { HeardWords.of(recognizer.finalResult) }.getOrDefault(emptyList())
            words.toList()
        } finally {
            recognizer.close()
        }
    }

    @Synchronized
    override fun close() {
        if (!open) return
        open = false
        recognizer.close()
    }

    companion object {
        const val SAMPLE_RATE = 16_000f

        /** Read a partial every 800 samples (50 ms at 16 kHz): about twice Vosk's own ~100 ms update. */
        const val PARTIAL_POLL_SAMPLES = 800

        /** The ear over [model] and the grammar JSON, its final result in words. Never loads a model of its own. */
        fun open(model: Model, grammar: String, onPartial: ((String) -> Unit)? = null,
            onSegment: ((List<HeardWord>) -> Unit)? = null): CommandEar =
            VoskEar(Recognizer(model, SAMPLE_RATE, grammar).apply { setWords(true) }, onPartial, onSegment)
    }
}

/**
 * The local fast path's decision, pure (D-7.4-c): every word's confidence at least [CONFIDENCE], and the words an exact
 * [Catalog.match]. Anything else is left to the server, which is already hearing the same turn.
 */
object LocalCommand {
    /** The bar each of Vosk's word confidences must reach (0.80 at first; D-7.4-d/e may move it on measured data). */
    const val CONFIDENCE = 0.80f

    fun of(words: List<HeardWord>, targets: List<Target>, bar: Float = CONFIDENCE): Match? {
        if (words.isEmpty() || words.any { it.text.isBlank() || it.conf < bar }) return null
        return Catalog.match(words.joinToString(" ") { it.text }, targets)
    }

    /** The one line the local path logs: the milliseconds from the end of speech and the catalog id and value only. */
    fun line(target: String, value: String?, ms: Long): String =
        "local_command ms=$ms target=$target" + (value?.let { " value=$it" } ?: "")
}

/**
 * The command ear of one turn, online: [start] opens it at capture start (closing any earlier one), [feed] gives it the
 * same audio the uplink gets, [finish] asks it once and closes it, [abort] closes it unheard. One ear at a time.
 *
 * [onAsk] is the picture ask's one callback (row 42.1 B1): the subject and the phase ("partial" from the streaming text
 * while the person speaks, "final" from a segment Vosk closed during the capture). It is called at most once a turn; the
 * whole-turn final in [finish] never asks, because by then the capture has ended and the server is no longer capturing.
 */
class TurnCommands(
    private val open: (onPartial: ((String) -> Unit)?, onSegment: ((List<HeardWord>) -> Unit)?) -> CommandEar?,
    private val targets: () -> List<Target>,
    private val bar: Float = LocalCommand.CONFIDENCE,
    private val onAsk: ((query: String, phase: String) -> Unit)? = null,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private var ear: CommandEar? = null
    /** True while [start] builds the recogniser: audio arriving then waits here (bounded) instead of being lost. */
    private var opening = false
    private val early = ArrayList<ShortArray>()
    private var earlySamples = 0

    /** Opens this turn's ear; false when the box has no shared model or its grammar could not load. */
    fun start(): Boolean {
        val previous = synchronized(this) {
            val last = ear
            ear = null
            opening = true
            early.clear()
            earlySamples = 0
            last
        }
        // Never carried over: a second wake over a turn closes the first ear rather than feeding two.
        previous?.let { runCatching { it.close() } }
        // The picture ask's streaming detector lives with this turn only: once it sends, it never sends again, and a
        // segment final may not ask after it.
        val detector = onAsk?.let { PictureAsk.Partials(nowMs = nowMs) }
        val partial: ((String) -> Unit)? = detector?.let { d -> { text -> d.heard(text)?.let { q -> onAsk?.invoke(q, "partial") } } }
        val segment: ((List<HeardWord>) -> Unit)? = detector?.let { d -> { words -> d.finalWords(words, bar)?.let { q -> onAsk?.invoke(q, "final") } } }
        // Opened before the lock: a recogniser over the catalog's grammar takes a moment, and the audio thread must
        // never wait behind it (the uplink is already running). What arrives meanwhile is flushed below, in order.
        val fresh = runCatching { open(partial, segment) }.getOrNull()
        synchronized(this) {
            opening = false
            ear = fresh
            if (fresh != null) for (chunk in early) runCatching { fresh.listen(chunk, chunk.size) }
            early.clear()
            earlySamples = 0
        }
        return fresh != null
    }

    @Synchronized
    fun feed(pcm: ShortArray, count: Int) {
        if (count <= 0) return
        val e = ear
        if (e == null) {
            // The turn is already capturing while its ear is built: keep the first moments (bounded), never the stream.
            if (opening && earlySamples + count <= EARLY_SAMPLES) {
                early += pcm.copyOf(count)
                earlySamples += count
            }
            return
        }
        // A recogniser that fails never ends the turn: the server is hearing the same audio and answers as before.
        if (runCatching { e.listen(pcm, count) }.isFailure) {
            ear = null
            runCatching { e.close() }
        }
    }

    /** The final words as a sure catalog command, and the ear is closed; null when it heard none. */
    @Synchronized
    fun finish(): Match? {
        val e = ear ?: return null
        ear = null
        val words = try {
            runCatching { e.finish() }.getOrDefault(emptyList())
        } finally {
            runCatching { e.close() }
        }
        return LocalCommand.of(words, targets(), bar)
    }

    /** The turn stopped without a final result (a cancel, a socket loss, a tap): the ear is closed unheard. */
    @Synchronized
    fun abort() {
        val e = ear ?: return
        ear = null
        runCatching { e.close() }
    }

    private companion object {
        /** Two seconds of audio held while the ear opens: far more than a recogniser takes, and bounded (64 KB). */
        const val EARLY_SAMPLES = 32_000
    }
}

/**
 * The box's own listening while the server cannot be reached (D-7.4-f): a wake word opens it, the endpointer ends it, and
 * its final words decide. The frames go nowhere (no socket, no uplink), and the ear is this window's only.
 * [push] is the audio thread's; [finish]/[close] the main thread's.
 */
class LocalListen(private val ear: CommandEar) {
    private val endpointer = Endpointer()
    private val frame = ShortArray(Endpointer.FRAME_SAMPLES)
    private var at = 0
    private var live = true
    private var done = false

    /** Feeds this chunk: once the utterance ends, [Endpointer.Result.SPEECH_ENDED] or [NO_SPEECH], then only NONE. */
    @Synchronized
    fun push(pcm: ShortArray, count: Int): Endpointer.Result {
        if (done) return Endpointer.Result.NONE
        if (runCatching { ear.listen(pcm, count) }.isFailure) {
            // A recogniser that fails ends only this window; the offline path is a convenience, never a promise.
            live = false
            done = true
            runCatching { ear.close() }
            return Endpointer.Result.NONE
        }
        for (i in 0 until count) {
            frame[at++] = pcm[i]
            if (at < frame.size) continue
            at = 0
            val result = endpointer.process(frame)
            if (result == Endpointer.Result.SPEECH_ENDED || result == Endpointer.Result.NO_SPEECH) {
                done = true
                return result
            }
        }
        return Endpointer.Result.NONE
    }

    /** Ends the window now: the final words when [decide], then the ear is closed; [] when it already was. */
    @Synchronized
    fun finish(decide: Boolean): List<HeardWord> {
        if (!live) return emptyList()
        live = false
        done = true
        return try {
            if (decide) runCatching { ear.finish() }.getOrDefault(emptyList()) else emptyList()
        } finally {
            runCatching { ear.close() }
        }
    }

    /** Ends the window unheard (a tap, the mic closing, the socket coming back). */
    @Synchronized
    fun close() {
        if (!live) return
        live = false
        done = true
        runCatching { ear.close() }
    }
}
