package `fun`.openbob.box.os

import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.Personality
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** What a target is: a place to go, one of Bob's apps, or a setting. */
enum class TargetKind { NAV, APP, SETTING }

/**
 * CONFIRM: Bob asks first (the confirm card) before the risky way, turning a protection off. TOUCH_ONLY (a value's risk
 * only, [Target.valueRisk]): voice never does it, the box says the tap line instead. [wire] is its ui_catalog name.
 */
enum class Risk(val wire: String) { NONE("none"), CONFIRM("confirm"), TOUCH_ONLY("touch_only") }

/**
 * The value a target takes: one of [words], a whole number in [range] (in [unit]), an [app]'s id (said by its label)
 * a person's [name] or a family [note] ("Dad: Dinner is ready!"). One whose words hold on and off may come without a
 * value: it toggles.
 */
data class ValueSpec(
    val words: List<String> = emptyList(),
    val range: IntRange? = null,
    val unit: String? = null,
    val app: Boolean = false,
    val name: Boolean = false,
    val note: Boolean = false,
) {
    val toggles: Boolean get() = "on" in words && "off" in words

    /** For the voice catalog: "0..10", "1..720 minutes|on|off", "on|off", "<app>", "<name>|on|off", "Everyone|Mum|Dad|Kids: <note>". */
    fun describe(): String = (listOfNotNull(
        range?.let { r -> "${r.first}..${r.last}" + (unit?.let { " $it" } ?: "") },
        "<app>".takeIf { app },
        "<name>".takeIf { name },
        "${FamilyBoard.WHO.joinToString("|")}: <note>".takeIf { note },
    ) + words).joinToString("|")
}

/**
 * Everything a person can reach on Bob OS, by the same stable [id] from touch, gesture, voice and remote (decision D5).
 * [phrases] are what voice may say for it; a [guest] target stays open in guest mode. [names] are what an app is called
 * aloud (its label first): "pin lights", "pin smart home". A [gated] target is for grown-ups (decision D28): at the box
 * it asks one times-table sum first ([OsMachine], the one rule), however it is reached. [valueRisk] is the risk of each
 * value voice may say (its word, or "<name>"), so the server knows which need a yes and which a tap.
 */
data class Target(
    val id: String,
    val label: String,
    val kind: TargetKind,
    val phrases: List<String>,
    val risk: Risk = Risk.NONE,
    val guest: Boolean = false,
    val value: ValueSpec? = null,
    val names: List<String> = emptyList(),
    val gated: Boolean = false,
    val valueRisk: Map<String, Risk> = emptyMap(),
)

/** The household's own voice commands: more phrases for a target ([aliases]), or none at all ([disabled]). */
data class CommandEdits(val aliases: Map<String, List<String>> = emptyMap(), val disabled: Set<String> = emptySet())

/** What an utterance asks for: [target], with the [value] said after it (null: none). */
data class Match(val target: Target, val value: String? = null)

/**
 * The one list of targets: the home tiles, the dock, quick settings, the voice catalog sent to the server and guest
 * mode all read it, so a new target is reachable every way at once.
 */
