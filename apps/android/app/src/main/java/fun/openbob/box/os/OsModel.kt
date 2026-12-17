package `fun`.openbob.box.os

import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server

/** A full screen of Bob OS. The stack always starts at [Home]; Back walks an [App]'s pages before leaving it. */
sealed interface Surface {
    data object Home : Surface

    /** One of Bob's apps by its target id, with the pages opened inside it, deepest last. */
    data class App(val app: String, val pages: List<String> = emptyList()) : Surface

    data object Recents : Surface

    /** The slideshow, the box's resting face (plan section 2). */
    data object Ambient : Surface
}

/** The five ways Bob listens and speaks (decision D6): one at a time, one row of chips in quick settings. */
enum class Mode {
    HANDS_FREE, PUSH_TO_TALK, ANNOUNCE_ONLY, MIC_OFF, SILENT;

    /** The catalog's value for it: hands_free, push_to_talk, announce_only, mic_off, silent. */
    val value: String get() = name.lowercase()

    /** Its wire mode (DeviceMode's wake|ptt|announce_only); Mic off and Silent keep [last], the last of those three. */
    fun wire(last: String): String = when (this) {
        HANDS_FREE -> WAKE
        PUSH_TO_TALK -> PTT
        ANNOUNCE_ONLY -> ANNOUNCE
        MIC_OFF, SILENT -> last
    }

    /** The wire modes are [fun.openbob.box.wire.DeviceMode]'s values, spelled here so this package needs nothing of wire/. */
    companion object {
        const val WAKE = "wake"
        const val PTT = "ptt"
        const val ANNOUNCE = "announce_only"

        fun of(value: String?): Mode? = entries.firstOrNull { it.value == value }

        /** The mode a wire mode is, or null for one this box doesn't know. */
        fun ofWire(wire: String?): Mode? = when (wire) {
            WAKE -> HANDS_FREE
            PTT -> PUSH_TO_TALK
            ANNOUNCE -> ANNOUNCE_ONLY
            else -> null
        }
    }
}

/**
 * What an alert is about, which sets its priority ([rank]) and its [tone] (decision D7): the one map from kind to colour,
 * read by the banner and the edge glow alike. Blue info, amber timer, red urgent, baby its own lilac.
 */
enum class AlertKind(val rank: Int, val tone: Tone) {
    INFO(0, Tone.INFO), TIMER(1, Tone.TIMER), URGENT(2, Tone.URGENT), BABY(2, Tone.BABY);

    /** Urgent and baby: they always sound outside the Call scene, wake the screen from the slideshow and keep it from starting. */
    val urgent: Boolean get() = rank == URGENT.rank
}

/**
 * An alert's tone (D7): its banner's accent, its edge glow and a tile's glyph. NEUTRAL is Bob's sky, the calm default.
 * Its colours live in the UI tokens (ui/os/OsTokens.kt, Tone.color()).
 */
enum class Tone { INFO, TIMER, URGENT, BABY, NEUTRAL }

/**
 * A banner. [privateBody] is what notification privacy shows instead of [body]; [action] is the target a tap on it
 * opens; [atMs] is when it reached the box (OsMachine sets it).
 */
data class Alert(
    val id: String,
    val kind: AlertKind,
    val title: String,
    val body: String? = null,
    val privateBody: String? = null,
    val atMs: Long = 0,
    val action: String? = null,
)

/** An [app] just taken off the dock from its place [at] in the pins: the Undo banner offers it back until [untilMs]. */
data class Unpinned(val app: String, val at: Int, val untilMs: Long)

/** A risky [target] and [value] waiting for a yes on the confirm card until [untilMs]. */
data class Confirm(val target: String, val value: String?, val untilMs: Long)

/**
 * A voice move held while its announce strip shows (D-37-e): [target] and [value] run at [untilMs] unless cancelled.
 * [armed] while Bob is free, so the bar runs and [untilMs] is the end of [OsMachine.ANNOUNCE_MS]; frozen while he is
 * busy, when [untilMs] is instead the moment an unarmed hold is dropped ([OsMachine.PENDING_MAX_MS]). Never saved.
 */
