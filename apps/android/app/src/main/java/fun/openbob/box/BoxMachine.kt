package `fun`.openbob.box

import `fun`.openbob.box.audio.Barge
import `fun`.openbob.box.audio.PictureAsk
import `fun`.openbob.box.control.BoxUse
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.wire.AnnounceAction
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.OsReport
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import `fun`.openbob.box.ui.Speech
import `fun`.openbob.box.ui.heardShown
import `fun`.openbob.box.ui.timerName
import java.lang.reflect.Modifier

/** What the screen shows: the device states of design/bob/tokens.json. */
sealed interface Screen {
    data object Connecting : Screen
    data class Offline(val retryAtMs: Long) : Screen
    /** [expiresAtMs] 0 while no code is shown. */
    data class Pairing(val userCode: String?, val verificationUri: String?, val expiresAtMs: Long = 0) : Screen
    data object Ready : Screen
    data object Listening : Screen
    data object Thinking : Screen
    data object Speaking : Screen
    /**
     * The follow-up window ([FollowUp]): Bob has answered a voice turn and listens on without the wake word until
     * [untilMs]. A tapped turn has none: Bob goes straight back to Ready.
     */
    data class Reply(val untilMs: Long) : Screen
    data class Error(val code: String, val untilMs: Long) : Screen
    data object UpdateRequired : Screen
}

/**
 * Bob is in the middle of a turn. A change of mode or do not disturb waits these out ([BoxMachine]'s held settings), the
 * update's card too. Bob OS's dock and its Settings app stay reachable in every state (offline and unpaired too), so a
 * Bob-as-HOME Portal that loses its Wi-Fi is never locked out of Portal settings.
 */
val Screen.turnInProgress: Boolean
    get() = this == Screen.Listening || this == Screen.Thinking || this == Screen.Speaking

/** Bob is free: at Ready, in the follow-up window, or showing an error. A tap or the wake word starts a turn. */
val Screen.atRest: Boolean
    get() = this == Screen.Ready || this is Screen.Reply || this is Screen.Error

/**
 * Row 27.1: what the control service needs to know of Bob's screen for the overnight install window (it lives in
 * `:control` and cannot see a turn, a guest, a ring or a selfie). A call is added by the control service itself, which
 * reads the audio mode. A follow-up window and a pairing code count as a turn: Bob is listening, or someone is pairing.
 */
fun BoxModel.installUse(): BoxUse = BoxUse(
    turn = screen.turnInProgress || screen is Screen.Reply || screen is Screen.Pairing,
    guest = guest,
    ringing = rings.isNotEmpty(),
    selfie = selfie != null,
)

enum class Pose { HELPER, CURIOUS, THOUGHTFUL, PLAYFUL }

data class TimerChip(val id: String, val kind: String, val label: String, val firesAtMs: Long) {
    /** The person's name for it prints only as its length ([chars]): no field name or reflection involved. */
    override fun toString(): String = "TimerChip(id=$id, kind=$kind, label=${chars(label)}, firesAtMs=$firesAtMs)"
}

/** The person's words or Bob's as only their length, for anything that may be logged; a non-string prints as is. */
internal fun chars(v: Any?): String = (v as? String)?.let { "<${it.length} chars>" } ?: "$v"

/**
 * A timer or alarm that went off (announce with ring, apps/api/src/workflows/workflow-timer-ring.ts): the first of
 * [BoxModel.rings] rings from [startedAtMs] once Bob is free; until then it waits with 0, and one still waiting at
 * [expiresAtMs] (0: never) never rings.
 */
data class Ring(val announceId: String, val kind: String, val title: String, val startedAtMs: Long = 0, val expiresAtMs: Long = 0) {
    /** The title may be the person's name for it: only its length prints ([chars]). */
    override fun toString(): String =
        "Ring(announceId=$announceId, kind=$kind, title=${chars(title)}, startedAtMs=$startedAtMs, expiresAtMs=$expiresAtMs)"

    /** The person's name for it, or null: the server titles an unnamed timer "Timer" and an unnamed alarm "Alarm". */
    val label: String?
        get() = title.trim().takeUnless { it.isEmpty() || it.equals("timer", ignoreCase = true) || it.equals(kind, ignoreCase = true) }
}

/** The ringing card's label: "Pasta timer done", "Timer done"; an alarm by its name, "Gym alarm", "Alarm". */
internal fun ringLabel(ring: Ring): String = timerName(ring.label, ring.kind).let { if (ring.kind == "timer") "$it done" else it }

data class SceneCard(val scene: String, val label: String?, val value: Long?, val untilMs: Long) {
    override fun toString(): String = "SceneCard(scene=$scene, label=${chars(label)}, value=$value, untilMs=$untilMs)"
}

/**
 * A picture the server cleared (row 42.1), full screen from its first frame for [seconds] (then [untilMs]), or until a
 * tap or Back. Before that frame [untilMs] is the fetch's cap ([seconds] + [FETCH_GRACE_MS]): a fetch that never lands
 * closes as picture_failed. Only [id] reaches the network (Bob's own picture route); [caption] and [source] are words
 * for the screen, so only their lengths print. [shown] once its first frame drew.
 */
data class PictureShow(val id: String, val caption: String, val source: String, val layout: Server.Picture.Layout,
    val receivedAtMs: Long, val untilMs: Long, val shown: Boolean, val seconds: Int) {
    override fun toString(): String = "PictureShow(id=$id, caption=${chars(caption)}, source=${chars(source)}, layout=$layout, " +
        "receivedAtMs=$receivedAtMs, untilMs=$untilMs, shown=$shown, seconds=$seconds)"

    companion object {
        /** How much longer than its [seconds] a picture may take to arrive before it closes as picture_failed. */
        const val FETCH_GRACE_MS = 5_000L
    }
}

/**
 * The picture surface's loading state (row 42.1 B3): after the box's own picture ask went up on [turnRef], the surface
 * shows its quiet finding state at once and swaps to the vetted picture when its bytes land. It lives until then, or
 * until [untilMs] (4 s after the ask), or until the turn ends, whichever is first. It holds no query: the subject never
 * outlives the ask on the box.
 */
data class PictureWait(val turnRef: String, val untilMs: Long)

/**
 * PENDING until Bob is free, ASKING for the camera, then on screen: COUNTDOWN, CAPTURING (the shot), REVIEW (the photo
 * big with Keep / Retake, plan 10) and PREVIEW (it is sending, the word back, or held for the link). The order is the
 * flow's: the shot waits in REVIEW for its decision, and only Keep (or [BoxMachine.REVIEW_KEEP_MS] with nobody to
 * answer) sends it — or, with no network, holds it for the connection to come back ([BoxMachine.SELFIE_WAITING]).
 */
enum class SelfieStage { PENDING, ASKING, COUNTDOWN, CAPTURING, REVIEW, PREVIEW }

/** "Bob, take a selfie": the server's [id] for the upload, and the photo's way through the box. */
data class Selfie(
    val id: String,
    val countdownS: Int,
    val previewS: Int,
    val stage: SelfieStage = SelfieStage.PENDING,
    val receivedAtMs: Long = 0,
    val countdownAtMs: Long = 0,
    /** The live preview's first frame is on screen: the 3-2-1 runs from then, so the person sees themselves through it. */
    val seen: Boolean = false,
    /** [SelfieStage.PREVIEW]'s deadline: its seconds from the word, or the hold a failed or unanswered send gives it. */
    val previewUntilMs: Long = 0,
    /** While [SelfieStage.REVIEW]: when a photo nobody answers is kept anyway (0 outside the review). */
    val reviewUntilMs: Long = 0,
    /**
     * The upload's word ([BoxMachine.SELFIE_SENDING], [BoxMachine.SELFIE_SENT], [BoxMachine.SELFIE_NOT_SENT] or
     * [BoxMachine.SELFIE_WAITING]): what the print says, and how [SelfieStage.PREVIEW] knows a retry from a send.
     */
    val caption: String? = null,
) {
    /** The caption is the person's words: only its length is printed (BoxModel's WORDS cannot reach a nested field). */
    override fun toString(): String = "Selfie(id=$id, countdownS=$countdownS, previewS=$previewS, stage=$stage, " +
        "receivedAtMs=$receivedAtMs, countdownAtMs=$countdownAtMs, seen=$seen, previewUntilMs=$previewUntilMs, " +
        "reviewUntilMs=$reviewUntilMs, caption=${chars(caption)})"

    /** The overlay is up: the live camera, the shot, the photo waiting for Keep or Retake, then the photo sending. */
    val shown: Boolean get() = stage == SelfieStage.COUNTDOWN || stage == SelfieStage.CAPTURING ||
        stage == SelfieStage.REVIEW || stage == SelfieStage.PREVIEW

    /** The countdown digit at [now], [countdownS] down to 1, one a second; 0 is the shot. */
    fun digit(now: Long): Int = ((countdownAtMs + countdownS * 1000L - now + 999) / 1000).toInt().coerceIn(0, countdownS)
}

/** The settings the web changes with device_control and the box reports in device_state. [volume] is 0..10. */
data class DeviceSettings(
    val volume: Int = 5,
    val muted: Boolean = false,
    val mode: DeviceMode = DeviceMode.WAKE,
    val dnd: Boolean = false,
) {
    /**
     * These settings with the speaker stream as Android shows it at [index] of [max]. A muted stream reads 0, so
     * its level stays as it was; a stream at 0 reads muted, which a volume of 0 already says.
     */
    fun withStream(index: Int, streamMuted: Boolean, max: Int): DeviceSettings = when {
        !streamMuted -> copy(volume = volumeOf(index, max), muted = false)
        streamIndex(volume, max) == 0 -> this
        else -> copy(muted = true)
    }

    companion object {
        /** The 0..10 wire volume as an index of a stream whose loudest is [max], rounded. */
        fun streamIndex(volume: Int, max: Int): Int = (volume.coerceIn(0, 10) * max + 5) / 10

        /** A stream index of 0..[max] as the 0..10 wire volume, rounded. */
        fun volumeOf(index: Int, max: Int): Int = if (max <= 0) 0 else ((index * 10 + max / 2) / max).coerceIn(0, 10)

        /** The mode device_state reports: wake is push-to-talk on a build with no wake word to listen for. */
        fun reportedMode(mode: DeviceMode, hasWakeWord: Boolean): DeviceMode =
            if (!hasWakeWord && mode == DeviceMode.WAKE) DeviceMode.PTT else mode

        /**
         * The mode the Portal takes when asked for [mode]. It plays no spoken announcements yet (it only rings timers), so
         * announcements only (no tap, no wake) would leave Bob deaf and silent: it takes push-to-talk, and device_state says so.
         */
        fun honouredMode(mode: DeviceMode): DeviceMode = if (mode == DeviceMode.ANNOUNCE_ONLY) DeviceMode.PTT else mode
    }
}