object Catalog {
    const val GUEST = "guest"
    /** Voice "cancel": drops an announced move held on its strip (D-37-e2). Navigation, so never announced itself. */
    const val CANCEL = "cancel"
    /**
     * Meet Bob (plan section 34): start, or start again from the first card, the first-run tour ("Bob, show me around").
     * Navigation like [CANCEL], so voice acts at once and no announce strip holds it.
     */
    const val MEET = "meet"
    /** Meet Bob's "next": show the tour's next card, or end it on its last one. */
    const val MEET_NEXT = "meet:next"
    /** Meet Bob's "skip": the tour ends and is marked seen. */
    const val MEET_SKIP = "meet:skip"
    /** Back: one step up the stack; a picture up takes it first (I-42.1-c). */
    const val BACK = "back"
    const val PORTAL = "portal"
    const val PHOTO_DELETE = "photo:delete"
    /** The Clock app's bedtime and wake-up (minute of the local day as the value): the night schedule's start and end. */
    const val BEDTIME = "setting:clock:bedtime"
    const val WAKE = "setting:clock:wake"
    /** Settings, Sounds (E-35-e): the tap sound's switch (on or off) and "hear it" (a nudge's name as the value). */
    const val TOUCH_SOUNDS = "setting:sounds:touch"
    const val HEAR = "setting:sounds:hear"
    /**
     * Send each target's per-value risk as `value_risk` (D-24.2-a). Off until the server's ui_catalog accepts it
     * (D-24.2-b): its target schema is strict, so the field would reject the whole catalog today.
     */
    const val WIRE_VALUE_RISK = false
    /** How Bob talks and moves (row 16), the wire's Personality values: Cheerful, Calm, Playful or Gentle. */
    const val PERSONALITY = "personality"
    /** Bob OS's scenes (plan section 9), the default first. */
    val SCENES = listOf("conversation", "game", "video_call", "selfie", "kitchen")
    /** "Normal mode": back to the default scene, with no scene pinned any more. */
    const val NORMAL = "normal"
    private val ON_OFF = listOf("on", "off")
    /** Words that change nothing in a command: "Hey Bob, open the calendar please" is "open calendar". */
    private val FILLERS = setOf("please", "bob", "hey", "the", "my")
    private val APOSTROPHES = Regex("['\\u2019]")
    private val NOT_A_WORD = Regex("[^\\p{L}\\p{N}]+")
    /** A value may start with one: "set the volume to 4", "do not disturb for an hour", "until morning". */
    private val PREPOSITIONS = setOf("to", "for", "at", "until", "till")
    private val ONES: Map<String, Int> =
        listOf("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
            "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen").withIndex().associate { (i, w) -> w to i }
    private val TENS: Map<String, Int> =
        listOf("twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety").withIndex()
            .associate { (i, w) -> w to (i + 2) * 10 }
    /** A number's unit words, as multiples of the unit: "2 hours" is 120 minutes. */
    private val UNITS = mapOf(
        "minutes" to mapOf("minute" to 1, "minutes" to 1, "min" to 1, "mins" to 1, "hour" to 60, "hours" to 60),
        "percent" to mapOf("percent" to 1),
    )

