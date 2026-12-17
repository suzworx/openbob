package `fun`.openbob.box.os

import `fun`.openbob.box.NightCalm
import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.wire.Personality
import java.time.ZoneId
import kotlin.math.roundToInt

/** Where a move came from. Every source reaches the same targets the same way (decision D5). */
enum class Source {
    TOUCH, GESTURE, VOICE, REMOTE, SYSTEM,

    /**
     * The control channel's go (Home, Back, open an app from the web or phone): unconfirmed, so held to the box's own
     * rules as a touch is (the gate, the guest lock) and a risky target always waits on the confirm card. [REMOTE] stays
     * the owner's signed-in settings from the web.
     */
    CONTROL;

    /** Someone at the box (a finger or a voice in the room), or a control go: the grown-up gate asks them. The owner's web settings are signed in. */
    val atTheBox: Boolean get() = this == TOUCH || this == GESTURE || this == VOICE || this == CONTROL
}

sealed interface OsEvent {
    /** Reach [target] (a Catalog id) with its [value]: every tap, gesture, voice command and remote command alike. */
    data class Go(val target: String, val value: String? = null, val source: Source) : OsEvent

    data class Back(val source: Source) : OsEvent

    /** A card swiped away in Recents. */
    data class CloseRecent(val app: String) : OsEvent

    /** Any touch on the screen. */
    data object Touched : OsEvent

    /** The clock (about once a second), with the local minute of the day (0..1439) for the night schedule. */
    data class Tick(val localMinuteOfDay: Int) : OsEvent

    data class BobBusy(val busy: Boolean) : OsEvent

    /**
     * Bob's screen is at rest now ([OsModel.resting], fed by the controller from [fun.openbob.box.Screen.Ready]): the
     * slideshow waits while a turn's card, a pairing code or the link's loss is what Home shows (E-2.1-d).
     */
    data class Resting(val resting: Boolean) : OsEvent

    /** A selfie is in progress ([fun.openbob.box.SelfieStage] other than PENDING), or it just ended (E-9.1-f). */
    data class SelfieShown(val shown: Boolean) : OsEvent

    /**
     * E-9.2-d: a real call is up (or just ended). [OsModel.inCall] is the model's hold against automatic scene changes
     * and the selfie scene, so neither can leave the Call scene and lift its do not disturb while the call is active.
     */
    data class Call(val active: Boolean) : OsEvent

    /**
     * E-9.2-b3: the kitchen signal's suggestion ([OsModel.sceneSuggest]) is this scene, or null when there is none to
     * offer any more. Never saved, and no effect: the chip's UI reads the field.
     */
    data class SceneSuggest(val scene: String?) : OsEvent

    /**
     * E-9.2-b4: the chip's "Not now" on [scene]: the chip goes and the scene is quiet until the evening ends
     * (`Scenes.notNow`), so the signal neither offers nor auto-switches it again tonight. Never saved, and no effect:
     * the memory and the chip are OsModel's own.
     */
    data class SceneSnooze(val scene: String, val zone: ZoneId) : OsEvent

    /** E-35-d: Bob's turn failed (the box's kind error): "oops", gated as an info nudge. */
    data object TurnFailed : OsEvent

    /** E-35-d2: the person's own turn set a timer (a new chip): "done", gated as an info nudge. */
    data object TimerSet : OsEvent

    data class Dark(val dark: Boolean) : OsEvent

    /**
     * The ambient feed answered with the household's pending tasks (row 4.1): they replace the list, and the Tasks tile is
     * on the box from the first answer (decision D10: a feed that never answered keeps it off). Never saved.
     */
    data class TasksIn(val tasks: List<TaskItem>) : OsEvent

    /** Someone walked up to the box. */
    data object Presence : OsEvent

    data class AlertIn(val alert: Alert) : OsEvent

    data class DismissAlert(val id: String) : OsEvent

    /** The Undo banner's answer: its Undo ([take]) puts the app back where it was on the dock; its X lets it go. */
    data class UndoUnpin(val take: Boolean) : OsEvent

    /** The confirm card's answer: a tap, or "yes". */
    data class ConfirmAnswer(val yes: Boolean) : OsEvent

    /** The announce strip's time is up for the hold that ends at [untilMs]; a stale one (cancelled, replaced) does nothing. */
    data class PendingDue(val untilMs: Long) : OsEvent

    /** The announce strip's Cancel: the held move is dropped. */
    data object CancelPending : OsEvent

    /** The grown-up gate's generator starts from [seed] (the controller draws it at random; a driven run pins it). */
    data class GateSeed(val seed: Long) : OsEvent

    /** A digit on the gate's number pad: the second one answers. */
    data class GateDigit(val digit: Int) : OsEvent

    /** The pad's backspace. */
    data object GateErase : OsEvent

    /** The pad's close key, a tap beside the card, or one of Bob's moments taking the screen. */
    data object GateClose : OsEvent

    /** A tap on the strip's open padlock: locked at once. */
    data object Lock : OsEvent

    data class RemoteStarted(val by: String) : OsEvent

    data object RemoteEnded : OsEvent

    /**
     * Row 26.3 privacy (C-26.3-g): forget the past guest [name] (any case), or every past guest for null. Behind the
     * grown-up gate, and asked on the confirm card first; a guest visiting now stays in guest mode.
     */
    data class ForgetGuest(val name: String?) : OsEvent

    /** This socket's welcome said whether the server keeps guests private ([OsModel.guestServer]); null while offline. */
    data class GuestServer(val supported: Boolean?) : OsEvent

    data class SettingsLoaded(val settings: OsSettings) : OsEvent

    /** The web set how much a banner shows (device_control notification_privacy): a saved setting like any other. */
    data class NotificationPrivacySet(val privacy: NotificationPrivacy) : OsEvent
    /** The web set how Bob talks and moves (device_control personality, row 16): a saved setting like any other. */
    data class PersonalitySet(val personality: Personality) : OsEvent
    /** The web set the voice commands (device_control voice_commands, D-25.2-b): kept live, never saved. */
    data class VoiceCommandsSet(val commands: VoiceCommands) : OsEvent
    /** The web set the slideshow (device_control ambient, ambient_photos, row 2.2): saved; off ends one showing. */
    data class AmbientSet(val ambient: AmbientSettings) : OsEvent

    /** The server changed the box's settings (BoxMachine's DeviceSettings): reflected here, never sent back. */
    data class BoxSettingsChanged(val volume: Int, val wireMode: String, val dnd: Boolean) : OsEvent

    /**
     * Meet Bob (plan section 34): this socket's welcome just landed — the point where the box learns it is paired and
     * reachable. The tour starts only if it has not been seen yet ([OsModel.seen]) and is not already running, so it
     * runs once per box however often the socket comes back. The rising edge is read in [fun.openbob.box.OsController.box].
     */
    data object Welcomed : OsEvent

    /**
     * Meet Bob (plan section 34): a fresh device token was stored (the box paired again — `Effect.StoreToken` in
     * `BoxController`), so the box is new to its server: the tour is un-seen and any tour running is dropped, so the
     * next welcome runs it again.
     */
    data object FreshToken : OsEvent
}

sealed interface OsEffect {
    data class SetMic(val on: Boolean) : OsEffect

    data class SetCameraAllowed(val on: Boolean) : OsEffect

    /** Silent came or went: Bob makes no sound of his own (the chime, his voice) and answers in words. */
    data class SetSilent(val on: Boolean) : OsEffect

    /** The speaker, 0..10. */
    data class SetVolume(val v: Int) : OsEffect

    /** The screen, 0..100; null is the system's own brightness. */
    data class SetBrightness(val percent: Int?) : OsEffect

    /** The system's Wi-Fi panel: Bob can't switch networks himself (Android 10 at targetSdk 36). */
    data object OpenWifi : OsEffect

    /** The Portal's own Settings (Wi-Fi, ADB): the way out a Bob that is HOME always keeps. */
    data object OpenPortalSettings : OsEffect

    /**
     * Start another installed app by its package (P4, D-1.3-b): only one InstalledApps lists, never any other component.
     * Asked only by All apps' Installed apps tile ([OsMachine.LAUNCH], D-1.3-c), never for a guest.
     */
    data class Launch(val pkg: String) : OsEffect

    /** A new alert's short sound. */
    data class PlayNudge(val kind: AlertKind) : OsEffect

    /** E-35-d: [Nudge.DONE] (what a person asked for landed) or [Nudge.OOPS] (a turn failed); below every alert. */
    data class PlayAck(val nudge: Nudge) : OsEffect

    /** E-35-e: Settings, Sounds' "hear it": [nudge] once, now, on the nudges' own path (a person asked, so no quiet rule). */
    data class HearNudge(val nudge: Nudge) : OsEffect

    data class Persist(val settings: OsSettings) : OsEffect

    /** Ask BoxMachine for the wire's mode and DND. */
    data class ApplyBoxSettings(val wireMode: String, val dnd: Boolean) : OsEffect

    /** A short kind line Bob shows and says: why something was refused, or what changed when nothing else would show it. */
    data class Say(val text: String) : OsEffect

    /** The edge glows (walk-up), never a sound. */
    data class Glow(val kind: AlertKind) : OsEffect

    /** Privacy came on: the edge's one slow red breath. */
    data object PrivacyBreath : OsEffect

    /** Quick settings' volume tick at the level just set (plan section 5): a person's touch, never in Silent or at night. */
    data object VolumeTick : OsEffect

    /** Night came, with the loudest Bob may speak ([cap]), or went (null): the controller lowers the volume and gives it back. */
    data class NightVolume(val cap: Int?) : OsEffect

    /** Take photo [id] off the Gallery (Catalog.PHOTO_DELETE, gated: asked for once the sum is answered). */
    data class DeletePhoto(val id: String) : OsEffect