data class BoxModel(
    val screen: Screen = Screen.Connecting,
    val hasToken: Boolean = false,
    val assistantName: Boolean = false,
    val deviceName: String? = null,
    val turnRef: String? = null,
    val turnHandle: Long = 0,
    val heard: String = "",
    val reply: String = "",
    val playbackEnded: Boolean = false,
    val pose: Pose? = null,
    val poseUntilMs: Long = 0,
    val scene: SceneCard? = null,
    /** The picture on screen (or waiting for its bytes), or null. */
    val picture: PictureShow? = null,
    /**
     * The picture surface's loading state after this turn's local ask (row 42.1 B3), until the picture lands, its 4 s
     * run out, or the turn ends. Null without a sent ask: a turn that is not a picture turn never shows it.
     */
    val pictureWait: PictureWait? = null,
    /** This socket's welcome answered picture_ask: true, so a turn's local picture ask may go up (row 42.1 B1). */
    val pictureAskCap: Boolean = false,
    /** The turn whose picture_ask went up: at most one a turn (the subject never reaches a log). */
    val pictureAskedTurn: String? = null,
    /**
     * The last game state the server sent (E-9.1-g draws score and turn from it), or null with none yet. Memory only
     * (never stored) and newest-wins: any later `game` message replaces it whole, so an `ended` scoreboard stays up
     * until a new game's `playing` arrives; nothing else (a turn, a disconnect) clears it.
     */
    val game: Server.Game? = null,
    val timers: List<TimerChip> = emptyList(),
    val attempts: Int = 0,
    val lastNotice: String? = null,
    /** When [lastNotice] goes away; 0 keeps it until the next turn. */
    val noticeUntilMs: Long = 0,
    val selfie: Selfie? = null,
    val settings: DeviceSettings = DeviceSettings(),
    /** A mode or DND from the web that waits until Bob is no longer busy; the newest of each wins. */
    val heldMode: DeviceMode? = null,
    val heldDnd: Boolean? = null,
    /** The last tap, wake or moment away from Ready or ringing: night calm counts its idle minute from here. */
    val lastActiveAtMs: Long = 0,
    /** This socket got welcome: device_state goes up only now, and held settings land only now. */
    val welcomed: Boolean = false,
    /**
     * The conversation began with the wake word: its turns, their follow-up windows and errors, until Bob is back at
     * rest. Only its replies open the follow-up window.
     */
    val byVoice: Boolean = false,
    /** Follow-up turns this wake may still lead to: [FollowUp.MAX_PER_WAKE] at the wake, 0 once a turn failed or was heard as nothing. */
    val followUpsLeft: Int = 0,
    /** When stage one last heard a wake word Bob could take (its check runs next); [BoxVisuals.wakeCandidateAt]. */
    val wakeCandidateAt: Long = 0,
    /** When the last wake word was verified and started a turn; [BoxVisuals.wakeAckAt]. */
    val wakeAckAt: Long = 0,
    /** When the turn's final transcript arrived (Bob looks up: he understood); [BoxVisuals.heardAt]. */
    val heardAt: Long = 0,
    /**
     * The latest partial transcript of the current turn (the words being said), "" when none: a stale turn's is ignored,
     * and a new turn, the final sentence, the turn's end and a cancel drop it. The person's words: never logged.
     */
    val partial: String = "",
    /** The turn whose final sentence arrived: a partial of it after that is late and ignored. */
    val finalRef: String? = null,
    /** The companion app turned the screen off (the control channel): Bob still listens, and a tap brings it back. */
    val screenOff: Boolean = false,
    /** Timers and alarms that went off, oldest first: the first rings once Bob is free, the rest wait their turn. */
    val rings: List<Ring> = emptyList(),
    /**
     * The rings stopped lately and how, newest last: the server replays an unacked one on a reconnect, so one whose ack
     * was lost with the socket is acked again, never rung again.
     */
    val rang: List<Pair<String, AnnounceAction>> = emptyList(),
    /**
     * The alerts shown lately (row 11.1), newest last, kept apart from [rang] so a burst of alerts never pushes out a
     * stopped timer (whose replay would then ring again): a replayed alert is acked again, never shown twice.
     */
    val shown: List<String> = emptyList(),
    /** When a ring last started or stopped on screen: a tap within [BoxMachine.RING_TAP_GUARD_MS] of it is the same touch. */
    val ringChangedAtMs: Long = 0,
    /** The rings the missed line under Bob names, first missed first, while it is up: one more missed joins it. */
    val missed: List<Ring> = emptyList(),
    /** Bob OS holds the mic off (its switch, the Mic off mode, privacy): no turn starts, and a tap says so kindly. */
    val micOff: Boolean = false,
    /** Bob OS holds the camera off (its switch, privacy): a selfie is refused kindly, and device_state says so. */
    val cameraOff: Boolean = false,
    /** The Silent mode: Bob makes no sound of his own (no chime; the controller drops his voice) and answers in words. */
    val silent: Boolean = false,
    /** His answer, kept up at Ready once he gave it with no follow-up window to show it (rows 8 and 6.1); null while none shows. */
    val held: HeldReply? = null,
    /**
     * Bob OS's hush (OsModel.hushed, as for the nudges: the schedule's hours, a dark room, dawn included, or its do not
     * disturb, E-35-c2): the wake chime is silent and the edge light answers instead (plan sections 18 and 35).
     */
    val night: Boolean = false,
    /** This socket's welcome answered os_settings: true, so every device_state carries Bob OS's keys ([osReport]). */
    val osSettings: Boolean = false,
    /** This socket's welcome answered typed_turn: true, so an app's tap may speak for the person ([BoxEvent.Ask]). */
    val typedTurn: Boolean = false,
    /** This socket's welcome answered ui: true, so Bob OS's voice catalog goes up as ui_catalog ([catalog]). */
    val ui: Boolean = false,
    /** Bob OS's voice catalog (Catalog.wire of what is reachable now), null until Bob OS tells it. */
    val catalog: String? = null,
    /** Bob OS is in guest mode (a visitor at the box): kept here only to say so in device_state. */
    val guest: Boolean = false,
    /** When Bob OS's timed do not disturb ends (epoch ms), null when it is off or has no end: for device_state. */
    val dndUntilMs: Long? = null,
    /** Bob OS's personality (null until one is set): for device_state. */
    val personality: Personality? = null,
) {
    /** Bob OS's keys for device_state, or null for a server that did not answer os_settings (today's report, exactly). */
    val osReport: OsReport? get() = if (osSettings) OsReport(micOff, silent, dndUntilMs, guest, cameraOff, personality) else null

    /** The timer or alarm ringing now, or null. */
    val ringing: Ring? get() = rings.firstOrNull()?.takeIf { it.startedAtMs > 0 }

    /** Black now: the screen is off, except while a voice turn (and its follow-up window or kind error) or a ring lights it. */
    val dark: Boolean get() = screenOff && !byVoice && ringing == null

    /**
     * Every field as the data class would print it, except the person's words, Bob's reply and his notice: only their
     * lengths ([WORDS]). The match is by field name, so proguard-rules.pro keeps BoxModel's member names if R8 is on.
     */
    override fun toString(): String = javaClass.declaredFields.filterNot { Modifier.isStatic(it.modifiers) }
        .joinToString(", ", "BoxModel(", ")") { f ->
            f.isAccessible = true
            val v = f.get(this)
            "${f.name}=" + if (f.name in WORDS) chars(v) else v
        }

    private companion object {
        // Nested person-text fields need their own hand-written toString (Ring, TimerChip, SceneCard, Selfie, PictureShow).
        // catalog: Catalog.wire holds the owner's voice aliases.
        // deviceName: the name the household chose for the box.
        val WORDS = setOf("heard", "reply", "partial", "lastNotice", "catalog", "deviceName")
    }
}

/**
 * Bob's answer kept up under him at rest from [atMs] until [untilMs]: [BoxMachine.REPLY_HOLD_MS] after a heard one that
 * opened no window (a tapped question, push to talk), or Silent's reading time ([Speech.readMs]) when nothing was heard,
 * whose lines then keep reading time ([read]) rather than the voice's.
 */
data class HeldReply(val atMs: Long, val untilMs: Long, val read: Boolean)

sealed interface BoxEvent {
    data object SocketOpened : BoxEvent
    data class SocketClosed(val unauthorized: Boolean = false) : BoxEvent
    /** A server message; [own] when the box itself asked ([BoxController.set]: Bob OS's Settings), not the server. */
    data class Message(val msg: Server, val own: Boolean = false) : BoxEvent
    data object Tap : BoxEvent
    /** A tap on the person's final sentence under Bob (Line.Heard, D-7.3-b): Bob misheard, so [turnRef]'s turn stops. */
    data class HeardTap(val turnRef: String) : BoxEvent
    /**
     * The box's own recogniser was sure (D-7.4-c): [target] (a Catalog id) with [value] from the turn that just
     * stopped. Bob OS acts at once as a voice move (Go(VOICE)), and the server's turn is cancelled so it neither speaks
     * nor acts the command a second time. Offline (a local window, D-7.4-f) there is no server turn: the move still acts.
     */
    data class LocalCommand(val target: String, val value: String? = null) : BoxEvent
    /**
     * The box's own ear heard a picture ask while the turn was capturing (row 42.1 B1), [query] being the subject
     * (already one of PictureAsk.SUBJECTS, never the person's raw words). [phase] is "partial" (the streaming text while
     * the person spoke) or "final" (a segment Vosk closed during the capture, with its 0.80 confidences). The machine
     * sends it at most once, only to a server that answered the welcome's picture_ask cap, and shows the picture
     * surface's loading state.
     */
    data class PictureAsk(val query: String, val phase: String = "partial") : BoxEvent
    /** Bob OS turned the mic on or off (quick settings' switch, the Mic off mode, privacy). */
    data class MicAllowed(val on: Boolean) : BoxEvent
    /** Bob OS turned the camera on or off (its switch, privacy). */
    data class CameraAllowed(val on: Boolean) : BoxEvent
    /** The Silent mode came or went. */
    data class Silent(val on: Boolean) : BoxEvent
    /** Bob OS's night came or went. */
    data class Night(val on: Boolean) : BoxEvent
    /** Bob OS's guest mode and its timed do not disturb's end (epoch ms, null without one), for device_state. */
    data class OsState(val guest: Boolean, val dndUntilMs: Long?, val personality: Personality? = null) : BoxEvent
    /** Bob OS's voice catalog changed ([wire]: Catalog.wire's array), at start and on every change. */
    data class VoiceCatalog(val wire: String) : BoxEvent
    /** A kind line of Bob OS's to show under Bob (why something was refused). */
    data class Notice(val text: String) : BoxEvent
    /**
     * An app's tap speaks for the person ([text]: "Let's play Animal Riddles"): a typed turn, as if it had been said. A
     * [converse] one opens the follow-up window after Bob's answer, as a spoken one does, so a game goes on by voice.
     * [game]: a Games tile's game id, sent beside the words so the server starts exactly that game.
     */
    data class Ask(val text: String, val converse: Boolean = false, val game: String? = null) : BoxEvent
    /** The picture [id]'s first frame drew (BoxController, on the frame after its bytes reached the screen). */
    data class PictureShown(val id: String) : BoxEvent
    /** The picture [id] could not be fetched or decoded: it closes, logged as picture_failed. */
    data class PictureFailed(val id: String) : BoxEvent
    /** The system's Back while a picture is up: it closes, and Back goes no further (I-42.1-c). */
    data object ClosePicture : BoxEvent
    /** A tap on the night-calm glow: it only brightens the screen. */
    data object Brighten : BoxEvent
    /** The companion app turned the screen off or back on (the control channel's `screen`). */
    data class ScreenOff(val off: Boolean) : BoxEvent
    /** The speaker stream as Android shows it, read at start and whenever it changes (the volume keys). */
    data class SpeakerChanged(val index: Int, val muted: Boolean, val max: Int) : BoxEvent
    /** The battery moved 5 points or the charger came or went since the last device_state. */
    data object BatteryMoved : BoxEvent
    /** The app stopped and closed the socket (no SocketClosed follows): nothing goes up until the next welcome. */
    data object Stopped : BoxEvent
    /** Stage one heard the wake word; the check ([Wake] once it passes) is still running. */
    data object WakeCandidate : BoxEvent
    /**
     * The wake word was heard; [prerollMs] of audio before now belongs to the turn. [score] is how surely stage one heard
     * it (its window's mean probability, rounded up, 0..255), against [cutoff], the model's own: over Bob's voice only a
     * score past [Barge.cutoff] of it stops him. A wake with neither (a driven one) is sure.
     */
    data class Wake(val prerollMs: Int = BoxMachine.WAKE_PREROLL_MS, val score: Int = Barge.PROBABILITY_MAX, val cutoff: Int = 0) : BoxEvent
    /** Stage one heard the wake word and the check rejected it ([Wake] is one it passed). */
    data object WakeRejected : BoxEvent
    data object SpeechEnded : BoxEvent
    data object NoSpeech : BoxEvent
    data object PlaybackDrained : BoxEvent
    /** Speech started in the follow-up window; [prerollMs] of audio before now belongs to its turn. */
    data class FollowUpSpeech(val prerollMs: Int) : BoxEvent
    /** The follow-up window heard no speech by its deadline (or its onset grace). */
    data object FollowUpSilence : BoxEvent
    data object Tick : BoxEvent
    /** The answer to [Effect.RequestCamera]. */
    data class CameraPermission(val granted: Boolean) : BoxEvent
    /** [Effect.CapturePhoto] is done: [ok] when there is a photo to send; not ok also when the camera did not open. */
    data class SelfieCaptured(val ok: Boolean) : BoxEvent
    /** The camera's first frame is on screen: the countdown starts over from it, once. */
    data object SelfiePreview : BoxEvent
    /**
     * The review's Keep (plan 10): the photo in [SelfieStage.REVIEW] goes up once, on the preview's own upload path —
     * or, with no network, is held there for the link to come back. A Keep from any other stage decides nothing, so a
     * double tap sends one photo, not two.
     */
    data object SelfieKeep : BoxEvent
    /**
     * The review's Retake: the shot in hand is dropped without ever being sent and the countdown runs again for a new
     * one under the same [Selfie.id] (the server's, unchanged). From any other stage it decides nothing.
     */
    data object SelfieRetake : BoxEvent
    /**
     * The upload's HTTP status (201 posted), 0 when it never got an answer. A failure keeps the photo: an answer
     * offers the retry ([SelfieKeep]'s "Try again?"), no answer holds it for the connection ([SELFIE_WAITING]).
     */
    data class SelfieUploaded(val selfieId: String, val status: Int) : BoxEvent
}

