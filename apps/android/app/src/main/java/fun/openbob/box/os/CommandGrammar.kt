package `fun`.openbob.box.os

/** One utterance the box's own recogniser may hear: the words, and the [target] (a Catalog id) and [value] they name. */
data class CommandEntry(val phrase: String, val target: String, val value: String?)

/** A value's spoken suffix after a target's phrase ("silent" for "mode", "for thirty minutes" for "do not disturb"). */
data class CommandForm(val suffix: String, val value: String)

/**
 * The catalog as a Vosk grammar, for the box's own command recogniser (D-7.4-b). Pure: [Catalog.targets] in, the closed
 * list of phrases out. Every phrase of every target voice may name is on it, and each of its closed values in every form
 * a person says it: a word ("mode silent", "kitchen mode"), a whole number in its range, in words ("volume four",
 * "brightness fifty percent", "do not disturb for thirty minutes"), an app by its name ("pin lights"), an app's page
 * ("turn on the slideshow"). Open-ended values (a guest's name, a family note) are not: the server's device_ui takes
 * those, as it always has. A tap-only target (no phrase) is not on it either.
 *
 * Each candidate is kept only when [Catalog.match] maps it back to exactly the target and value it was built for, so a
 * phrase two targets share (or one a longer phrase shadows) never reaches the recogniser: the local fast path acts only on
 * a sure match. [MAX_PHRASES] is the bound a runaway value range can never pass; the catalog's own test fails long before.
 */
object CommandGrammar {
    /** The most phrases the grammar may hold (the catalog's own ranges take a little over half of it today). */
    const val MAX_PHRASES = 4_096

    private val ONES = listOf("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
        "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen")
    private val TENS = listOf("twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")

    /** A whole number in words as [Catalog.match] counts them ("four", "twenty five", "one hundred twenty"); 0..999. */
    fun number(n: Int): String {
        require(n in 0..999) { "number out of the grammar's range: $n" }
        if (n < ONES.size) return ONES[n]
        if (n < 100) return TENS[n / 10 - 2] + if (n % 10 == 0) "" else " ${ONES[n % 10]}"
        val rest = n % 100
        return "${ONES[n / 100]} hundred" + if (rest == 0) "" else " ${number(rest)}"
    }

    /** The grammar (Vosk's JSON list of phrases) for [targets]: every phrase and every closed value form, deduped. */
    fun json(targets: List<Target>): String = jsonOf(entries(targets))

    /** The grammar JSON of already built [entries] (so a caller that also logs the size builds it once). */
    fun jsonOf(entries: List<CommandEntry>): String =
        entries.joinToString(",", "[", "]") { "\"${escape(it.phrase)}\"" }

    /** Every phrase [targets] puts on the box, each one a phrase [Catalog.match] maps back to its target and value. */
    fun entries(targets: List<Target>): List<CommandEntry> {
        val apps = targets.filter { it.kind == TargetKind.APP }
        val found = LinkedHashMap<String, CommandEntry>()
        for (t in targets) {
            if (t.phrases.isEmpty()) continue
            val forms = forms(t, apps)
            for (p in t.phrases) {
                // The phrase itself: it may already name a value ("kitchen mode", "turn on slideshow", "mic" toggles).
                Catalog.match(p, targets)?.takeIf { it.target.id == t.id }?.let { m ->
                    found.putIfAbsent(p, CommandEntry(p, t.id, m.value))
                }
                for (form in forms) {
                    val phrase = "$p ${form.suffix}"
                    val m = Catalog.match(phrase, targets) ?: continue
                    if (m.target.id != t.id || m.value != form.value) continue
                    found.putIfAbsent(phrase, CommandEntry(phrase, t.id, form.value))
                }
            }
        }
        return found.values.take(MAX_PHRASES)
    }

    /**
     * The closed value forms of [t], each a suffix said after one of its phrases. A value whose words hold on and off
     * needs none: the bare phrase toggles. The open-ended ones ([ValueSpec.name], [ValueSpec.note]) have no suffix: they
     * cannot be enumerated, and the box's own path never acts on them.
     */
    fun forms(t: Target, apps: List<Target>): List<CommandForm> {
        val spec = t.value ?: return emptyList()
        val forms = LinkedHashMap<String, String>()
        fun add(suffix: String, value: String) {
            if (suffix.isNotBlank()) forms.putIfAbsent(suffix, value)
        }
        for (w in spec.words) {
            val said = w.replace('_', ' ')
            add(said, w)
            // "Do not disturb until morning" is how the clock setting is said (the catalog's own test says it).
            if (said == "morning") add("until $said", w)
        }
        spec.range?.let { range ->
            for (n in range) {
                val said = number(n)
                add(said, n.toString())
                when (spec.unit) {
                    null -> add("to $said", n.toString())
                    "percent" -> {
                        add("$said percent", n.toString())
                        add("to $said percent", n.toString())
                    }
                    "minutes" -> add("for $said ${if (n == 1) "minute" else "minutes"}", n.toString())
                }
            }
            if (spec.unit == "minutes") {
                for (h in 1..12) {
                    val minutes = h * 60
                    if (minutes !in range) continue
                    add("for ${number(h)} ${if (h == 1) "hour" else "hours"}", minutes.toString())
                }
                if (60 in range) add("for an hour", "60")
            }
        }
        if (spec.app) {
            for (a in apps) for (name in a.names) add(name, a.id)
        }
        return forms.map { (suffix, value) -> CommandForm(suffix, value) }
    }

    /** The phrase as a JSON string: the catalog's words are letters and digits, and anything else is escaped anyway. */
    private fun escape(text: String): String = text.replace("\\", "\\\\").replace("\"", "\\\"")
}