    /**
     * Meet Bob's card [card] is up: Bob waves at the first and points at what the card asks for (plan section 34). The
     * screen plays it on the rig ([fun.openbob.box.OsController.tour] → [fun.openbob.box.ui.Cue.Tour] →
     * [fun.openbob.box.ui.BobDirector.tourMove], E-34-c). Only ever emitted out of [OsModel.wordsOnly] — at night or in
     * Silent the card's words are all there is.
     */
    data class TourMove(val card: Int) : OsEffect
}

/** Bob OS's navigation and settings logic, pure like BoxMachine: (model, event, now) -> (model, effects). */
object OsMachine {
    data class Step(val model: OsModel, val effects: List<OsEffect>)

    const val CONFIRM_MS = 10_000L
    /** How long a voice move's announce strip runs before it acts (D-37-e), once Bob is free. */
    const val ANNOUNCE_MS = 2_000L
    /** A hold that is never armed (Bob stays busy) is dropped this long after it froze, without acting. */
    const val PENDING_MAX_MS = 60_000L
    /** A hold's due a hair early (the timer's wait against the wall clock) still counts, so the Tick never drops it. */
    const val DUE_SLACK_MS = 50L
    /** Unlocked for grown-ups this long, fixed from the right answer: a touch never extends it (decision D28). */
    const val UNLOCK_MS = 120_000L
    /** The gate's card closes by itself when nobody answers it. */
    const val GATE_MS = 30_000L
    const val INFO_MS = 8_000L
    /** A missed timer's banner tells whoever comes back, then goes by itself (C-19-n). */
    const val TIMER_MS = 3_600_000L
    /** How long the Undo banner offers an unpinned app back (plan section 4). */
    const val UNDO_MS = 6_000L
    const val AMBIENT_RESUME_MS = 15_000L
    const val ALERTS_MAX = 5
    const val RECENTS_MAX = 8
    const val PINS_MAX = 4
    /** The loudest Bob speaks at night (plan section 18). */
    const val NIGHT_VOLUME_CAP = 3
    /** How long the "Back to normal" chip offers the way out of an automatic scene switch (E-9.2-c). */
    const val SCENE_AUTO_MS = 8_000L

    const val SAY_HOUSEHOLD = "That's just for the household"
    const val SAY_PRIVACY_TAP = "For privacy, turn me back on with a tap"
    /**
     * Guest mode's tap while locked with past guests to pick from (C-26.3-h): it asks the grown-up gate and then changes
     * nothing, so the picker opens only once the sum is answered and the names stay behind the gate.
     */
    const val GUEST_PICK = "pick"
    /** The confirm card's target for forgetting past guests ([OsEvent.ForgetGuest]): the box's own, never in the catalog. */
    const val FORGET_GUEST = "guest:forget"
    /**
     * Row 26.1 (owner O1 a): the "Who's this?" picker's own moves. They are the box's, never in the catalog, so voice, the
     * web and the control channel never reach them; a touch is the only source. [WHO_PICK]'s value is a saved name, null
     * or empty for Just Bob; [WHO_CLOSE] lets it go unanswered.
     */
    const val WHO_PICK = "who:pick"
    const val WHO_CLOSE = "who:close"
    /** Row 26.1: a name typed in Settings ([WHO_ADD]'s value). */
    const val WHO_ADD = "who:add"
    /** The confirm card's target for forgetting every household name ([FORGET_PEOPLE]): the box's own, never in the catalog. */
    const val FORGET_PEOPLE = "people:forget"
    /**
     * All apps' Installed apps tile (D-1.3-c): Go's value is the package, and a touch asks [OsEffect.Launch]. The box's own,
     * never in the catalog, so voice, remote and control never reach it; a guest is refused with [SAY_HOUSEHOLD], and a
     * locked box asks the grown-up gate first.
     */
    const val LAUNCH = "os:launch"
    const val SAY_GUEST_TAP = "A grown-up can end guest mode on my screen"
    /** Guest mode needs a server that keeps a guest's turns private (os_settings); offline counts as not knowing. */
    const val SAY_GUEST_SERVER = "Guest mode needs a newer Bob server"
    /** Guest mode on (saved) with a server that does not keep guests private: the screen stays a guest's, and Bob says so. */
    const val SAY_GUEST_UNGUARDED = "My server can't keep guests private yet"
    const val SAY_PRIVACY_ON = "Privacy is on. Turn it off first"
    const val SAY_NOT_HERE = "I don't have that one yet"
    /** A voice value the setting does not take (brightness 5000, "NaN"): Bob has the setting, just not that value (D-37-f2). */
    const val SAY_CANT_SET = "I can't set it to that"
    /** Voice "cancel" with no announced move held (D-37-e2): refused, so the model never hears Done for nothing. */
    const val SAY_NOTHING_TO_CANCEL = "There's nothing to cancel"
    const val SAY_VOICE_OFF = "That one's switched off for voice"
    const val SAY_DOCK_FULL = "The dock is full. Unpin one first"
    const val SAY_MIC_OFF = "My mic is off. Turn it back on with a tap"
    const val SAY_GROWN_UP = "A grown-up can unlock that on my screen"
    /** A voice ui's ui_result while only a confirm card waits: anyone at the box may tap yes (the gate's is [SAY_GROWN_UP], D-24.1-h). */
    const val SAY_ASKED = "Tap yes on my screen to finish"
    /** A voice ui's ui_result while another card or Bob's moment holds the screen (D-24.1-g). */
    const val SAY_BUSY = "I'm busy right now, try again in a moment"
    const val SAY_HANDS_FREE = "I'm listening for “Hey Bob” again"
    /** Bedtime came (the night schedule's start): Bob's goodnight as the night theme comes on. */
    const val SAY_GOODNIGHT = "Goodnight! Sleep tight"
    /** Wake-up came (the night schedule's end): Bob's gentle good morning as the day theme comes back. */
    const val SAY_MORNING = "Good morning, sunshine!"
    /**
     * Meet Bob (plan section 34): a card nobody touches moves on after this long, and the last card's move on ends the
     * tour and marks it seen. Counted on the machine's own clock ([tick]), never a timer thread.
     */
    const val MEET_MS = 20_000L
    /**
     * Meet Bob's cards in order (plan section 34): the greeting first (Bob waves and says it), then one move each. The
     * drawing is the shell's (E-34-b); this is the one list the state, the timing and the cards all read. A guest sees
     * [MEET_GUEST_CARD] alone ([meetCards]). The Home card names the dock's button: D29 dropped the bottom-edge swipe on
     * the Portal (a swipe up opens Meta's panel and goes nowhere), so only Home finishes it.
     */
    val MEET_CARDS = listOf(
        "Hi, I'm Bob. Touch me to talk",
        "Press Home in the dock to go home",
        "Swipe from the left edge to go back, down from the top for quick settings",
    )
    /** A guest's whole tour (plan section 34): one card, because everything else on the box is the household's. */
    const val MEET_GUEST_CARD = "Touch Bob to talk. Photos, music and timers are yours."
    /** The tour's three catalog moves ([MEET], [MEET_NEXT], [MEET_SKIP]): the one set outside the guest lock. */
    private val MEET_MOVES = setOf(Catalog.MEET, Catalog.MEET_NEXT, Catalog.MEET_SKIP)

    private const val MINUTE_MS = 60_000L
    private const val DAY_MIN = 24 * 60
    private val SEPARATORS = Regex("[\\s-]+")

    fun step(m: OsModel, e: OsEvent, now: Long): Step {
        val fx = ArrayList<OsEffect>()
        // What the box reported, or the settings just loaded, are already where they belong: nothing goes back, and a
        // restore says nothing.
        val loaded = e is OsEvent.SettingsLoaded
        var next = reduce(m, e, now, fx)
        // Meet Bob (plan section 34): the card showing is finished by doing the move it asks for, and the next card comes
        // in this same step. Any other move behaves as it always does and leaves the tour where it is; one a waiting card
        // held (a control go, security review F4) did not happen, so it finishes nothing.
        if (!loaded && !heldMove(m, e)) next = finishedMeet(next, e, now, fx)
        if (!loaded) next = callDnd(m, kitchenVolume(m, next, fx))
        // Night shows the night clock, so nightfall ends the slideshow however it comes.
        if (next.nightNow && !m.nightNow && next.top == Surface.Ambient) next = leaveAmbient(next)
        if (!loaded && next.mode == Mode.MIC_OFF && m.mode != Mode.MIC_OFF) next = next.copy(beforeMicOff = m.mode)
        if (byPerson(e)) next = next.copy(lastTouchMs = now)
        if (next.micOn != m.micOn) fx += OsEffect.SetMic(next.micOn)
        if (next.cameraOn != m.cameraOn) fx += OsEffect.SetCameraAllowed(next.cameraOn)
        if ((next.mode == Mode.SILENT) != (m.mode == Mode.SILENT)) fx += OsEffect.SetSilent(next.mode == Mode.SILENT)
        if (next.brightness != m.brightness) fx += OsEffect.SetBrightness(next.brightness)
        if (next.quietNow != m.quietNow) fx += OsEffect.NightVolume(NIGHT_VOLUME_CAP.takeIf { next.quietNow })
        if (!loaded && e !is OsEvent.BoxSettingsChanged && (next.mode != m.mode || next.dnd != m.dnd)) {
            fx += OsEffect.ApplyBoxSettings(next.mode.wire(next.wireMode), next.dnd)
        }
        if (!loaded && next.settings != m.settings) fx += OsEffect.Persist(next.settings)
        // Switching modes says nothing aloud, except back to hands-free (plan section 6), and only when Bob can hear.
        if (!loaded && next.mode == Mode.HANDS_FREE && m.mode != Mode.HANDS_FREE && next.micOn) fx += OsEffect.Say(SAY_HANDS_FREE)
        // Voice can turn the mic off but never back on, so Bob says how.
        if (e is OsEvent.Go && e.source == Source.VOICE && m.micOn && !next.micOn) fx += OsEffect.Say(SAY_MIC_OFF)
        if (landed(m, next, e) && nudges(next, AlertKind.INFO)) fx += OsEffect.PlayAck(Nudge.DONE)
        if (e == OsEvent.TurnFailed && nudges(next, AlertKind.INFO)) fx += OsEffect.PlayAck(Nudge.OOPS)
        if (e == OsEvent.TimerSet && nudges(next, AlertKind.INFO)) fx += OsEffect.PlayAck(Nudge.DONE)
        return Step(next, fx)
    }

