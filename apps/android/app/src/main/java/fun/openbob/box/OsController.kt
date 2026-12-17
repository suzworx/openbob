package `fun`.openbob.box

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.annotation.VisibleForTesting
import `fun`.openbob.box.os.InstalledApps
import `fun`.openbob.box.control.ControlDispatcher
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.CommandEdits
import `fun`.openbob.box.os.KitchenSignal
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.NudgeRunner
import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.SceneCall
import `fun`.openbob.box.os.VoiceCommands
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.os.Target
import `fun`.openbob.box.os.TargetKind
import `fun`.openbob.box.os.WalkUp
import `fun`.openbob.box.ui.updateFor
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import `fun`.openbob.box.wire.AnnounceAction
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import java.time.Instant
import java.time.ZoneId
import java.util.Calendar

/**
 * What gives Bob the floor now ([moment]): a turn, a ring, a line he has to say. One [key] lasts as long as the moment
 * does and a new moment has a new one. One that [holds] (a ring, the selfie) is never stepped past by navigating. One
 * that [stays] (pairing, the link down, a needed update) has no end of its own: it is the home's own face until something
 * outside ends it, so it is stepped past only inside an app or Recents, never at home.
 */
data class Moment(val key: String, val holds: Boolean = false, val stays: Boolean = false)

/**
 * What a control go did ([OsController.fromControl]): it moved, it asked (the gate's card or a confirm card is up), the
 * box refused it (a guest's lock, an app not on this box, the machine's refusal), or it changed nothing. [BUSY]: a card
 * was up (or the one it raised gave way to Bob's moment) and nothing moved (security review F4). [REFUSED] and [BUSY]
 * are error acks (F3: failed; F4: busy). [ANNOUNCED] (voice only, box-side, D-37-e3): the move is held on the announce
 * strip and runs at its end unless cancelled; the ui_result says ok at once, with no line (the strip says it).
 */
enum class GoOutcome { TAKEN, ASKED, REFUSED, NOOP, BUSY, ANNOUNCED }

/**
 * What a voice go did ([OsController.fromServer]), for the ui_result the server hears: the [target] it named, the
 * [outcome] (done is [GoOutcome.TAKEN] or [GoOutcome.NOOP]; [GoOutcome.ASKED] when a card waits on a person), and the
 * fixed [line] for a go that was not done: the refusal's, [OsMachine.SAY_GROWN_UP] (the gate's card),
 * [OsMachine.SAY_ASKED] (a confirm card alone, D-24.1-h) or [OsMachine.SAY_BUSY] (D-24.1-g).
 * [ok]: taken, announced or nothing to change (asked, refused and busy are not done). BoxController encodes it as the
 * ui_result.
 */
data class VoiceVerdict(val target: String, val outcome: GoOutcome, val line: String? = null) {
    val ok: Boolean get() = outcome == GoOutcome.TAKEN || outcome == GoOutcome.NOOP || outcome == GoOutcome.ANNOUNCED
}

/**
 * Meet Bob's move for the card up (plan section 34, E-34-c): [card] and when the box asked for it ([atMs]). The time
 * makes the same card played again (a replay, a return to it) a new ask, so the rig never drops a move it thinks it
 * already played.
 */
data class TourCue(val card: Int, val atMs: Long)

/**
 * The moment the link being down or coming up gives Bob ([BoxModel.moment]): the key the shell reads to keep the cached
 * slideshow playing under the offline banner (rows 2.1/17).
 */
const val LINK_MOMENT = "link"

/**
 * Bob's moment in this model, or null while he rests. A turn is one moment from his listening to his answer's card and
 * the window after it; the link being down is one however often he retries.
 */
fun BoxModel.moment(): Moment? {
    ringing?.let { return Moment("ring:${it.announceId}", holds = true) }
    selfie?.takeIf { it.shown }?.let { return Moment("selfie:${it.id}", holds = true) }
    return when {
        screen.turnInProgress || screen is Screen.Reply || screen is Screen.Error || scene != null ||
            (screen == Screen.Ready && held != null) -> Moment("turn:$turnHandle")
        screen is Screen.Pairing -> Moment("pairing", stays = true)
        screen == Screen.Connecting || screen is Screen.Offline -> Moment(LINK_MOMENT, stays = true)
        screen == Screen.UpdateRequired -> Moment("update", stays = true)
        lastNotice != null -> Moment("notice:$lastNotice")
        else -> null
    }
}

/**
 * What Bob OS's switches ask of the box (quick settings: BoxController carries each out, a test records them). Each has a
 * runner here, so none of these effects is "logged and ignored" any more.
 */
interface OsSwitches {
    /** The mic on or off (its switch, the Mic off mode, privacy): off really closes Bob's stream. */
    fun mic(on: Boolean) {}

    /** The camera allowed or not (its switch, privacy): off, a selfie is refused kindly. */
    fun camera(on: Boolean) {}

    /** The Silent mode came or went: no chime, and his voice is dropped. */
    fun silent(on: Boolean) {}

    /** The window's brightness, 0..100; null gives it back to the system. */
    fun brightness(percent: Int?) {}

    /** A kind line to show under Bob (why something was refused, what changed). */
    fun say(text: String) {}

    /** The system's Wi-Fi panel. */
    fun openWifi() {}

    /** Quick settings' volume tick, at the level just set. */
    fun tick() {}

    /** One of Bob's nudges ([NudgeRunner] says when). */
    fun nudge(n: Nudge) {}

    /**
     * What device_state says of Bob OS beyond the switches above: guest mode, and a timed do not disturb's end (epoch ms;
     * null when off or with no end), and Bob's personality (null until one is set). Told at start (the saved settings) and on every change.
     */
    fun osState(guest: Boolean, dndUntilMs: Long?, personality: Personality?) {}

    /**
     * Night came, with the loudest Bob may speak ([cap]), or went (null): the speaker lowered then given back (plan section
     * 18). [night] is the night proper (the calm, no wake chime): a dark dawn keeps the cap but is day ([OsModel.dawn]).
     * [hushed] ([OsModel.hushed]: the quiet or do not disturb) silences the wake chime, as it does the nudges.
     * Told once the clock or the light has said, and on every change.
     */
    fun night(cap: Int?, night: Boolean = cap != null, hushed: Boolean = cap != null) {}

    /** Take a photo off the Gallery (its id), once a grown-up asked (Catalog.PHOTO_DELETE). */
    fun deletePhoto(id: String) {}

    /**
     * The voice catalog the box sends as ui_catalog ([wire]: Catalog.wire of what is reachable here now): told at start and
     * whenever it changes (guest mode, an app on the box, a phrase added or switched off).
     */
    fun catalog(wire: String) {}