    val all: List<Target> = listOf(
        nav("home", "Home", "go home", "home screen", "home"),
        // "Stop the slideshow" backs out of the Photos slideshow to its grid, never the idle switch (D-40.4-e3).
        nav("back", "Back", "go back", "back", "stop slideshow", "turn off slideshow"),
        nav("close", "Close", "close this", "close the app"),
        nav("recents", "Recents", "show recents", "switch apps", "recent apps"),
        nav("qs", "Quick settings", "open quick settings", "show quick settings", "quick settings"),
        nav("qs:close", "Close quick settings", "close quick settings", "hide quick settings"),
        nav(CANCEL, "Cancel", "cancel", "never mind"),
        // Meet Bob (plan section 34): the tour's own moves, so voice drives it like any other target. Not gated (the
        // plan asks nothing of the grown-up gate: the tour changes no setting) and not a guest target — `guestTargets`
        // is the list a guest's *turn* may name on the wire (turn/guest.ts), and the tour is driven on the box.
        meet(MEET, "Meet Bob", "show me around"),
        meet(MEET_NEXT, "Next", "next"),
        meet(MEET_SKIP, "Skip", "skip"),
        app("app:tasks", "Tasks"),
        app("app:time:timers", "Timers", guest = true),
        app("app:calendar", "Calendar"),
        // "Turn on the slideshow" opens it at its full-screen slideshow (D-40.4-e).
        app("app:media:gallery", "Photos", guest = true, also = "gallery",
            page = ValueSpec(listOf("slideshow")), shortcuts = listOf("turn on slideshow", "start slideshow")),
        app("app:music", "Music", guest = true),
        // One word on its tile and in the dock ("Smart home" ran past both); voice takes either name.
        app("app:smarthome", "Lights", also = "smart home"),
        app("app:baby", "Baby"),
        app("app:calls", "Calls"),
        app("app:media:camera", "Camera", also = "selfie"),
        app("app:apps", "All apps"),
        app("app:settings", "Settings", gated = true),
        // Bob's own box-only apps after Settings, so the home's first tiles keep their places (rows 39.5, 39.9, 39.7, 39.10;
        // D39: open to everyone in the household).
        app("app:play:games", "Games"),
        app("app:play:draw", "Draw"),
        app("app:calm:breathe", "Calm"),
        app("app:time:clock", "Clock"),
        app("app:play:stories", "Stories"),
        app("app:family:board", "Family"),
        app("app:info:weather", "Weather"),
        setting("qs:volume", "Volume", ValueSpec(range = 0..10), "volume", "set volume", guest = true),
        setting("qs:brightness", "Brightness", ValueSpec(listOf("auto"), 0..100, "percent"), "brightness", "set brightness"),
        setting("qs:mic", "Mic", ValueSpec(ON_OFF), "mic", "microphone", gated = true),
        setting("qs:camera", "Camera", ValueSpec(ON_OFF), "camera", gated = true),
        setting("qs:wifi", "Wi-Fi", null, "wifi", "wifi settings", "open wifi", gated = true),
        // The way out to the Portal's own Settings: a tap in Bob's Settings only (no phrase, so voice and the wire never name it).
        setting(PORTAL, "Portal settings", null, gated = true),
        setting("dnd", "Do not disturb", ValueSpec(ON_OFF + "morning", 1..720, "minutes"), "do not disturb"),
        setting("privacy", "Privacy", ValueSpec(ON_OFF), "privacy", "privacy mode", risk = Risk.CONFIRM, gated = true,
            // On acts at once; off by voice is refused with the tap line (OsMachine SAY_PRIVACY_TAP).
            valueRisk = mapOf("on" to Risk.NONE, "off" to Risk.TOUCH_ONLY)),
        setting("mode", "Mode", ValueSpec(Mode.entries.map { it.value }), "mode", "switch to", gated = true),
        setting(PERSONALITY, "Personality", ValueSpec(Personality.entries.map { it.wire }), "personality"),
        setting("night", "Night mode", ValueSpec(listOf("on", "off", "auto")), "night mode"),
        setting("ambient", "Idle slideshow", ValueSpec(ON_OFF), "slideshow when idle"),
        // "Kitchen mode": a setting's phrase that starts with one of its values sets that value (plan section 9's voice).
        setting("scene", "Scene", ValueSpec(SCENES + NORMAL), "scene", "switch to", "kitchen mode", "game mode", "normal mode"),
        // The dock is the household's: a child's long-press on a tile must not change it (D28).
        setting("pin", "Pin to dock", ValueSpec(app = true), "pin", gated = true),
        setting("unpin", "Unpin from dock", ValueSpec(app = true), "unpin", gated = true),
        setting(GUEST, "Guest mode", ValueSpec(ON_OFF, name = true), "guest mode", "guest", risk = Risk.CONFIRM, gated = true,
            // Starting it, for a named guest or not, asks first; ending it is a tap (OsMachine SAY_GUEST_TAP).
            valueRisk = mapOf("on" to Risk.CONFIRM, "<name>" to Risk.CONFIRM, "off" to Risk.TOUCH_ONLY)),
        // A photo off the Gallery (its id the value): a grown-up's tap only, never said (no phrase: voice and the wire never name it).
        setting(PHOTO_DELETE, "Delete photo", null, gated = true),
        // The Clock app's world clocks (the whole list as its value): a tap only, and a setting, so the grown-up sum guards it.
        setting(WorldClocks.TARGET, "World clocks", null, gated = true),
        // The Family board's notes (row 39.8): leaving one is open to everyone, a tap or said ("Bob, tell Dad dinner is
        // ready": the server's device_ui, never the on-device fast path); taking one off is a tap and asks the grown-up sum.
        setting(FamilyBoard.ADD, "Leave a note", ValueSpec(note = true), "leave a note"),
        setting(FamilyBoard.DELETE, "Remove a note", null, gated = true),
        // Bedtime and wake-up (the night schedule's hours, minute of the day as the value): a grown-up's tap in Clock only.
        setting(BEDTIME, "Bedtime", null, gated = true),
        setting(WAKE, "Wake-up", null, gated = true),
        // Settings, Sounds: taps only (no phrase, so never on the wire); the switch asks the grown-up sum as Settings does.
        setting(TOUCH_SOUNDS, "Touch sounds", ValueSpec(ON_OFF), gated = true),
        setting(HEAR, "Hear it", null, gated = true),
    )
    private val byId = all.associateBy { it.id }
    val appIds: Set<String> = all.filter { it.kind == TargetKind.APP }.map { it.id }.toSet()

    /** All apps: the list of every app, the home's last tile. */
    const val APPS = "app:apps"

    /** Tasks (row 4.1): not in [working]; it joins [OsModel.enabledApps] once its feed has answered (OsEvent.TasksIn). */
    const val TASKS = "app:tasks"