    /**
     * Kitchen (plan section 9): entering raises the speaker one step, never above the night cap at night nor the top, and
     * never from muted; leaving gives back the volume before it, unless a person moved it in Kitchen: then theirs stays
     * (the night cap's own rule, [NightCalm.givenBack]). A restart in Kitchen is a load, never an entry, so it never steps again.
     */
    private fun kitchenVolume(m: OsModel, next: OsModel, fx: MutableList<OsEffect>): OsModel {
        val was = m.scene == KITCHEN
        val inKitchen = next.scene == KITCHEN
        return when {
            inKitchen && !was -> {
                val cap = if (next.quietNow) NIGHT_VOLUME_CAP else range("qs:volume").last
                val up = next.volume + 1
                if (next.volume == 0 || up > cap) next.copy(kitchenBefore = null, kitchenRaised = null)
                else next.copy(volume = up, kitchenBefore = next.volume, kitchenRaised = up).also { fx += OsEffect.SetVolume(up) }
            }
            was && !inKitchen -> {
                val back = NightCalm.givenBack(next.volume, next.kitchenRaised, next.kitchenBefore)
                back?.let { fx += OsEffect.SetVolume(it) }
                next.copy(volume = back ?: next.volume, kitchenBefore = null, kitchenRaised = null)
            }
            else -> next
        }
    }

    /**
     * The Call scene (plan section 9): entering turns do not disturb on; leaving gives back the person's own (off, or a
     * timed one) unless they changed it during the call: then theirs stays ([NightCalm.givenBack], Kitchen's rule). Already
     * on when the call starts, nothing is taken, so nothing is given back.
     */
    private fun callDnd(m: OsModel, next: OsModel): OsModel {
        val was = m.scene == CALL
        val inCall = next.scene == CALL
        return when {
            inCall && !was && !next.dnd -> next.copy(dndUntilMs = Long.MAX_VALUE, callDndBefore = next.dndUntilMs)
            was && !inCall -> {
                val back = NightCalm.givenBack(next.dndUntilMs, Long.MAX_VALUE.takeIf { next.callDndBefore != null }, next.callDndBefore)
                next.copy(dndUntilMs = back ?: next.dndUntilMs, callDndBefore = null)
            }
            else -> next
        }
    }

    /**
     * The Selfie scene follows the selfie in progress: it starts, the scene becomes Selfie; it ends, the scene before comes
     * back. A scene a person pinned is never moved.
     */
    private fun selfieScene(m: OsModel, shown: Boolean): OsModel = when {
        // E-9.2-d: a call (or an automatic Call scene a restart woke up in) holds the scene and its DND. A pin holds too.
        m.inCall || m.scene == CALL || m.sceneManual -> m
        shown && m.scene != SELFIE -> m.copy(scene = SELFIE, sceneBeforeSelfie = m.scene)
        !shown && m.scene == SELFIE -> m.copy(scene = m.sceneBeforeSelfie ?: Catalog.SCENES.first(), sceneBeforeSelfie = null)
        else -> m
    }

    /**
     * The scenes with a layout of their own (plan 9.1): Kitchen's bigger timers and captions (E-9.1-c) and Game's
     * scoreboard (E-9.1-g) both key on their id, so the shell and the machine say them the same way.
     */
    const val KITCHEN = "kitchen"
    const val GAME = "game"
    const val CALL = "video_call"
    const val SELFIE = "selfie"

    /** The edge glow's colour: the top alert's tone, or null when there is none. */
    fun edgeTone(model: OsModel): Tone? = model.alerts.firstOrNull()?.kind?.tone

    private fun reduce(m: OsModel, e: OsEvent, now: Long, fx: MutableList<OsEffect>): OsModel = when (e) {
        // A card someone may be answering at the box is never swapped or closed from afar (security review F4).
        is OsEvent.Go -> when {
            cardHeldFrom(m, e.source) -> m
            e.target == FORGET_GUEST -> if (e.source == Source.TOUCH) askForget(m, e.value, now) else m
            e.target == FORGET_PEOPLE -> if (e.source == Source.TOUCH) askForgetPeople(m, now) else m
            e.target == WHO_PICK -> if (e.source == Source.TOUCH) pickPerson(m, e.value, now, fx) else m
            e.target == WHO_CLOSE -> if (e.source == Source.TOUCH) m.copy(who = null) else m
            e.target == WHO_ADD -> if (e.source == Source.TOUCH) addPerson(m, e.value) else m
            e.target == LAUNCH -> launch(m, e.value, e.source, now, fx)
            else -> go(m, Catalog.canonical(e.target), e.value, e.source, now, fx)
        }
        is OsEvent.Back -> if (cardHeldFrom(m, e.source)) m else back(m.copy(lastRefusal = null))
        is OsEvent.CloseRecent ->
            m.copy(recents = m.recents - e.app, places = m.places - e.app, stack = m.stack.filterNot { it is Surface.App && it.app == e.app })
        // A touch brings the slideshow's chrome back; a second one leaves it.
        OsEvent.Touched -> when {
            m.top != Surface.Ambient -> m
            m.ambient.paused -> leaveAmbient(m)
            else -> m.copy(ambient = m.ambient.copy(paused = true))
        }
        is OsEvent.Tick -> tick(m, e.localMinuteOfDay, now, fx).also { bedtime(m, e.localMinuteOfDay)?.let { fx += OsEffect.Say(it) } }
        // A selfie in progress is the Selfie scene; when it ends the scene before it comes back (E-9.1-f).
        is OsEvent.SelfieShown -> selfieScene(m, e.shown)
        // E-9.2-d: the call fact alone; the Call scene itself still goes through the system scene path (OsController.call).
        is OsEvent.Call -> if (m.inCall == e.active) m else m.copy(inCall = e.active)
        // The kitchen chip's scene, or none: only the signal's own call moves it, so a repeated one changes nothing.
        is OsEvent.SceneSuggest -> if (m.sceneSuggest == e.scene) m else m.copy(sceneSuggest = e.scene)
        // E-9.2-b4: "Not now" takes the chip down and quiets that scene until the evening ends, in the one step.
        is OsEvent.SceneSnooze ->
            m.copy(sceneSuggest = null, sceneMemory = Scenes.notNow(m.sceneMemory, e.scene, now, e.zone))
        // Talking to Bob wakes the screen and puts quick settings and the gate's card away.
        // A held move's bar runs only while Bob is free: busy freezes it full, free starts it full again.
        // Row 26.1: a session's first turn asks who is here, unless a household name already answers it.
        is OsEvent.BobBusy -> (if (e.busy) leaveAmbient(m).copy(bobBusy = true, quickSettings = false, gate = null) else m.copy(bobBusy = false))
            .let { if (e.busy) sessionWho(it, now) else it }
            // Row 26.1: a greeting picked mid-turn waits for the turn to end (a Notice is dropped while Bob listens or
            // speaks); it is one shot, and Silent or night at that moment keeps it unspoken.
            .let { n ->
                val line = n.greeting
                if (!e.busy && line != null) {
                    if (!n.wordsOnly) fx += OsEffect.Say(line)
                    n.copy(greeting = null)
                } else n
            }
            .let { if (e.busy == m.bobBusy) it else it.copy(pending = it.pending?.let { p -> held(p.target, p.value, p.label, it, now).pending }) }
        // E-2.1-d: the slideshow is the resting face; a screen that stops resting keeps what it shows.
        is OsEvent.Resting -> m.copy(resting = e.resting)
        OsEvent.TurnFailed, OsEvent.TimerSet -> m
        is OsEvent.PendingDue -> m.pending?.takeIf { it.untilMs == e.untilMs && it.armed && now >= it.untilMs - DUE_SLACK_MS && now < it.untilMs + PENDING_MAX_MS }
            ?.let { p -> go(m.copy(pending = null), p.target, p.value, Source.VOICE, now, fx, afterAnnounce = true) } ?: m
        OsEvent.CancelPending -> m.copy(pending = null)
        // A lit room ends the dawn: from then on a dark room is night again.
        is OsEvent.Dark -> m.copy(dark = e.dark, dawn = m.dawn && e.dark)
        is OsEvent.TasksIn -> m.copy(tasks = e.tasks, enabledApps = m.enabledApps + Catalog.TASKS)
        // A walk-up only glows: it never makes a sound, nor ends the slideshow.
        OsEvent.Presence -> m.also { if (m.top == Surface.Ambient || m.nightNow) fx += OsEffect.Glow(AlertKind.INFO) }
        is OsEvent.AlertIn -> alertIn(m, e.alert.copy(atMs = now), fx)
        is OsEvent.DismissAlert -> m.copy(alerts = m.alerts.filterNot { it.id == e.id })
        is OsEvent.ForgetGuest -> askForget(m, e.name, now)
        is OsEvent.ConfirmAnswer -> {
            val c = m.confirm
            val asked = m.copy(confirm = null)
            if (c == null || !e.yes || now >= c.untilMs) asked
            else if (c.target == FORGET_GUEST) asked.copy(pastGuests = asked.pastGuests.filter { c.value != null && !it.equals(c.value, ignoreCase = true) })
            // Row 26.1: the names and the last choice go together, so a forgotten name never stays the current person.
            else if (c.target == FORGET_PEOPLE) asked.copy(people = emptyList(), person = null, who = null)
            else go(asked, c.target, c.value, Source.TOUCH, now, fx, confirmed = true)
        }
        // Not gated: it only puts back what a grown-up took off the dock a moment ago.
        is OsEvent.UndoUnpin -> m.undo?.let { u ->
            val back = e.take && now < u.untilMs && u.app !in m.pins && m.pins.size < PINS_MAX
            if (back) m.copy(pins = m.pins.take(u.at) + u.app + m.pins.drop(u.at), undo = null) else m.copy(undo = null)
        } ?: m
        is OsEvent.GateSeed -> m.copy(gateSeed = e.seed)
        is OsEvent.GateDigit -> gateDigit(m, e.digit, now, fx)
        OsEvent.GateErase -> m.gate?.let { m.copy(gate = it.copy(typed = it.typed.dropLast(1))) } ?: m
        OsEvent.GateClose -> m.copy(gate = null)
        OsEvent.Lock -> lock(m)
        is OsEvent.RemoteStarted -> m.copy(remote = e.by)
        OsEvent.RemoteEnded -> m.copy(remote = null)
        // Guest mode already on (a restart) with a server that does not keep guests private: the screen stays a guest's
        // (the safe side), and Bob says once that the server is not protecting them.
        is OsEvent.GuestServer -> m.copy(guestServer = e.supported).also {
            if (e.supported == false && m.guestServer != false && m.guest != null) fx += OsEffect.Say(SAY_GUEST_UNGUARDED)
        }
        is OsEvent.SettingsLoaded -> load(m, e.settings)
        // Meet Bob (plan section 34): the tour runs once per box, from the first welcome; a fresh token un-sees it.
        OsEvent.Welcomed -> if (m.seen || m.meetBob != null) m else meet(m, now, fx)
        OsEvent.FreshToken -> if (!m.seen && m.meetBob == null) m else m.copy(seen = false, meetBob = null)
        is OsEvent.NotificationPrivacySet -> m.copy(notificationPrivacy = e.privacy)
        is OsEvent.PersonalitySet -> m.copy(personality = e.personality)
        is OsEvent.VoiceCommandsSet -> m.copy(voiceCommands = e.commands)
        is OsEvent.AmbientSet -> m.copy(ambient = e.ambient.copy(paused = m.ambient.paused)).let {
            if (it.ambient.enabled && it.ambient.kinds.isNotEmpty()) it else leaveAmbient(it)
        }
        is OsEvent.BoxSettingsChanged -> {
            val wire = Mode.ofWire(e.wireMode)
            m.copy(
                volume = e.volume.coerceIn(range("qs:volume")),
                wireMode = if (wire != null) e.wireMode else m.wireMode,
                mode = if (wire == null || m.mode == Mode.MIC_OFF || m.mode == Mode.SILENT) m.mode else wire,
                // On from the server has no end of its own; a timer set here keeps its end.
                dndUntilMs = if (!e.dnd) 0 else if (m.dnd) m.dndUntilMs else Long.MAX_VALUE,
            )
        }
    }