sealed interface Effect {
    data class Send(val json: String) : Effect
    /** Stream audio_up frames for this turn, starting [prerollMs] back in the audio already heard. */
    data class StartCapture(val turnRef: String, val turnHandle: Long, val prerollMs: Int = 0) : Effect
    /** The short "I'm listening" cue. */
    data object Chime : Effect
    /** Close the mic and send turn_end with the last frame's sequence. */
    data class FinishCapture(val turnRef: String) : Effect
    /** Close the mic without a turn_end. */
    data object AbortCapture : Effect
    data object StartPlayback : Effect
    /** No more audio is coming: play what is queued, then report PlaybackDrained. */
    data object EndPlayback : Effect
    /** Stop at once and drop what is queued. */
    data object StopPlayback : Effect
    data class StoreToken(val token: String) : Effect
    data object ForgetToken : Effect
    /** Keep (or, with null, forget) the pending pairing and its code, so a reopened socket can show the same code again. */
    data class StorePairing(val pairing: StoredPairing?) : Effect
    /** Close the socket (if open) and connect again after [delayMs]. */
    data class Reconnect(val delayMs: Long) : Effect
    /** Set the speaker's volume (0..10) and mute. */
    data class ApplyAudio(val volume: Int, val muted: Boolean) : Effect
    /** Open or close the one microphone stream (BoxController's [Ears]): what the privacy dot then shows. */
    data class Ears(val open: Boolean) : Effect
    data class StoreSettings(val settings: DeviceSettings) : Effect
    /**
     * The server changed the mode while Bob was in a turn at this box: someone asked for it by voice. Bob OS decides (the
     * grown-up gate, decision D28) and, when it may, asks for [mode] through BoxController.set like any change made here.
     */
    data class ModeByVoice(val mode: DeviceMode) : Effect
    /** Send device_state with these settings, Bob OS's keys when the server takes them ([os]), and the battery. */
    data class ReportState(val settings: DeviceSettings, val os: OsReport? = null) : Effect
    /**
     * The web changed a Bob OS setting (mic off, Silent, a timed do not disturb): Bob OS applies it as a remote move (never
     * gated), and the device_state answering it carries what it did.
     */
    data class OsControl(val control: Server.DeviceControl) : Effect
    /** The server's ui command (device_ui): Bob OS applies it as a voice move, with its own checks and confirm card. */
    data class OsUi(val target: String, val value: String?, val confirm: Boolean) : Effect
    /**
     * The box's own command (D-7.4-c): Bob OS applies it as a voice move (Go(VOICE)) at once. Nothing goes back on the
     * wire (the server sent no ui), and the command's words never reach a log.
     */
    data class OsVoice(val target: String, val value: String?) : Effect
    /** Ask for the camera if it is not granted yet; the answer is [BoxEvent.CameraPermission]. */
    data object RequestCamera : Effect
    /** Open the front camera with its live, mirrored preview. */
    data object StartSelfieCamera : Effect
    /** Take the photo (not mirrored), release the camera, answer [BoxEvent.SelfieCaptured]. */
    data object CapturePhoto : Effect
    /**
     * Post the photo, answering [BoxEvent.SelfieUploaded] under its [selfieId] (the box's own token for it). [fresh] asks
     * for a new server id first (E-10-c2): a photo held for the link to come back outlives the id it was taken with.
     */
    data class UploadPhoto(val selfieId: String, val fresh: Boolean = false) : Effect
    /** The selfie is over: release the camera and the photo. [reason] when it was dropped, for the log. */
    data class EndSelfie(val reason: String?) : Effect
    /**
     * Listen without the wake word: audio from [listenAtMs] (the guard after Bob's last word) until [untilMs]; speech
     * answers [BoxEvent.FollowUpSpeech], a window that hears none [BoxEvent.FollowUpSilence].
     */
    data class OpenFollowUp(val listenAtMs: Long, val untilMs: Long) : Effect
    /** Stop listening for a follow-up; [reason] for the log: silence, tap, wake, new_turn, or disconnect, mode, announce, ended. */
    data class CloseFollowUp(val reason: String) : Effect
    /**
     * A reminder, notice, urgent or baby announce to show as an alert (row 11.1); it is acked as played with it. The
     * server already held it for do not disturb and quiet hours, so the box shows what it receives.
     */
    data class Alert(val announceId: String, val kind: String, val title: String) : Effect {
        /** The title may be the person's words: only its length prints ([chars]). */
        override fun toString(): String = "Alert(announceId=$announceId, kind=$kind, title=${chars(title)})"
    }
    /** A timer, or an [alarm] (its notes go up), rings until [StopRing]. */
    data class StartRing(val alarm: Boolean) : Effect
    /**
     * The ring stops; [reason] (tap, wake, missed, stopped) and how long it rang are for the log. Expired is one whose
     * time ran out while it waited, which never rang (0 ms).
     */
    data class StopRing(val reason: String, val rangMs: Long) : Effect
    /** Fetch picture [id] (GET /v2/device/ambient/picture/:id with the device token); the answer is shown or [BoxEvent.PictureFailed]. */
    data class FetchPicture(val id: String) : Effect
    /**
     * Send picture_ask for [query] on [turnRef] (row 42.1 B1), [phase] "partial" or "final" for the one log line. The
     * subject is the person's words: the controller logs their length only, never the text.
     */
    data class PictureAsk(val query: String, val turnRef: String, val phase: String = "partial") : Effect {
        override fun toString(): String = "PictureAsk(query=${chars(query)}, turnRef=$turnRef, phase=$phase)"
    }
    /** A picture ask heard but not sent, for the one log line: no_cap, no_turn, no_subject or already. */
    data class PictureAskSkipped(val reason: String) : Effect
    /** The picture's first frame: [ms] from the message, for Bob's log (picture_shown); a vsync callback after the bitmap lands, so accurate to about one frame. */
    data class PictureShown(val ms: Long) : Effect
    /** The picture closed: drop its bitmap; [failed] logs picture_failed. */
    data class EndPicture(val failed: Boolean) : Effect
}

/**
 * A pending pairing the box keeps across a socket reopen: the server's pair_resumed carries the id and its expiry,
 * never the code.
 */
data class StoredPairing(val pairingId: String, val userCode: String?, val verificationUri: String?, val expiresAtMs: Long)

/**
 * The Bob box's protocol and screen logic, pure: (model, event, now) -> (model, effects).
 * The wire flow is docs/plans/android-bob-box.md section 5.
 */