    /**
     * The apps that have a screen on this box today (decision D10: never a dead tile): what [OsModel.enabledApps] starts
     * as. An app joins when its screen and what feeds it work, never before.
     */
    val working: Set<String> =
        setOf("app:time:timers", "app:play:games", APPS, "app:settings", "app:media:gallery", "app:media:camera") +
            setOf("app:play:draw", "app:calm:breathe", "app:time:clock", "app:play:stories", "app:family:board",
                "app:info:weather")

    /**
     * Old ids that still name a target (decision D40, docs/naming.md: `app:<group>:<name>`): saved pins, a recent card,
     * the server's settings and voice commands from before the rename keep working.
     */
    val ALIASES: Map<String, String> = mapOf(
        "app:photos" to "app:media:gallery",
        "app:selfie" to "app:media:camera",
        "app:timers" to "app:time:timers",
    )

    /** [id] as the catalog names it now: an old one ([ALIASES]) becomes its new id; any other stays as it is. */
    fun canonical(id: String): String = ALIASES[id] ?: id

    fun find(id: String): Target? = byId[canonical(id)]

    /**
     * [value] fits [t] as this box's catalog writes it (a control go is checked before it is handed on): none, one of its
     * words, a whole number in its range, an app this catalog has, or a name or note; a target with no value spec takes
     * none, but an app may take its page.
     */
    fun accepts(t: Target, value: String?): Boolean {
        if (value == null) return true
        val v = value.trim()
        if (v.isEmpty() || v.length > VALUE_MAX) return false
        // An app takes any page of its own (a photo's page as much as the slideshow its value names).
        if (t.kind == TargetKind.APP) return true
        val spec = t.value ?: return false
        val token = v.lowercase().replace(VALUE_SEPARATORS, "_")
        return token in spec.words || (spec.range?.let { r -> v.toIntOrNull()?.let { it in r } } ?: false) ||
            (spec.app && find(if (v.startsWith("app:")) v else "app:$v")?.kind == TargetKind.APP) || spec.name || spec.note
    }

    private const val VALUE_MAX = 200
    private val VALUE_SEPARATORS = Regex("[\\s-]+")

    /**
     * What a guest may reach (owner requirement 26: photos, music and timers, no settings): the way around (Home, Back,
     * Close, Recents, quick settings to reach the volume), the three apps and the volume. The server's device_ui offers a
     * guest's turn exactly these (apps/api/src/turn/guest.ts GUEST_UI_TARGETS); src/test/resources/os/guest_targets.json
     * pins both lists to each other. Guest mode's own way out ([GUEST]) is reachable too, but is no guest target.
     */
    val guestTargets: List<String> = all.filter { it.guest }.map { it.id }

    /**
     * The one reachability rule: [t] is on this box ([enabledApps]; decision D10: never a dead tile) and, in [guest] mode,
     * a guest target or guest mode's own way out (which asks first).
     */
    fun reachable(t: Target, enabledApps: Set<String>, guest: Boolean): Boolean =
        (t.kind != TargetKind.APP || t.id in enabledApps) && (!guest || t.guest || t.id == GUEST)

    /** The words a command is compared by: lowercase, no punctuation, no fillers ("Go home!" is "go home"). */
    fun normalise(text: String): String = words(text.lowercase().replace(APOSTROPHES, ""))

    /**
     * The targets on this box: only the apps in [enabledApps] (decision D10: never a dead tile), only what a guest may use
     * in [guest] mode, and each target's phrases with the household's [edits] (a switched-off one has none: no voice).
     */
    fun targets(enabledApps: Set<String>, edits: CommandEdits = CommandEdits(), guest: Boolean = false): List<Target> =
        all.filter { reachable(it, enabledApps, guest) }.map {
            it.copy(phrases = if (it.id in edits.disabled) emptyList() else clean(it.phrases + edits.aliases[it.id].orEmpty()))
        }

    /**
     * Target [id] when the wire may name it (it has a phrase, as [wire] publishes): a tap-only target (the Portal's
     * Settings, a photo's delete, world clocks, bedtime) is never reachable from afar.
     */
    fun named(id: String): Target? = find(id)?.takeIf { it.phrases.isNotEmpty() }