    /**
     * Reach [id] with [raw] from [source]; [confirmed] once the confirm card said yes (its checks passed when it asked).
     * Any move but the card's own answer cancels a waiting confirm (plan section 24) and the grown-up gate's card; Back
     * takes cancelling it as its step.
     *
     * The grown-up gate (decision D28) is this one rule: a [Target.gated] target asked for at the box ([Source.atTheBox])
     * while it is locked puts the gate's card up, with the move waiting behind it, instead of acting. Every way in is this
     * same Go (a tile, a pin, All apps, a card in Recents, voice), so none goes around it. It comes before the risky
     * action's confirm, which is asked once the sum is answered.
     */
    private fun go(
        model: OsModel, target: String, raw: String?, source: Source, now: Long, fx: MutableList<OsEffect>, confirmed: Boolean = false,
        afterAnnounce: Boolean = false,
    ): OsModel {
        // An old id (docs/naming.md) goes on as the catalog's own: the stack, Recents and the pins hold only those.
        val id = Catalog.canonical(target)
        val asked = model.copy(lastRefusal = null)
        // Any move but the picker's own answer puts the picker away (it is a greeting, not a mode): Back and its Close do too.
        val m = asked.copy(confirm = null, gate = null, pending = null, who = null)
        val t = Catalog.find(id) ?: return m
        // D31: from afar the mic may go off but never back on; before the guest lock and the gate, so no sum for nothing.
        if (fromAfar(source) && reopensMic(id, raw?.let(::token), m)) return m
        if (!confirmed) {
            // A guest reaches guest targets only; a remote move is the owner helping from afar.
            // Meet Bob's own three (plan section 34) sit outside that lock: they change nothing but the tour, and a
            // guest standing at the box must still be able to skip it. They stay out of [Catalog.guestTargets], which
            // is the wire's list of what a guest's *turn* may name.
            val guest = m.guest != null && source != Source.REMOTE
            if (id !in MEET_MOVES && !Catalog.reachable(t, m.enabledApps, guest)) {
                return refuse(m, if (Catalog.reachable(t, m.enabledApps, guest = false)) SAY_HOUSEHOLD else SAY_NOT_HERE, fx)
            }
            if (source == Source.VOICE && id in m.voiceEdits.disabled) return refuse(m, SAY_VOICE_OFF, fx)
            // A protection never comes off by voice: said at once, with no sum to answer for nothing.
            if (source == Source.VOICE && t.risk == Risk.CONFIRM && turnsOff(id, raw?.let(::token), m)) {
                return refuse(m, if (id == Catalog.GUEST) SAY_GUEST_TAP else SAY_PRIVACY_TAP, fx)
            }
            // Guest mode starts only where the server keeps a guest's turns private: said at once, no sum, no card.
            if (startsGuest(id, raw?.let(::token), m) && m.guestServer != true) return refuse(m, SAY_GUEST_SERVER, fx)
            if (t.gated && source.atTheBox && !unlockedAt(m, now)) return ask(m, id, raw, source, now, fx)
        }
        val v = raw?.let(::token)
        // Every check passed: a voice move is announced and held (D-37-e), unless a card already asked or it is not one to hold.
        // A value the catalog does not take ("NaN" from a model, a number out of range) is refused at once, never announced.
        if (source == Source.VOICE && !confirmed && !afterAnnounce && announced(t, v, m)) {
            return if (Catalog.accepts(t, raw)) held(id, raw, t.label, m, now) else refuse(m, SAY_CANT_SET, fx)
        }
        return when {
            id == Catalog.GUEST && v == GUEST_PICK -> m
            id == Catalog.BACK -> back(asked)
            // Meet Bob (plan section 34): the tour's three own moves. Any source, guest or household, unlocked or not:
            // the tour is Bob's greeting, it changes no setting, and Skip is on screen for whoever stands there.
            id == Catalog.MEET -> meet(m, now, fx)
            id == Catalog.MEET_NEXT -> advance(m, now, fx)
            id == Catalog.MEET_SKIP -> endMeet(m)
            // "Cancel" drops the held move, or closes a waiting confirm or gate card (m has none of them now); with nothing
            // to drop it is refused, never a silent Done (D-37-e2). A guest's cancel never meets a move the household held:
            // guest mode starts only through go() (above, pending = null) or load() (a restore, pending = null), and cancel
            // can only stop a move, never perform one.
            id == Catalog.CANCEL -> if (model.pending != null || model.confirm != null || model.gate != null) m
                else refuse(m, SAY_NOTHING_TO_CANCEL, fx)
            // Turning a protection off asks first, and never by voice: a person at the box, or the owner from afar, ends it.
            // Guest mode coming on asks first too (it hides the household's things), and may be asked for by voice.
            // A control go is never confirmed: a risky target always waits on the household's yes at the box.
            // A control go that would change nothing (privacy as it is, guest off with nobody here) puts no card up.
            t.risk == Risk.CONFIRM && !confirmed && source == Source.CONTROL && changesNothing(id, v, m) -> m
            t.risk == Risk.CONFIRM && !confirmed && (source == Source.CONTROL || asksFirst(id, v, m)) ->
                if (turnsOff(id, v, m)) m.copy(confirm = Confirm(id, "off", now + CONFIRM_MS))
                // The card's words follow its value: privacy's is the direction ("on" here), so its yes never reads "Turn off".
                else if (id == "privacy") m.copy(confirm = Confirm(id, "on", now + CONFIRM_MS))
                else m.copy(confirm = Confirm(id, raw?.trim()?.ifEmpty { null } ?: "on", now + CONFIRM_MS))
            else -> when (t.kind) {
                TargetKind.NAV -> nav(m, id)
                TargetKind.APP -> openApp(m, id, raw?.trim()?.takeIf { it.isNotEmpty() })
                TargetKind.SETTING -> setting(m, id, raw, v, now, fx, source)
            }
        }
    }

    /**
     * A control go or Back while the confirm card or the gate's card is up changes nothing: the answer carries no card
     * identity, so a person's tap in flight must land on the card they saw (security review F4). Touch and voice move on.
     */
    fun cardHeldFrom(m: OsModel, source: Source): Boolean = source == Source.CONTROL && (m.confirm != null || m.gate != null)