    /**
     * The same list [catalog]'s wire was built from ([Catalog.fitTargets]), for the box's own command recogniser
     * (D-7.4): the targets and values it may act on locally. Told with [catalog], so both name exactly the same commands.
     */
    fun commands(targets: List<Target>) {}

    /** The person at the box tapped Stop on the remote notice (row 15.4): the control channel tells the server. */
    fun remoteStop() {}

    /** One move's effects, which may reach the box in several steps: the box reports them as one device_state. */
    fun together(block: () -> Unit) = block()
}

/**
 * Runs Bob OS (docs/plans/portal-bob-os-plan.md, Architecture): every tap, Back and driven command becomes an [OsEvent],
 * [OsMachine] decides, and the effects it asks for are run against the box as it is today. The speaker's volume, the mode
 * and do not disturb stay the box's own settings ([setBox] asks BoxController for them, [box] mirrors what it reports:
 * nothing is stored twice); Bob OS's own settings are saved through [save] ([OsStore]) and loaded back at the next start.
 * Every [OsEffect] has its runner here: the `when` in [run] is exhaustive, so a new effect cannot ship unrunnable. All on
 * the main thread.
 *
 * [driven] is a debug build whose link is off (portal:shots): it saves nothing over the household's own settings.
 * [active] is told of every move a person makes, so the box they are using never dims to the night's calm under them.
 *
 * The grown-up gate (decision D28) is OsMachine's rule; here its sums get their seed, at the first move: from [random],
 * or [DRIVEN_SEED] in a driven run, so a scenario can type the right answers. The card gives way to the moments of Bob's
 * that take the screen ([taken]: a ring, the selfie, the update's card); a turn closes it in the machine itself.
 * [openPortal] opens the Portal's own Settings. Quick settings' switches go to the box through [switches]; privacy
 * coming on sets [breath] (the edge's one slow red breath). Quick settings and a waiting confirm give way to Bob's moments
 * as the gate's card does.
 */