data class Pending(val target: String, val value: String?, val label: String, val untilMs: Long, val armed: Boolean)

/** One times-table sum of the grown-up gate (decision D28): [a] 4..9 times [b] 3..9, so the answer always has two digits. */
data class Sum(val a: Int, val b: Int) {
    val answer: Int get() = a * b
}

/**
 * The grown-up gate's card (plan section 36): its [sum], the digits [typed] so far, and the move that waits behind it
 * ([target] with its [value], from [source]). Nobody answering, it closes at [untilMs].
 */
data class Gate(val sum: Sum, val target: String, val value: String?, val source: Source, val untilMs: Long, val typed: String = "")

/** The gate's sums: seeded, so a test (and a driven run) can pin them. */
object Sums {
    val A = 4..9
    val B = 3..9

    /**
     * The sum after [seed] (one SplitMix64 step) and the seed after it. Its answer is never [last]'s, so the answer someone
     * just watched being typed is not the next one.
     */
    fun next(seed: Long, last: Sum?): Pair<Sum, Long> {
        var s = seed
        while (true) {
            s += -0x61c8864680b583ebL // 0x9E3779B97F4A7C15
            var z = s
            z = (z xor (z ushr 30)) * -0x40a7b892e31b1a47L // 0xBF58476D1CE4E5B9
            z = (z xor (z ushr 27)) * -0x6b2fb644ecceee15L // 0x94D049BB133111EB
            val r = (z xor (z ushr 31)).mod(A.count() * B.count())
            val sum = Sum(A.first + r % A.count(), B.first + r / A.count())
            if (sum.answer != last?.answer) return sum to s
        }
    }
}

/**
 * Meet Bob's first-run tour while it runs (plan section 34): the card showing now ([card], 0-based) and when it began
 * ([sinceMs]), so a card nobody touches moves on after [OsMachine.MEET_MS]. [guest] pins this tour to the guest's one
 * card ([OsMachine.MEET_GUEST_CARD]) instead of the household's three, so the card drawn and the card counted can never
 * disagree. Never saved: [OsSettings.seen] is what says this box has met Bob, and it is set when the tour ends (its last
 * card, or Skip), so a restart mid-tour runs it again from the first card rather than leaving it half shown.
 */
data class MeetBob(val card: Int, val sinceMs: Long, val guest: Boolean = false)

/**
 * Row 26.1 (owner O1 a): the "Who's this?" card while it asks, at the start of a session and until a name or Just Bob is
 * picked. [names] is what the box has saved; the picker itself is never saved (the answer is [OsModel.person]).
 */
data class WhoPicker(val names: List<String>, val sinceMs: Long = 0)

/**
 * Row 26.1: the household members whose names live on the box only (owner O1 a; never on the wire, never in the journal).
 * Like [PastGuests] but the household's own: trimmed, safe, capped, de-duplicated ignoring case, at most [MAX].
 */
object People {
    /** At most this many names are kept. */
    const val MAX = 8
    /** A name as the strip can show it. */
    const val NAME_MAX = 40

    /**
     * [list] with [name] (trimmed, without control/zero-width/bidi characters, capped) first; a blank name adds nothing,
     * the same name in any case moves up. "on" and "off" are refused for the same reason as [PastGuests]: they would read
     * as a value rather than a person.
     */
    fun add(list: List<String>, name: String): List<String> {
        val n = withoutUnsafe(name).trim().take(NAME_MAX)
        return if (n.isEmpty() || n.equals("on", true) || n.equals("off", true)) list
        else (listOf(n) + list.filterNot { it.equals(n, ignoreCase = true) }).take(MAX)
    }

    /** A saved [list] held to the same rules: trimmed, safe, capped, no blanks, no repeats (the first one wins). */
    fun clean(list: List<String>): List<String> = list.foldRight(emptyList()) { n, acc -> add(acc, n) }