    /** The gate's card with a new sum, the move waiting behind it. By voice Bob says where to answer: typed, never spoken. */
    private fun ask(m: OsModel, id: String, raw: String?, source: Source, now: Long, fx: MutableList<OsEffect>): OsModel {
        val (sum, seed) = Sums.next(m.gateSeed, m.lastSum)
        if (source == Source.VOICE) fx += OsEffect.Say(SAY_GROWN_UP)
        return m.copy(gate = Gate(sum, id, raw, source, now + GATE_MS), gateSeed = seed, lastSum = sum)
    }

    /**
     * A digit on the gate's pad. The second one answers: right, the box is unlocked for [UNLOCK_MS] and the waiting move
     * runs; wrong, the card closes and nothing else happens (no count, no lockout: the next try gets a new sum).
     */
    private fun gateDigit(m: OsModel, digit: Int, now: Long, fx: MutableList<OsEffect>): OsModel {
        val g = m.gate ?: return m
        // An expired card closes on any digit, before the next Tick would: it never unlocks nor runs its move (D-1.3-c3).
        if (now >= g.untilMs) return m.copy(gate = null)
        if (digit !in 0..9) return m
        val typed = g.typed + digit
        if (typed.length < 2) return m.copy(gate = g.copy(typed = typed))
        val closed = m.copy(gate = null)
        if (typed.toInt() != g.sum.answer) return closed
        if (g.target == LAUNCH) return launch(closed.copy(unlockedUntilMs = now + UNLOCK_MS), g.value, g.source, now, fx)
        // The gate's card was the announcement: the move runs at once.
        return go(closed.copy(unlockedUntilMs = now + UNLOCK_MS), g.target, g.value, g.source, now, fx, afterAnnounce = true)
    }

    /**
     * The one rule for which voice moves are announced (D-37-e): apps and settings with a phrase. Not the volume, nor
     * navigation, nor privacy and guest mode (their confirm card is the announcement), nor a protection switching on (the
     * mic or the camera off), which acts at once.
     */
    private fun announced(t: Target, v: String?, m: OsModel): Boolean = when {
        t.kind == TargetKind.NAV || t.phrases.isEmpty() -> false
        t.id == "qs:volume" || t.id == "privacy" || t.id == Catalog.GUEST -> false
        // The mic toggle is the Mic off mode, so either way to it acts at once.
        t.id == "qs:mic" -> onOff(v, m.micOn) != false
        t.id == "mode" -> Mode.of(v) != Mode.MIC_OFF
        t.id == "qs:camera" -> onOff(v, m.cameraOn) != false
        else -> true
    }

    /** [target] held with its bar full: running while Bob is free, frozen (and dropped after [PENDING_MAX_MS]) while he is busy. */
    private fun held(target: String, value: String?, label: String, m: OsModel, now: Long): OsModel =
        m.copy(pending = Pending(target, value, label, now + if (m.bobBusy) PENDING_MAX_MS else ANNOUNCE_MS, armed = !m.bobBusy))

    /** Locked (the padlock, or the time is up): an open grown-up app goes home, and a confirm waiting on one is dropped. */
    private fun lock(m: OsModel): OsModel {
        val locked = m.copy(unlockedUntilMs = 0, confirm = m.confirm?.takeUnless { gated(it.target) })
        val top = locked.top
        val home = if (top is Surface.App && gated(top.app)) nav(locked, "home") else locked
        return home.copy(stack = home.stack.filterNot { it is Surface.App && gated(it.app) })
    }

    private fun gated(id: String): Boolean = id == FORGET_GUEST || Catalog.find(id)?.gated == true

    /** Forgetting past guests asks the confirm card, and only of a grown-up past the gate (the names are behind it). */
    private fun askForget(m: OsModel, name: String?, now: Long): OsModel =
        if (!m.unlocked) m else m.copy(confirm = Confirm(FORGET_GUEST, name?.trim()?.ifEmpty { null }, now + CONFIRM_MS))

    /**
     * Row 26.1: the first turn of a session (a wake or a tap) asks who is here, but only while nobody is chosen yet
     * ([OsModel.person] null), the household has saved names ([OsModel.people]), and no guest is visiting. It is a
     * greeting, not a setting, so it never asks for the grown-up sum; Just Bob answers it for good.
     */
    private fun sessionWho(m: OsModel, now: Long): OsModel =
        if (m.who == null && m.guest == null && m.person == null && m.people.isNotEmpty() && m.meetBob == null) {
            m.copy(who = WhoPicker(m.people, now))
        } else m

    /**
     * Row 26.1: the picker's answer. [raw] null or blank is Just Bob (kept as "", so the picker is not asked again); a
     * name must be one the box has saved. A household name is greeted on the box only, never by the server, and never
     * out loud at night or in Silent ([OsModel.wordsOnly], the guest hello's rule).
     */
    private fun pickPerson(m: OsModel, raw: String?, now: Long, fx: MutableList<OsEffect>): OsModel {
        if (m.guest != null) return m
        val name = raw?.trim().orEmpty()
        val person = if (name.isEmpty()) "" else People.saved(m.people, name) ?: return m
        val line = if (person.isNotEmpty() && !m.wordsOnly) "Hi $person!" else null
        // The picker is answered during the turn's first listening: a Notice would be dropped now, so the greeting is
        // held one shot and said when the turn ends ([OsEvent.BobBusy] false). Outside a turn it can be said at once.
        if (line != null && !m.bobBusy) fx += OsEffect.Say(line)
        return m.copy(person = person, who = null, lastTouchMs = now, greeting = line.takeIf { m.bobBusy })
    }

    /** Row 26.1: a household name typed in Settings. On the box only; a blank, repeated or unsafe name adds nothing. */
    private fun addPerson(m: OsModel, raw: String?): OsModel {
        if (m.guest != null || raw.isNullOrBlank()) return m
        val people = People.add(m.people, raw)
        return if (people == m.people) m else m.copy(people = people)
    }

    /**
     * Row 26.1: "forget names" asks the confirm card first, and only of a grown-up past the gate: the box's own names are
     * private. Its yes clears the names and the last choice together.
     */
    private fun askForgetPeople(m: OsModel, now: Long): OsModel =
        if (!m.unlocked) m else m.copy(confirm = Confirm(FORGET_PEOPLE, null, now + CONFIRM_MS))

    /**
     * Unlocked at [now]: before the window's end, and no further from it than [UNLOCK_MS]. The window is counted on the
     * wall clock, so one that ends further away than it can last means the clock was set back: locked, never stretched.
     */
    private fun unlockedAt(m: OsModel, now: Long): Boolean = now < m.unlockedUntilMs && m.unlockedUntilMs - now <= UNLOCK_MS

    /**
     * [v] turns off privacy or guest mode while it is on, or turns guest mode on (by name or not) for the household; a new
     * guest's name in guest mode asks nothing. Any other risky target always asks.
     */
    private fun asksFirst(id: String, v: String?, m: OsModel): Boolean = when (id) {
        "privacy" -> m.privacy && onOff(v, true) == false
        Catalog.GUEST -> if (m.guest != null) onOff(v, true) == false else onOff(v, false) != false
        else -> true
    }

    /** [v] starts guest mode for the household (by name or not): not a new name for a guest already here. */
    private fun startsGuest(id: String, v: String?, m: OsModel): Boolean = id == Catalog.GUEST && m.guest == null && onOff(v, false) != false

    /** [v] turns privacy or guest mode off while it is on: a protection coming off. */
    private fun turnsOff(id: String, v: String?, m: OsModel): Boolean = when (id) {
        "privacy" -> m.privacy && onOff(v, true) == false
        Catalog.GUEST -> m.guest != null && onOff(v, true) == false
        else -> false
    }

    /** [v] leaves privacy as it is, or ends guest mode with no guest here. */
    private fun changesNothing(id: String, v: String?, m: OsModel): Boolean = when (id) {
        "privacy" -> onOff(v, m.privacy) == m.privacy
        Catalog.GUEST -> m.guest == null && onOff(v, false) == false
        else -> false
    }

    private fun nav(m: OsModel, id: String): OsModel = when (id) {
        // Home puts every app away and keeps each one's place: its pin or its card in Recents brings it back there.
        "home" -> leaveAmbient(m).copy(stack = listOf(Surface.Home), quickSettings = false,
            places = m.places + m.stack.filterIsInstance<Surface.App>().filter { it.pages.isNotEmpty() }.associate { it.app to it.pages })
        // "Close this": the app on top closes and leaves recents, CloseRecent by voice.
        "close" -> (m.top as? Surface.App)?.let { top ->
            m.copy(stack = m.stack.dropLast(1), recents = m.recents - top.app, places = m.places - top.app, quickSettings = false)
        } ?: m
        "recents" -> if (m.top == Surface.Recents) m.copy(stack = m.stack.dropLast(1))
            else leaveAmbient(m).let { it.copy(stack = it.stack - Surface.Recents + Surface.Recents, quickSettings = false) }
        "qs" -> leaveAmbient(m).copy(quickSettings = true)
        else -> m.copy(quickSettings = false) // qs:close
    }

    /** The gate's card and a waiting confirm first (they sit above everything), then quick settings, the top app's page, the top surface; never past Home. */
    private fun back(m: OsModel): OsModel {
        val top = m.top
        return when {
            m.gate != null -> m.copy(gate = null)
            m.confirm != null -> m.copy(confirm = null)
            m.pending != null -> m.copy(pending = null)
            m.quickSettings -> m.copy(quickSettings = false)
            // Row 26.1: the picker is a greeting, not a setting; Back lets it go unanswered like its own Close.
            m.who != null -> m.copy(who = null)
            top is Surface.App && top.pages.isNotEmpty() -> m.copy(stack = m.stack.dropLast(1) + top.copy(pages = top.pages.dropLast(1)))
            top == Surface.Ambient -> leaveAmbient(m)
            m.stack.size > 1 -> m.copy(stack = m.stack.dropLast(1))
            else -> m
        }
    }