class BoxMachine(
    private val appVersion: String,
    private val model: String,
    private val claim: String,
    private val newId: (String) -> String = Messages::id,
) {
    data class Step(val model: BoxModel, val effects: List<Effect>)

    fun step(m: BoxModel, event: BoxEvent, now: Long, storedPairing: StoredPairing? = null): Step {
        val fx = ArrayList<Effect>()
        var next = endConversation(startSelfie(startRing(windowAllowed(applyHeld(reduce(m, event, now, storedPairing, fx))), now, fx), now, fx))
        // The partial is the current turn's alone: a new turn, a cancel or the turn's end (Bob no longer hearing or thinking) drops it.
        if (next.partial.isNotEmpty() && (next.turnRef != m.turnRef || (next.screen != Screen.Listening && next.screen != Screen.Thinking))) {
            next = next.copy(partial = "")
        }
        // Row 42.1 B3: the picture surface's loading state belongs to its one turn and to a turn still running. Any
        // other turn, the turn's end, a cancel or a ring drops it and the normal turn UI shows as before.
        next.pictureWait?.let { wait -> if (wait.turnRef != next.turnRef || !next.screen.turnInProgress) next = next.copy(pictureWait = null) }
        followUpEffects(m, next, event, fx)
        if (next.settings != m.settings) fx += Effect.StoreSettings(next.settings)
        // device_state right after welcome (before any turn_start: a server that took os_settings holds the turn as a
        // guest's until it), on every change (Bob OS's keys too, for such a server), in answer to every device_control
        // and on a battery move; never before welcome.
        val asked = (event is BoxEvent.Message && event.msg is Server.DeviceControl) || event == BoxEvent.BatteryMoved
        if (next.welcomed && (!m.welcomed || asked || next.settings != m.settings || next.osReport != m.osReport)) {
            fx += Effect.ReportState(next.settings, next.osReport)
        }
        // ui_catalog right after a welcome that answered ui (so the server offers device_ui), then on every change.
        val catalog = next.catalog
        if (next.welcomed && next.ui && catalog != null && (!m.welcomed || catalog != m.catalog)) {
            Messages.uiCatalog(catalog)?.let { fx += Effect.Send(it) }
        }
        val unblanked = event is BoxEvent.ScreenOff && !event.off
        // A ring is never idle: night calm lifts while it rings and counts its minute from its end.
        if (event == BoxEvent.Tap || event == BoxEvent.Brighten || unblanked || event is BoxEvent.Wake || m.screen != Screen.Ready ||
            next.screen != Screen.Ready || m.ringing != null || next.ringing != null) {
            next = next.copy(lastActiveAtMs = now)
        }
        return Step(next, fx)
    }

    private fun reduce(m: BoxModel, e: BoxEvent, now: Long, storedPairing: StoredPairing?, fx: MutableList<Effect>): BoxModel = when (e) {
        BoxEvent.SocketOpened -> {
            fx += Effect.Send(Messages.hello())
            m.copy(screen = Screen.Connecting, welcomed = false, pictureAskCap = false, pictureWait = null, pictureAskedTurn = null)
        }
        is BoxEvent.SocketClosed -> {
            if (m.screen == Screen.Listening) fx += Effect.AbortCapture
            if (m.screen == Screen.Speaking || m.screen == Screen.Thinking) fx += Effect.StopPlayback
            if (e.unauthorized && m.hasToken) fx += Effect.ForgetToken
            val attempts = m.attempts + 1
            val delay = backoffMs(attempts)
            fx += Effect.Reconnect(delay)
            m.copy(screen = Screen.Offline(now + delay), attempts = attempts, turnRef = null, welcomed = false,
                hasToken = if (e.unauthorized) false else m.hasToken)
        }
        is BoxEvent.Message -> onMessage(m, e.msg, now, storedPairing, fx, e.own)
        BoxEvent.Tap -> when {
            // The touch already taken (a double tap on Stop, or one that lands as a ring starts): it stops no other ring,
            // ends no selfie and starts no turn. A clock set back reads as no guard.
            now - m.ringChangedAtMs in 0 until RING_TAP_GUARD_MS -> m.copy(screenOff = false)
            // A tap anywhere (its Stop, Bob, the ground) stops a ring, never starts a turn; a touch keeps the screen on.
            m.ringing != null -> stopRing(m, fx, now, "tap", AnnounceAction.DISMISSED).copy(screenOff = false)
            m.selfie != null && m.selfie.stage != SelfieStage.PENDING -> onSelfieTap(m, m.selfie, now, fx)
            // A tap on a picture on screen (under the selfie, as drawn) closes it and does nothing else; one still being
            // fetched draws nothing, so the tap is Bob's. The full close rules are I-42.1-c.
            m.picture?.shown == true -> endPicture(m, fx, failed = false).copy(screenOff = false)
            // A tap on the black screen only brings it back; a touch while a voice turn has it lit keeps it on.
            m.dark -> m.copy(screenOff = false)
            else -> onTap(m, now, fx).copy(screenOff = false)
        }
        // Only while that turn's sentence shows (lineFor's own test): a later tap, or another turn's, does nothing.
        // A ring or the black screen takes the tap first, as anywhere else: the sentence never swallows them (D-7.3-b2).
        is BoxEvent.HeardTap -> when {
            m.ringing != null || m.dark -> reduce(m, BoxEvent.Tap, now, storedPairing, fx)
            e.turnRef == m.turnRef && heardShown(m, now) -> cancelTurn(m, fx)
            else -> m
        }
        // D-7.4-c: the ear was sure while this turn captured (it may already show Thinking: the final result came with
        // its end). Act once, cancel the server's turn once, and be Ready again; a late status or playback is ignored.
        is BoxEvent.LocalCommand -> when {
            (m.screen == Screen.Listening || m.screen == Screen.Thinking) && m.turnRef != null -> {
                // Listening means the capture is still open: it is stopped without a turn_end (the cancel is the word
                // the server hears), as a tap over Bob would stop it.
                if (m.screen == Screen.Listening) fx += Effect.AbortCapture
                fx += Effect.OsVoice(e.target, e.value)
                fx += Effect.Send(Messages.cancel(m.turnRef))
                m.copy(screen = Screen.Ready, turnRef = null, partial = "", followUpsLeft = 0)
            }
            // D-7.4-f: with the socket down a wake opens the box's own window; there is no server turn to cancel.
            m.screen is Screen.Offline -> {
                fx += Effect.OsVoice(e.target, e.value)
                m
            }
            else -> m
        }
        BoxEvent.Brighten -> m
        is BoxEvent.PictureAsk -> onPictureAsk(m, e.query, e.phase, now, fx)
        is BoxEvent.MicAllowed -> when {
            e.on == !m.micOff -> m
            e.on -> {
                fx += Effect.Ears(open = true)
                m.copy(micOff = false)
            }
            else -> {
                // He stops hearing at once. A turn he was listening to ends as one that heard nothing (no line: the switch
                // says why), the follow-up window closes, and an answer under way is his to finish.
                val heard = when (m.screen) {
                    Screen.Listening -> {
                        fx += Effect.AbortCapture
                        fx += Effect.Send(Messages.cancel(m.turnRef))
                        m.copy(screen = Screen.Ready, turnRef = null)
                    }
                    is Screen.Reply -> m.copy(screen = Screen.Ready, turnRef = null)
                    else -> m
                }
                fx += Effect.Ears(open = false)
                heard.copy(micOff = true, partial = "")
            }
        }
        is BoxEvent.CameraAllowed -> when {
            e.on == !m.cameraOff -> m
            e.on -> m.copy(cameraOff = false)
            // Once the photo is on its way (its preview) the camera is already released: the preview ends with no "no
            // photo now". The review is also past the shot, but its photo has not gone yet, so the camera going off
            // ends it the way every earlier stage does — with the kind word that says why there is no photo now.
            else -> when {
                m.selfie == null -> m
                m.selfie.stage == SelfieStage.PREVIEW -> endSelfie(m, fx, "camera_off")
                else -> notice(endSelfie(m, fx, "camera_off"), SELFIE_CAMERA_OFF, now)
            }.copy(cameraOff = true)
        }
        is BoxEvent.Silent -> m.copy(silent = e.on)
        is BoxEvent.Night -> m.copy(night = e.on)
        // A selfie still to come, or on screen, ends as guest mode starts.
        is BoxEvent.VoiceCatalog -> m.copy(catalog = e.wire)
        is BoxEvent.OsState -> (if (e.guest && !m.guest && m.selfie != null) endSelfie(m, fx, "guest") else m).copy(guest = e.guest, partial = if (e.guest) "" else m.partial, dndUntilMs = e.dndUntilMs, personality = e.personality)
        is BoxEvent.Ask -> onAsk(m, e, now, fx)
        // Never over a turn: his own words come first there.
        is BoxEvent.Notice -> if (m.screen.turnInProgress) m else notice(m, e.text, now)
        is BoxEvent.ScreenOff -> m.copy(screenOff = e.off)
        is BoxEvent.SpeakerChanged -> m.copy(settings = m.settings.withStream(e.index, e.muted, e.max))
        BoxEvent.BatteryMoved -> m
        // The controller already stopped the mic and the speaker; the box is connecting again once it starts. A ring stops
        // unacked: the server replays it on the next connection.
        BoxEvent.Stopped -> {
            m.ringing?.let { fx += Effect.StopRing("stopped", now - it.startedAtMs) }
            endSelfie(m, fx, "stopped").copy(screen = Screen.Connecting, turnRef = null, welcomed = false, rings = emptyList())
        }
        // Like Alexa: the wake word starts a turn from rest, never over a selfie (wake is disarmed while one lives, evidence/10). Only in wake mode; DND, mute and volume
        // 0 keep it, without the chime. It begins a conversation, and the screen sees the moment it was verified. Over a
        // ring it stops the ring first (the Waveshare's barge-in); over Bob's voice ([bargeable], row 30) one past the
        // stricter cutoff stops him first, as a tap over him does.
        is BoxEvent.Wake -> if (ringOutOfRest(m)) stopRing(m, fx, now, "wake", AnnounceAction.DISMISSED)
        else if (wakeable(m) || (bargeable(m) && e.score > Barge.cutoff(e.cutoff))) {
            val base = when {
                m.ringing != null -> stopRing(m, fx, now, "wake", AnnounceAction.DISMISSED)
                m.screen == Screen.Speaking -> {
                    fx += Effect.StopPlayback
                    fx += Effect.Send(Messages.cancel(m.turnRef))
                    m
                }
                else -> m
            }
            // The chime plays on the sonification stream, which neither mute nor volume 0 reaches. At night it is silent: the
            // edge light answers the wake instead (the screen reads wakeAckAt).
            if (!m.settings.dnd && !m.settings.muted && m.settings.volume > 0 && !m.silent && !m.night) fx += Effect.Chime
            startTurn(base, fx, e.prerollMs, byVoice = true, followUpsLeft = FollowUp.MAX_PER_WAKE).copy(wakeAckAt = now)
        } else if (wakeRenews(m)) m.copy(followUpsLeft = FollowUp.MAX_PER_WAKE) else m
        // The ring is Bob's own sound and can mask the phrase for the check (a real "Hey Bob" heard as only "bob"), so a
        // rejected wake word still stops it: a false one can only stop a ring. It never starts a turn.
        BoxEvent.WakeRejected -> if (wakeable(m) || ringOutOfRest(m)) stopRing(m, fx, now, "wake", AnnounceAction.DISMISSED) else m
        // The ear prick: only for a wake word Bob could take. No turn yet, and night calm keeps counting.
        BoxEvent.WakeCandidate -> if (wakeable(m)) m.copy(wakeCandidateAt = now) else m
        BoxEvent.SpeechEnded -> if (m.screen == Screen.Listening && m.turnRef != null) {
            fx += Effect.FinishCapture(m.turnRef)
            m.copy(screen = Screen.Thinking)
        } else m
        BoxEvent.NoSpeech -> if (m.screen == Screen.Listening) {
            fx += Effect.AbortCapture
            fx += Effect.Send(Messages.cancel(m.turnRef))
            notice(m.copy(screen = Screen.Ready, turnRef = null), "I didn't hear anything", now)
        } else m
        BoxEvent.PlaybackDrained -> if (m.screen == Screen.Speaking) afterReply(m, now) else m
        // No wake word and no chime: the person is already talking (the Cardputer's follow-up turn).
        is BoxEvent.FollowUpSpeech -> if (m.screen is Screen.Reply) {
            startTurn(m, fx, e.prerollMs, byVoice = true, followUpsLeft = m.followUpsLeft - 1)
        } else m
        BoxEvent.FollowUpSilence -> if (m.screen is Screen.Reply) m.copy(screen = Screen.Ready, turnRef = null) else m
        BoxEvent.Tick -> onTick(m, now, fx)
        is BoxEvent.PictureShown -> if (m.picture?.id == e.id && !m.picture.shown) {
            fx += Effect.PictureShown(now - m.picture.receivedAtMs)
            // Its seconds count from the first frame, not the message (I-42.1-c). The loading surface's wait is over:
            // the vetted picture has the screen now (row 42.1 B3).
            m.copy(picture = m.picture.copy(shown = true, untilMs = now + m.picture.seconds * 1000L), pictureWait = null)
        } else m
        is BoxEvent.PictureFailed -> if (m.picture?.id == e.id) endPicture(m, fx, failed = true) else m
        BoxEvent.ClosePicture -> if (pictureTakesBack(m)) endPicture(m, fx, failed = false) else m
        is BoxEvent.CameraPermission -> when {
            m.selfie?.stage != SelfieStage.ASKING -> m
            e.granted -> {
                fx += Effect.StartSelfieCamera
                m.copy(selfie = m.selfie.copy(stage = SelfieStage.COUNTDOWN, countdownAtMs = now))
            }
            else -> notice(endSelfie(m, fx, "permission"), SELFIE_NO_CAMERA, now)
        }
        is BoxEvent.SelfieCaptured -> when {
            // The photo waits for its decision (plan 10): capture sends nothing, Keep or the review's timeout does.
            e.ok && m.selfie?.stage == SelfieStage.CAPTURING ->
                m.copy(selfie = m.selfie.copy(stage = SelfieStage.REVIEW, reviewUntilMs = now + REVIEW_KEEP_MS, caption = null))
            !e.ok && (m.selfie?.stage == SelfieStage.COUNTDOWN || m.selfie?.stage == SelfieStage.CAPTURING) ->
                notice(endSelfie(m, fx, "camera"), SELFIE_CAMERA_FAILED, now)
            else -> m
        }
        BoxEvent.SelfiePreview -> if (m.selfie?.stage == SelfieStage.COUNTDOWN && !m.selfie.seen) {
            m.copy(selfie = m.selfie.copy(seen = true, countdownAtMs = now))
        } else m
        BoxEvent.SelfieKeep -> keepSelfie(m, now, fx)
        BoxEvent.SelfieRetake -> retakeSelfie(m, now, fx)
        is BoxEvent.SelfieUploaded -> when {
            m.selfie?.stage == SelfieStage.PREVIEW && m.selfie.id == e.selfieId -> when (e.status) {
                201 -> m.copy(selfie = m.selfie.copy(caption = SELFIE_SENT,
                    previewUntilMs = now + m.selfie.previewS * 1000L))
                // No answer came: the box has no network. The photo stays on it, named as waiting, until its id runs
                // out or the link is back (plan 10: no network, kept on the box, sent later).
                0 -> m.copy(selfie = m.selfie.copy(caption = SELFIE_WAITING,
                    previewUntilMs = m.selfie.receivedAtMs + SELFIE_TTL_MS))
                else -> m.copy(selfie = m.selfie.copy(caption = SELFIE_NOT_SENT, previewUntilMs = now + SELFIE_RETRY_MS))
            }
            // An upload slower than the preview: a failure still gets its word.
            m.selfie == null && e.status != 201 && m.screen == Screen.Ready -> notice(m, SELFIE_NOT_SENT, now)
            else -> m
        }
    }

    private fun endPicture(m: BoxModel, fx: MutableList<Effect>, failed: Boolean): BoxModel {
        fx += Effect.EndPicture(failed)
        return m.copy(picture = null, pictureWait = null)
    }

    /**
     * The box's own ear heard a picture ask (row 42.1 B1). It goes up once a turn, only while that turn is still
     * capturing (the screen is Listening, so the server's own capturing stage has not ended), and only to a server that
     * answered the hello's picture_ask cap; anything else is one log line (no_cap, no_turn, no_subject, already) and
     * changes nothing. A sent ask shows the picture surface's loading state at once (B3).
     */
    private fun onPictureAsk(m: BoxModel, query: String, phase: String, now: Long, fx: MutableList<Effect>): BoxModel {
        val turn = m.turnRef
        // Listening is the capture: a partial (or a segment final) after the turn's speech ended, or in Bob's voice,
        // arrives as Thinking/Speaking and is no ask. Never after the EOT that ends the server's capturing stage.
        if (turn == null || m.screen != Screen.Listening) {
            fx += Effect.PictureAskSkipped("no_turn")
            return m
        }
        if (!m.welcomed || !m.pictureAskCap) {
            fx += Effect.PictureAskSkipped("no_cap")
            return m
        }
        if (m.pictureAskedTurn == turn) {
            fx += Effect.PictureAskSkipped("already")
            return m
        }
        val subject = query.trim().take(PictureAsk.CHARS_MAX)
        if (subject.isEmpty()) {
            fx += Effect.PictureAskSkipped("no_subject")
            return m
        }
        fx += Effect.PictureAsk(subject, turn, phase)
        return m.copy(pictureAskedTurn = turn, pictureWait = PictureWait(turn, now + PICTURE_WAIT_MS))
    }

    private fun notice(m: BoxModel, text: String, now: Long, holdMs: Long = NOTICE_HOLD_MS): BoxModel =
        m.copy(lastNotice = text, noticeUntilMs = now + holdMs)

    /** The wake word would start a turn now: wake mode, Bob at rest, no selfie on screen. */
    private fun wakeable(m: BoxModel): Boolean =
        !m.micOff && m.settings.mode == DeviceMode.WAKE && m.screen.atRest && (m.selfie == null || m.selfie.stage == SelfieStage.PENDING)

    /**
     * Bob has said his reply: a voice turn opens the follow-up window (after its guard, so the mic never hears his last
     * word) while the wake allows another follow-up; any other turn is back at Ready. The window shows his answer
     * (row 8). With no window his answer is held at Ready instead: for
     * [REPLY_HOLD_MS], or in Silent, where nothing was heard, for as long as it takes to read (row 6.1).
     */
    private fun afterReply(m: BoxModel, now: Long): BoxModel = when {
        !m.silent && m.byVoice && m.followUpsLeft > 0 && FollowUp.allowed(m.settings) ->
            m.copy(screen = Screen.Reply(now + FollowUp.GUARD_MS + FollowUp.WINDOW_MS))
        else -> m.copy(screen = Screen.Ready, turnRef = null, held = m.reply.takeIf { it.isNotBlank() }?.let {
            if (m.silent) HeldReply(now, now + Speech.readMs(it), read = true) else HeldReply(now, now + REPLY_HOLD_MS, read = false)
        })
    }

    /**
     * The window needs "Always awake" without DND, and Bob's voice: a change from the web, or one held through the turn,
     * closes it, and so does Silent (he answered in words; plan 38).
     */
    private fun windowAllowed(m: BoxModel): BoxModel =
        // With the mic off nobody listens: no window (and no listening face with his ears shut).
        if (m.screen is Screen.Reply && (m.micOff || m.silent || !FollowUp.allowed(m.settings))) m.copy(screen = Screen.Ready, turnRef = null) else m

    /** A conversation lasts through its turns, their windows and an error; once Bob is back at rest it is over. */
    private fun endConversation(m: BoxModel): BoxModel =
        if (m.byVoice && !m.screen.turnInProgress && m.screen !is Screen.Reply && m.screen !is Screen.Error) {
            m.copy(byVoice = false, followUpsLeft = 0)
        } else m

    /** The window is the Reply screen: the controller listens while it lasts, and hears why it ended. */
    private fun followUpEffects(m: BoxModel, next: BoxModel, e: BoxEvent, fx: MutableList<Effect>) {
        val was = m.screen as? Screen.Reply
        val open = next.screen as? Screen.Reply
        if (was != null && open == null) fx += Effect.CloseFollowUp(closeReason(e))
        if (open != null && was == null) fx += Effect.OpenFollowUp(open.untilMs - FollowUp.WINDOW_MS, open.untilMs)
    }

    /** What closed the window: what a person did, or the box's own reason (the socket, a setting, anything else). */
    private fun closeReason(e: BoxEvent): String = when (e) {
        BoxEvent.FollowUpSilence, BoxEvent.Tick -> "silence"
        BoxEvent.Tap -> "tap"
        is BoxEvent.Wake -> "wake"
        is BoxEvent.FollowUpSpeech -> "new_turn"
        is BoxEvent.SocketClosed, BoxEvent.Stopped -> "disconnect"
        is BoxEvent.Message -> when (e.msg) {
            is Server.DeviceControl -> "mode"
            is Server.Announce -> "announce"
            else -> "ended"
        }
        else -> "ended"
    }

    /** The selfie is over: [reason] when it was dropped. The camera and the photo go with it. */
    private fun endSelfie(m: BoxModel, fx: MutableList<Effect>, reason: String?): BoxModel {
        if (m.selfie == null) return m
        fx += Effect.EndSelfie(reason)
        return m.copy(selfie = null)
    }

    /**
     * Keep, or the review's [BoxMachine.REVIEW_KEEP_MS] with nobody to answer: the photo goes up once, on the preview's
     * own upload path, and the preview shows how it went. Only from [SelfieStage.REVIEW], and the stage leaves it at
     * once, so a second Keep, a late one and a timeout after a Keep all send nothing: one photo, one upload.
     * With no network nothing goes up: the photo is held there instead, for the link to come back ([SELFIE_WAITING]).
     * The box's own copy of the JPEG stays on disk until a send gets its 201 ([fun.openbob.box.HeldSelfie], E-10-c2), so a
     * restart keeps it and the next welcome sends it under a fresh id.
     */
    private fun keepSelfie(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        val s = m.selfie ?: return m
        if (s.stage != SelfieStage.REVIEW) return m
        if (unreachable(m.screen, m.welcomed)) return m.copy(selfie = s.copy(stage = SelfieStage.PREVIEW,
            previewUntilMs = s.receivedAtMs + SELFIE_TTL_MS, reviewUntilMs = 0, caption = SELFIE_WAITING))
        fx += Effect.UploadPhoto(s.id)
        return m.copy(selfie = s.copy(stage = SelfieStage.PREVIEW, previewUntilMs = now + s.previewS * 1000L,
            reviewUntilMs = 0, caption = SELFIE_SENDING))
    }

    /**
     * "Try again?" answered by a tap on the print: the same photo goes up once more, under the same [Selfie.id]. The
     * word goes back to sending before the effect leaves, so a second tap in a row sends nothing, and a photo already
     * in (or being sent) is never sent again from here.
     */
    private fun retrySelfie(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        val s = m.selfie ?: return m
        fx += Effect.UploadPhoto(s.id)
        return m.copy(selfie = s.copy(caption = SELFIE_SENDING, previewUntilMs = now + s.previewS * 1000L))
    }

    /**
     * The link is back (a welcome on a reopened socket): a photo held for it goes up once, under a fresh server id (the
     * one it was taken with expires in [SELFIE_TTL_MS]; E-10-c2), which the box's [Effect.UploadPhoto.fresh] mints. Only
     * the held one — a photo still sending or already in is left exactly as it is. A box that kept a photo across a
     * restart has no selfie here: `BoxController` sends that one on the same welcome.
     */
    private fun sendHeldSelfie(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        val s = m.selfie ?: return m
        if (s.stage != SelfieStage.PREVIEW || s.caption != SELFIE_WAITING) return m
        fx += Effect.UploadPhoto(s.id, fresh = true)
        return m.copy(selfie = s.copy(caption = SELFIE_SENDING, previewUntilMs = now + s.previewS * 1000L))
    }

    /** The print's seconds are up: the photo goes, and one that never got a connection says so kindly on its way. */
    private fun endPreview(m: BoxModel, s: Selfie, now: Long, fx: MutableList<Effect>): BoxModel =
        if (s.caption == SELFIE_WAITING) notice(endSelfie(m, fx, null), SELFIE_GAVE_UP, now) else endSelfie(m, fx, null)

    /**
     * Retake: the shot in hand is dropped unsent (never an upload), the camera opens again and the count runs for a
     * new one under the same [Selfie.id] (the server's, unchanged). [Selfie.seen] goes back to false so the new count
     * starts from the new preview's first frame, as the first one did.
     */
    private fun retakeSelfie(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        val s = m.selfie ?: return m
        if (s.stage != SelfieStage.REVIEW) return m
        fx += Effect.StartSelfieCamera
        return m.copy(selfie = s.copy(stage = SelfieStage.COUNTDOWN, countdownAtMs = now, seen = false, reviewUntilMs = 0))
    }

    /**
     * A pending selfie starts once Bob is free: the reply spoken ("Smile!"), a turn with nothing to play, or at once
     * at Ready; never over a ring (it waits for every one). It takes over from the reply, so Bob is at Ready when it is done.
     */
    private fun startSelfie(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        if (m.selfie?.stage != SelfieStage.PENDING || !m.screen.atRest || m.rings.isNotEmpty()) return m
        // The camera is off (quick settings, privacy): refused kindly, before the camera is ever asked for.
        if (m.cameraOff) return notice(endSelfie(m, fx, "camera_off"), SELFIE_CAMERA_OFF, now)
        fx += Effect.RequestCamera
        return m.copy(screen = Screen.Ready, turnRef = null, selfie = m.selfie.copy(stage = SelfieStage.ASKING))
    }

    /**
     * A timer or alarm that went off joins the rings ([startRing] rings it). The server replays every unacked one on a
     * reconnect: one already here is not added twice, and one stopped lately is only acked again (its ack may have gone
     * with the socket). A reminder, notice, urgent or baby announce never rings here: it shows as an [Effect.Alert] and is
     * acked as played at once, and kept in [BoxModel.shown] so a replay is only acked again, never shown twice. The server
     * decided do not disturb and quiet hours before sending it. Any other kind, or a timer or alarm without its ring flag,
     * is dropped.
     * The server sends only one still live by its clock, and the box has no offset to it: one already past its expiry by
     * this box's clock means that clock runs ahead, so it rings with no expiry rather than being missed unheard.
     */
    private fun onAnnounce(m: BoxModel, a: Server.Announce, now: Long, fx: MutableList<Effect>): BoxModel {
        val alert = a.kind in ALERT_KINDS
        if (!alert && (!a.ring || (a.kind != "timer" && a.kind != "alarm"))) return m
        if (alert) {
            fx += Effect.Send(Messages.announceAck(a.announceId, AnnounceAction.PLAYED))
            if (a.announceId in m.shown) return m
            fx.add(fx.size - 1, Effect.Alert(a.announceId, a.kind, a.title))
            return m.copy(shown = (m.shown + a.announceId).takeLast(RANG_KEPT))
        }
        val stopped = m.rang.lastOrNull { it.first == a.announceId }
        if (stopped != null) {
            fx += Effect.Send(Messages.announceAck(a.announceId, stopped.second))
            return m
        }
        if (m.rings.size >= RINGS_MAX || m.rings.any { it.announceId == a.announceId }) return m
        return m.copy(rings = m.rings + Ring(a.announceId, a.kind, a.title, expiresAtMs = a.expiresAtMs.takeIf { it > now } ?: 0))
    }

    /**
     * The first ring starts once Bob is free (Ready, the follow-up window or an error) and no selfie has begun: Bob goes
     * to Ready, where he dances, so the window closes and a scene card makes way for the ringing one. Do not disturb and
     * mute never hold it (a timer the person set is wanted): DND quiets only the wake chime, mute and volume 0 its sound.
     */
    private fun startRing(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        val ring = m.rings.firstOrNull() ?: return m
        val offline = unreachable(m.screen, m.welcomed)
        if (ring.startedAtMs > 0 || !(m.screen.atRest || offline) || (m.selfie != null && m.selfie.stage != SelfieStage.PENDING)) return m
        // Its time ran out while it waited (a long turn, the rings before it): it never rings, it is missed, and the next
        // one may ring.
        if (ring.expiresAtMs in 1..now) {
            fx += Effect.StopRing("expired", rangMs = 0)
            return startRing(missed(ended(m, ring, AnnounceAction.MISSED, fx), ring, now), now, fx)
        }
        fx += Effect.StartRing(alarm = ring.kind == "alarm")
        // Offline it rings where Bob is (row 17): the offline or connecting screen stays, so the reconnect keeps its schedule.
        return m.copy(screen = if (offline) m.screen else Screen.Ready, turnRef = null, scene = null,
            rings = listOf(ring.copy(startedAtMs = now)) + m.rings.drop(1),
            ringChangedAtMs = now)
    }

    /**
     * Offline, or connecting before the welcome (row 17), no announce can come, so a timer chip whose time has just
     * passed (within [TIMER_LINGER_MS]: an hours-old chip after a restart never rings) joins the rings here, on time,
     * under the server's own announce id for it (`tm_<timer id>`, workflow-timer-ring.ts). The server replays that
     * announce on the reconnect: [onAnnounce] finds it still ringing (not added twice) or stopped (only acked again),
     * never rings it twice. One already ringing, waiting or lately stopped is not added again.
     *
     * Do not disturb holds it, as the server holds every timer announce in DND: a box offline at night never rings, and
     * the server's replay rings it once DND lifts. A tap, the wake word (armed while a ring sounds) or its 30 s stop it.
     *
     * Known risk: a timer cancelled on the server while the box was offline still rings here, since its cancel (a new
     * timers list) cannot reach the box until the reconnect.
     */
    private fun ringDueTimers(m: BoxModel, now: Long): BoxModel {
        if (m.settings.dnd || (m.dndUntilMs ?: 0) > now) return m
        val known = m.rings.map { it.announceId } + m.rang.map { it.first }
        val due = m.timers.filter { it.firesAtMs in (now - TIMER_LINGER_MS + 1)..now }.map { Ring("tm_${it.id}", it.kind, it.label) }
            .filter { it.announceId !in known }
        return if (due.isEmpty()) m else m.copy(rings = (m.rings + due).take(RINGS_MAX))
    }

    /** No server to send a ring: the socket is down, or up but not yet welcomed. */
    private fun unreachable(s: Screen, welcomed: Boolean): Boolean = s is Screen.Offline || (s == Screen.Connecting && !welcomed)

    /** A ring sounding where Bob is not at rest (offline, connecting): the wake word only stops it, it never starts a turn. */
    private fun ringOutOfRest(m: BoxModel): Boolean =
        m.ringing != null && !m.screen.atRest && !m.micOff && m.settings.mode == DeviceMode.WAKE

    /** The ring stops ([reason] for the log) and is acked [action] ([ended]). */
    private fun stopRing(m: BoxModel, fx: MutableList<Effect>, now: Long, reason: String, action: AnnounceAction): BoxModel {
        val ring = m.ringing ?: return m
        fx += Effect.StopRing(reason, now - ring.startedAtMs)
        return ended(m, ring, action, fx).copy(ringChangedAtMs = now)
    }

    /** [ring], the first of the rings, is over: acked [action] and remembered, so a replay of it is only acked again. */
    private fun ended(m: BoxModel, ring: Ring, action: AnnounceAction, fx: MutableList<Effect>): BoxModel {
        fx += Effect.Send(Messages.announceAck(ring.announceId, action))
        return m.copy(rings = m.rings.drop(1), rang = (m.rang + (ring.announceId to action)).takeLast(RANG_KEPT))
    }

    /**
     * Bob says under him that [ring] went off with nobody there. One missed while the last miss's line is still up joins
     * it, so no miss goes unsaid: the first keeps its name and the rest are counted.
     */
    private fun missed(m: BoxModel, ring: Ring, now: Long): BoxModel {
        val missed = m.missed.takeIf { it.isNotEmpty() && m.lastNotice == missedLine(it) }.orEmpty() + ring
        return notice(m, missedLine(missed), now, MISSED_HOLD_MS).copy(missed = missed)
    }

    /** The earlier of the stored expiry and the server's; the server's 0 (absent) leaves the stored one. */
    private fun resumedExpiry(stored: StoredPairing, msg: Server.PairResumed): Long =
        if (msg.expiresAtMs > 0) minOf(stored.expiresAtMs, msg.expiresAtMs) else stored.expiresAtMs

    private fun onMessage(m: BoxModel, msg: Server, now: Long, storedPairing: StoredPairing?, fx: MutableList<Effect>, own: Boolean = false): BoxModel {
        // A message of a turn we already left (cancelled or replaced) is stale.
        val ref = when (msg) {
            is Server.Status -> msg.turnRef
            is Server.ReplyText -> msg.turnRef
            is Server.PlaybackStart -> msg.turnRef
            is Server.PlaybackEnd -> msg.turnRef
            is Server.EndOfTurn -> msg.turnRef
            is Server.Transcript -> msg.turnRef
            else -> null
        }
        if (ref != null && ref != m.turnRef) return m
        return when (msg) {
            // Like the Cardputer (state_connection.cpp): the settings go up right after welcome.
            is Server.Welcome -> sendHeldSelfie(m.copy(screen = Screen.Ready, attempts = 0, assistantName = msg.assistantName,
                deviceName = msg.deviceName ?: m.deviceName, welcomed = true, osSettings = msg.osSettings,
                typedTurn = msg.typedTurn, ui = msg.ui, pictureAskCap = msg.pictureAsk), now, fx)
            is Server.PairingRequired -> {
                if (m.hasToken) fx += Effect.ForgetToken
                fx += Effect.Send(Messages.pairRequest(model, appVersion, claim, storedPairing?.pairingId))
                m.copy(screen = Screen.Pairing(null, null), hasToken = false, attempts = 0, welcomed = false)
            }
            // A resume racing approve() can send a code after paired: a paired box never shows or stores one.
            is Server.PairCode -> if (m.hasToken) m else {
                val expiresAtMs = now + msg.expiresInS * 1000L
                fx += Effect.StorePairing(StoredPairing(msg.pairingId, msg.userCode, msg.verificationUri, expiresAtMs))
                m.copy(screen = Screen.Pairing(msg.userCode, msg.verificationUri, expiresAtMs))
            }
            // Late (after paired) or for another pairing: not ours to show. Ours with no live code: ask for a fresh one.
            // The code runs out at the earlier of the stored expiry and the server's (when it sent one).
            is Server.PairResumed -> when {
                m.hasToken || storedPairing?.pairingId != msg.pairingId -> m
                storedPairing.userCode != null && resumedExpiry(storedPairing, msg) > now ->
                    m.copy(screen = Screen.Pairing(storedPairing.userCode, storedPairing.verificationUri, resumedExpiry(storedPairing, msg)))
                else -> {
                    fx += Effect.StorePairing(null)
                    fx += Effect.Send(Messages.pairRequest(model, appVersion, claim, null))
                    m.copy(screen = Screen.Pairing(null, null))
                }
            }
            is Server.PairEnded -> {
                fx += Effect.StorePairing(null)
                fx += Effect.Send(Messages.pairRequest(model, appVersion, claim, null))
                m.copy(screen = Screen.Pairing(null, null))
            }
            is Server.Paired -> {
                fx += Effect.StorePairing(null)
                fx += Effect.StoreToken(msg.deviceToken)
                fx += Effect.Reconnect(0)
                m.copy(screen = Screen.Connecting, hasToken = true, deviceName = msg.name)
            }
            is Server.EndOfTurn -> if (m.screen == Screen.Listening && m.turnRef != null) {
                fx += Effect.FinishCapture(m.turnRef)
                m.copy(screen = Screen.Thinking)
            } else m
            is Server.Status -> when {
                msg.stage == "thinking" && m.screen == Screen.Listening -> {
                    fx += Effect.FinishCapture(m.turnRef!!)
                    m.copy(screen = Screen.Thinking)
                }
                // A turn that ends with nothing to play (no words heard, an empty reply).
                msg.stage == "idle" && m.screen == Screen.Thinking ->
                    if (m.reply.isNotEmpty()) afterReply(m, now) else m.copy(screen = Screen.Ready, turnRef = null)
                else -> m
            }
            // A reply heard as nothing (a TTS-stage 402 too) opens no window: the Cardputer's #1041.
            is Server.ReplyText -> m.copy(heard = msg.heard, reply = msg.reply, followUpsLeft = if (msg.heard.isEmpty()) 0 else m.followUpsLeft)
            is Server.PlaybackStart -> if (m.screen == Screen.Thinking || m.screen == Screen.Listening) {
                if (m.screen == Screen.Listening) fx += Effect.AbortCapture
                fx += Effect.StartPlayback
                m.copy(screen = Screen.Speaking, playbackEnded = false)
            } else m
            is Server.PlaybackEnd -> if (m.screen == Screen.Speaking) {
                fx += Effect.EndPlayback
                m.copy(playbackEnded = true)
            } else m
            is Server.Error -> {
                // Errors outside a turn (a stray frame) do not interrupt the screen.
                if (m.turnRef == null && msg.turnRef == null && m.screen !is Screen.Listening && m.screen != Screen.Thinking) return m
                if (m.screen == Screen.Listening) fx += Effect.AbortCapture
                if (m.screen == Screen.Speaking || m.screen == Screen.Thinking) fx += Effect.StopPlayback
                // No follow-up after a failed turn.
                m.copy(screen = Screen.Error(msg.code, now + ERROR_HOLD_MS), turnRef = null, followUpsLeft = 0)
            }
            is Server.Express -> m.copy(pose = poseFor(msg.emotion), poseUntilMs = now + msg.seconds * 1000L)
            is Server.Scene -> m.copy(scene = SceneCard(msg.scene, msg.label, msg.value, now + msg.seconds * 1000L))
            is Server.Timers -> m.copy(timers = msg.timers.map { TimerChip(it.id, it.kind, it.label, now + it.firesInMs) })
            // The last game state wins whole (E-9.1-e3): an ended scoreboard stays until a new game's message replaces it.
            is Server.Game -> m.copy(game = msg)
            Server.UpdateRequired -> m.copy(screen = Screen.UpdateRequired)
            is Server.DeviceControl -> onControl(m, msg, fx, own)
            // A newer selfie replaces one still waiting; one on screen finishes first.
            // In guest mode the camera is the household's: no photo of a visitor, said kindly when Bob is free to say it.
            is Server.Selfie -> if (m.guest) {
                if (m.screen.turnInProgress) m else notice(m, SELFIE_GUEST, now)
            } else if (m.selfie == null || m.selfie.stage == SelfieStage.PENDING) {
                m.copy(selfie = Selfie(msg.selfieId, msg.countdownS, msg.previewS, receivedAtMs = now))
            } else m
            is Server.Announce -> onAnnounce(m, msg, now, fx)
            // The selfie's countdown is its announcement (D-37-g): "cancel" said while it waits, asks or counts ends it here.
            // The review counts too: there the photo is still the person's to refuse, so "cancel" drops it unsent
            // (past it, in the preview, it has already gone and cancel can only reach Bob OS).
            // A spoken "back" closes a picture up and goes no further (I-42.1-c); a selfie on screen over it takes it first.
            is Server.Ui -> if (Catalog.canonical(msg.target) == Catalog.BACK && pictureTakesBack(m)) {
                endPicture(m, fx, failed = false)
            } else if (msg.target == Catalog.CANCEL && m.selfie != null &&
                (m.selfie.stage <= SelfieStage.COUNTDOWN || m.selfie.stage == SelfieStage.REVIEW)) {
                fx += Effect.Send(Messages.uiResult(Catalog.CANCEL, true, null))
                endSelfie(m, fx, "cancel")
            } else m.also { fx += Effect.OsUi(msg.target, msg.value, msg.confirm) }
            is Server.Transcript -> when {
                msg.turnRef == null -> m
                // The final sentence is what he heard: shown in white for a second (D-7.3-a); reply_text may restate it.
                msg.final -> m.copy(heard = msg.text, heardAt = now, partial = "", finalRef = msg.turnRef)
                msg.turnRef == m.finalRef -> m
                else -> m.copy(partial = msg.text)
            }
            // Full screen with its caption and source (row 42.1); a newer picture replaces one still showing.
            is Server.Picture -> {
                // The older one's bitmap goes; its fetch, still running, lands on a different id and is dropped. A
                // picture the ask's loading surface is already waiting for keeps it until its bytes land (B3).
                val wait = m.pictureWait
                val base = if (m.picture != null) endPicture(m, fx, failed = false) else m
                fx += Effect.FetchPicture(msg.pictureId)
                val cap = now + msg.seconds * 1000L + PictureShow.FETCH_GRACE_MS
                // A clue (a game's picture) never holds its caption: the answer cannot reach the screen.
                val caption = if (msg.layout == Server.Picture.Layout.CLUE) "" else msg.caption
                base.copy(picture = PictureShow(msg.pictureId, caption, msg.source, msg.layout, now, cap, shown = false, seconds = msg.seconds),
                    pictureWait = wait)
            }
            is Server.Other -> m
        }
    }

    /**
     * Like the Cardputer (state_volume.cpp handleDeviceControl): volume and mute apply at once, even
     * mid-reply; mode and DND wait while Bob is busy. [step] stores and answers it with device_state.
     * Only a control writes the speaker stream.
     *
     * A mode the server sends while Bob is in a turn here was asked for by voice (the grown-up gate, decision D28): it is
     * not held or applied here but handed to Bob OS ([Effect.ModeByVoice]), so this answer's device_state still reports the
     * mode unchanged. Bob OS asks for it back as the box's [own] change once it may, and that one waits for the turn's end
     * as before. Outside a turn, and for the box's own changes, nothing differs.
     */
    private fun onControl(m: BoxModel, c: Server.DeviceControl, fx: MutableList<Effect>, own: Boolean): BoxModel {
        if (c.forOs && !own) fx += Effect.OsControl(c)
        var s = m.settings
        if (c.volume != null || c.muted != null) {
            s = s.copy(volume = c.volume ?: s.volume, muted = c.muted ?: s.muted)
            fx += Effect.ApplyAudio(s.volume, s.muted)
        }
        val mode = c.mode?.let(DeviceSettings::honouredMode)
        var next = m
        if (m.screen.turnInProgress) {
            val byVoice = mode != null && !own
            if (byVoice && mode != s.mode) fx += Effect.ModeByVoice(mode!!)
            next = next.copy(heldMode = if (byVoice) m.heldMode else mode ?: m.heldMode, heldDnd = c.dnd ?: m.heldDnd)
        } else s = s.copy(mode = mode ?: s.mode, dnd = c.dnd ?: s.dnd)
        return next.copy(settings = s)
    }

    /** The held mode and DND, once Bob is welcomed and no longer busy: a dropped socket keeps them waiting. */
    private fun applyHeld(m: BoxModel): BoxModel {
        if (!m.welcomed || m.screen.turnInProgress || (m.heldMode == null && m.heldDnd == null)) return m
        val s = m.settings.copy(mode = m.heldMode ?: m.settings.mode, dnd = m.heldDnd ?: m.settings.dnd)
        return m.copy(settings = s, heldMode = null, heldDnd = null)
    }

    /** A tap cancels the countdown and closes the photo; it never starts a turn under the selfie. */
    private fun onSelfieTap(m: BoxModel, s: Selfie, now: Long, fx: MutableList<Effect>): BoxModel = when (s.stage) {
        SelfieStage.CAPTURING -> m
        // The review's choice is Keep or Retake: a stray tap decides nothing. It never sends the photo and never
        // drops it, so an accidental touch can neither leak it nor lose it; the timeout keeps it either way.
        SelfieStage.REVIEW -> m
        SelfieStage.PREVIEW -> when (s.caption) {
            // "That didn't send. Try again?" is answered by a tap: the same photo goes up once more.
            SELFIE_NOT_SENT -> retrySelfie(m, now, fx)
            // Held for the connection, which sends it itself: a stray tap decides nothing here either.
            SELFIE_WAITING -> m
            else -> endSelfie(m, fx, null)
        }
        else -> endSelfie(m, fx, "tap")
    }

    private fun onTap(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel = when (m.screen) {
        // With the mic off there is nobody to listen: he says so kindly instead.
        Screen.Ready, is Screen.Reply, is Screen.Error -> if (m.micOff) notice(m, MIC_OFF, now) else startTurn(m, fx)
        // Tap while listening: the person is done talking.
        Screen.Listening -> if (m.turnRef != null) {
            fx += Effect.FinishCapture(m.turnRef)
            m.copy(screen = Screen.Thinking)
        } else m
        // A tap over Bob only stops him (row 30): silence and back to Ready, no new turn and no "I didn't hear anything";
        // the next tap talks. A selfie waiting on this turn goes with it, or it would start at Ready.
        Screen.Thinking, Screen.Speaking -> cancelTurn(m, fx)
        else -> m
    }

    /** The turn stops (a tap over Bob, or on the sentence he misheard): no reply, no new turn, back to Ready. */
    private fun cancelTurn(m: BoxModel, fx: MutableList<Effect>): BoxModel {
        fx += if (m.screen == Screen.Listening) Effect.AbortCapture else Effect.StopPlayback
        fx += Effect.Send(Messages.cancel(m.turnRef))
        return endSelfie(m, fx, "tap").copy(screen = Screen.Ready, turnRef = null)
    }

    /**
     * An app's tap speaks for the person: from rest, or over Bob (he stops, as a tap on him would). Never over a ring or a
     * selfie on screen, and only when the server takes typed turns; otherwise he says kindly that he cannot yet. The turn
     * is a whole one at once (turn_start with the words, then turn_end with no audio), so Bob is thinking straight away.
     */
    private fun onAsk(m: BoxModel, e: BoxEvent.Ask, now: Long, fx: MutableList<Effect>): BoxModel {
        if (m.ringing != null || (m.selfie != null && m.selfie.stage != SelfieStage.PENDING)) return m
        val text = e.text.trim().takeIf { it.isNotEmpty() } ?: return m
        if (!m.welcomed || !m.typedTurn) return notice(m, ASK_NOT_YET, now)
        val base = when (m.screen) {
            Screen.Ready, is Screen.Error -> m
            // The window's reply turn, or the one Bob is on, is cancelled first: the server queues the new turn behind it.
            is Screen.Reply -> {
                fx += Effect.Send(Messages.cancel(m.turnRef))
                m
            }
            Screen.Listening -> {
                fx += Effect.AbortCapture
                fx += Effect.Send(Messages.cancel(m.turnRef))
                m
            }
            Screen.Thinking, Screen.Speaking -> {
                fx += Effect.StopPlayback
                fx += Effect.Send(Messages.cancel(m.turnRef))
                m
            }
            else -> return m
        }
        val turnRef = newId("turn")
        fx += Effect.Send(Messages.turnStart(turnRef, if (m.assistantName) "bob" else null, text, e.game))
        fx += Effect.Send(Messages.turnEnd(turnRef, 0))
        return endSelfie(base, fx, "new_turn").copy(screen = Screen.Thinking, turnRef = turnRef, heard = text, reply = "",
            playbackEnded = false, lastNotice = null, noticeUntilMs = 0, scene = null, held = null, byVoice = e.converse,
            followUpsLeft = if (e.converse) FollowUp.MAX_PER_WAKE else 0)
    }

    /**
     * A new turn drops a selfie still waiting for the old one. Every turn starts the same on the wire (wake, tap and
     * follow-up alike); [byVoice] and [followUpsLeft] are the conversation it belongs to (a tap starts none).
     *
     * One from the follow-up window first cancels the reply's turn. The server saves a reply after its playback_end and
     * status idle and refuses turn_start until it has (STATE_VIOLATION), and nothing tells the box when it is done; but
     * cancel waits for the turn to unwind and the server takes messages in arrival order, so turn_start and the audio
     * behind it are taken the moment the save is done (or at once: a cancel at ready changes nothing).
     */
    private fun startTurn(m: BoxModel, fx: MutableList<Effect>, prerollMs: Int = 0, byVoice: Boolean = false, followUpsLeft: Int = 0): BoxModel {
        val turnRef = newId("turn")
        val handle = m.turnHandle + 1
        val base = endSelfie(m, fx, "new_turn")
        if (m.screen is Screen.Reply) fx += Effect.Send(Messages.cancel(m.turnRef))
        fx += Effect.Send(Messages.turnStart(turnRef, if (m.assistantName) "bob" else null))
        fx += Effect.StartCapture(turnRef, handle, prerollMs)
        return base.copy(screen = Screen.Listening, turnRef = turnRef, turnHandle = handle, heard = "", reply = "",
            playbackEnded = false, lastNotice = null, noticeUntilMs = 0, scene = null, held = null, byVoice = byVoice,
            followUpsLeft = followUpsLeft)
    }

    private fun onTick(m: BoxModel, now: Long, fx: MutableList<Effect>): BoxModel {
        var next = m
        val s = m.screen
        // The server rejects an expired code without telling the box (no pair_expired), so ask for a fresh one.
        if (s is Screen.Pairing && s.expiresAtMs in 1..now) {
            fx += Effect.StorePairing(null)
            fx += Effect.Send(Messages.pairRequest(model, appVersion, claim, null))
            next = next.copy(screen = Screen.Pairing(null, null))
        }
        // The listener closes the window; this only catches one whose audio stopped coming.
        if (s is Screen.Reply && now >= s.untilMs + FollowUp.LATEST_MS) next = next.copy(screen = Screen.Ready, turnRef = null)
        if (s is Screen.Error && now >= s.untilMs) next = next.copy(screen = Screen.Ready)
        if (next.pose != null && now >= next.poseUntilMs) next = next.copy(pose = null)
        if (next.scene != null && now >= next.scene!!.untilMs) next = next.copy(scene = null)
        // On screen its seconds ran out; never shown, its fetch outlived the cap: picture_failed.
        next.picture?.let { if (now >= it.untilMs) next = endPicture(next, fx, failed = !it.shown) }
        // Row 42.1 B3: a picture that never came gives the screen back: the turn's own UI (his listening or thinking
        // face, then his reply) carries on, and a late vetted picture still shows when it lands.
        next.pictureWait?.let { wait -> if (now >= wait.untilMs) next = next.copy(pictureWait = null) }
        if (unreachable(s, m.welcomed)) next = ringDueTimers(next, now)
        val live = next.timers.filter { it.firesAtMs > now - TIMER_LINGER_MS }
        if (live.size != next.timers.size) next = next.copy(timers = live)
        // Nobody came: the ring stops, missed (the contract's ring_seconds), and Bob says so under him for a while.
        val ring = next.ringing
        if (ring != null && now - ring.startedAtMs >= RING_MS) {
            next = missed(stopRing(next, fx, now, "missed", AnnounceAction.MISSED), ring, now)
        }
        if (next.noticeUntilMs in 1..now) next = next.copy(lastNotice = null, noticeUntilMs = 0)
        if (next.held != null && now >= next.held.untilMs) next = next.copy(held = null)
        val selfie = next.selfie
        when {
            selfie == null -> Unit
            selfie.stage == SelfieStage.PENDING && now - selfie.receivedAtMs >= SELFIE_TTL_MS -> next = endSelfie(next, fx, "expired")
            // The count waits for the preview; a preview that never shows still gets its shot (and its kind word) in time.
            selfie.stage == SelfieStage.COUNTDOWN && selfie.digit(now) == 0 && (selfie.seen || now >= selfie.countdownAtMs + selfie.countdownS * 1000L + PREVIEW_WAIT_MS) -> {
                fx += Effect.CapturePhoto
                next = next.copy(selfie = selfie.copy(stage = SelfieStage.CAPTURING))
            }
            selfie.stage == SelfieStage.CAPTURING && now >= selfie.countdownAtMs + selfie.countdownS * 1000L + CAPTURE_TIMEOUT_MS ->
                next = notice(endSelfie(next, fx, "camera"), SELFIE_CAMERA_FAILED, now)
            // Nobody chose: the photo is kept as if Keep had been pressed, so it is never held unsent on the box.
            selfie.stage == SelfieStage.REVIEW && now >= selfie.reviewUntilMs -> next = keepSelfie(next, now, fx)
            selfie.stage == SelfieStage.PREVIEW && now >= selfie.previewUntilMs -> next = endPreview(next, selfie, now, fx)
        }
        return next
    }

    companion object {
        /**
         * Bob is listening to a follow-up turn: the window's ear starts it at the speech onset, before a "Hey Bob" in it
         * can be verified, so the wake word stays armed and, heard here, starts the count over (a new wake).
         */
        fun wakeRenews(m: BoxModel): Boolean =
            m.screen == Screen.Listening && m.byVoice && m.followUpsLeft < FollowUp.MAX_PER_WAKE

        /**
         * Stage one listens now: at rest, in a voice conversation, over a ring, or **offline** (D-7.4-f: with no socket a
         * wake word opens the box's own command window, so "go home" still acts), in wake mode, with no selfie up.
         */
        fun wakeArmed(m: BoxModel): Boolean =
            (m.screen.atRest || wakeRenews(m) || m.ringing != null || m.screen is Screen.Offline) &&
                m.selfie == null && m.settings.mode == DeviceMode.WAKE

        /**
         * Barge-in (row 30, the Waveshare's apps/cardputer/include/barge_policy.h): Bob is speaking in wake mode with his mic
         * on and no selfie waiting, so the wake word listens over his voice and stops him.
         */
        fun bargeable(m: BoxModel): Boolean =
            m.screen == Screen.Speaking && !m.micOff && m.settings.mode == DeviceMode.WAKE && m.selfie == null

        /** How long an answer with no window to show it stays up at Ready ([HeldReply]): as long as the window. */
        const val REPLY_HOLD_MS = FollowUp.WINDOW_MS
        const val ERROR_HOLD_MS = 4_000L
        const val TIMER_LINGER_MS = 3_000L
        /** Audio kept from before the wake word fired, so "Hey Bob what's..." loses no words. */
        const val WAKE_PREROLL_MS = 300
        /** A timed notice (a dropped selfie) stays this long. */
        const val NOTICE_HOLD_MS = 3_000L
        /** How long the picture surface's loading state waits after an ask before the normal turn UI continues (B3). */
        const val PICTURE_WAIT_MS = 4_000L
        /** The server keeps a selfie id this long; one not started by then can only fail. */
        const val SELFIE_TTL_MS = 120_000L
        /** The longest the shot may take before the selfie gives up. */
        const val CAPTURE_TIMEOUT_MS = 8_000L
        /** How much longer than the count a countdown waits for the preview's first frame before it shoots anyway. */
        const val PREVIEW_WAIT_MS = 3_000L
        /**
         * How long the review (plan 10) waits for Keep or Retake before it keeps the photo anyway. The precedent is
         * the preview's own timing: the wire's `preview_s` is 1..10 s (default 4), the longest a photo is already
         * kept on screen here, so the decision gets the top of that range — long enough to look at the shot and pick
         * unhurriedly, short enough that a photo nobody answers is sent rather than left unsent on the box.
         */
        const val REVIEW_KEEP_MS = 10_000L
        /**
         * How long a send that was answered but not posted keeps the photo up offering the retry ([SELFIE_NOT_SENT]):
         * long enough to read the line and tap it, short enough that a photo nobody retries is not left on the box.
         */
        const val SELFIE_RETRY_MS = 15_000L
        const val MIC_OFF = "My mic is off, so I can't hear you"
        /** An app's tap while Bob's server cannot take it ([BoxModel.typedTurn]): offline, or a server from before typed turns. */
        const val ASK_NOT_YET = "I can't do that right now. Try asking me!"
        const val SELFIE_CAMERA_OFF = "My camera is off, so no photo now"
        const val SELFIE_GUEST = "No photos while a guest is here"
        const val SELFIE_NO_CAMERA = "No camera, no selfie. Maybe next time!"
        const val SELFIE_CAMERA_FAILED = "My camera is feeling shy. Try again?"
        const val SELFIE_SENDING = "Saving it to Photos…"
        const val SELFIE_SENT = "Saved to Photos!"
        const val SELFIE_NOT_SENT = "Oops, that one didn't send. Try again?"
        /** No answer came (the box is offline): the photo is held on it, in memory, for the connection to come back. */
        const val SELFIE_WAITING = "I'll send it when we're back"
        /** A held photo whose server id ran out before the link came back: it is gone, said kindly. */
        const val SELFIE_GAVE_UP = "I couldn't send that one. Sorry!"
        /** How long a timer or alarm rings before it is missed: protocol.ts ring_seconds' default, the other boxes' 30 s. */
        const val RING_MS = 30_000L
        /** A missed ring's line under Bob stays this long. */
        const val MISSED_HOLD_MS = 300_000L
        /** The announce kinds the Portal shows as an alert rather than rings (row 11.1). */
        private val ALERT_KINDS = setOf("reminder", "notice", "urgent", "baby")

        /** Rings waiting at once: the server's announce outbox cap, since one it sent past this would never ring on this connection. */
        const val RINGS_MAX = 20
        /** Stopped rings remembered, so a replay of one is acked again rather than rung again. */
        const val RANG_KEPT = 8
        /** A tap this soon after a ring starts or stops is the touch already taken (a double tap on Stop is one stop). */
        const val RING_TAP_GUARD_MS = 400L

        /**
         * What Bob says under him after rings nobody stopped, the first by its name: "Your Pasta timer went off", "Your
         * alarm went off", "Your Pasta timer and 1 more went off".
         */
        fun missedLine(missed: List<Ring>): String {
            val first = missed.first()
            val name = first.label?.let { "$it ${first.kind}" } ?: first.kind
            return if (missed.size > 1) "Your $name and ${missed.size - 1} more went off" else "Your $name went off"
        }

        /** 1, 2, 4, 8, 16, 30 s. */
        /**
         * Whether a Back (the system's, spoken or the control channel's) closes the picture: one is up and no selfie is on
         * screen over it (the tap's z-order, I-42.1-s); otherwise Back goes where it went before.
         */
        fun pictureTakesBack(m: BoxModel): Boolean = m.picture != null && (m.selfie == null || m.selfie.stage == SelfieStage.PENDING)

        fun backoffMs(attempt: Int): Long = minOf(30_000L, 1000L shl (attempt - 1).coerceIn(0, 5))

        fun poseFor(emotion: String): Pose = when (emotion) {
            "listening", "curious", "surprised", "amazed", "confused", "waking_up" -> Pose.CURIOUS
            "thinking", "focused", "skeptical", "calm", "sleeping", "updating", "offline", "error", "failed" -> Pose.THOUGHTFUL
            "happy", "joyful", "laughing", "love", "grateful", "proud", "playful", "excited", "celebrating",
            "relieved", "cool", "success", "speaking" -> Pose.PLAYFUL
            else -> Pose.HELPER
        }
    }
}