    /** The saved spelling of [name] in [list] (any case), or null when the list does not hold it. */
    fun saved(list: List<String>, name: String): String? =
        list.firstOrNull { it.equals(name.trim(), ignoreCase = true) }
}

/** The night schedule, from [fromMin] until [untilMin] (minutes of the local day; it may run across midnight). */
data class NightSettings(val scheduleOn: Boolean = true, val fromMin: Int = 22 * 60, val untilMin: Int = 7 * 60) {
    /** [minute] of the local day is within the schedule's hours, whether or not the schedule is on. */
    fun covers(minute: Int): Boolean =
        if (fromMin <= untilMin) minute in fromMin until untilMin else minute >= fromMin || minute < untilMin
}

/**
 * The slideshow: it starts [startAfterMs] untouched on Home, shows each slide for [slideMs] and shows only the [kinds] the
 * person chose, its photos from [photos]; a touch [paused] it. The web sets all but [paused] (device_control ambient,
 * ambient_photos); [kinds] chooses the slides and [slideMs] is the hold (E-2.1-d).
 */
data class AmbientSettings(
    val enabled: Boolean = true,
    val startAfterMs: Long = 120_000,
    val slideMs: Long = 10_000,
    val paused: Boolean = false,
    val kinds: List<Server.AmbientKind> = Server.AmbientKind.entries,
    val photos: Server.AmbientPhotos = Server.AmbientPhotos.SELFIES,
)

/** What a banner shows: who and what (FULL), only that something came (PRIVATE), or full for the household only (AUTO). */
enum class NotificationPrivacy { FULL, PRIVATE, AUTO }

/**
 * What Bob OS keeps across restarts. Privacy and the camera are kept too, so a restart (an overnight update) never
 * turns the mic or the camera back on by itself. [pins] (at most four) keep apps not on this box yet.
 */
data class OsSettings(
    val pins: List<String> = DEFAULT_PINS,
    val night: NightSettings = NightSettings(),
    val ambient: AmbientSettings = AmbientSettings(),
    val brightness: Int? = null,
    val edits: CommandEdits = CommandEdits(),
    val mode: Mode = Mode.HANDS_FREE,
    val notificationPrivacy: NotificationPrivacy = NotificationPrivacy.FULL,
    val privacy: Boolean = false,
    /** The camera toggle, the person's own choice; privacy holds the camera off above it. */
    val camera: Boolean = true,
    /** The mode Mic off came from, so turning the mic back on after a restart still returns to it. */
    val beforeMicOff: Mode = Mode.HANDS_FREE,
    /** When do not disturb ends ([OsModel.dndUntilMs]), so a timed one keeps its end across a restart. */
    val dndUntilMs: Long = 0,
    /**
     * Guest mode ([OsModel.guest]): kept so a restart mid-visit (a crash, an update) never drops the guest's boundary; the
     * box reports it again after the next welcome.
     */
    val guest: String? = null,
    /** The guests introduced by name before ([OsModel.pastGuests]): on the box only, never on the wire (decision O7). */
    val pastGuests: List<String> = emptyList(),
    /**
     * Row 26.1 (owner O1 a): the household members named on this box. Names stay on the box only, never in device_state,
     * ui_catalog or the journal; the picker offers them at the start of a session.
     */
    val people: List<String> = emptyList(),
    /**
     * Row 26.1: the last person picked, kept like the names so a restart carries it: null until anyone has answered the
     * picker, "" for Just Bob, else one of [people].
     */
    val person: String? = null,
    /** The Clock app's world clocks ([WorldClocks]). */
    val worldClocks: List<String> = emptyList(),
    /** The Family board's notes ([FamilyBoard]). */
    val familyNotes: List<Note> = emptyList(),
    /** How Bob talks and moves ([OsModel.personality]); null until one is set, so the server keeps its stored one. */
    val personality: Personality? = null,
    /** The scene ([OsModel.scene]) and whether a person pinned it ([OsModel.sceneManual]), so a restart keeps both. */
    val scene: String = Catalog.SCENES.first(),
    val sceneManual: Boolean = false,
    /** Settings, Sounds (E-35-e): the tap sound on a touch; on by default. */
    val touchSounds: Boolean = true,
    /** Kitchen's volume step ([OsModel.kitchenBefore], [OsModel.kitchenRaised]), so a restart in Kitchen never steps again and leaving still gives it back. */
    val kitchenBefore: Int? = null,
    val kitchenRaised: Int? = null,
    /** The do not disturb before the Call scene turned it on ([OsModel.callDndBefore]), so leaving after a restart still gives it back. */
    val callDndBefore: Long? = null,
    /**
     * Meet Bob (plan section 34) has run to its end on this box (its last card, or Skip): the first welcome after
     * pairing starts it once, and this keeps it from coming back by itself. A tour killed mid-run leaves it false, so
     * the next welcome starts it again from the first card. A reset (the settings line gone) or a fresh device token
     * clears it.
     */
    val seen: Boolean = false,
) {
    companion object {
        /** Only apps that work on this box ([Catalog.working]: decision D10): a pin never names a tile that is not there. */
        val DEFAULT_PINS = listOf("app:time:timers", "app:settings")
    }
}