    /**
     * App [id] on top, and only once: one already open, or put away by Home ([OsModel.places]), comes up as it was left.
     * It joins recents; an app that drops off them loses its place. A [page] goes on top of its pages when it is in front,
     * or opens it at that page from anywhere else.
     */
    private fun openApp(m: OsModel, id: String, page: String?): OsModel {
        val awake = leaveAmbient(m)
        val stack = awake.stack - Surface.Recents
        val open = stack.filterIsInstance<Surface.App>().firstOrNull { it.app == id }
        val pages = when {
            page == null -> open?.pages ?: m.places[id].orEmpty()
            open == null || open != stack.last() -> listOf(page)
            open.pages.lastOrNull() == page -> open.pages
            else -> open.pages + page
        }
        val recents = (listOf(id) + (m.recents - id)).take(RECENTS_MAX)
        return awake.copy(stack = stack.filterNot { it == open } + Surface.App(id, pages), recents = recents,
            places = (m.places - id).filterKeys { it in recents }, quickSettings = false)
    }

    private fun setting(m: OsModel, id: String, raw: String?, v: String?, now: Long, fx: MutableList<OsEffect>, source: Source): OsModel = when (id) {
        // The speaker may have moved under it (the volume keys, the web), so the volume is set even when it looks the same.
        "qs:volume" -> number(raw)?.coerceIn(range(id))?.let { volume ->
            fx += OsEffect.SetVolume(volume)
            if (source == Source.TOUCH && volume > 0 && m.mode != Mode.SILENT && !m.quietNow) fx += OsEffect.VolumeTick
            m.copy(volume = volume)
        } ?: m
        "qs:brightness" ->
            if (v == "auto") m.copy(brightness = null) else number(raw)?.let { m.copy(brightness = it.coerceIn(range(id))) } ?: m
        // The mic toggle is the Mic off mode: on goes back to the mode before it.
        "qs:mic" -> when (onOff(v, m.micOn)) {
            true -> when {
                m.micOn -> m
                m.privacy -> refuse(m, SAY_PRIVACY_ON, fx)
                else -> m.copy(mode = if (m.beforeMicOff == Mode.SILENT) Mode.SILENT else wireAsMode(m))
            }
            false -> if (m.micOn) m.copy(mode = Mode.MIC_OFF) else m
            null -> m
        }
        "qs:camera" -> when (onOff(v, m.cameraOn)) {
            true -> when {
                m.cameraOn -> m
                m.privacy -> refuse(m, SAY_PRIVACY_ON, fx)
                else -> m.copy(camera = true)
            }
            false -> m.copy(camera = false)
            null -> m
        }
        "qs:wifi" -> m.also { fx += OsEffect.OpenWifi }
        Catalog.PORTAL -> m.also { fx += OsEffect.OpenPortalSettings }
        Catalog.PHOTO_DELETE -> m.also { raw?.trim()?.takeIf { it.isNotEmpty() }?.let { fx += OsEffect.DeletePhoto(it) } }
        WorldClocks.TARGET -> m.copy(worldClocks = WorldClocks.parse(raw))
        Catalog.TOUCH_SOUNDS -> onOff(v, m.touchSounds)?.let { m.copy(touchSounds = it) } ?: m
        Catalog.HEAR -> m.also { Nudge.entries.firstOrNull { it.name.equals(raw?.trim(), ignoreCase = true) }?.let { fx += OsEffect.HearNudge(it) } }
        FamilyBoard.ADD -> FamilyBoard.parseAdd(raw)?.let { (who, text) -> m.copy(familyNotes = FamilyBoard.add(m.familyNotes, who, text, now)) } ?: m
        FamilyBoard.DELETE -> raw?.trim()?.toLongOrNull()?.let { m.copy(familyNotes = FamilyBoard.remove(m.familyNotes, it)) } ?: m
        Catalog.BEDTIME -> minuteOf(raw)?.let { m.copy(night = m.night.copy(fromMin = it, scheduleOn = true)) } ?: m
        Catalog.WAKE -> minuteOf(raw)?.let { m.copy(night = m.night.copy(untilMin = it, scheduleOn = true)) } ?: m
        "dnd" -> when (onOff(v, m.dnd)) {
            true -> m.copy(dndUntilMs = Long.MAX_VALUE)
            false -> m.copy(dndUntilMs = 0)
            // "@<epoch ms>": the end the web set (OsController.fromWeb), kept exactly so the box's report matches it; one
            // already past is off. Never said: voice values come from the catalog's words and numbers.
            null -> v?.removePrefix("@")?.takeIf { v.startsWith("@") }?.toLongOrNull()?.let { at -> m.copy(dndUntilMs = if (at > now) at else 0) }
                ?: (if (v == "morning") untilMorning(m) else number(raw)?.coerceIn(range(id)))
                    ?.let { m.copy(dndUntilMs = now + it * MINUTE_MS) } ?: m
        }
        // Off comes here only once confirmed (or when already off): the mic and the camera come back as they were.
        "privacy" -> when (onOff(v, m.privacy)) {
            true -> if (m.privacy) m else m.copy(privacy = true).also { fx += OsEffect.PrivacyBreath }
            false -> m.copy(privacy = false)
            null -> m
        }
        "mode" -> Mode.of(v)?.let { m.copy(mode = it, wireMode = it.wire(m.wireMode)) } ?: m
        Catalog.PERSONALITY -> Personality.of(v)?.let { m.copy(personality = it) } ?: m
        "night" -> if (v == "auto") m.copy(nightForced = null) else onOff(v, m.nightNow)?.let { m.copy(nightForced = it) } ?: m
        // Whether the slideshow starts by itself; off also ends one on screen.
        "ambient" -> onOff(v, m.ambient.enabled)?.let { on ->
            val set = m.copy(ambient = m.ambient.copy(enabled = on))
            if (on) set else leaveAmbient(set)
        } ?: m
        // A person's pick pins the scene; an automatic one (the box's own, Source.SYSTEM) never moves a pinned scene, and
        // "normal mode" is the default scene with the pin cleared. Either way a scene that was chosen takes the
        // suggestion chip with it (E-9.2-b3). Leaving a scene for normal mode also holds *that* scene for an hour
        // (E-9.2-b4), so the signal does not put it straight back: the memory and the pin change are one copy. The
        // default scene itself is not held - nothing was showing and nobody suggested it.
        "scene" -> when {
            v == Catalog.NORMAL -> m.copy(
                scene = Catalog.SCENES.first(),
                sceneManual = false,
                sceneSuggest = null,
                // E-9.2-c: the way back is taken, so its chip goes; the automatic scene is held an hour (Scenes).
                sceneAuto = null,
                sceneAutoAt = 0,
                sceneMemory = if (m.scene == Catalog.SCENES.first()) m.sceneMemory
                    else Scenes.backToNormal(m.sceneMemory, m.scene, now),
            )
            v == null || v !in Catalog.SCENES -> m
            // E-9.2-c: an automatic switch leaves "Back to normal" up for SCENE_AUTO_MS; a pinned scene is never moved,
            // and a switch to the scene already showing is no switch (no chip).
            source == Source.SYSTEM -> when {
                m.sceneManual || m.scene == v -> m
                else -> m.copy(scene = v, sceneSuggest = null, sceneAuto = v, sceneAutoAt = now)
            }
            else -> m.copy(scene = v, sceneManual = true, sceneSuggest = null, sceneAuto = null, sceneAutoAt = 0)
        }
        // At most four pins are kept, a held one (an app not on this box yet) among them; four kept make room by dropping
        // the oldest held one, so a held app turning on never pushes newer pins off the dock.
        "pin" -> appOf(v)?.let { app ->
            when {
                app in m.pinned -> m
                app !in m.enabledApps -> refuse(m, SAY_NOT_HERE, fx)
                m.pins.size < PINS_MAX -> m.copy(pins = m.pins + app)
                else -> m.pins.firstOrNull { it !in m.pinned }?.let { held -> m.copy(pins = m.pins - held + app) }
                    ?: refuse(m, SAY_DOCK_FULL, fx)
            }
        } ?: m
        // Its Undo banner offers it back for a few seconds, where it was.
        "unpin" -> appOf(v)?.let { app ->
            val at = m.pins.indexOf(app)
            if (at < 0) m else m.copy(pins = m.pins - app, undo = Unpinned(app, at, now + UNDO_MS))
        } ?: m
        // Either way quick settings close, so the home it changes is in sight.
        // Checked again here: the server may have gone away while the confirm card waited.
        Catalog.GUEST -> if (startsGuest(id, v, m) && m.guestServer != true) refuse(m, SAY_GUEST_SERVER, fx) else when (onOff(v, m.guest != null)) {
            true -> if (m.guest != null) m else enterGuest(m, "")
            false -> m.copy(guest = null, quickSettings = false) // confirmed, or no guest
            // A guest the box has met keeps the spelling it saved ("grandma" by voice is still "Grandma").
            null -> raw.orEmpty().trim().let { said -> m.pastGuests.firstOrNull { it.equals(said, ignoreCase = true) } ?: said }
                .let { name -> enterGuest(m, name).also { welcome(m, name, fx) } }
        }
        else -> m
    }