    /**
     * The voice catalog for the server: every one of [targets] voice may name, as compact JSON; with [valueRisk], each
     * target's per-value risk too (`value_risk`, [WIRE_VALUE_RISK]).
     */
    fun wire(targets: List<Target>, valueRisk: Boolean = WIRE_VALUE_RISK): String = buildJsonArray {
        for (t in targets) if (t.phrases.isNotEmpty()) add(buildJsonObject {
            put("id", t.id)
            put("label", t.label)
            putJsonArray("phrases") { t.phrases.forEach { add(JsonPrimitive(it)) } }
            if (t.risk == Risk.CONFIRM) put("risk", "confirm")
            t.value?.let { put("value", it.describe()) }
            if (valueRisk && t.valueRisk.isNotEmpty()) putJsonObject("value_risk") { t.valueRisk.forEach { (v, r) -> put(v, r.wire) } }
        })
    }.toString()

    /**
     * The voice catalog for [enabledApps], [edits] and [guest] as [wire] makes it, held inside the server's ui_catalog
     * limit ([fits]): when the aliases would pass it, the last ones (targets by id, each target's phrases in order, so a
     * target's web phrases, which follow its saved ones, drop first) are dropped one by one until it fits. Only aliases
     * that would reach the wire count: a target [targets] keeps (not disabled, an enabled app) and a phrase it lacks.
     * Returns the wire and how many aliases were dropped (D-25.2-c).
     */
    fun fit(
        enabledApps: Set<String>, edits: CommandEdits = CommandEdits(), guest: Boolean = false,
        fits: (String) -> Boolean = { Messages.uiCatalog(it) != null },
    ): Pair<String, Int> = fitTargets(enabledApps, edits, guest, fits).let { (kept, dropped) -> wire(kept) to dropped }

    /**
     * [fit]'s targets, for the box's own command recogniser (D-7.4): exactly the phrases and values the wire carries, so
     * the box never acts on a phrase its server's catalog does not name, and [wire] of the result is [fit]'s wire.
     */
    fun fitTargets(
        enabledApps: Set<String>, edits: CommandEdits = CommandEdits(), guest: Boolean = false,
        fits: (String) -> Boolean = { Messages.uiCatalog(it) != null },
    ): Pair<List<Target>, Int> {
        val full = targets(enabledApps, edits, guest)
        if (fits(wire(full))) return full to 0
        val base = targets(enabledApps, CommandEdits(disabled = edits.disabled), guest).associateBy { it.id }
        val ordered = edits.aliases.toSortedMap().flatMap { (id, phrases) ->
            val t = base[id]?.takeIf { id !in edits.disabled } ?: return@flatMap emptyList()
            clean(phrases).filter { it !in t.phrases }.map { id to it }
        }
        for (keep in ordered.size - 1 downTo 0) {
            val kept = ordered.take(keep).groupBy({ it.first }, { it.second })
            val keptTargets = targets(enabledApps, edits.copy(aliases = kept), guest)
            if (fits(wire(keptTargets))) return keptTargets to ordered.size - keep
        }
        return targets(enabledApps, edits.copy(aliases = emptyMap()), guest) to ordered.size
    }

    /**
     * The target [utterance] names by one of its phrases, exactly once normalised, with its value after it ("volume 4",
     * "do not disturb for 30 minutes"); a value that toggles may go unsaid. The longer phrase wins; two targets that
     * tie match neither. Never fuzzy: the on-device fast path acts only on a sure match and leaves the rest to the server.
     */
    fun match(utterance: String, targets: List<Target>): Match? {
        val lower = utterance.lowercase().replace(APOSTROPHES, "")
        // A hyphen is a space ("forty-five", "hands-free") or, failing that, nothing ("Wi-Fi").
        return listOf(words(lower), words(lower.replace("-", ""))).distinct().firstNotNullOfOrNull { matchWords(it, targets) }
    }

    private fun matchWords(said: String, targets: List<Target>): Match? {
        if (said.isEmpty()) return null
        val apps = targets.filter { it.kind == TargetKind.APP }
        val found = targets.flatMap { t ->
            clean(t.phrases).mapNotNull { p ->
                val spec = t.value
                when {
                    // An app opens with no page; an app's phrase that ends in one of its pages opens it there ("turn on slideshow");
                    // a setting's phrase that starts with one of its values sets it ("kitchen mode").
                    said == p -> spec?.words?.firstOrNull { if (t.kind == TargetKind.APP) p == it || p.endsWith(" $it") else p.startsWith("$it ") }
                        ?.let { Match(t, it) }
                        ?: Match(t).takeIf { spec == null || spec.toggles || t.kind == TargetKind.APP }
                    spec != null && said.startsWith("$p ") -> valueOf(spec, said.substring(p.length + 1), apps)?.let { Match(t, it) }
                    else -> null
                }?.let { p.length to it }
            }
        }
        val longest = found.maxOfOrNull { it.first } ?: return null
        return found.filter { it.first == longest }.map { it.second }.distinct().singleOrNull()
    }