/**
 * Bob OS's state around Bob's conversation (BoxModel): the surfaces, the overlays and the settings. Only OsMachine
 * changes it. The voice wire's own settings (volume, mode, DND) live in BoxMachine; these mirror them.
 */
data class OsModel(
    /** The apps that work on this box (decision D10: never a dead tile): [Catalog.working] as it ships. */
    val enabledApps: Set<String> = Catalog.working,
    /** Home first, always; the last is on screen. */
    val stack: List<Surface> = listOf(Surface.Home),
    /** App ids, newest first. */
    val recents: List<String> = emptyList(),
    /**
     * Where each app that Home put away was left: its pages by app id, so it comes back there from its pin or from Recents.
     * Closing an app forgets its place.
     */
    val places: Map<String, List<String>> = emptyMap(),
    val quickSettings: Boolean = false,
    val mode: Mode = Mode.HANDS_FREE,
    /** The last of wake, ptt and announce_only: the wire mode under Mic off and Silent. */
    val wireMode: String = Mode.WAKE,
    /** The mode Mic off came from: turning the mic back on returns to it (a wire mode as the wire has it by then). */
    val beforeMicOff: Mode = Mode.HANDS_FREE,
    /** The camera toggle, the person's own choice; [cameraOn] is whether the camera may run. */
    val camera: Boolean = true,
    /** The tap sound on a touch (Settings, Sounds; E-35-e). */
    val touchSounds: Boolean = true,
    val privacy: Boolean = false,
    /** The speaker, 0..10. */
    val volume: Int = 5,
    /** When do not disturb ends: 0 when off, Long.MAX_VALUE until it is turned off. */
    val dndUntilMs: Long = 0,
    /** The screen's brightness, 0..100; null is the system's own. */
    val brightness: Int? = null,
    /** The pinned apps, oldest first and at most [OsMachine.PINS_MAX], apps not on this box yet included; [dock] is what shows. */
    val pins: List<String> = OsSettings.DEFAULT_PINS,
    /** Banners, the top first. */
    val alerts: List<Alert> = emptyList(),
    val confirm: Confirm? = null,
    /** A voice move waiting out its announce strip (D-37-e); never saved. */
    val pending: Pending? = null,
    /** The last unpin, while its Undo banner shows (plan section 4: a mistaken unpin comes back with one tap); never saved. */
    val undo: Unpinned? = null,
    val scene: String = "conversation",
    /** A person chose [scene]; automatic scenes leave it alone. */
    val sceneManual: Boolean = false,
    /** The volume before Kitchen raised it, and the step it set; null outside Kitchen or when nothing was raised. */
    val kitchenBefore: Int? = null,
    val kitchenRaised: Int? = null,
    /** [dndUntilMs] before the Call scene turned do not disturb on; null outside Call or when it was already on. */
    val callDndBefore: Long? = null,
    /** The scene the selfie took over, given back when it ends; never saved. */
    val sceneBeforeSelfie: String? = null,
    /**
     * The scene the suggestion chip offers ("Kitchen mode?"; E-9.2-b3), null with none. Set while the signal still
     * suggests it, cleared when a scene is chosen, when "Not now" answers it, and when the signal stops suggesting it.
     * Never saved: a restart forgets an offer nobody took, which is kind.
     */
    val sceneSuggest: String? = null,
    /**
     * The scene an automatic switch ([Source.SYSTEM]) just chose (E-9.2-c), with when it did ([sceneAutoAt]), so the
     * "Back to normal" chip can offer the way back for [OsMachine.SCENE_AUTO_MS]. Cleared by the chip, a person's own
     * scene pick, and the window's end. Never saved.
     */
    val sceneAuto: String? = null,
    val sceneAutoAt: Long = 0,
    /** What a person told Bob about automatic scenes (holds and snoozes, E-9.2-a): memory only, never saved. */
    val sceneMemory: SceneMemory = SceneMemory(),
    val night: NightSettings = NightSettings(),
    /** Night forced on until the morning or off until the evening ("night mode on"); null follows the schedule. */
    val nightForced: Boolean? = null,
    /** The local minute of the day at the last Tick; -1 before the first. */
    val minute: Int = -1,
    /** The room is dark (the light sensor, fed by the controller). */
    val dark: Boolean = false,
    /**
     * The wake-up passed in a dark room (row 39.7): the day and Bob's good morning stay, held at the night's backlight
     * floor (no glare in the dark), and the dark room brings no night back until it has been lit once or bedtime comes.
     * Never saved.
     */
    val dawn: Boolean = false,
    val ambient: AmbientSettings = AmbientSettings(),
    /** A person's last touch, tap or word: the slideshow waits [AmbientSettings.startAfterMs] from it. */
    val lastTouchMs: Long = 0,
    /**
     * Bob's screen is at rest (the box's Ready): the slideshow is the box's resting face, so it waits while a turn's card,
     * a pairing code or the link's loss is what Home shows (E-2.1-d). Fed by the controller.
     */
    val resting: Boolean = true,
    /** Bob is in a turn (fed by the controller). */
    val bobBusy: Boolean = false,
    /**
     * A real call is up (E-9.2-d, from the accessibility service's coarse signal or this process's own AudioManager at
     * startup): automatic scenes and the selfie scene hold, so the Call scene's do not disturb never lifts mid-call.
     * Never saved; a saved Call scene is held by its own scene id until a real non-call signal says otherwise.
     */
    val inCall: Boolean = false,
    /**
     * The guest's name in guest mode ("" for a guest who gave none); null for the household. A guest reaches only guest
     * targets, but remote moves (the owner helping from afar) go through; guest mode ends from a tap or remote after the
     * confirm, never by voice.
     */
    val guest: String? = null,
    /** Guests introduced by name, most recent first ([PastGuests]): kept on the box only, never in device_state or ui_catalog. */
    val pastGuests: List<String> = emptyList(),
    /**
     * Row 26.1 (owner O1 a): the household members named on the box, and [person] as the picker last answered it (null
     * until it has been answered at all, "" for Just Bob). Purely local: the server never learns a name.
     */
    val people: List<String> = emptyList(),
    val person: String? = null,
    /** The "Who's this?" card while it asks (row 26.1); never saved. */
    val who: WhoPicker? = null,
    /**
     * Row 26.1: a picked name's greeting waiting for the turn to end (the picker is answered mid-turn, and a Notice is
     * dropped while Bob listens or speaks). One shot: said at the next free moment, then cleared; never saved.
     */
    val greeting: String? = null,
    /** Who controls the box remotely, while they do. */
    val remote: String? = null,
    /**
     * Whether Bob's server keeps a guest's turns private (this socket's welcome answered os_settings: true); false when it
     * did not, null before a welcome (offline). Guest mode starts only on true: on anything else the screen would say
     * "Guest" while the server answered with the household's calendar and memory. Never saved.
     */
    val guestServer: Boolean? = null,
    val edits: CommandEdits = CommandEdits(),
    val notificationPrivacy: NotificationPrivacy = NotificationPrivacy.FULL,
    /** The Clock app's world clocks ([WorldClocks]): time zone ids, at most three, kept. */
    val worldClocks: List<String> = emptyList(),
    /** The Family board's notes ([FamilyBoard]): the newest first, kept. */
    val familyNotes: List<Note> = emptyList(),
    /** The household's pending tasks as the ambient feed last answered (row 4.1); never saved, never logged. */
    val tasks: List<TaskItem> = emptyList(),
    /**
     * How Bob talks and moves (row 16: the web's device_control personality, or the catalog's "personality" setting): kept
     * and reported in device_state; null until one is set, so the server keeps its stored one.
     */
    val personality: Personality? = null,
    /** The web's voice commands (device_control voice_commands, D-25.2-b); never saved: the server replays it after each welcome. */
    val voiceCommands: VoiceCommands = VoiceCommands(),
    /** The kind line of the last thing refused, until the next move goes through. */
    val lastRefusal: String? = null,
    /** The grown-up gate's card while it asks (decision D28); never saved. */
    val gate: Gate? = null,
    /** Until when the box is unlocked for grown-ups: 0 while locked, which is how every start begins (never saved). */
    val unlockedUntilMs: Long = 0,
    /** The gate's generator: where the next sum comes from ([Sums.next]), and the last one asked. */
    val gateSeed: Long = 0,
    val lastSum: Sum? = null,
    /**
     * Meet Bob (plan section 34) while it runs: the card up and when it began, null when the tour is not on. Never saved
     * — [seen] in [settings] is all a restart keeps — so the tour is never left half shown.
     */
    val meetBob: MeetBob? = null,
    /** Meet Bob has run to its end here ([OsSettings.seen]), so the first welcome after pairing never starts it again. */
    val seen: Boolean = false,
) {
    val top: Surface get() = stack.last()

    /** The household's dock: the first [OsMachine.PINS_MAX] pins of apps on this box. */
    val pinned: List<String> get() = pins.filter { it in enabledApps }.take(OsMachine.PINS_MAX)

    /** The dock as it shows: [pinned], less what a guest may not open (the pins themselves stay the household's). */
    val dock: List<String> get() = pinned.filter(::allowed)

    /** Every app a person may open here, in the catalog's order, All apps itself left out: what All apps lists. */
    val apps: List<String>
        get() = Catalog.all.filter { it.kind == TargetKind.APP && it.id != Catalog.APPS && allowed(it.id) }.map { it.id }

    /**
     * The home's tiles: [apps] in their order, All apps always the last, at most [TILES_MAX] in all (the 3 x 3 grid).
     * What does not fit lives in All apps, never in a folder (plan section 4).
     */
    val tiles: List<String>
        get() = if (allowed(Catalog.APPS)) apps.take(TILES_MAX - 1) + Catalog.APPS else apps.take(TILES_MAX)

    /** Bob can hear: privacy is off and the mode is not Mic off (the mic toggle is that mode). */
    val micOn: Boolean get() = !privacy && mode != Mode.MIC_OFF

    /** The camera may run: its toggle is on and privacy is off. */
    val cameraOn: Boolean get() = camera && !privacy

    val dnd: Boolean get() = dndUntilMs != 0L

    /** Unlocked for grown-ups (the strip's open padlock): the clock's next Tick locks it once its time is up. */
    val unlocked: Boolean get() = unlockedUntilMs != 0L

    /** The [dawn] holds only while the schedule that started it is on and valid, so it never sticks for good. */
    val dawnHeld: Boolean get() = dawn && night.scheduleOn && night.fromMin != night.untilMin

    /** Night now: as forced, else the schedule's hours or a dark room (not at a held [dawn]). */
    val nightNow: Boolean get() = nightForced ?: ((night.scheduleOn && minute >= 0 && night.covers(minute)) || (dark && !dawnHeld))

    /** Quiet now: night, or the dawn in a still-dark room (night volume, no ticks, no nudges) until the room is lit. */
    val quietNow: Boolean get() = nightForced ?: (nightNow || dark)

    /** Hushed now: quiet or do not disturb. No nudges, and the box's wake chime is silent (E-35-c2) though the light answers. */
    val hushed: Boolean get() = dnd || quietNow

    /**
     * Words only now (plan section 34): Silent or the night calm — Bob shows his words but makes no sound and moves
     * nothing beyond them. This is the rule the guest's hello has always kept ([OsMachine.welcome]), factored so Meet
     * Bob reuses it instead of inventing a parallel one.
     */
    val wordsOnly: Boolean get() = mode == Mode.SILENT || quietNow

    /**
     * The phrase edits voice and the catalog use (D-25.2-c): the box's own [edits] with the web's [voiceCommands] on top
     * (aliases joined per target, disabled ids together), by canonical id. Never saved: [settings] keeps [edits] alone.
     */
    val voiceEdits: CommandEdits
        get() {
            if (voiceCommands.aliases.isEmpty() && voiceCommands.disabled.isEmpty()) return edits
            val aliases = LinkedHashMap<String, List<String>>()
            for ((id, phrases) in edits.aliases.entries + voiceCommands.aliases.entries) {
                val key = Catalog.canonical(id)
                aliases[key] = aliases[key].orEmpty() + phrases
            }
            return CommandEdits(aliases, edits.disabled + voiceCommands.disabled.map(Catalog::canonical))
        }

    val settings: OsSettings
        get() = OsSettings(
            pins, night, ambient.copy(paused = false), brightness, edits, mode, notificationPrivacy, privacy, camera, beforeMicOff, dndUntilMs,
            guest, pastGuests, people, person, worldClocks, familyNotes, personality, scene, sceneManual, touchSounds,
            kitchenBefore, kitchenRaised, callDndBefore, seen,
        )

    /** [targetId] can be reached here now ([Catalog.reachable]): what quick settings, the tiles and the dock offer. */
    fun allowed(targetId: String): Boolean = Catalog.find(targetId)?.let { Catalog.reachable(it, enabledApps, guest != null) } == true

    companion object {
        /** The home's 3 x 3 grid holds this many tiles. */
        const val TILES_MAX = 9
    }
}

