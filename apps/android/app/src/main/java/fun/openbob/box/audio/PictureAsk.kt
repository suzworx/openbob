package `fun`.openbob.box.audio

import `fun`.openbob.box.os.CommandEntry

/**
 * The local picture ask (row 42.1 B1, the 7.4 style): the fixed few ways a person asks for a picture, over a bounded
 * list of common subjects, heard on the same Vosk recogniser the command ear already uses (one model, no second one).
 * Pure: [hear] reads a turn's final words, [asks] builds the grammar phrases.
 *
 * The subject the server is offered is always one of [SUBJECTS] and never anything else said in the room: a phrase
 * outside the list is no ask at all, a subject the list does not name is [Heard.NoSubject]. A local ask is a hint, not
 * authority: the server's final transcript and tool call still decide what is shown, and its vet is the only source of a
 * picture.
 */
object PictureAsk {
    /** protocol.ts PICTURE_ASK_QUERY_MAX: the subject in characters (the detector's phrases are far shorter). */
    const val CHARS_MAX = 60

    /** The target a grammar entry names: asks are not catalog targets and never reach [fun.openbob.box.os.Catalog.match]. */
    const val TARGET = "picture:ask"

    /**
     * The common, kid-safe subjects the ear knows (a bounded list, 65): a picture ask outside it is left to the server's
     * own turn, which hears the whole sentence. Multi-word subjects are said as one subject ("red panda", "polar bear").
     */
    val SUBJECTS = listOf(
        // Animals.
        "dog", "cat", "puppy", "kitten", "panda", "red panda", "polar bear", "bear", "lion", "tiger", "cheetah",
        "elephant", "giraffe", "zebra", "monkey", "koala", "kangaroo", "penguin", "owl", "parrot", "butterfly",
        "turtle", "frog", "snake", "shark", "whale", "dolphin", "octopus", "sea otter", "horse", "rabbit", "fox",
        "dinosaur", "dragon", "unicorn",
        // Nature.
        "moon", "sun", "rainbow", "mountain", "volcano", "waterfall", "ocean", "beach", "forest", "snowflake",
        "flower", "mushroom",
        // Things.
        "rocket", "train", "car", "airplane", "bicycle", "boat", "castle", "robot", "guitar", "piano", "drum",
        "camera", "book", "cake", "pizza", "ice cream", "balloon", "kite",
    )

    /** What a turn's final words asked for: a subject, a frame with none, words too unsure for the 7.4 bar, or no ask. */
    sealed interface Heard {
        data class Said(val query: String) : Heard
        data object NoSubject : Heard
        data object Unsure : Heard
        data object None : Heard
    }

    /**
     * How long a complete partial must hold still before it is sent (row 42.1 B1). A revision ("show me a bear" then
     * "show me a polar bear") resets the window, so the longer subject wins when it arrives within this beat. A quarter
     * second is short enough to keep the head start (the measured complete partial comes ~800 ms before the final) and
     * long enough to let a modifier land.
     */
    const val PARTIAL_STABLE_MS = 250L

    /** One grammar phrase and the subject it names (the phrase the recogniser hears, the subject the wire carries). */
    data class Ask(val phrase: String, val subject: String)

    /** A frame: the words before the subject, and after it ("what does ... look like"). */
    private class Frame(val start: List<String>, val end: List<String> = emptyList())

    private val FRAMES = listOf(
        Frame(listOf("show", "me")),
        Frame(listOf("what", "does"), listOf("look", "like")),
        Frame(listOf("a", "picture", "of")),
        Frame(listOf("picture", "of")),
        Frame(listOf("draw")),
    )

    /** The five spoken frames, "{}" being where the subject goes. */
    private val PHRASES = listOf("show me {}", "what does {} look like", "a picture of {}", "picture of {}", "draw {}")

    /**
     * The two frames people most often say with "the": "show me the moon", "what does the moon look like". The others
     * keep their bare and "a"/"an" forms, so the list stays bounded.
     */
    private val THE_FRAMES = setOf("show me {}", "what does {} look like")

    private val ARTICLES = setOf("a", "an", "the")
    private val FILLERS = setOf("please", "now")

    /**
     * The words of one turn: [Heard.Said] with the subject when a frame names a listed one and every word clears [bar]
     * (the measured 7.4 bar, [LocalCommand.CONFIDENCE]); [Heard.NoSubject] for a frame with no usable subject;
     * [Heard.Unsure] for a listed ask under the bar; [Heard.None] for anything that is not a picture ask.
     */
    fun hear(words: List<HeardWord>, bar: Float = LocalCommand.CONFIDENCE): Heard {
        val heard = words.filter { it.text.isNotBlank() }
        if (heard.isEmpty()) return Heard.None
        val tokens = heard.map { it.text.lowercase().trim('.', ',', '!', '?').trim() }.filter { it.isNotEmpty() }
        val said = subjectIn(tokens) ?: return Heard.None
        val query = clean(said)?.takeIf { it in SUBJECTS } ?: return Heard.NoSubject
        if (heard.any { it.conf < bar }) return Heard.Unsure
        return Heard.Said(query)
    }