    /** The value [said] (normalised words after a phrase) gives [spec], or null. */
    private fun valueOf(spec: ValueSpec, said: String, apps: List<Target>): String? {
        val words = said.split(' ').let { if (it.size > 1 && it[0] in PREPOSITIONS) it.drop(1) else it }
        val text = words.joinToString(" ")
        spec.words.firstOrNull { it.replace('_', ' ') == text }?.let { return it }
        spec.range?.let { r -> number(words, spec.unit)?.takeIf { it in r }?.let { return it.toString() } }
        if (spec.app) apps.firstOrNull { text in it.names }?.let { return it.id }
        if (spec.name) return words.joinToString(" ") { w -> w.replaceFirstChar { it.titlecase() } }
        return null
    }

    /** A whole number, counted in [unit] when it names one ("an hour" is 60 minutes). */
    private fun number(words: List<String>, unit: String?): Int? {
        val scale = unit?.let { UNITS[it] }?.get(words.last())
        return count(if (scale != null) words.dropLast(1) else words)?.times(scale ?: 1)
    }

    /** Digits, one number word ("four", "an"), or a proper compound ("twenty five", "a hundred"); never a sum ("four five"). */
    private fun count(n: List<String>): Int? {
        val h = n.indexOf("hundred")
        if (h < 0) return belowHundred(n)
        val hundreds = when (h) {
            0 -> 1
            1 -> (if (n[0] == "a") 1 else ONES[n[0]])?.takeIf { it in 1..9 } ?: return null
            else -> return null
        }
        val rest = n.drop(h + 1)
        val below = if (rest.isEmpty()) 0 else belowHundred(rest) ?: return null
        return hundreds * 100 + below
    }

    private fun belowHundred(n: List<String>): Int? = when (n.size) {
        1 -> n[0].toIntOrNull() ?: ONES[n[0]] ?: TENS[n[0]] ?: 1.takeIf { n[0] == "a" || n[0] == "an" }
        2 -> TENS[n[0]]?.let { tens -> ONES[n[1]]?.takeIf { it in 1..9 }?.let { tens + it } }
        else -> null
    }

    private fun words(text: String): String = text.split(NOT_A_WORD).filter { it.isNotEmpty() && it !in FILLERS }.joinToString(" ")

    private fun clean(phrases: List<String>): List<String> = phrases.map(::normalise).filter { it.isNotEmpty() }.distinct()

    private fun nav(id: String, label: String, vararg phrases: String): Target =
        Target(id, label, TargetKind.NAV, clean(phrases.asList()), guest = true)

    /**
     * Meet Bob's tour move (plan section 34): navigation, never announced itself, open to whoever stands at the box —
     * the tour is Bob's own greeting, so it is not gated and a guest may skip it too ([OsMachine] lets these three
     * past the guest lock for that reason, without joining [guestTargets], which is the wire's list).
     */
    private fun meet(id: String, label: String, vararg phrases: String): Target =
        Target(id, label, TargetKind.NAV, clean(phrases.asList()))

    /**
     * An app is opened, shown, gone to or switched to by its [label], or by what else people call it ([also]); a [page]
     * it opens at may follow ("open photos slideshow"), and each of its [shortcuts] ends in the page it opens at.
     */
    private fun app(
        id: String, label: String, guest: Boolean = false, also: String? = null, gated: Boolean = false, page: ValueSpec? = null,
        shortcuts: List<String> = emptyList(),
    ): Target {
        val names = clean(listOfNotNull(label, also))
        return Target(id, label, TargetKind.APP, names.flatMap { listOf("open $it", "show $it", "go to $it", "switch to $it") } + clean(shortcuts),
            guest = guest, value = page, names = names, gated = gated)
    }

    private fun setting(
        id: String, label: String, value: ValueSpec?, vararg phrases: String, risk: Risk = Risk.NONE, guest: Boolean = false,
        gated: Boolean = false, valueRisk: Map<String, Risk> = emptyMap(),
    ): Target = Target(id, label, TargetKind.SETTING, clean(phrases.asList()), risk, guest, value, gated = gated, valueRisk = valueRisk)
}