class OsController(
    load: () -> String?,
    private val save: (String) -> Unit,
    private val setBox: (volume: Int?, wireMode: String?, dnd: Boolean?) -> Unit,
    private val log: (String) -> Unit = {},
    private val driven: () -> Boolean = { false },
    private val active: () -> Unit = {},
    private val now: () -> Long = System::currentTimeMillis,
    private val openPortal: () -> Unit = {},
    private val random: () -> Long = { java.security.SecureRandom().nextLong() },
    private val switches: OsSwitches = object : OsSwitches {},
    /** Where [OsEffect.Launch] reads the installed apps and starts one (null in plain JVM tests: every launch is refused). */
    private val context: Context? = null,
    /** E-9.2-b5: the room's slow loudness (0..1) for the kitchen signal, or null with no meter reading. Numbers only. */
    private val roomLevel: () -> Float? = { null },
) {
    // The slideshow follows its saved setting (rows 2.1/2.2): on by default, off when a person or the web turned it off.
    // The first Tick starts its quiet window (OsMachine.tick); the shell draws its surface from the slide list.
    private val _model = MutableStateFlow(OsModel())
    val model: StateFlow<OsModel> = _model
    private val _aside = MutableStateFlow<Moment?>(null)
    /** The moment of Bob's a person stepped past by navigating: he stays aside until his next one, or a touch on him ([forward]). */
    val aside: StateFlow<Moment?> = _aside

    private val _breath = MutableStateFlow(0L)
    /** When privacy last came on (0: never yet): the screen's edge breathes red once for it. */
    val breath: StateFlow<Long> = _breath

    private val _tour = MutableStateFlow<TourCue?>(null)
    /** Meet Bob's card the rig was last asked to move for ([TourCue]), or null while no tour runs. */
    val tour: StateFlow<TourCue?> = _tour

    private val _glow = MutableStateFlow(0L)
    /**
     * When the walk-up's light was last asked for ([OsEffect.Glow]; 0: never). The shell answers it for [WalkUp.GLOW_MS]:
     * the edge glows and Bob glances up once (E-3.3-c). Never a sound.
     */
    val glow: StateFlow<Long> = _glow

    /** When the walk-up's light goes dark again (0: no glow on); its coming and going light the room, not a person (3.3). */
    private var glowEndsAt = 0L

    /** The box as last reported ([box]), and what only its controller knows ([live]). */
    private var boxSettings: DeviceSettings? = null
    private var lastBox: BoxModel? = null
    private var lastLive: Live? = null
    /**
     * E-9.2-b5: the kitchen signal's last score (0..1), for tests that the room meter reached it; numbers only, never
     * logged. Null until the signal first runs.
     */
    @VisibleForTesting
    internal var lastSceneScore: Double? = null
    private var seeded = false
    private var busy = false
    /** E-35-d2: when the person's last turn ended (null: none, or the socket dropped since), and whether it already said "done" for a timer. */
    private var turnEndedMs: Long? = null
    private var timerAcked = false
    /** [yieldGate] closed a card since the go that [fromControl] or [alertAction] reset it for began. */
    private var yielded = false
    private var moment: Moment? = null
    /** The last timer ring a banner was raised for ([timerDone]): one banner per ring. */
    private var bannered: String? = null
    /** E-35-b: an alert's nudge, after Bob's speech, the stronger of two, urgent and baby again until dismissed. Kind only in the log. */
    private val nudges = NudgeRunner { n -> log("nudge kind=${n.name.lowercase()}"); switches.nudge(n) }
    /**
     * Row 3.3 (E-3.3-b): the one walk-up scorer, fed from the light sensor, the mic's voice activity and a touch on the
     * slideshow. It only ever brightens the screen (the machine's [OsEffect.Glow]) and never makes a sound.
     */
    private val walkUp = WalkUp()
    /** When the box last reported presence (a test seam; 0 before the first walk-up). */
    @VisibleForTesting
    internal var presenceAt = 0L
    /**
     * The alert (id, canonical target) whose Open waits on the gate's card ([alertAction]): its banner goes when that move
     * lands; [on] forgets it whenever the card is gone.
     */
    private var gatedAlert: Pair<String, String>? = null
    /** A slider's move is saved at the next tick, once, not at every whole value its finger passes ([SLIDERS]). */
    private var sliding = false
    private var unsaved: OsSettings? = null
    /** What [OsSwitches.osState] was last told: (guest, the timed do not disturb's end, the personality). */
    private var told: Triple<Boolean, Long?, Personality?>? = null
    /** What [OsSwitches.catalog] was last told about: (the apps on the box, the household's phrase edits, guest mode). */
    private var toldCatalog: Triple<Set<String>, CommandEdits, Boolean>? = null
    /** Whether [OsSwitches.night] was last told night (null: not yet, until the first Tick or the light says). */
    private var toldNight: Triple<Boolean, Boolean, Boolean>? = null

    init {
        on(OsEvent.SettingsLoaded(OsStore.decode(load(), _model.value.settings)))
    }

    /** Every tile, pin, Home and Recents button: reach [target] (a Catalog id) with its [value]. */
    fun go(target: String, value: String? = null, source: Source = Source.TOUCH) {
        if (!seeded) {
            seeded = true
            on(OsEvent.GateSeed(if (driven()) DRIVEN_SEED else random()))
        }
        sliding = target in SLIDERS
        on(OsEvent.Go(target, value, source))
        sliding = false
        yieldGate()
        if (source == Source.SYSTEM) return
        active()
        // A setting is not navigation: it never steps past Bob. Nor is the gate's card (nothing opened yet), nor quick
        // settings opening or closing over him (a line he says meanwhile is still his when it closes).
        if (Catalog.find(target)?.kind != TargetKind.SETTING && target !in OVERLAY && _model.value.gate == null) stepPast()
    }

    /**
     * Row 15.4: someone controls the box from afar ([by], the control channel's checked name) or stopped: the remote
     * notice shows while they do.
     */
    fun remote(by: String?, active: Boolean) =
        on(if (active) OsEvent.RemoteStarted(by ?: ControlDispatcher.SOMEONE) else OsEvent.RemoteEnded)

    /** The remote notice's Stop: the notice goes and the server is told, once (nothing while no session shows). */
    fun stopRemote() {
        if (_model.value.remote == null) return
        person(OsEvent.RemoteEnded)
        switches.remoteStop()
    }

    /** A key on the gate's number pad. The second digit answers; a right answer runs the move that waited. */
    fun gateDigit(digit: Int) {
        val waiting = _model.value.gate
        val pending = gatedAlert
        on(OsEvent.GateDigit(digit))
        active()
        val m = _model.value
        if (waiting != null && m.gate == null && m.unlocked && Catalog.find(waiting.target)?.kind != TargetKind.SETTING) stepPast()
        if (pending != null && m.gate == null && m.unlocked && waiting?.target == pending.second) dismissAlert(pending.first)
    }

    fun gateErase() = person(OsEvent.GateErase)

    /** The Undo banner after an unpin: Undo puts the app back on the dock ([take]), its X lets it go. */
    fun undoUnpin(take: Boolean) = person(OsEvent.UndoUnpin(take))

    /** An alert's banner dismissed by its X or a swipe: it leaves the stack. */
    fun dismissAlert(id: String) = person(OsEvent.DismissAlert(id))

    /**
     * E-11.1-c: a reminder, notice, urgent or baby announce ([Effect.Alert]) raises its banner ([announceAlert]); the banner
     * shows it as notification privacy says (row 19, bannerTitle and bannerBody) and Bob points at it as at any banner.
     * An unknown kind raises none. The log carries the kind only, never the title or the id.
     */
    fun announced(effect: Effect.Alert) {
        val alert = announceAlert(effect) ?: return
        log("alert_in kind=${alert.kind}")
        on(OsEvent.AlertIn(alert))
    }

    /** Test seam: an alert reaching the box as the ring's banner and any other feed's would. */
    @VisibleForTesting
    internal fun alert(alert: Alert) = on(OsEvent.AlertIn(alert))

    /**
     * C-19-k: a tap on an alert's action is a [go] from the box, so the guest and gate rules apply as to any tap; then
     * the banner goes. C-19-q: if the go only opened the gate's card, the banner waits: a right answer ([gateDigit]) lets
     * it go, and a closed card keeps it, so the person can tap Open again. C-19-s: a card that gave way to Bob's moment,
     * or a refused go keeps the banner too. C-19-t: it goes when the move landed, or when its target was already on
     * screen (nothing to change: the tap did its job).
     */
    fun alertAction(id: String) {
        val target = _model.value.alerts.firstOrNull { it.id == id }?.action ?: return
        val before = _model.value
        yielded = false
        go(target, null, Source.TOUCH)
        when {
            _model.value.gate != null -> gatedAlert = id to Catalog.canonical(target)
            outcome(before).let { it == GoOutcome.TAKEN || it == GoOutcome.NOOP } -> dismissAlert(id)
        }
    }

    /** The pad's close key, or a tap beside the card. */
    fun gateClose() = person(OsEvent.GateClose)

    /** A tap on the strip's open padlock. */
    fun lock() = person(OsEvent.Lock)

    /** The confirm card's answer ("Turn privacy off?"): yes carries the waiting move out, no (or a tap beside it) drops it. */
    fun confirm(yes: Boolean) = person(OsEvent.ConfirmAnswer(yes))

    private fun person(event: OsEvent) {
        on(event)
        active()
    }

    /** The ambient feed answered with the household's pending tasks (row 4.1): the list, and the Tasks tile from then on. */
    fun tasks(list: List<`fun`.openbob.box.net.TaskItem>) = on(OsEvent.TasksIn(list))

    /**
     * A mode the server set while Bob was in a turn at this box ([Effect.ModeByVoice], by its wire name): asked for by
     * voice, so the gate may ask first; unlocked, it goes back to the box as any change made here.
     */
    fun modeByVoice(wireMode: String) {
        Mode.ofWire(wireMode)?.let { go("mode", it.value, Source.VOICE) }
    }

    /** The announce strip's time is up for the held voice move (D-37-e); its timer ([holdTimer]) posts it at the hold's end. */
    fun pendingDue(untilMs: Long) = on(OsEvent.PendingDue(untilMs))

    /** The strip's Cancel (D-37-f): the held voice move is dropped and never runs. */
    fun cancelPending() = person(OsEvent.CancelPending)

    /**
     * The announce hold's timer (D-37-e3), until cancelled ([follow] runs it): each armed hold with a new end gets one
     * precise wait, then [OsEvent.PendingDue] for that end. A re-arm, a freeze (Bob busy) or a cancel supersedes the wait;
     * a stale due changes nothing in the machine anyway.
     */
    internal suspend fun holdTimer() {
        _model.map { it.pending?.takeIf { p -> p.armed }?.untilMs }.distinctUntilChanged().collectLatest { until ->
            if (until == null) return@collectLatest
            // On the machine's own clock ([now]): wait out what is left, so the due is never early past its slack.
            while (now() < until) delay(until - now())
            pendingDue(until)
        }
    }

    /**
     * The web changed a Bob OS setting ([BoxController.osControl]): the owner from afar, so a remote move (never gated, and
     * through to a guest's box), each the same target a person reaches:
     * - mic off only ever turns it off: a mic is turned back on at the box, never from afar (`false` changes nothing);
     * - Silent on (never over Mic off: Silent would open the mic the household shut) or off (back to the wire's mode);
     * - do not disturb's end ([dndUntilMs], epoch ms; 0 for the wire's null, no end): a timed end is kept exactly, and no end
     *   with [dnd] on is do not disturb with no end, with it off none at all;
     * - [notificationPrivacy] (how much a banner shows) is applied and saved; null leaves it as it is;
     * - [personality] (how Bob talks and moves) is applied, saved and reported; null leaves it as it is;
     * - [voiceCommands] replace the live ones (never saved); null leaves them as they are.
     */
    fun fromWeb(
        micOff: Boolean?, silent: Boolean?, dndUntilMs: Long?, dnd: Boolean? = null, notificationPrivacy: NotificationPrivacy? = null,
        personality: Personality? = null, ambient: Server.Ambient? = null, ambientPhotos: Server.AmbientPhotos? = null,
        voiceCommands: VoiceCommands? = null,
    ) {
        notificationPrivacy?.let { on(OsEvent.NotificationPrivacySet(it)) }
        voiceCommands?.let { on(OsEvent.VoiceCommandsSet(it)) }
        personality?.let { on(OsEvent.PersonalitySet(it)) }
        if (ambient != null || ambientPhotos != null) {
            val a = _model.value.ambient
            val next = ambient?.let {
                a.copy(enabled = it.enabled, startAfterMs = it.startAfterS * 1_000L, slideMs = it.slideS * 1_000L, kinds = it.kinds)
            } ?: a
            on(OsEvent.AmbientSet(next.copy(photos = ambientPhotos ?: next.photos)))
        }
        if (micOff == true) go("qs:mic", "off", Source.REMOTE)
        val m = _model.value
        when (silent) {
            true -> if (m.mode != Mode.SILENT && m.mode != Mode.MIC_OFF) go("mode", Mode.SILENT.value, Source.REMOTE)
            false -> if (m.mode == Mode.SILENT) go("mode", (Mode.ofWire(m.wireMode) ?: Mode.HANDS_FREE).value, Source.REMOTE)
            null -> Unit
        }
        when {
            dndUntilMs == null -> Unit
            dndUntilMs > 0 -> go("dnd", "@$dndUntilMs", Source.REMOTE)
            dnd == false -> go("dnd", "off", Source.REMOTE)
            dnd == true || _model.value.dnd -> go("dnd", "on", Source.REMOTE)
        }
    }

    /**
     * The server's ui command (device_ui, [Effect.OsUi]): a voice move, so the guest rule, the gate and the confirm card
     * apply as to anything said at the box. Without [confirm], for the target the confirm card waits on, it is the person's
     * yes (device_ui confirmed).
     */
    fun fromServer(target: String, value: String?, confirm: Boolean): VoiceVerdict {
        val before = _model.value
        yielded = false
        if (!confirm && before.confirm?.target == Catalog.canonical(target)) confirm(true) else go(target, value, Source.VOICE)
        val held = _model.value.pending.let { it != null && it != before.pending }
        val outcome = outcome(before).let { if (it == GoOutcome.TAKEN && held) GoOutcome.ANNOUNCED else it }
        val line = when (outcome) {
            GoOutcome.REFUSED -> _model.value.lastRefusal
            // Only the gate's card needs a grown-up; a confirm card alone is anyone's tap (D-24.1-h).
            GoOutcome.ASKED -> if (_model.value.gate != null) OsMachine.SAY_GROWN_UP else OsMachine.SAY_ASKED
            GoOutcome.BUSY -> OsMachine.SAY_BUSY
            GoOutcome.TAKEN, GoOutcome.NOOP, GoOutcome.ANNOUNCED -> null
        }
        return VoiceVerdict(target, outcome, line)
    }

    /**
     * The control channel's go (Home, Back, open an app from the web or phone; control/ControlDispatcher.kt): unconfirmed,
     * so [Source.CONTROL] holds it to the box's rules: the gate, the guest lock, and the confirm card for a risky target.
     */
    fun fromControl(target: String, value: String?): GoOutcome {
        // Only a target the box names on the wire (defence in depth: the dispatcher checked it too).
        val t = Catalog.named(target) ?: return GoOutcome.REFUSED
        val before = _model.value
        // A card a person may be answering stays as it is (security review F4): not taken, so busy.
        if (OsMachine.cardHeldFrom(before, Source.CONTROL)) return GoOutcome.BUSY
        yielded = false
        if (t.id == Catalog.BACK) back(Source.CONTROL) else go(t.id, value, Source.CONTROL)
        return outcome(before)
    }

    /** What the go since [before] (with [yielded] reset at its start) did, as the person or the control channel sees it. */
    private fun outcome(before: OsModel): GoOutcome {
        val after = _model.value
        return when {
            after.lastRefusal != null -> GoOutcome.REFUSED
            // The card this go raised gave way to Bob's moment at once: it was not taken.
            yielded -> GoOutcome.BUSY
            after.gate != null || after.confirm != null -> GoOutcome.ASKED
            // The gate's first seed and the quiet minutes' restart are no change the person sees.
            after.copy(gateSeed = before.gateSeed, lastTouchMs = before.lastTouchMs) == before -> GoOutcome.NOOP
            else -> GoOutcome.TAKEN
        }
    }

    /** A tap on the slideshow: the first pauses it and brings the chrome back, the next leaves it (OsMachine). */
    fun touched() {
        on(OsEvent.Touched)
        // A finger on the show is a person there (row 3.3): the touch signal, after the tap's own pause.
        if (walkUp.touch(now())) present()
    }

    /** The Back chevron (and the system's Back). */
    fun back(source: Source = Source.TOUCH) {
        val before = _model.value
        on(OsEvent.Back(source))
        if (source == Source.SYSTEM) return
        active()
        // Only a Back that moved something is a step past Bob: at home it goes nowhere, and one that only closed the gate's
        // card, a confirm or quick settings left the screen where it was.
        if (_model.value.stack != before.stack) stepPast()
    }

    /** A card closed in Recents. */
    fun closeRecent(app: String) {
        on(OsEvent.CloseRecent(app))
        active()
        stepPast()
    }

    /**
     * A touch on Bob brings him forward: whatever was stepped past is his again. Without it a moment whose key never
     * changes (the pairing code, the link down, a needed update) would stay hidden for good after one tap on the dock.
     */
    fun forward() {
        _aside.value = null
    }

    /** About once a second, with the local minute of the day; a slider's last value is saved here. */
    fun tick(localMinuteOfDay: Int) {
        // The walk-up's glow is ending (its light leaves the room): a second early, so the 2 s self-light window covers the
        // exact end the shell draws; not a person either (row 3.3).
        if (glowEndsAt != 0L && now() >= glowEndsAt - GLOW_END_GUARD_MS) {
            glowEndsAt = 0
            screenLightChanged()
        }
        val minuteWas = _model.value.minute
        on(OsEvent.Tick(localMinuteOfDay))
        unsaved?.let { unsaved = null; save(OsStore.encode(it)) }
        // E-9.2-b3: the kitchen signal runs on the minute's turn, never on the second's (no clock of its own).
        if (_model.value.minute != minuteWas) sceneSignal()
    }

    /**
     * E-9.2-b3: the kitchen signal's call now, from the box's timers ([lastBox]), the machine's clock ([now]), its own
     * memory ([OsModel.sceneMemory]) and the room meter ([roomLevel], E-9.2-b5: the mic stream's slow level, null with
     * none). [SceneCall.Auto] goes through [go] as a system scene switch, so the machine's unpinned rule holds and a
     * pinned scene is never moved; [SceneCall.Suggest] puts the chip up ([OsModel.sceneSuggest]); [SceneCall.None] takes
     * a stale chip down.
     */
    private fun sceneSignal() {
        // E-9.2-d: a call holds the scene. A saved automatic Call scene (a restart mid-call) also holds until a real
        // non-call signal arrives: the kitchen AUTO or a suggestion must never lift the call's DND.
        if (_model.value.inCall || _model.value.scene == OsMachine.CALL) return
        val m = _model.value
        val at = now()
        val zone = ZoneId.systemDefault()
        val timers = lastBox?.timers.orEmpty()
        val room = roomLevel()
        // E-9.2-b5: the number the signal scored, for the tests (numbers only, never logged).
        lastSceneScore = KitchenSignal.score(timers, at, Instant.ofEpochMilli(at).atZone(zone).hour, room)
        val call = KitchenSignal.call(timers, at, zone, room, m.sceneMemory, m.scene, m.sceneManual)
        when (call) {
            is SceneCall.Auto -> {
                log("scene signal auto scene=${call.scene}")
                go("scene", call.scene, Source.SYSTEM)
            }
            is SceneCall.Suggest -> on(OsEvent.SceneSuggest(call.scene))
            SceneCall.None -> on(OsEvent.SceneSuggest(null))
        }
    }

    /**
     * The scene before a real call took it over ([call]), given back when the call ends. In memory only: a restart
     * during a call restarts in the Call scene (its DND is saved), and the end of the call returns to the default scene.
     */
    private var sceneBeforeCall: String? = null

    /**
     * E-9.2-d: a real call (the accessibility service's coarse signal, never a package name) puts the Call scene on
     * through the system scene path: the same switch as an automatic scene, so the person's pin is never moved and the
     * Call scene's DND rule (E-9.1-f) applies. When the call ends the scene before it comes back. The switch is immediate
     * even in a turn: it changes the layout and the alerts' sound, never the turn's words.
     */
    fun call(active: Boolean) {
        val m = _model.value
        if (active) {
            // One call has one signal: a re-emitted CALL (a service rebind) never re-enters the scene after a person
            // deliberately left it, and a second call only matters after a real non-call signal cleared the fact.
            if (m.inCall) return
            on(OsEvent.Call(true))
            if (m.sceneManual || m.scene == OsMachine.CALL) return
            sceneBeforeCall = m.scene
            go("scene", OsMachine.CALL, Source.SYSTEM)
            return
        }
        on(OsEvent.Call(false))
        // A Call scene the box woke up in (an automatic one: a person's is pinned) has no remembered scene: the default
        // comes back, so a restart mid-call never leaves the box in the Call scene for good. A selfie that started before
        // the call and ended during it is not restored as a scene with no selfie: the scene before the selfie comes back.
        val remembered = sceneBeforeCall
        val back = if (remembered == OsMachine.SELFIE && lastBox?.selfie?.shown != true) {
            _model.value.sceneBeforeSelfie ?: Catalog.SCENES.first()
        } else {
            remembered ?: Catalog.SCENES.first()
        }
        sceneBeforeCall = null
        if (m.sceneManual || m.scene != OsMachine.CALL) return
        go("scene", back, Source.SYSTEM)
    }

    /**
     * E-9.2-b3/b4: the suggestion chip's answer. Yes takes the scene as a person's own pick (it pins, like any tap);
     * "Not now" drops the chip and quiets that scene until the evening ends (`Scenes.notNow`, E-9.2-b4), so the signal
     * neither offers it nor auto-switches it again tonight. With no chip up, nothing happens.
     */
    fun sceneSuggestAnswer(accept: Boolean) {
        val scene = _model.value.sceneSuggest ?: return
        if (accept) go("scene", scene) else person(OsEvent.SceneSnooze(scene, ZoneId.systemDefault()))
    }

    /**
     * What the box reports, whenever its model changes: his turn (Bob is busy), his settings as the wire has them, and his
     * moment, which ends a step past the one before it.
     */
    fun box(box: BoxModel) {
        val turn = box.screen.turnInProgress
        if (turn != busy) {
            busy = turn
            if (turn) timerAcked = false
            turnEndedMs = if (turn) null else now()
            on(OsEvent.BobBusy(turn))
        }
        // Row 2.1 (E-2.1-d): the slideshow is the box's resting face: it waits while Bob shows a turn's card, a pairing
        // code or the link's loss. Already showing, it keeps playing (offline, its photos are the cache's).
        val resting = box.screen == Screen.Ready
        if (resting != _model.value.resting) on(OsEvent.Resting(resting))
        if (box.settings != boxSettings) {
            boxSettings = box.settings
            // Muted, Bob is at 0 whatever the stored volume: the slider shows it, and any tap on it unmutes.
            on(OsEvent.BoxSettingsChanged(if (box.settings.muted) 0 else box.settings.volume, box.settings.mode.wire, box.settings.dnd))
        }
        // Whether this socket's server keeps guests private: unknown until a welcome says.
        val guarded = if (box.welcomed) box.osSettings else null
        if (guarded != _model.value.guestServer) on(OsEvent.GuestServer(guarded))
        // Meet Bob (plan section 34): a fresh device token (the box paired again) un-seens the tour, and the first welcome
        // after one — the rising edge where a box that holds a token learns it is paired and reachable — runs it. Both
        // are edges of what the box reports, so a restart on the token it already had neither clears `seen` nor tours,
        // and a legacy session with no device token (never paired) tours nothing.
        val was = lastBox
        if (was != null && !was.hasToken && box.hasToken) on(OsEvent.FreshToken)
        if (box.welcomed && box.hasToken && (was == null || !was.welcomed)) on(OsEvent.Welcomed)
        // E-35-d: the turn just failed (the box's kind error, never set on a restore).
        if (box.screen is Screen.Error && lastBox?.screen !is Screen.Error) on(OsEvent.TurnFailed)
        // E-9.1-f: a selfie in progress (any stage but PENDING, so from the moment Bob is free to take it) is the Selfie scene.
        val selfie = box.selfie?.stage?.let { it != SelfieStage.PENDING } == true
        if (selfie != (lastBox?.selfie?.stage?.let { it != SelfieStage.PENDING } == true)) on(OsEvent.SelfieShown(selfie))
        timerSet(box)
        timerStopped(lastBox?.ringing, box)
        timerDone(box.ringing)
        moment = box.moment()
        if (_aside.value != null && _aside.value != moment) _aside.value = null
        val timersChanged = box.timers != lastBox?.timers
        lastBox = box
        // E-9.2-b3: the timers are half of the kitchen signal, so a change in them calls it at once.
        if (timersChanged) sceneSignal()
        stepNudges()
        yieldGate()
    }

    private fun stepNudges() = nudges.step(now(), lastBox?.screen == Screen.Speaking) { k -> _model.value.alerts.any { it.kind == k } }

    /**
     * E-35-d2: a new timer chip during the person's own turn, or just after it, is one they asked for: "done", once per turn.
     * A lost socket closes the window, so a restore after reconnect (or a timer from elsewhere) never chimes.
     */
    private fun timerSet(box: BoxModel) {
        if (!box.welcomed) turnEndedMs = null
        val was = lastBox?.takeIf { it.welcomed } ?: return
        val ours = busy || turnEndedMs?.let { now() - it < TIMER_SET_GRACE_MS } == true
        if (timerAcked || !ours || box.timers.all { t -> was.timers.any { it.id == t.id } }) return
        timerAcked = true
        on(OsEvent.TimerSet)
    }

    /**
     * A timer that began ringing raises its banner once (C-19-l): the ring and its sound stay the box's own, and OsMachine's
     * banner rules (night calm, urgency, notification privacy) decide what shows. An alarm raises none.
     */
    private fun timerDone(ring: Ring?) {
        if (ring == null || ring.kind != "timer" || ring.announceId == bannered) return
        bannered = ring.announceId
        on(OsEvent.AlertIn(Alert(id = "timer:${ring.announceId}", kind = AlertKind.TIMER, title = ring.title, body = ringLabel(ring))))
    }

    /**
     * A timer ring the person stopped (tap, Stop, wake word) takes its banner with it (C-19-m): no stale clutter. One that
     * rang out with nobody there keeps it, so whoever comes back sees the timer finished.
     */
    private fun timerStopped(was: Ring?, box: BoxModel) {
        if (was == null || was.kind != "timer" || box.ringing?.announceId == was.announceId) return
        val action = box.rang.lastOrNull { it.first == was.announceId }?.second
        if (action == AnnounceAction.DISMISSED) on(OsEvent.DismissAlert("timer:${was.announceId}"))
    }

    /** What only the box's controller knows: the update that waits, the night's calm, a blank screen, a dark room. */
    fun live(live: Live) {
        val was = lastLive
        lastLive = live
        // The light sensor's dark room is half of Bob OS's night (the schedule the other); no sensor is never dark.
        val dark = live.dark == true
        if (dark != _model.value.dark) on(OsEvent.Dark(dark))
        // Row 3.3 (E-3.3-b): the window's own backlight came down or up (the night's calm, do not disturb at rest, a
        // blank screen; quick settings and the glow report themselves): the room follows within a frame, not a person.
        if (was != null && (live.calm != was.calm || live.idle != was.idle || live.blank != was.blank)) screenLightChanged()
        // Someone walked up, from a jump in the light, a voice in the room or a touch on the show. With the defaults a touch
        // is enough alone, while a light jump alone (the cat) and voice alone (the TV) take both. The glow only ever
        // brightens: no [OsEffect.Say], [OsEffect.PlayNudge] or chime comes of a presence.
        var walked = false
        live.lux?.takeIf { it != was?.lux }?.let { walked = walkUp.lux(it, now()) || walked }
        // A closed stream reports 0 (closeMic), which is no voice heard: only a fresh reading is one.
        live.speechAt.takeIf { it != 0L && it != was?.speechAt }?.let { walked = walkUp.voice(now()) || walked }
        if (walked) present()
        yieldGate()
    }

    /** Someone is there ([WalkUp] said so): one [OsEvent.Presence], and nothing else (the machine glows at ambient or night). */
    private fun present() {
        presenceAt = now()
        on(OsEvent.Presence)
    }

    /**
     * The screen lit or dimmed itself (quick settings' slider, the night's calm): the room's light follows within a frame,
     * so the walk-up must not read it as a person. [WalkUp.brightnessChanged] ignores those readings and takes the last
     * one as its new baseline.
     */
    private fun screenLightChanged() = walkUp.brightnessChanged(now())

    /**
     * One of Bob's moments has the screen, as [fun.openbob.box.ui.BoxView] shows it: a ring or the selfie (they hold the
     * floor), or the update's card. The gate's card closes under them; a ring still stops at one tap, with no sum.
     */
    private fun taken(): Boolean {
        val box = lastBox ?: return false
        if (box.moment()?.holds == true) return true
        val live = lastLive ?: return false
        return updateFor(live.update, box.screen, selfie = false, blank = live.blank, calm = live.calm, ringing = false) != null
    }

    /** Bob's moment takes the screen: the gate's card, quick settings and a waiting confirm all make way. */
    private fun yieldGate() {
        if (!taken()) return
        val m = _model.value
        if (m.gate != null || m.confirm != null) yielded = true
        if (m.gate != null) on(OsEvent.GateClose)
        if (m.confirm != null) on(OsEvent.ConfirmAnswer(false))
        if (m.quickSettings) on(OsEvent.Go("qs:close", null, Source.SYSTEM))
    }

    /**
     * The debug driver's `os` command, as a person's tap: `go <target> [value]` (also `go:<target>`) or `back`. Null when
     * it was taken, else why not (an unknown command or target, or the kind line the machine refused it with).
     */
    fun command(text: String): String? {
        val command = text.trim()
        if (command == Catalog.BACK) {
            back()
            return null
        }
        val match = GO.matchEntire(command) ?: return "unknown os command $command: go <target> [value] or back"
        val target = match.groupValues[1]
        if (Catalog.find(target) == null) return "unknown target $target"
        go(target, match.groupValues[2].ifEmpty { null })
        return _model.value.lastRefusal
    }

    /**
     * Follows the box until cancelled (while Bob's screen is started): [box] for every change of its model, [live] for
     * what its controller knows, and a tick a second. A debug build's driver reaches the shell through it meanwhile ([DebugBus.os]).
     */
    suspend fun follow(models: StateFlow<BoxModel>, lives: StateFlow<Live>? = null): Unit = coroutineScope {
        val driver: (String) -> String? = ::command
        if (BuildConfig.DEBUG) DebugBus.os = driver
        try {
            launch { models.collect { box(it) } }
            if (lives != null) launch { lives.collect { live(it) } }
            launch { holdTimer() }
            while (true) {
                val c = Calendar.getInstance()
                tick(c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE))
                delay(TICK_MS)
            }
        } finally {
            if (DebugBus.os === driver) DebugBus.os = null
        }
    }

    private fun on(event: OsEvent) {
        val was = _model.value
        val step = OsMachine.step(was, event, now())
        _model.value = step.model
        // A do not disturb that came or went dims (or gives back) the screen at rest (WindowBrightness): not a person (row 3.3).
        if (step.model.dnd != was.dnd) screenLightChanged()
        // C-19-r: the card gone by any route (answer, close, Back, Bob busy, time up) ends the banner's wait, in one place.
        if (step.model.gate == null) gatedAlert = null
        switches.together {
            step.effects.forEach(::run)
            stepNudges()
            val state = Triple(step.model.guest != null, step.model.dndUntilMs.takeIf { it in 1 until Long.MAX_VALUE }, step.model.personality)
            if (state != told) {
                told = state
                switches.osState(state.first, state.second, state.third)
            }
            // The first night or day once the clock (or the light) has said, then every change (NightVolume).
            if (toldNight != null || step.model.minute >= 0 || step.model.dark) tellNight(step.model)
            // The web's voice commands count too (D-25.2-c): a change re-sends ui_catalog, held inside its limit.
            val reach = Triple(step.model.enabledApps, step.model.voiceEdits, step.model.guest != null)
            if (reach != toldCatalog) {
                toldCatalog = reach
                val (commands, dropped) = Catalog.fitTargets(reach.first, reach.second, reach.third)
                if (dropped > 0) log("ui_catalog aliases dropped=$dropped") // a count only, never a phrase
                switches.catalog(Catalog.wire(commands))
                // The box's own recogniser (D-7.4) gets the same list, so it acts on exactly what the server was offered.
                switches.commands(commands)
            }
        }
        // A moment that stays is the home's own face, however home was reached: the padlock and the end of the unlock send
        // an open Settings home too, and the pairing code must be there.
        if (_aside.value?.stays == true && step.model.top == Surface.Home) _aside.value = null
        // Meet Bob's move belongs to the card up: with the tour over (or dropped by a fresh token) nothing asks him to point.
        if (step.model.meetBob == null) _tour.value = null
    }

    /** [quiet] is the cap's (a [OsEffect.NightVolume]'s own); the hush is the nudges' ([OsModel.hushed]), never less quiet. */
    private fun tellNight(m: OsModel, quiet: Boolean = m.quietNow) {
        val state = Triple(quiet, m.nightNow, m.hushed || quiet)
        if (state == toldNight) return
        toldNight = state
        switches.night(OsMachine.NIGHT_VOLUME_CAP.takeIf { quiet }, state.second, state.third)
        // The night's calm dims the screen (and the day gives it back): the room's light follows, not a person (row 3.3).
        screenLightChanged()
    }

    /** A person navigated: they step past Bob's moment, unless it holds the floor. */
    private fun stepPast() {
        val m = moment ?: return
        if (m.holds) return
        // One that stays is the home's own face: going home (the dock's Home, Back to it) brings it back.
        _aside.value = if (m.stays && _model.value.top == Surface.Home) null else m
    }

    internal fun run(effect: OsEffect) {
        when (effect) {
            is OsEffect.SetVolume -> setBox(effect.v, null, null)
            is OsEffect.ApplyBoxSettings -> setBox(null, effect.wireMode, effect.dnd)
            is OsEffect.Persist -> when {
                driven() -> Unit
                sliding -> unsaved = effect.settings
                else -> {
                    unsaved = null
                    save(OsStore.encode(effect.settings))
                }
            }
            OsEffect.OpenPortalSettings -> openPortal()
            is OsEffect.SetMic -> switches.mic(effect.on)
            is OsEffect.SetCameraAllowed -> switches.camera(effect.on)
            is OsEffect.SetSilent -> switches.silent(effect.on)
            is OsEffect.SetBrightness -> {
                switches.brightness(effect.percent)
                // The screen's own light is not a person walking up (row 3.3).
                screenLightChanged()
            }
            is OsEffect.Say -> {
                // Bedtime's lines get one journal line each: the event only, never the words.
                BEDTIME_SAYS[effect.text]?.let { log("bedtime say=$it") }
                switches.say(effect.text)
            }
            OsEffect.OpenWifi -> switches.openWifi()
            OsEffect.VolumeTick -> switches.tick()
            OsEffect.PrivacyBreath -> _breath.value = now()
            is OsEffect.NightVolume -> tellNight(_model.value, quiet = effect.cap != null)
            is OsEffect.DeletePhoto -> switches.deletePhoto(effect.id)
            is OsEffect.Launch -> launch(effect.pkg)
            is OsEffect.PlayNudge -> nudges.due(effect.kind)
            is OsEffect.PlayAck -> nudges.ack(effect.nudge)
            is OsEffect.HearNudge -> switches.nudge(effect.nudge)
            // Meet Bob's move for the card just up: the screen plays it on Bob (E-34-c).
            is OsEffect.TourMove -> _tour.value = TourCue(effect.card, now())
            // The walk-up's light (E-3.3-c): the edge answers in the info tone and Bob glances up, once. Its own light
            // changes the room: the walk-up must not read it back as a person (row 3.3), at its start or at its end.
            is OsEffect.Glow -> {
                _glow.value = now()
                glowEndsAt = now() + WalkUp.GLOW_MS
                screenLightChanged()
            }
        }
    }

    /**
     * Row 40.1 (D-40.1-b): the package of Bob's last [OsEffect.Launch], in memory only (gone after a reboot), for
     * [fun.openbob.box.os.BackToBob]. [resumed] clears it whenever Bob is in front again.
     */
    var launched: String? = null
        private set

    /**
     * D-40.3-h: an app Bob launched was left with Bob in front again, so it may sit in picture-in-picture over his
     * bottom-right corner (Chrome does from full-screen video). Bob cannot see another app's pinned stack on API 29 without
     * special permissions, so once that has happened the dock keeps the corner clear ([fun.openbob.box.ui.os.components.dockEndDp])
     * until Bob next opens an app himself or the box boots afresh: Recents moves left, never hidden. D-40.3-h2: kept in
     * the box's prefs with this boot's count ([KEY_PIP_BOOT]), so a restart of Bob keeps it and a reboot drops it.
     * D-40.3-h3: only when the app left can go into picture-in-picture at all ([canPip]), so daily use keeps the plain dock.
     */
    private val _pipCorner = MutableStateFlow(pipBoot().let { it != null && it == bootCount() })
    val pipCorner: StateFlow<Boolean> = _pipCorner

    /** Bob is in front again: the launch is over, so a later stop (a Meta panel, the screensaver) shows no button. */
    fun resumed() {
        launched?.let { if (canPip(it)) setPipCorner(true) }
        launched = null
    }

    /**
     * D-40.3-h3: whether one of [pkg]'s activities declares picture-in-picture (`android:supportsPictureInPicture`), read
     * from the public [android.content.pm.ActivityInfo.flags] with no reflection. The bit is ActivityInfo's hidden
     * FLAG_SUPPORTS_PICTURE_IN_PICTURE (0x400000, unchanged since API 24); the system's own PiP settings list reads the same
     * bit. Unknown (no context, package gone, no activities): false, so no corner.
     */
    private fun canPip(pkg: String): Boolean = try {
        context?.packageManager?.getPackageInfo(pkg, PackageManager.GET_ACTIVITIES)?.activities
            ?.any { it.flags and FLAG_SUPPORTS_PIP != 0 } == true
    } catch (e: PackageManager.NameNotFoundException) {
        false
    }

    private fun prefs() = context?.getSharedPreferences(BoxController.PREFS, Context.MODE_PRIVATE)
    /** This boot's count; null when unknown (missing or 0), and then nothing is persisted. */
    private fun bootCount(): Int? =
        context?.let { Settings.Global.getInt(it.contentResolver, Settings.Global.BOOT_COUNT, 0) }?.takeIf { it != 0 }
    private fun pipBoot(): Int? = prefs()?.takeIf { it.contains(KEY_PIP_BOOT) }?.getInt(KEY_PIP_BOOT, 0)

    private fun setPipCorner(on: Boolean) {
        _pipCorner.value = on
        val boot = bootCount()
        prefs()?.edit()?.apply { if (on && boot != null) putInt(KEY_PIP_BOOT, boot) else remove(KEY_PIP_BOOT) }?.apply()
    }

    /**
     * Start [pkg]'s launch intent in a new task, only when InstalledApps lists it: the server or the model can never reach
     * another component. Refused, or gone since the list was read: one log line with the package name alone (or "invalid"
     * for something that is not one), nothing starts and Bob stays in front.
     */
    private fun launch(pkg: String) {
        val ctx = context
        val pm = ctx?.packageManager
        if (pm == null || InstalledApps.list(pm).none { it.pkg == pkg }) {
            log("os launch refused pkg=${if (PACKAGE.matches(pkg)) pkg else "invalid"}")
            return
        }
        val intent = pm.getLaunchIntentForPackage(pkg) ?: return log("os launch missing pkg=$pkg")
        try {
            ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            launched = pkg
            // Bob opened an app himself: the old corner is gone; his return sets it again (D-40.3-h2).
            setPipCorner(false)
        } catch (e: RuntimeException) {
            // ActivityNotFoundException or SecurityException: uninstalled or disabled between the list and the start.
            log("os launch missing pkg=$pkg")
        }
    }

    companion object {
        /** An Android package name, the only thing [launch] ever logs of what it was asked. */
        private val PACKAGE = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
        /** Bob OS's settings line in the box's settings store (the prefs BoxController keeps Bob's own in). */
        const val KEY_SETTINGS = "os_settings"
        /** D-40.3-h2: the boot count when the PiP corner was set; absent or another boot's: no corner. */
        const val KEY_PIP_BOOT = "os_pip_corner_boot"
        /** ActivityInfo.FLAG_SUPPORTS_PICTURE_IN_PICTURE (hidden on API 29): the manifest's supportsPictureInPicture. */
        @VisibleForTesting internal const val FLAG_SUPPORTS_PIP = 0x400000
        /** A driven run's gate seed (portal:shots, the link off): its sums are the same every run, so a scenario can answer them. */
        const val DRIVEN_SEED = 7L
        private const val TICK_MS = 1_000L
        /** How early a tick guards the walk-up's glow going dark: the self-light window then covers the exact end (row 3.3). */
        private const val GLOW_END_GUARD_MS = 1_000L
        /** E-35-d2: how long past the person's turn a new timer chip still counts as theirs (timers_state can trail playback). */
        private const val TIMER_SET_GRACE_MS = 3_000L
        /** Bedtime's two lines and the word the journal logs for each (`bedtime say=goodnight`). */
        private val BEDTIME_SAYS = mapOf(OsMachine.SAY_GOODNIGHT to "goodnight", OsMachine.SAY_MORNING to "morning")
        /** Quick settings opening and closing: over Bob, never a step past him. */
        // Moves that only answer or open a card over Bob, never a place to go: none of them steps past him. The "Who's
        // this?" picker's own moves (row 26.1) are one of these, so picking a name never hides the turn under it.
        private val OVERLAY = setOf("qs", "qs:close", OsMachine.WHO_PICK, OsMachine.WHO_CLOSE,
            OsMachine.WHO_ADD, OsMachine.FORGET_PEOPLE)
        /** The sliders: a drag passes many whole values. (The volume is the box's own setting: OsStore keeps none of it.) */
        private val SLIDERS = setOf("qs:brightness", "qs:volume")
        private val GO = Regex("go[: ]\\s*(\\S+)(?:\\s+(.+))?")
    }
}

/**
 * The banner for an announce (E-11.1-c): reminder and notice are INFO, urgent URGENT, baby BABY; any other kind (a timer
 * rings and banners itself) is null. The announce's title is the banner's own title, shown only under FULL privacy; under
 * PRIVATE and AUTO the banner says the kind's word and line instead (row 19). No body: the title is all an announce sends.
 */
internal fun announceAlert(effect: Effect.Alert): Alert? {
    val kind = when (effect.kind) {
        "reminder", "notice" -> AlertKind.INFO
        "urgent" -> AlertKind.URGENT
        "baby" -> AlertKind.BABY
        else -> return null
    }
    return Alert(id = "announce:${effect.announceId}", kind = kind, title = effect.title)
}