    /**
     * The subject a streaming partial ends on, when the partial is exactly a frame and a listed subject: "show me a sea
     * otter" -> "sea otter", "show me a sea" -> null, "show me a polar bear" -> "polar bear" (the longest complete
     * subject, never its "bear" suffix). Vosk's partial result is text only, with no word confidences (its
     * `setPartialWords` adds none on this build and silences the partials), so [LocalCommand.CONFIDENCE] cannot be
     * applied here: the closed grammar's exact phrase and [Partials]' stability window are the guard. The segment-final
     * fallback still takes the measured 0.80 bar through [hear].
     */
    fun partial(text: String): String? {
        val tokens = text.lowercase().split(NOT_A_WORD).filter { it.isNotEmpty() }
        val said = subjectIn(tokens) ?: return null
        return clean(said)?.takeIf { it in SUBJECTS }
    }

    /**
     * One turn's partial stream (row 42.1 B1): [heard] takes each partial text with a monotonic [nowMs] and returns the
     * subject once it has been complete and unchanged for [stableMs]. Null before then, on a revision, and forever after
     * the turn's one send. A changed or unmatched partial resets the window, so "bear" that becomes "polar bear" is not
     * sent early; [finalWords] is the segment-final fallback while the capture is still open, with the 0.80 bar.
     */
    class Partials(
        private val stableMs: Long = PARTIAL_STABLE_MS,
        private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
    ) {
        private var candidate: String? = null
        private var sinceMs = 0L

        /** The turn's one ask went up (partial or segment final): nothing else may send this turn. */
        var sent: Boolean = false
            private set

        /** The subject once its partial has held for [stableMs]; the same or another ask afterwards is null. */
        @Synchronized
        fun heard(text: String, now: Long = nowMs()): String? {
            if (sent) return null
            val query = partial(text)
            if (query == null) {
                candidate = null
                sinceMs = 0
                return null
            }
            if (query != candidate) {
                candidate = query
                sinceMs = now
                return null
            }
            if (now - sinceMs < stableMs) return null
            sent = true
            candidate = null
            return query
        }

        /**
         * A Vosk segment that closed during the capture (a pause in the ask): the same detector over words with
         * confidences, so the measured 0.80 bar applies. Once; null when it is no ask, under the bar, or already sent.
         */
        @Synchronized
        fun finalWords(words: List<HeardWord>, bar: Float = LocalCommand.CONFIDENCE): String? {
            if (sent) return null
            val said = hear(words, bar) as? Heard.Said ?: return null
            sent = true
            candidate = null
            return said.query
        }
    }

    /** The bounded subject list as grammar phrases: every frame in its bare and article forms, each once. */
    fun asks(): List<Ask> {
        val found = LinkedHashMap<String, Ask>()
        for (subject in SUBJECTS) {
            for (phrase in PHRASES) {
                val leads = buildList {
                    add(subject)
                    add("${article(subject)} $subject")
                    if (phrase in THE_FRAMES) add("the $subject")
                }
                for (lead in leads) {
                    val text = phrase.replace("{}", lead)
                    found.putIfAbsent(text, Ask(text, subject))
                }
            }
        }
        return found.values.toList()
    }

    /** [asks] as grammar entries: the box's ear reads them, and they are never catalog targets. */
    fun entries(): List<CommandEntry> = asks().map { CommandEntry(it.phrase, TARGET, null) }

    /**
     * [text] as a subject: lowercase words, a leading article and a trailing filler dropped, capped at [CHARS_MAX] on a
     * word boundary. Null when nothing is left ("a", "please").
     */
    fun clean(text: String): String? {
        val words = text.lowercase().split(NOT_A_WORD).filter { it.isNotEmpty() }
        val kept = words.dropWhile { it in ARTICLES }.dropLastWhile { it in FILLERS }
        if (kept.isEmpty()) return null
        val joined = kept.joinToString(" ")
        if (joined.length <= CHARS_MAX) return joined
        val cut = joined.take(CHARS_MAX)
        return (cut.substringBeforeLast(' ', cut)).trim().takeIf { it.isNotEmpty() }
    }

    /** "a" or "an", by the subject's first letter, as the grammar writes the article before it. */
    private fun article(subject: String): String = if (subject.firstOrNull()?.lowercaseChar() in VOWELS) "an" else "a"

    /** The words between a frame's start and end, or null when [tokens] is no picture ask; "" is a frame with no middle. */
    private fun subjectIn(tokens: List<String>): String? {
        for (frame in FRAMES) {
            if (tokens.size <= frame.start.size + frame.end.size) continue
            if (!tokens.startsWith(frame.start) || !tokens.endsWith(frame.end)) continue
            return tokens.subList(frame.start.size, tokens.size - frame.end.size).joinToString(" ")
        }
        return null
    }

    private fun List<String>.startsWith(prefix: List<String>): Boolean =
        size >= prefix.size && prefix.indices.all { this[it] == prefix[it] }

    private fun List<String>.endsWith(suffix: List<String>): Boolean =
        suffix.isEmpty() || (size >= suffix.size && suffix.indices.all { this[size - suffix.size + it] == suffix[it] })

    private val NOT_A_WORD = Regex("[^\\p{L}\\p{N}]+")
    private val VOWELS = setOf('a', 'e', 'i', 'o', 'u')
}