    /**
     * Guest mode for [name] ("" for a guest who gave none): the household's apps close on the way in, and leave Recents
     * too, so a guest is never shown what they may not open.
     */
    private fun enterGuest(m: OsModel, name: String): OsModel {
        // The grown-up who started it is done: locked at once, so a guest's tap on the way out asks the sum again and the
        // strip shows no open padlock. The household's pages (an album, a list) go too, in what stays open as in Recents.
        val guest = m.copy(guest = name, pastGuests = PastGuests.add(m.pastGuests, name), quickSettings = false, unlockedUntilMs = 0,
            // Row 26.1: a guest is never asked "Who's this?"; the household's names wait for them to leave.
            who = null)
        return guest.copy(stack = guest.stack.filter { it !is Surface.App || guest.allowed(it.app) }.map { if (it is Surface.App) it.copy(pages = emptyList()) else it },
            recents = guest.recents.filter(guest::allowed), places = emptyMap())
    }

    /**
     * Row 26.3: Bob greets a named guest, by name: back again if the box has met them (any case), else a first hello.
     * Kept as quiet as the volume tick: never in Silent or the night calm.
     */
    private fun welcome(m: OsModel, name: String, fx: MutableList<OsEffect>) {
        if (name.isEmpty() || m.wordsOnly) return
        val back = m.pastGuests.any { it.equals(name, ignoreCase = true) }
        fx += OsEffect.Say(if (back) "Hi $name, welcome back!" else "Hi $name, nice to meet you!")
    }

    /**
     * Meet Bob starts at its first card (plan section 34), and the box is marked seen only when the tour ends
     * ([advance]'s last card, or [endMeet]), so a box killed mid-tour runs it again from the first card on its next
     * welcome. While it runs, [OsModel.meetBob] keeps a second welcome from restarting it. [MEET_CARDS]' first line is
     * Bob's greeting; like the guest's hello it is never said at night or in Silent ([OsModel.wordsOnly]) — the card's
     * own words are on screen either way.
     */
    private fun meet(m: OsModel, now: Long, fx: MutableList<OsEffect>): OsModel {
        val tour = MeetBob(0, now, guest = m.guest != null)
        sayCard(m, tour, fx)
        return m.copy(meetBob = tour)
    }

    /**
     * The tour's next card: 20 s of nobody touching it, a person saying or tapping Next, or the card's own move done
     * ([finishedMeet]). The card after the last one is no card, so the last card's move on ends the tour, which is then
     * marked seen: that is the one place a tour that ran to its end is remembered (Skip is [endMeet]'s). A guest's tour
     * is [MEET_GUEST_CARD] alone, so its first finish ends it.
     */
    private fun advance(m: OsModel, now: Long, fx: MutableList<OsEffect>): OsModel {
        val tour = m.meetBob ?: return m
        val card = tour.card + 1
        if (card >= meetCards(tour).size) return m.copy(meetBob = null, seen = true)
        val next = tour.copy(card = card, sinceMs = now)
        sayCard(m, next, fx)
        return m.copy(meetBob = next)
    }

    /**
     * The card's own move done while the tour runs (plan section 34: each card is finished by doing it): touching Bob
     * (a turn starts) finishes the greeting, Home finishes the Home card, and Back or quick settings finish the last
     * one. Only the card's own move counts; anything else leaves the tour as it is. [m] is already the event's own
     * result, so the move still happened, and the next card comes in this same step, never an extra Tick.
     */
    private fun finishedMeet(m: OsModel, e: OsEvent, now: Long, fx: MutableList<OsEffect>): OsModel {
        val tour = m.meetBob ?: return m
        val home = e is OsEvent.Go && Catalog.canonical(e.target) == "home"
        val back = e is OsEvent.Back || (e is OsEvent.Go && Catalog.canonical(e.target) == Catalog.BACK)
        val quickSettings = e is OsEvent.Go && Catalog.canonical(e.target) == "qs"
        val done = if (tour.guest) {
            // The guest's one card asks for the touch, as the greeting does.
            e == OsEvent.BobBusy(true)
        } else when (tour.card) {
            0 -> e == OsEvent.BobBusy(true)
            1 -> home
            // Back and quick settings are the last card's two moves.
            else -> back || quickSettings
        }
        // Only a person's own move finishes a card: a go or Back the box itself made (Source.SYSTEM) did nothing.
        return if (done && byPerson(e)) advance(m, now, fx) else m
    }

    /** The event was ignored as a move because a card a person may be answering is up ([cardHeldFrom]); it finishes no card. */
    private fun heldMove(m: OsModel, e: OsEvent): Boolean = when (e) {
        is OsEvent.Go -> cardHeldFrom(m, e.source)
        is OsEvent.Back -> cardHeldFrom(m, e.source)
        else -> false
    }

    /**
     * The tour's cards as this box shows them (plan section 34): a guest sees one ([MEET_GUEST_CARD]), the household the
     * three [MEET_CARDS]. The shell draws these and [advance] counts them, so the two can never disagree.
     */
    fun meetCards(tour: MeetBob): List<String> = if (tour.guest) listOf(MEET_GUEST_CARD) else MEET_CARDS

    /**
     * Bob says the card's line and moves for it (wave, point). Out of [OsModel.wordsOnly] — Silent, or the night calm —
     * he does neither: the card's own words, which [fun.openbob.box.ui.os] draws from [OsModel.meetBob], are all there is.
     * The one night/Silent rule the guest's hello already used.
     */
    private fun sayCard(m: OsModel, tour: MeetBob, fx: MutableList<OsEffect>) {
        if (m.wordsOnly) return
        fx += OsEffect.Say(meetCards(tour).getOrElse(tour.card) { MEET_CARDS.first() })
        fx += OsEffect.TourMove(tour.card)
    }

    /** Skip: the tour ends at once (and is seen, however it was left); with none running there is nothing to end. */
    private fun endMeet(m: OsModel): OsModel = if (m.meetBob == null) m else m.copy(meetBob = null, seen = true)

    /** Minutes until the night schedule ends ("until morning"), from the last Tick's minute; null before the first. */
    private fun untilMorning(m: OsModel): Int? = m.minute.takeIf { it >= 0 }?.let { (m.night.untilMin - it - 1).mod(DAY_MIN) + 1 }

    /** A minute of the local day (0..1439) from a tap's value, or null. */
    private fun minuteOf(raw: String?): Int? = raw?.trim()?.toIntOrNull()?.takeIf { it in 0 until DAY_MIN }

    /**
     * Bob's line as the clock passes bedtime (goodnight) or wake-up (good morning) on the night schedule, or null. Only
     * the schedule's own crossing, never the first Tick, a forced night or a dark room: the night theme itself comes from
     * [OsModel.nightNow], so the words and the theme never disagree.
     */
    fun bedtime(m: OsModel, minute: Int): String? = when {
        !m.night.scheduleOn || m.night.fromMin == m.night.untilMin -> null
        crossed(m.minute, minute, m.night.fromMin) -> SAY_GOODNIGHT
        crossed(m.minute, minute, m.night.untilMin) -> SAY_MORNING
        else -> null
    }

    private fun tick(m: OsModel, minute: Int, now: Long, fx: MutableList<OsEffect>): OsModel {
        // The quiet minutes count from the first Tick when nobody has touched the box yet.
        var n = m.copy(minute = minute, lastTouchMs = if (m.lastTouchMs == 0L) now else m.lastTouchMs)
        // Wake-up in a dark room starts the dawn (row 39.7); bedtime ends it.
        when (bedtime(m, minute)) {
            SAY_MORNING -> n = n.copy(dawn = m.dark)
            SAY_GOODNIGHT -> n = n.copy(dawn = false)
        }
        // A forced night lasts until the morning, a forced day until the evening.
        val forced = m.nightForced
        if (forced != null && crossed(m.minute, minute, if (forced) m.night.untilMin else m.night.fromMin)) n = n.copy(nightForced = null)
        if (n.dndUntilMs in 1..now) n = n.copy(dndUntilMs = 0)
        val c = n.confirm
        if (c != null && now >= c.untilMs) n = n.copy(confirm = null)
        // The backup for a hold whose due never came: an unarmed one at its drop time, an armed one well past its end.
        val p = n.pending
        if (p != null && now >= p.untilMs + if (p.armed) PENDING_MAX_MS else 0) n = n.copy(pending = null)
        if (n.unlocked && !unlockedAt(n, now)) n = lock(n)
        val g = n.gate
        if (g != null && now >= g.untilMs) n = n.copy(gate = null)
        if (n.undo != null && now >= n.undo.untilMs) n = n.copy(undo = null)
        // E-9.2-c: "Back to normal" offers the way out of an automatic scene for SCENE_AUTO_MS; the box's own clock ends
        // the window (no timer thread), and a clock set back ends it too rather than stretching it.
        val auto = n.sceneAuto
        if (auto != null && (now < n.sceneAutoAt || now - n.sceneAutoAt >= SCENE_AUTO_MS)) n = n.copy(sceneAuto = null, sceneAutoAt = 0)
        n = n.copy(alerts = n.alerts.filterNot { a -> lifeMs(a.kind)?.let { now - a.atMs >= it } == true })
        // Meet Bob (plan section 34): a card nobody touches moves on after MEET_MS, and the last card's move on ends
        // the tour. One clock, the same Tick the rest of the box runs on — no timer of its own.
        val tour = n.meetBob
        if (tour != null && now - tour.sinceMs >= MEET_MS) n = advance(n, now, fx)
        if (n.top == Surface.Ambient && n.ambient.paused && now - n.lastTouchMs >= AMBIENT_RESUME_MS) {
            n = n.copy(ambient = n.ambient.copy(paused = false))
        }
        if (ambientDue(n, now)) n = n.copy(stack = n.stack + Surface.Ambient)
        return n
    }