/**
 * Row 26.3: the guests introduced by name, remembered between visits. They live on the box only (decision O7): saved by
 * [OsStore], never put in device_state, ui_catalog or any wire message.
 */
object PastGuests {
    /** At most this many are kept, most recent first. */
    const val MAX = 8
    /** A guest's name as the strip can show it. */
    const val NAME_MAX = 40

    /** [list] with [name] (trimmed and capped) first; a blank name adds nothing, the same name in any case moves up. */
    fun add(list: List<String>, name: String): List<String> {
        val n = name.trim().take(NAME_MAX)
        // "on" and "off" would read as Guest mode's own values, so they count as blank (C-26.3-h).
        return if (n.isEmpty() || n.equals("on", true) || n.equals("off", true)) list else (listOf(n) + list.filterNot { it.equals(n, ignoreCase = true) }).take(MAX)
    }

    /** A saved [list] held to the same rules: trimmed, capped, no blanks, no repeats (the first one wins). */
    fun clean(list: List<String>): List<String> = list.foldRight(emptyList()) { n, acc -> add(acc, n) }
}

/**
 * The owner's voice commands from the web (settings.ts VoiceCommandsSchema): extra phrases per Catalog target id, and the
 * target ids voice may not reach. Using them is D-25.2-c.
 */
data class VoiceCommands(val aliases: Map<String, List<String>> = emptyMap(), val disabled: Set<String> = emptySet())