    /** The slideshow starts on a quiet Home: at rest, nothing open over it, nobody talking, not at night, untouched long enough. */
    private fun ambientDue(m: OsModel, now: Long): Boolean =
        m.resting && m.stack == listOf(Surface.Home) && !m.quickSettings && m.confirm == null && m.gate == null && m.alerts.none { it.kind.urgent } &&
            !m.bobBusy && !m.nightNow && m.ambient.enabled && m.ambient.kinds.isNotEmpty() && now - m.lastTouchMs >= m.ambient.startAfterMs

    /** The local clock passed [minute] on its way from [from] to [to], across midnight too; never on the first Tick. */
    private fun crossed(from: Int, to: Int, minute: Int): Boolean = when {
        from < 0 || from == to -> false
        from < to -> minute in from + 1..to
        else -> minute > from || minute <= to
    }

    /** A new alert takes its place by priority, newest first; past [ALERTS_MAX] the lowest and oldest go. */
    private fun alertIn(m: OsModel, a: Alert, fx: MutableList<OsEffect>): OsModel {
        val known = m.alerts.any { it.id == a.id }
        val alerts = (listOf(a) + m.alerts.filterNot { it.id == a.id })
            .sortedWith(compareByDescending<Alert> { it.kind.rank }.thenByDescending { it.atMs })
            .take(ALERTS_MAX)
        if (a !in alerts) return m.copy(alerts = alerts)
        if (!known && nudges(m, a.kind)) fx += OsEffect.PlayNudge(a.kind)
        val shown = m.copy(alerts = alerts)
        return if (a.kind.urgent) leaveAmbient(shown) else shown
    }

    /** How long an alert of [kind] stays by itself, or null: until it is dismissed. */
    private fun lifeMs(kind: AlertKind): Long? = when (kind) {
        AlertKind.INFO -> INFO_MS
        AlertKind.TIMER -> TIMER_MS
        else -> null
    }

    /**
     * Plan sections 11 and 18: urgent and baby always sound; info only out of Silent, DND and night. A timer never nudges:
     * its ring is already the sound (C-19-n).
     *
     * E-11.1-d, section 11's "an alert during a call (light only)": while the box is in the Call scene no kind sounds at
     * all, urgent and baby included - the banner and the edge light still show it (and urgent still keeps the screen),
     * only the chime is withheld, so nobody's call is interrupted. The rule keys on the scene alone, so it holds whether
     * the box entered the scene or a person pinned it, and DND off during the call does not reopen it. Leaving the scene
     * restores the rule for the *next* alert; a nudge missed in the call is never replayed.
     */
    private fun nudges(m: OsModel, kind: AlertKind): Boolean =
        m.scene != CALL && (kind.urgent || (kind != AlertKind.TIMER && m.mode != Mode.SILENT && !m.hushed))

    /** The saved settings: the wire's mode unless Mic off or Silent (the wire keeps the other three itself). */
    private fun load(m: OsModel, s: OsSettings): OsModel {
        val loaded = m.copy(
            // Saved under old ids too (docs/naming.md): each comes back as the catalog names it now.
            pins = s.pins.map(Catalog::canonical).distinct().take(PINS_MAX),
            night = s.night,
            ambient = s.ambient.copy(paused = m.ambient.paused),
            brightness = s.brightness?.coerceIn(range("qs:brightness")),
            edits = CommandEdits(s.edits.aliases.mapKeys { Catalog.canonical(it.key) }, s.edits.disabled.map(Catalog::canonical).toSet()),
            mode = if (s.mode == Mode.MIC_OFF || s.mode == Mode.SILENT) s.mode else wireAsMode(m),
            notificationPrivacy = s.notificationPrivacy,
            privacy = s.privacy,
            camera = s.camera,
            touchSounds = s.touchSounds,
            beforeMicOff = s.beforeMicOff,
            // Kept as saved, past or not: the box's own do not disturb comes back on with it, and the first Tick ends one
            // whose time is up and tells the box, so a restart overnight never leaves it on for good.
            dndUntilMs = s.dndUntilMs.coerceAtLeast(0),
            pastGuests = PastGuests.clean(s.pastGuests),
            // Row 26.1: the household's names and the last pick come back; the picker itself never does (never saved).
            people = People.clean(s.people),
            person = s.person?.let { p -> if (p.isEmpty()) "" else People.saved(People.clean(s.people), p) },
            who = null,
            worldClocks = s.worldClocks,
            familyNotes = s.familyNotes,
            personality = s.personality,
            // No selfie lives through a restart, so an automatic Selfie scene comes back as the default.
            scene = if (s.scene == SELFIE && !s.sceneManual) Catalog.SCENES.first() else s.scene,
            sceneManual = s.sceneManual,
            kitchenBefore = s.kitchenBefore,
            kitchenRaised = s.kitchenRaised,
            callDndBefore = s.callDndBefore,
            // Meet Bob (plan section 34): seen or not, restored exactly; a running tour is never carried across a restart.
            seen = s.seen,
            meetBob = null,
            // A restart never carries a held move (D-7.2-b4): not into guest mode, whatever order the events come in.
            pending = null,
        )
        // A restart mid-visit keeps the guest's boundary but never remembers a guest the household forgot (C-26.3-g).
        val guest = s.guest?.let { enterGuest(loaded, it).copy(pastGuests = loaded.pastGuests) } ?: loaded.copy(guest = null)
        return if (guest.ambient.enabled) guest else leaveAmbient(guest)
    }

    private fun leaveAmbient(m: OsModel): OsModel = m.copy(stack = m.stack - Surface.Ambient, ambient = m.ambient.copy(paused = false))

    /**
     * All apps' Installed apps tile (D-1.3-c). Only a touch at the box: anything else changes nothing, not even a waiting
     * card. Then the guest lock (a guest never opens the household's apps: Catalog.reachable's household line), then the
     * grown-up gate on a locked box (the list may hold Android Settings, a browser or a store), which launches once
     * answered. OsController starts only an app InstalledApps lists.
     */
    private fun launch(model: OsModel, pkg: String?, source: Source, now: Long, fx: MutableList<OsEffect>): OsModel {
        if (source != Source.TOUCH) return model
        // A tap on an installed app is a person's own move: it drops a held voice move (D-37 review).
        val m = model.copy(lastRefusal = null, confirm = null, gate = null, pending = null)
        return when {
            m.guest != null -> refuse(m, SAY_HOUSEHOLD, fx)
            pkg.isNullOrBlank() -> m
            !unlockedAt(m, now) -> ask(m, LAUNCH, pkg, source, now, fx)
            else -> m.also { fx += OsEffect.Launch(pkg) }
        }
    }

    private fun refuse(m: OsModel, line: String, fx: MutableList<OsEffect>): OsModel {
        fx += OsEffect.Say(line)
        return m.copy(lastRefusal = line)
    }

    /** A move from afar (the owner's web settings, the control channel): it may close the mic, never reopen it (D31). */
    private fun fromAfar(source: Source): Boolean = source == Source.REMOTE || source == Source.CONTROL

    /** Setting [id] to [v] would turn the mic on: the mic toggle on, or a mode out of Mic off. */
    private fun reopensMic(id: String, v: String?, m: OsModel): Boolean = when (id) {
        "qs:mic" -> onOff(v, m.micOn) == true
        "mode" -> m.mode == Mode.MIC_OFF && Mode.of(v).let { it != null && it != Mode.MIC_OFF }
        else -> false
    }

    /** The mode the wire is in, hands-free for one this box doesn't know. */
    private fun wireAsMode(m: OsModel): Mode = Mode.ofWire(m.wireMode) ?: Mode.HANDS_FREE

    /** The catalog's range for setting [id]: one source for the volume, the brightness and DND's minutes. */
    private fun range(id: String): IntRange = checkNotNull(Catalog.find(id)?.value?.range) { id }

    /** [v] as on (true) or off (false) for a setting that is [on] now: no value toggles it, anything else is null. */
    private fun onOff(v: String?, on: Boolean): Boolean? = when (v) {
        null -> !on
        "on" -> true
        "off" -> false
        else -> null
    }

    /** A whole number in [raw] ("6.4" is 6), or null. */
    private fun number(raw: String?): Int? = raw?.trim()?.toDoubleOrNull()?.takeIf { it.isFinite() }?.roundToInt()

    /** The app [v] names by its id, with or without "app:" (as a model may say it), or null. */
    private fun appOf(v: String?): String? =
        v?.let { if (it.startsWith("app:")) it else "app:$it" }?.let(Catalog::find)?.takeIf { it.kind == TargetKind.APP }?.id

    /** A value as the catalog writes it: "Hands free" and "hands-free" are hands_free. */
    private fun token(raw: String): String = raw.trim().lowercase().replace(SEPARATORS, "_")

    /**
     * E-35-d: a setting a person asked for changed (never the box's own SYSTEM move, a restore or the wire's report). A
     * slider dragged by hand (a ranged setting by touch) says nothing: the slider is its own answer.
     */
    private fun landed(m: OsModel, next: OsModel, e: OsEvent): Boolean =
        byPerson(e) && next.settings != m.settings &&
            !(e is OsEvent.Go && (e.source == Source.TOUCH || e.source == Source.GESTURE) && Catalog.find(Catalog.canonical(e.target))?.value?.range != null)

    /** A person did it (not the clock, a sensor, the server or the box itself): the quiet minutes start again. */
    private fun byPerson(e: OsEvent): Boolean = when (e) {
        is OsEvent.Go -> e.source != Source.SYSTEM
        is OsEvent.Back -> e.source != Source.SYSTEM
        OsEvent.Touched, is OsEvent.BobBusy, is OsEvent.ConfirmAnswer, is OsEvent.DismissAlert, is OsEvent.CloseRecent,
        is OsEvent.GateDigit, OsEvent.GateErase, OsEvent.GateClose, OsEvent.Lock, is OsEvent.UndoUnpin -> true
        else -> false
    }
}
