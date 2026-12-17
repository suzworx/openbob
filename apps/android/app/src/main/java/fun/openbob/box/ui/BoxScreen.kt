package `fun`.openbob.box.ui

import android.provider.Settings
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.paddingFromBaseline
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.compose.ui.unit.sp
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.privateLine
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Live
import `fun`.openbob.box.Pose
import `fun`.openbob.box.Ring
import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.Screen
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.TourCue
import `fun`.openbob.box.ringLabel
import `fun`.openbob.box.ui.motion.feedBob
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.components.fitStyle
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Server
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

/**
 * How Bob OS frames Bob's stage ([BoxView]'s frame; without one it is the bare stage). While Bob has the floor
 * ([forward]: a turn, a card, a line he must say) he stands centre stage as on the bare screen; otherwise he rests at
 * [rest] ([Spot.HOME] beside the tiles, [Spot.PEEK] in an app's corner) and the shell's [surface] has the screen. The
 * shell draws its [surface] under him, its [dock] over him and its [strip] over everything (a blank screen keeps its dot); each is
 * told what [chromeFor] lets it show now. With a frame the stage draws no clock and no status icons of its own (the
 * strip holds them) and a tap talks only on Bob ([tapReaches]). [banner] is the id of the shell's banner on top: Bob
 * points at a new one once (row 32.1).
 */
internal class Frame(
    val forward: Boolean,
    val rest: Spot,
    /**
     * An app's empty state has the stage (C-4.1-g): at [Spot.PEEK] Bob is not drawn and a tap on his corner does nothing.
     * A function, read again in the draw phase: the app claims the stage in an effect, after the first composition, and
     * the first frame must already be without the corner Bob (C-4.1-m2).
     */
    val restHidden: () -> Boolean = { false },
    /**
     * Rows 2.1/17: the shell's one line under Bob is suppressed (`BobOs` sets it over the cached show while the link is
     * down, so the offline banner is the one message). Not the same as [forward]: he still peeks and the surface shows.
     */
    val lineHidden: Boolean = false,
    val surface: @Composable BoxScope.(shown: Boolean) -> Unit,
    val dock: @Composable BoxScope.(shown: Boolean) -> Unit,
    val strip: @Composable BoxScope.(chrome: Chrome) -> Unit,
    val banner: String? = null,
    /** Bob OS's dawn ([fun.openbob.box.os.OsModel.dawn]): the day in a still-dark room, its backlight at the night's floor. */
    val dawn: Boolean = false,
    /** Bob OS's notification privacy (row 19): a ringing card under PRIVATE or AUTO says only what the private banner says. */
    val privacy: NotificationPrivacy = NotificationPrivacy.FULL,
    /**
     * The top app's page has the whole screen now (D-40.4-e2: the slideshow with its controls gone): [chromeFor] hides the
     * strip and the dock. A function read again on each frame, like [restHidden]: the app claims it in an effect.
     */
    val immersive: () -> Boolean = { false },
    /** The prop Bob OS's state puts on him ([propFor]) and whether his button glows for Push to talk ([pushToTalkFor]). */
    val prop: Prop = Prop.NONE,
    val pushToTalk: Boolean = false,
    /** Bob OS's scene ([fun.openbob.box.os.OsModel.scene]): Kitchen's bigger timers and captions read it (E-9.1-c). */
    val scene: String? = null,
    /** Meet Bob's card the rig was last asked to move for (E-34-c), or null while no tour runs. */
    val tour: TourCue? = null,
    /** When the walk-up's light was asked for (E-3.3-c; 0: never): Bob glances up once, the edge glows. */
    val glow: Long = 0,
    /** Row 16: how this box's personality moves him (null reads as Cheerful). */
    val personality: `fun`.openbob.box.wire.Personality? = null,
)

/** What Bob OS may show around Bob now: its surface, its dock, its whole strip, or of the strip only the privacy [dot]. */
internal data class Chrome(val surface: Boolean, val dock: Boolean, val strip: Boolean, val dot: Boolean, val immersive: Boolean = false)

/** Whether the chrome is immersive now ([Chrome.immersive]): the surface's page drops its header with the strip and dock. */
internal val LocalImmersiveChrome = compositionLocalOf { false }

/**
 * The shell around Bob's stage. A blank screen, the night's calm and the selfie's camera show only the privacy dot. A ring takes the screen under the strip (it wants any tap, and its card is as tall as the screen); a sheet
 * from the bottom ([sheet]) covers the dock and dims the surface. While Bob has the floor ([forward]) the surface makes
 * way and the dock stays, so Home is never more than one move away.
 */
internal fun chromeFor(forward: Boolean, calm: Boolean, camera: Boolean, ringing: Boolean, sheet: Boolean, blank: Boolean,
    immersive: Boolean = false): Chrome = when {
    // A blank screen still listens (a voice turn lights it): the privacy dot stays, as in the calm (plan 13.1).
    blank || calm || camera -> Chrome(surface = false, dock = false, strip = false, dot = true)
    ringing -> Chrome(surface = false, dock = false, strip = true, dot = true)
    sheet -> Chrome(surface = !forward, dock = false, strip = true, dot = true)
    // An immersive page (the slideshow, its controls gone) fills the screen: only the privacy dot stays over it. Bob taking
    // the floor brings the dock back; a touch ends it (the page's own rule), so Back and Home are one tap away.
    immersive && !forward -> Chrome(surface = true, dock = false, strip = false, dot = true, immersive = true)
    else -> Chrome(surface = !forward, dock = true, strip = true, dot = true)
}

/**
 * Where Bob stands: asleep at night, on a sheet's edge, beside a card, else at [rest] (Bob OS, while he rests: beside the
 * tiles or peeking from an app's corner), else centre stage.
 */
internal fun spotFor(calm: Boolean, sheet: Boolean, card: Boolean, rest: Spot?): Spot = when {
    calm -> Spot.NIGHT
    sheet -> Spot.SHEET
    card -> Spot.BESIDE
    else -> rest ?: Spot.CENTRE
}

/**
 * Bob rests where do not disturb may dim him: [idle] (at Ready, untouched for the idle minute), no selfie, and in the
 * shell on the home ([rest] is where he rests there; null on the bare stage). Never in an app, never under a finger.
 */
internal fun restsAtHome(idle: Boolean, s: Screen, selfie: Boolean, rest: Spot?): Boolean =
    idle && s == Screen.Ready && !selfie && (rest == null || rest == Spot.HOME)

/** Whether a press squishes Bob: in the shell only one on him; a hold on the ground, a tile or the dock is not his. */
internal fun pressReaches(shell: Boolean, onBob: Boolean): Boolean = !shell || onBob

/** Whether a finger [hit] Bob: never while he is [away] (an app's empty state has the stage, C-4.1-g). */
internal fun onBob(away: Boolean, hit: Boolean): Boolean = !away && hit

/** Whether the screen reader finds Bob's node: not while he is [away], so it never lands on an empty corner. */
internal fun bobSpoken(away: Boolean): Boolean = !away

/** What a tap on Bob does now, for a screen reader's action: he talks, he stops listening, or he stops. */
internal fun bobAction(act: Act): String = when (act) {
    Act.LISTENING -> "Done talking"
    Act.THINKING, Act.SPEAKING -> "Stop Bob"
    Act.ASLEEP -> "Wake Bob"
    else -> "Talk to Bob"
}

/**
 * Whether a tap is Bob's (D5, D20). In the [shell], where tiles and a dock share the screen, only one that lands on him
 * ([onBob]): it talks, or stops him. A ring still stops at any tap and the night's glow still lifts at any tap. The bare
 * screen, with nothing else on it, takes them all.
 */
internal fun tapReaches(shell: Boolean, onBob: Boolean, ringing: Boolean, calm: Boolean): Boolean = !shell || onBob || ringing || calm

/**
 * Bob's stage on the Portal (data/bob-ds-v2/SPEC.md), his conversation layer: Bob is the attention system, alive on his
 * ground, with one line under him and a card beside him when an answer has a shape or a timer rings (he dances to it).
 * The app shows it inside Bob OS's [frame] (ui/os/BobOs.kt), where the box's settings are an app. Without a frame it is
 * the bare stage that the JVM renders of his conversation use: a quiet clock, status icons only when something needs a
 * look, and every tap his.
 *
 * [visuals] gives Bob's per-frame inputs (BoxController.visuals: the levels, the follow-up window, the wake moments);
 * it is read only in Bob's frame loop and draw, never in composition, so a level change redraws Bob and recomposes
 * nothing.
 */
@Composable
internal fun BoxView(model: BoxModel, live: Live, onTap: () -> Unit, onPreviewView: (PreviewView?) -> Unit, onInstallUpdate: () -> Unit,
    onLaterUpdate: () -> Unit, visuals: () -> BoxVisuals = NoVisuals, frame: Frame? = null, onHeardTap: (String) -> Unit = {},
    onSelfieKeep: () -> Unit = {}, onSelfieRetake: () -> Unit = {}) {
    val shell = frame != null
    // Plan 9.1: the Kitchen scene's own sizes (timers huge, captions bigger); every other scene keeps the stage's.
    val kitchen = inKitchen(frame?.scene)
    // On the bare screen Bob always has the floor.
    val forward = frame?.forward ?: true
    val s = model.screen
    val selfie = model.selfie?.takeIf { it.shown }
    // Screen off from the companion app; a selfie shows over it, and it comes back after.
    val blank = live.blank && selfie == null
    // The night glow: the backlight's own rule (a selfie is never left at the night floor).
    val calm = live.calm && selfie == null
    // The selfie: the live camera covers the screen, then the shot waits in the review and the photo stands beside Bob as a print.
    val view = selfieView(selfie, live.selfiePhoto != null)
    val camera = view == SelfieView.CAMERA
    val photo = live.selfiePhoto
    val print = if (view == SelfieView.PRINT && selfie != null && photo != null) Print(photo, printLine(selfie.caption)) else null
    val review = if (view == SelfieView.REVIEW && selfie != null && photo != null) Review(photo, selfie) else null
    val inspecting = LocalInspectionMode.current
    // The dawn keeps the night's floor too, under the day's theme, until the room is lit: idle only (NightCalm.brightness).
    val dawn = frame?.dawn == true && selfie == null
    if (!inspecting) WindowBrightness(calm, model.settings.dnd, restsAtHome(live.idle, s, selfie != null, frame?.rest), blank, live.brightness,
        dawn, live.idle)

    // The follow-up window: Bob has answered and listens on without the wake word (BoxMachine, FollowUp).
    val follow = s is Screen.Reply
    // A timer or alarm ringing: its card beside Bob, who dances at Ready (the machine keeps him there and night calm away).
    val ringing = model.ringing
    // Plan 9.1 (E-9.1-g): the Game scene's scoreboard, from the last game the server sent; an ended board stays (BoxMachine).
    val gameBoard = model.game.takeIf { frame?.scene == OsMachine.GAME }
    // A card stands aside for the selfie: the camera covers it, then the print takes its place. In the shell a card is
    // Bob's while he has the floor (a ring always has it); the scoreboard stays at rest too.
    val card = cardFor(s, model.scene, ringing, gameBoard)
        .takeIf { selfie == null && (forward || ringing != null || it is Card.Game) }
    val update = updateFor(live.update, s, selfie = selfie != null, blank = blank, calm = live.calm, ringing = ringing != null)
    val act = actFor(s, calm, follow)
    // A card, the print or the review waits beside Bob: he makes way for any of them (the review is the print's paper).
    val beside = card != null || print != null || review != null
    // The update sheet's place: Bob rides its edge, live (read in his layer block as the sheet moves).
    val updatePlace = remember { SheetPlace(update != null) }
    val sheetTop = remember { SheetTopAt { height -> updatePlace.top(height) } }
    // The shell around him: what it may show now, and whether its dock is under him (it lifts his stage line).
    // A banner on top ends an immersive page's hold, so the chrome comes back with it.
    val chrome = chromeFor(forward, calm, camera, ringing != null, update != null, blank,
        immersive = frame?.immersive?.invoke() == true && frame.banner == null)
    val docked = shell && chrome.dock
    // Where he rests while the shell's surface has the screen.
    val rest = frame?.rest?.takeIf { !forward }
    val spot = spotFor(calm, update != null, beside, rest)
    // The corner Bob steps out while an app's own empty state has the stage (the dock's Talk stands in for him).
    val awayFn by rememberUpdatedState { frame?.restHidden?.invoke() == true && rest == Spot.PEEK && spot == Spot.PEEK }
    val away = awayFn()
    val awayNow by rememberUpdatedState(away)
    // Hidden on the first frame stays hidden (no fade from 1); only later changes fade: the app empties, its items come
    // back, or the person leaves it (C-4.1-m2).
    val stageFade = remember { Animatable(1f) }
    var stageSeeded by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        snapshotFlow { awayFn() }.collectLatest { hidden ->
            val target = if (hidden) 0f else 1f
            if (stageSeeded) stageFade.animateTo(target, OsMotion.fade()) else stageFade.snapTo(target)
            stageSeeded = true
        }
    }
    // The system's "remove animations": Bob keeps his blinks, gaze and the voice-led light, and nothing else moves.
    val reduced = reducedMotion()
    // One seed for the screen's life (a name that arrives later must not restart him mid-breath).
    val seed = remember { (model.deviceName ?: "bob").hashCode() }
    val bob = rememberBobState(seed)
    val art = rememberRigArt()
    // The person's final sentence leaves the line a second after it arrived (D-7.3-a): one recomposition then.
    // The wall clock, pinned in renders (as clockNow and ClockApp read it).
    val wall = LocalWallTime.current
    var heardGone by remember { mutableLongStateOf(0L) }
    LaunchedEffect(model.heardAt) {
        val left = model.heardAt + HEARD_LINE_MS - (wall ?: System.currentTimeMillis())
        if (left > 0) { delay(left); heardGone = model.heardAt }
    }
    // Read so the line recomposes when the sentence's second is up (the value itself is not needed).
    @Suppress("UNUSED_EXPRESSION") heardGone
    val line = lineFor(s, model, live, card != null || calm || selfie != null || frame?.lineHidden == true, follow, wall ?: System.currentTimeMillis(), rest)
    Cues(bob, Moments(screenPose(model.pose, print?.line), model.scene, card, camera, print = beside, update = update != null,
        ring = ringing?.announceId, banner = frame?.banner, bannerSide = bannerSide(spot), asleep = calm, night = live.night,
        tour = frame?.tour, glow = frame?.glow ?: 0L), reduced)
    var covered by remember { mutableStateOf(false) }
    LaunchedEffect(camera) {
        covered = false
        if (camera) {
            delay(SELFIE_COVER_MS)
            covered = true
        }
    }
    // Once the camera covers them, Bob and his ground are not drawn at all (alpha 0): the Portal's GPU, the selfie's
    // bottleneck, then draws only the camera and its overlay. They are drawn again on the frame the camera starts to go.
    val drawn = if (camera && covered) 0f else 1f
    val night = animateFloatAsState(if (calm) 1f else 0f, house(Motion.GESTURE), label = "night")
    val tap by rememberUpdatedState(onTap)
    // A ring stops at any tap and the night's glow lifts at any tap; otherwise, in the shell, a tap is Bob's only on him.
    val ringingNow by rememberUpdatedState(ringing != null)
    val calmNow by rememberUpdatedState(calm)

    Box(Modifier.fillMaxSize().background(OsColor.ground)
        .pointerInput(bob, shell) {
            coroutineScope {
                // Bob watches every finger (his eyes, pokes, drags and rubs); a drag or a rub on him is never a tap.
                launch { feedBob(bob) }
                detectTapGestures(onPress = { at ->
                    if (pressReaches(shell, onBob(awayNow, bob.isOnBob(at.x, at.y)))) {
                        bob.press()
                        tryAwaitRelease()
                        bob.release()
                    }
                }, onTap = { at ->
                    val onBob = !shell || onBob(awayNow, bob.isOnBob(at.x, at.y))
                    // On him: his giggle, and it talks unless the finger became a drag or a rub. Off him it only stops a
                    // ring or lifts the night's glow.
                    if (tapReaches(shell, onBob, ringingNow, calmNow) && (!onBob || bob.tapped())) tap()
                })
            }
        }) {
        Backdrop(night, Modifier.alpha(drawn))
        // One clock at a time: as the night falls the day clock fades (duration-state) and, once Bob has settled, the
        // NightClock fades in a beat later (Motion.STATE) on the surface spring (only the fade under reduced motion, the beat
        // kept), its figures from night-clock-y; morning plays it back. In the shell the
        // strip holds the day's clock and the status. E-11.3-a2: while a banner shows (at night only urgent or baby) the
        // NightClock steps out, so a parent woken at night sees one thing, the alert, never digits cut by it nor a clock
        // squeezed down onto sleeping Bob; it comes back a beat after the banner goes.
        if (!shell) Shown(dayClockShown(camera, calm), Modifier.padding(start = BobLayout.MARGIN.dp, top = 40.dp), enter = fadeIn(house(Motion.STATE)),
            exit = fadeOut(house(Motion.STATE))) { Clock(Type.clock) }
        Shown(nightClockShown(calm && frame?.banner == null), Modifier.fillMaxWidth(), enter = fadeIn(arrival(reduced)), exit = fadeOut(house(Motion.STATE))) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) {
                Clock(Type.nightClock, Modifier.paddingFromBaseline(top = NIGHT_CLOCK_BASELINE.dp))
            }
        }
        // Status by exception, top right: hidden under the camera and in the night's calm.
        if (!shell) AttentionIcons(if (camera || calm) emptyList() else attentionFor(s, model.settings, live), reduced,
            Modifier.align(Alignment.TopEnd).padding(top = ICONS_TOP.dp, end = BobLayout.MARGIN.dp))
        // The shell's surface (the home's tiles, an app): over the ground, under Bob, his line and a sheet's dim.
        CompositionLocalProvider(LocalImmersiveChrome provides chrome.immersive) { frame?.surface?.invoke(this, chrome.surface) }
        BottomLine(remember(line) { line }, model.turnHandle, visuals, docked, column = rememberColumn(spot), onHeardTap = onHeardTap,
            kitchen = kitchen)
        val dim = update != null
        GroundDim(dim)
        // Bob and the card beside him. The card is over him, so on his way beside it (winding up in the middle, his arm
        // reaches its place) he never covers it; under a sheet it carries the dim itself and he stands bright over it.
        Box(Modifier.fillMaxSize()) {
            // The stage box never moves (Bob's figure does), so the screen reader's action stays put: a double tap is his tap.
            // The corner Bob fades out and back (OsMotion.fade, kept under reduced motion) as an app's empty state takes the stage; the fade is read in the
            // layer, so it costs no recomposition per frame. Taps and the screen reader follow [away] at once.
            Box(Modifier.fillMaxSize().zIndex(if (dim) 1f else 0f).graphicsLayer {
                alpha = drawn * if (stageSeeded) stageFade.value else if (awayFn()) 0f else 1f }
                .then(if (!bobSpoken(away)) Modifier else Modifier.semantics {
                contentDescription = describe(act)
                onClick(bobAction(act)) { tap(); true }
            })) {
                BobStage(bob, art, act, spot, sheetTop, visuals, running = !blank && !covered,
                    quiet = update != null || line is Line.Say && !line.soft || s is Screen.Pairing, card = beside,
                    reduced = reduced, docked = docked, prop = frame?.prop ?: Prop.NONE, pushToTalk = frame?.pushToTalk == true,
                    personality = frame?.personality)
            }
            AnswerCard(card, model.timers, reduced, dim = dim, onStop = onTap, docked = docked, privacy = frame?.privacy ?: NotificationPrivacy.FULL)
        }
        // The shell's dock: over Bob's stage, under his sheets, his print and the selfie.
        frame?.dock?.invoke(this, chrome.dock)

        // A verified update waits for a tap, only at rest ([updateFor]).
        UpdateSheet(update, onInstallUpdate, onLaterUpdate, reduced, updatePlace)
        PolaroidPrint(print, reduced, onClose = onTap, review = review, onKeep = onSelfieKeep, onRetake = onSelfieRetake, docked = docked)
        // The picture Bob found (row 42.1): over his stage and print, under the selfie's camera.
        // Bob's spoken line stands above the picture's caption while it is up (I-42.1-e): under it, he said nothing on screen.
        PictureSurface(model.picture, live.picture?.takeIf { it.id == model.picture?.id }?.bitmap, onTap,
            reply = (line as? Line.Speech)?.let { l -> { Spoken(l.reply, model.turnHandle, l.readAtMs, l.said, visuals) } },
            wait = model.pictureWait, reduced = reduced)
        // In the shell the strip's privacy dot is the camera's light: it stands where the overlay's own would.
        SelfieOverlay(if (camera) selfie else null, reduced, onTap, onPreviewView, light = !shell)
        // Black over everything: Bob still hears his name, and a tap brings him back.
        if (blank) Box(Modifier.fillMaxSize().background(Color.Black).pointerInput(Unit) { detectTapGestures(onTap = { tap() }) })
        // The shell's strip (in the night's calm, over the camera and on a blank screen, only its privacy dot): over
        // everything, black included, since the mic still listens there.
        frame?.strip?.invoke(this, chrome)
    }
}

/** The system's "remove animations" (animator scale 0), read once for the screen's life; never in a JVM render. */
@Composable
internal fun reducedMotion(): Boolean {
    LocalReducedMotion.current?.let { return it }
    val context = LocalContext.current
    val inspecting = LocalInspectionMode.current
    return remember(context) {
        !inspecting && runCatching { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }.getOrDefault(false)
    }
}

/**
 * A render pins reduced motion on ([Boolean]), as it pins the wall clock: a JVM render never reads the system's setting.
 * Null (the box) reads the animator scale.
 */
internal val LocalReducedMotion = staticCompositionLocalOf<Boolean?> { null }

internal val NoVisuals: () -> BoxVisuals = { NONE }
private val NONE = BoxVisuals()

/** How long the selfie's camera takes to cover Bob fully; then his stage rests until it goes. */
private const val SELFIE_COVER_MS = 900L

internal fun actFor(s: Screen, calm: Boolean, follow: Boolean): Act = when {
    calm -> Act.ASLEEP
    s == Screen.Listening -> Act.LISTENING
    s == Screen.Thinking -> Act.THINKING
    s == Screen.Speaking -> Act.SPEAKING
    follow -> Act.FOLLOW_UP
    s is Screen.Error -> Act.SORRY
    s is Screen.Offline -> Act.OFFLINE
    s == Screen.Connecting || s is Screen.Pairing || s == Screen.UpdateRequired -> Act.WAITING
    else -> Act.READY
}

internal fun describe(act: Act): String = when (act) {
    Act.READY, Act.WAITING -> "Bob"
    Act.LISTENING -> "Bob is listening"
    Act.THINKING -> "Bob is thinking"
    Act.SPEAKING -> "Bob is talking"
    Act.FOLLOW_UP -> "Bob is listening for more"
    Act.SORRY -> "Bob is sorry, something went wrong"
    Act.OFFLINE -> "Bob is offline"
    Act.ASLEEP -> "Bob is asleep"
}

/** Tells Bob, on the frame it shows, about each moment that began or ended since the last one ([cues]). */
@Composable
private fun Cues(bob: BobState, now: Moments, reduced: Boolean) {
    val last = remember { Holder<Moments>() }
    SideEffect {
        val d = bob.director
        val t = bob.now()
        for (cue in cues(last.value ?: Moments(), now, reduced)) when (cue) {
            is Cue.Point -> d.pointAt(cue.side, t)
            is Cue.Express -> d.express(cue.pose, t)
            is Cue.Cheer -> d.cheer(t, celebrate = cue.celebrate)
            Cue.Glance -> d.glance(t)
            Cue.Selfie -> d.selfie(t)
            Cue.SelfieDone -> d.selfieDone(t)
            Cue.Gift -> d.gift(t)
            Cue.Ring -> d.ring(t)
            Cue.RingDone -> d.ringDone(t)
            is Cue.Tour -> d.tourMove(cue.card, t)
            Cue.WalkUp -> d.glance(t)
        }
        last.keep(now)
    }
}

/**
 * What the screen shows that Bob acts on: a feeling the server asked for (its pose while it lasts), a scene, a card
 * beside him, the selfie's camera and its paper (the review's or the print's), the update sheet, the ring on now (its announce id), and the shell's
 * banner on top (its id) with the side it is on from where he stands ([bannerSide]), whether he is asleep (the
 * night's calm: Act.ASLEEP at Spot.NIGHT) and whether it is night (live.night, calm or not).
 */
internal data class Moments(val pose: Pose? = null, val scene: SceneCard? = null, val card: Card? = null, val camera: Boolean = false,
    val print: Boolean = false, val update: Boolean = false, val ring: String? = null, val banner: String? = null,
    val bannerSide: Float = 1f, val asleep: Boolean = false, val night: Boolean = false,
    /** Meet Bob's card the rig was last asked to move for (E-34-c); null while no tour runs. */
    val tour: TourCue? = null,
    /** When the walk-up's light was last asked for (E-3.3-c); 0: never, and an old one is never a new walk-up. */
    val glow: Long = 0L)

/** A moment Bob is told about, once, as it begins or ends. */
internal sealed interface Cue {
    data class Express(val pose: Pose?) : Cue
    data class Cheer(val celebrate: Boolean) : Cue
    data object Glance : Cue
    data object Selfie : Cue
    data object SelfieDone : Cue
    data object Gift : Cue
    data object Ring : Cue
    data object RingDone : Cue
    data class Point(val side: Float) : Cue
    /** Meet Bob's card [card] is up (E-34-c): a wave at the greeting, a point at what the others ask for. */
    data class Tour(val card: Int) : Cue
    /** Someone walked up (E-3.3-c): he glances up, once; the edge's light is the shell's own. */
    data object WalkUp : Cue
}

/** The banner sits top centre: to his right where he stands left of centre (Home, beside a card), to his left from the corner. */
internal fun bannerSide(spot: Spot): Float = if (spot == Spot.PEEK) -1f else 1f

/**
 * The cues between [was] and [now]: a new feeling (express), a success (a hop, rarely the backflip), a card landing or
 * the selfie's paper arriving (the review's or the print's: a glance), the selfie's camera opening (his pose before it covers him) and closing, the update sheet
 * rising (Gift: he presents the fresh Bob like a present), and a ring (RingDance until its stop's thank-you; the next
 * timer, ringing straight after, dances anew), and a new banner (he points at it once; not asleep, at night or while a
 * ring has him dancing, and with the system's animations off ([reduced]) not at all), and a walk-up (once per glow, E-3.3-c).
 */
internal fun cues(was: Moments, now: Moments, reduced: Boolean = false): List<Cue> = buildList {
    if (now.banner != null && now.banner != was.banner && !reduced && !now.asleep && !now.night && now.ring == null) add(Cue.Point(now.bannerSide))
    if (now.pose != was.pose) add(Cue.Express(now.pose))
    if (now.scene != null && now.scene != was.scene && now.scene.scene in CHEERS) add(Cue.Cheer(celebrate = now.scene.scene == "success"))
    if (now.card != null && now.card != was.card || now.print && !was.print) add(Cue.Glance)
    if (now.camera && !was.camera) add(Cue.Selfie)
    if (!now.camera && was.camera) add(Cue.SelfieDone)
    if (now.update && !was.update) add(Cue.Gift)
    // Meet Bob (plan section 34, E-34-c): each card he is asked to move for, once; the same card again (a replay) is new.
    if (now.tour != null && now.tour != was.tour) add(Cue.Tour(now.tour.card))
    // E-3.3-c: a walk-up's glow, once per ask; the light itself is the shell's, this is only his glance up.
    if (now.glow != 0L && now.glow != was.glow) add(Cue.WalkUp)
    if (now.ring != was.ring) {
        if (was.ring != null) add(Cue.RingDone)
        if (now.ring != null) add(Cue.Ring)
    }
}

/** Bob's pose from the screen: the feeling the server asked for, else thoughtful beside a print that did not send. */
internal fun screenPose(server: Pose?, print: PrintLine?): Pose? = server ?: Pose.THOUGHTFUL.takeIf { print == PrintLine.NOT_SENT }

private val CHEERS = setOf("success", "task_added", "note_added", "message_sent", "reminder")

/** Fades a part of the screen in and out, on the house curve unless told otherwise. */
@Composable
private fun Shown(visible: Boolean, modifier: Modifier = Modifier, enter: EnterTransition = fadeIn(house(450)),
    exit: ExitTransition = fadeOut(house(300)), content: @Composable () -> Unit) {
    AnimatedVisibility(visible, modifier, enter = enter, exit = exit) { content() }
}

/**
 * The wall time the clocks show (ms), null for now. The JVM renders pin it, so their clocks, and what is measured on
 * them, never depend on when the renders ran.
 */
internal val LocalWallTime = staticCompositionLocalOf<Long?> { null }

/** Now (ms): the pinned [LocalWallTime] in a render, else the wall clock. */
@Composable
internal fun wallNow(): Long = LocalWallTime.current ?: System.currentTimeMillis()

/** The clock [wallNow] reads, as a function: it stands at the pinned [LocalWallTime] in a render. */
@Composable
internal fun wallClock(): () -> Long {
    val pinned = LocalWallTime.current
    return if (pinned != null) { { pinned } } else System::currentTimeMillis
}

/** Now, as h:mm; recomposes once a minute, on the minute. */
@Composable
private fun Clock(style: TextStyle, modifier: Modifier = Modifier) {
    Text(clockNow(), style = style, modifier = modifier)
}

/** The wall clock as a clock writes it ([hm]): it recomposes its reader once a minute, on the minute (Bob OS's strip too). */
@Composable
internal fun clockNow(): String {
    val pinned = LocalWallTime.current
    var minute by remember { mutableLongStateOf((pinned ?: System.currentTimeMillis()) / 60_000) }
    LaunchedEffect(pinned) {
        // A pin (or unpin) that lands after the strip composed (the DebugDriver's `clock pin`) moves it at once.
        minute = (pinned ?: System.currentTimeMillis()) / 60_000
        while (pinned == null) {
            delay(60_000 - System.currentTimeMillis() % 60_000 + 20)
            minute = System.currentTimeMillis() / 60_000
        }
    }
    val format = remember { SimpleDateFormat(CLOCK_FORMAT, Locale.getDefault()) }
    return format.format(Date(minute * 60_000))
}

/** A clock's time: hours and minutes, no date (at most five glyphs). */
internal const val CLOCK_FORMAT = "h:mm"

/** The NightClock's baseline (dp from the top): its 168 px figures (cap height 0.705 em) from night-clock-y, 96. */
internal const val NIGHT_CLOCK_BASELINE = 96f + 0.705f * 168f

/** An arrival (the AnswerCard, the NightClock): the surface spring, or under reduced motion only the fade (row 32.1). */
internal fun <T> arrival(reduced: Boolean): FiniteAnimationSpec<T> = if (reduced) OsMotion.fade() else OsMotion.surface()

/** Its way out: quicker and never a bounce (OsMotion.exit), or the fade under reduced motion. */
internal fun <T> departure(reduced: Boolean): FiniteAnimationSpec<T> = if (reduced) OsMotion.fade() else OsMotion.exit()

/** The dim under a sheet: over the ground and the words, never over Bob. */
@Composable
private fun GroundDim(visible: Boolean) {
    AnimatedVisibility(visible, enter = fadeIn(tween(Motion.STATE, easing = Out)), exit = fadeOut(tween(Motion.STATE, easing = In))) {
        Box(Modifier.fillMaxSize().background(Bob.scrim))
    }
}

/** What the card beside Bob holds: a scene with a shape (a timer, the weather, a task), the pairing code, or a ring. */
internal sealed interface Card {
    data class Scene(val scene: SceneCard) : Card
    data class Pair(val pairing: Screen.Pairing) : Card
    data class Ringing(val ring: Ring) : Card
    /** The Game scene's scoreboard (E-9.1-g): the server's last game, drawn big beside Bob. */
    data class Game(val game: Server.Game) : Card
}

/** A ring takes the card first: it is what needs a tap now. */
internal fun cardFor(s: Screen, scene: SceneCard?, ring: Ring? = null, game: Server.Game? = null): Card? = when {
    ring != null -> Card.Ringing(ring)
    s is Screen.Pairing -> Card.Pair(s)
    scene != null -> Card.Scene(scene)
    game != null -> Card.Game(game)
    else -> null
}

/**
 * [target], a beat late on the way in: true [beatMs] after [target] turns true, false on the same frame it turns false.
 * What follows Bob (the card by Motion.FOLLOW) or waits for the last thing to go (the night clock by Motion.STATE) keeps
 * that beat under reduced motion too; only the movement itself changes there. True when first composed is true at once.
 */
@Composable
internal fun beatLate(target: Boolean, beatMs: Int): Boolean {
    // Up when first composed (a screen that opens on a card or in the night): there at once, as AnimatedVisibility is.
    var shown by remember { mutableStateOf(target) }
    LaunchedEffect(target) {
        if (target) {
            if (!shown) delay(beatMs.toLong())
            shown = true
        } else shown = false
    }
    return shown && target
}

/** The day clock (row 32.1): hidden under the camera and in the night's calm; in the morning it waits for the NightClock to go (Motion.STATE). */
@Composable
internal fun dayClockShown(camera: Boolean, calm: Boolean): Boolean = beatLate(!camera && !calm, Motion.STATE)

/** The NightClock comes in once the day clock has gone, a beat late (Motion.STATE). */
@Composable
internal fun nightClockShown(calm: Boolean): Boolean = beatLate(calm, Motion.STATE)

/** The AnswerCard follows Bob by Motion.FOLLOW. */
@Composable
internal fun cardShown(card: Boolean): Boolean = beatLate(card, Motion.FOLLOW)

/** The ringing card's button. */
internal const val RING_STOP = "Stop"

/**
 * The AnswerCard (data/bob-ds-v2 AnswerCard): a dark raised card in the card zone, centred on Bob's torso line as he
 * stands aside. It comes a beat after he moves (Motion.FOLLOW: Bob leads, the card follows), fades in, slides 40 px from the right and grows from 0.97 at its left edge (toward Bob), all on
 * the surface spring (OsMotion.surface, the shell's one spring, row 32.1); it leaves faster and without a bounce
 * (OsMotion.exit), 24 px to the right; under reduced motion it only fades, still a beat after him. A card that changes while up
 * (the pairing code arriving, a timer going off) cross-fades in place. Only transforms and opacity move, and a leaving
 * card keeps its size, so nothing is cut. [onStop] is a ringing card's Stop. [docked]: Bob OS's dock is under Bob, so the
 * card stands as much higher as he does.
 */
@Composable
private fun AnswerCard(card: Card?, timers: List<TimerChip>, reduced: Boolean, dim: Boolean, onStop: () -> Unit, docked: Boolean,
    privacy: NotificationPrivacy) {
    val shown = remember { Holder<Card>() }.keep(card)
    // Drawn over Bob, so a sheet's dim (under him) cannot reach it: it carries that dim itself, the same scrim and fade.
    val dimmed = animateFloatAsState(if (dim) 1f else 0f, tween(Motion.STATE, easing = if (dim) Out else In), label = "card-dim")
    val inSpec = arrival<Float>(reduced)
    val outSpec = departure<Float>(reduced)
    AnimatedVisibility(cardShown(card != null), Modifier.besideBob(Portal.CARD_W, docked),
        enter = if (reduced) fadeIn(inSpec) else fadeIn(inSpec) + slideInHorizontally(OsMotion.surface(IntOffset.VisibilityThreshold)) { 40 } +
            scaleIn(OsMotion.surface(), initialScale = 0.97f, transformOrigin = TransformOrigin(0f, 0.5f)),
        exit = if (reduced) fadeOut(outSpec) else fadeOut(outSpec) + slideOutHorizontally(OsMotion.exit()) { 24 },
        label = "card") {
        AnimatedContent(shown, transitionSpec = {
            fadeIn(tween(Motion.STATE, easing = House)) togetherWith fadeOut(tween(Motion.STATE, easing = House)) using SizeTransform(clip = false)
        }, label = "card-swap") { c ->
            Column(Modifier.fillMaxWidth()
                .shadow(24.dp, CardShape, ambientColor = Bob.deep, spotColor = Bob.deep)
                .background(Bob.card, CardShape)
                .drawWithCache {
                    val outline = CardShape.createOutline(size, layoutDirection, this)
                    onDrawWithContent {
                        drawContent()
                        val k = dimmed.value
                        if (k > 0f) drawOutline(outline, Bob.scrim, alpha = k)
                    }
                }
                .padding(Portal.CARD_PAD.dp)) {
                when (c) {
                    is Card.Scene -> SceneContent(c.scene, timers)
                    is Card.Pair -> PairContent(c.pairing)
                    is Card.Ringing -> RingContent(c.ring, reduced, onStop, privacy)
                    is Card.Game -> GameBoard(c.game)
                    null -> Unit
                }
            }
        }
    }
}

private val CardShape = RoundedCornerShape(28.dp)

/**
 * Beside Bob, where an AnswerCard and the print stand: [width] dp wide, the right edge on the safe margin, centred on his
 * torso line as he stands aside ([besideTop]); [docked] as he is (the dock under him lifts his stage line). [anchor]
 * places it as if it were that many px tall (0: as it measures), so something that hangs below a fixed top (the review's
 * taller band) grows down and never moves what is above it.
 */
internal fun Modifier.besideBob(width: Int, docked: Boolean = false, anchor: Int = 0): Modifier = layout { measurable, constraints ->
    val sw = constraints.maxWidth
    val sh = constraints.maxHeight
    val m = BobLayout.MARGIN.dp.roundToPx()
    val narrow = BobLayout.narrow(sw, sh, density)
    // Narrow (a split half): under his feet, as wide as fits between the margins, centred.
    val w = if (narrow) minOf(width.dp.roundToPx(), sw - 2 * m) else width.dp.roundToPx()
    val placeable = measurable.measure(Constraints(minWidth = w, maxWidth = w, maxHeight = sh))
    val lift = dockLift(docked, sw, sh)
    layout(sw, sh) {
        if (narrow) {
            // Between his feet and the dock's top edge, a gap each side; taller content (the print, a ring) shrinks to fit,
            // from its top centre, never over the dock or off the screen.
            val gap = BobLayout.NARROW_GAP.dp.toPx()
            val top = BobLayout.place(sw, sh, Spot.BESIDE, lift = lift, density = density).feetY + gap
            val room = sh - BobLayout.DOCK_H.dp.toPx() - gap - top
            val k = if (placeable.height > room) (room / placeable.height).coerceAtLeast(0f) else 1f
            placeable.placeWithLayer((sw - w) / 2, top.roundToInt()) {
                scaleX = k
                scaleY = k
                transformOrigin = TransformOrigin(0.5f, 0f)
            }
        } else placeable.place(sw - m - w, besideTop(sw, sh, if (anchor > 0) anchor else placeable.height, lift))
    }
}

/**
 * The top (px) of something [height] px tall centred on Bob's torso line, 250 px above his feet at full size, as he stands
 * beside it ([lift] px higher while the dock is under him).
 */
internal fun besideTop(screenW: Int, screenH: Int, height: Int, lift: Float = 0f): Int {
    val bob = BobLayout.place(screenW, screenH, Spot.BESIDE, lift = lift)
    return (bob.feetY - TORSO * bob.scale - height / 2f).roundToInt()
}

private const val TORSO = 250f

/**
 * The running timer a timer or alarm card counts down: the one its scene names (by label, any case; an unnamed card
 * takes the unnamed ones), and of those the one whose time left is nearest the length just set. A named timer that is
 * gone shows no countdown rather than another timer's.
 */
internal fun timerFor(scene: SceneCard, timers: List<TimerChip>, now: Long): TimerChip? {
    val kind = when (scene.scene) {
        "timer_set" -> "timer"
        "alarm" -> "alarm"
        else -> return null
    }
    val name = scene.label?.trim().orEmpty()
    val named = timers.filter { it.kind == kind && it.label.trim().equals(name, ignoreCase = true) }
    val length = (scene.value ?: 0) * 1000
    return named.minByOrNull { kotlin.math.abs(it.firesAtMs - now - length) }
}

/** What an AnswerCard holds: a label, one big value or a [TimerRing] ([ring]), one line, and what a screen reader says for it all. */
internal data class Answer(val label: String, val value: String? = null, val ring: RingTime? = null, val line: String? = null,
    val description: String)

/**
 * The card for [scene] at [now]. A timer or alarm with a length counts down in a ring with when it is done: its own
 * running timer ([timerFor], matched as the card arrived at [arrivedAtMs]) or, until timers_state names it (it can land
 * just after the scene), the length from [arrivedAtMs]; so it arrives full and never counts another timer down. A
 * weather card shows the temperature; any scene its title, with the scene's label as the line. [hm] writes a time.
 */
internal fun answerFor(scene: SceneCard, timers: List<TimerChip>, now: Long, arrivedAtMs: Long, hm: (Long) -> String): Answer {
    val v = scene.value
    if (counts(scene) && v != null) {
        val doneAt = timerFor(scene, timers, arrivedAtMs)?.firesAtMs ?: (arrivedAtMs + v * 1000)
        val left = secondsLeft(doneAt, now)
        val label = timerName(scene.label, if (scene.scene == "alarm") "alarm" else "timer")
        return Answer(label, ring = RingTime(left, v), line = "Done at ${hm(doneAt)}",
            description = "$label: ${spokenTime(left)} left, done at ${hm(doneAt)}")
    }
    val label = sceneTitle(scene.scene)
    val weather = scene.scene.startsWith("weather_")
    val value = v?.let { if (weather) "$it°" else if (scene.scene.startsWith("timer") || scene.scene == "alarm") ringTime(it) else "$it" }
    val line = scene.label?.takeIf { it.isNotBlank() }
    val said = listOfNotNull(if (weather) v?.let { "$it degrees" } else value, line).joinToString(", ")
    return Answer(label, value = value, line = line, description = if (said.isEmpty()) label else "$label: $said")
}

/** A timer or alarm card with a length: it counts down in a [TimerRing]. */
private fun counts(scene: SceneCard): Boolean = (scene.scene == "timer_set" || scene.scene == "alarm") && (scene.value ?: 0) > 0

/** The card's words, read by a screen reader as one; a timer's tick once a second (nothing else on a card ticks). */
@Composable
private fun SceneContent(scene: SceneCard, timers: List<TimerChip>) {
    val wall = LocalWallTime.current
    val arrived = remember(scene) { wall ?: System.currentTimeMillis() }
    val now = if (counts(scene)) ticking(1_000).value else arrived
    val a = answerFor(scene, timers, now, arrived, ::hm)
    Column(Modifier.clearAndSetSemantics { contentDescription = a.description }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        CardText(a.label, Type.cardLabel)
        a.value?.let { Value(it) }
        a.ring?.let { TimerRing(it.left, it.total) }
        a.line?.let { CardText(it, Type.cardLine) }
    }
}

/**
 * A timer or alarm ringing (data/bob-ds-v2 TimerRing, Ringing): its label, the ring full at 0:00 and swelling on each note
 * of the sound ([ringSwell], in its layer: no recomposition, no redraw), and Stop under it. A tap anywhere stops it too;
 * a screen reader hears the label, then Stop. Nothing flashes: the sound, the swell and Bob's dance are enough.
 */
@Composable
private fun RingContent(ring: Ring, reduced: Boolean, onStop: () -> Unit, privacy: NotificationPrivacy) {
    val label = ringLabel(ring, privacy)
    val wall = wallNow()
    val swell = remember(ring.startedAtMs) { mutableFloatStateOf(ringSwell(wall - ring.startedAtMs, reduced)) }
    val still = reduced || LocalInspectionMode.current
    LaunchedEffect(ring.startedAtMs, still) {
        while (!still) withFrameMillis { swell.floatValue = ringSwell(System.currentTimeMillis() - ring.startedAtMs, reduced = false) }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.clearAndSetSemantics { contentDescription = label }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            CardText(label, Type.cardLabel)
            TimerRing(0, 0, Modifier.graphicsLayer { scaleX = swell.floatValue; scaleY = swell.floatValue })
        }
        Pill(RING_STOP, primary = true, onClick = onStop, modifier = Modifier.align(Alignment.CenterHorizontally))
    }
}

/** A card's label or line: one line in its token's line box, with an ellipsis. */
@Composable
private fun CardText(text: String, style: TextStyle) {
    Text(text, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.lineBox(style.lineHeight))
}

/** The card's one big value: 128 px, or the 96 px floor for a long one. */
@Composable
private fun Value(text: String) {
    val style = if (text.length > 5) Type.cardValue.copy(fontSize = 96.sp, lineHeight = 96.sp) else Type.cardValue
    Text(text, style = style, maxLines = 1, modifier = Modifier.lineBox(style.lineHeight))
}

/** A wall time as the clock writes it: h:mm. */
internal fun hm(ms: Long): String = SimpleDateFormat(CLOCK_FORMAT, Locale.getDefault()).format(Date(ms))

/** "Pasta timer", "Alarm": the label's first letter capitalised, whatever case it came in. */
internal fun timerName(label: String?, kind: String): String {
    val name = label?.trim().orEmpty()
    return if (name.isEmpty()) kind.replaceFirstChar(Char::uppercaseChar) else "${name.replaceFirstChar(Char::uppercaseChar)} $kind"
}

/**
 * The ringing card's label under [privacy] (row 19, C-19-o): FULL as [ringLabel]; otherwise what the private banner says
 * (a timer's [privateLine]), and an alarm only its kind ("Alarm"), so the card behind the banner never names what is cooking.
 */
internal fun ringLabel(ring: Ring, privacy: NotificationPrivacy): String = when {
    privacy == NotificationPrivacy.FULL -> ringLabel(ring)
    ring.kind == "timer" -> privateLine(AlertKind.TIMER)
    else -> timerName(null, ring.kind)
}

private fun sceneTitle(scene: String): String = when (scene) {
    "timer_set" -> "Timer set"; "timer_done" -> "Timer done"; "alarm" -> "Alarm"; "task_added" -> "Task added"
    "note_added" -> "Note saved"; "reminder" -> "Reminder set"; "calendar" -> "Calendar"; "search" -> "Looked it up"
    "message_sent" -> "Message sent"; "success" -> "Done"; "failed" -> "That didn't work"; "music" -> "Music"
    else -> if (scene.startsWith("weather_")) "Weather" else "Done"
}

/** A countdown in full: m:ss, or h:mm:ss from an hour (the timer chip, and Bob OS's Timers). */
internal fun countdown(seconds: Long): String =
    if (seconds >= 3600) "%d:%02d:%02d".format(seconds / 3600, seconds / 60 % 60, seconds % 60) else "%d:%02d".format(seconds / 60, seconds % 60)

@Composable
private fun PairContent(p: Screen.Pairing) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Let's meet! Pair this Bob", style = Type.cardLabel)
        val code = p.userCode
        if (code == null) {
            Text("Getting a code…", style = Type.cardLine)
            return@Column
        }
        // XXXX-XXXX on one line, as large as fits: measured with the real glyphs, stepping down from the value size.
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val measurer = rememberTextMeasurer()
            val maxPx = with(LocalDensity.current) { maxWidth.roundToPx() }
            val style = remember(code, maxPx) {
                var size = 112f
                var st = Type.cardValue.copy(letterSpacing = 2.sp)
                while (size > 28f && measurer.measure(code, st, maxLines = 1, softWrap = false).size.width > maxPx) {
                    size -= 2f
                    st = Type.cardValue.copy(fontSize = size.sp, lineHeight = size.sp, letterSpacing = 2.sp)
                }
                st
            }
            Text(code, style = style, maxLines = 1, softWrap = false)
        }
        val host = p.verificationUri?.removePrefix("https://")?.removePrefix("http://") ?: "the Bob app"
        Text("Open $host on your phone and enter this code. It works for 10 minutes.", style = Type.cardLine)
    }
}

/**
 * The Hands-free invitation (row 3.2): it names the tap too until the first tap on Bob of the day ([tappedDay], a local
 * epoch day; null: none since the box started), then only the wake word, so the hint teaches and then gets out of the way.
 */
internal fun wakeInvite(wake: String, tappedDay: Long?, today: Long): String =
    if (tappedDay == today) "Say “$wake”" else "Say “$wake” or tap me"

/** What he says under himself at rest while his mic is off, in place of the invitation to talk. */
internal const val MIC_OFF_INVITE = "My mic is off"

/** The one line under Bob: words, his reply as he says it, or the running timer's chip. */
internal sealed interface Line {
    data class Say(val text: String, val soft: Boolean) : Line
    /**
     * [readAtMs]: a Silent reply shown to read from then, its lines on the wall clock (0: the voice's clock); [said]: all
     * of it has been heard, so its last line stays (row 8: the follow-up window, or held at rest after a tapped turn).
     */
    data class Speech(val reply: String, val readAtMs: Long = 0, val said: Boolean = false) : Line
    data class Chip(val timer: TimerChip) : Line
    /** The words so far while Bob listens (D-7.2-b), muted: the person's, so [toString] never prints them. */
    data class Partial(val text: String) : Line {
        override fun toString(): String = "Partial(text=<${text.length} chars>)"
    }
    /**
     * The person's whole sentence (the final transcript, D-7.3-a), in white for [HEARD_LINE_MS]: never printed. A tap
     * on it cancels [turnRef], the turn it belongs to (D-7.3-b).
     */
    data class Heard(val text: String, val turnRef: String) : Line {
        override fun toString(): String = "Heard(text=<${text.length} chars>)"
    }
}

/** How long the person's final sentence stays under Bob, unless he starts to speak first (D-7.3-a). */
internal const val HEARD_LINE_MS = 1_000L

/**
 * The current turn's whole sentence is under Bob at [now]: not blank, for a second from its arrival, while he listens or
 * thinks. The line ([lineFor]) and a tap on it ([BoxEvent.HeardTap], D-7.3-b) both read it, so the tap cancels only what shows.
 */
internal fun heardShown(m: BoxModel, now: Long, s: Screen = m.screen): Boolean = m.heard.isNotBlank() && m.heardAt > 0 && m.turnRef != null &&
    m.finalRef == m.turnRef && now - m.heardAt in 0 until HEARD_LINE_MS && (s == Screen.Listening || s == Screen.Thinking)

/**
 * The line under Bob. [rest] is where he rests in Bob OS while the shell's surface has the screen (null: he has the
 * floor, or the bare screen): on Home only his invitation to talk (the Timers tile counts a timer down, and a line he
 * must say is his moment, which brings him forward); peeking from an app's corner, nothing. [today] is the local epoch
 * day, for [wakeInvite].
 */
internal fun lineFor(s: Screen, m: BoxModel, live: Live, hidden: Boolean, follow: Boolean, now: Long, rest: Spot? = null,
    today: Long = LocalDate.now().toEpochDay()): Line? {
    if (hidden) return null
    val wake = live.wakePhrase?.takeIf { m.settings.mode == DeviceMode.WAKE }
    // With the mic off (Bob OS's switch, Mic off, privacy) he invites nobody to talk: he says, softly, why not.
    val invite = when {
        m.micOff -> Line.Say(MIC_OFF_INVITE, soft = true)
        wake != null -> Line.Say(wakeInvite(wake, live.tappedDay, today), soft = true)
        else -> Line.Say("Tap to talk", soft = true)
    }
    if (rest != null) return invite.takeIf { rest == Spot.HOME && s == Screen.Ready && m.lastNotice == null }
    // The person's whole sentence holds for a second, through thinking, until he speaks (D-7.3-a); an empty one, nothing.
    return when {
        heardShown(m, now, s) -> Line.Heard(m.heard, m.turnRef!!)
        s == Screen.Speaking -> if (m.reply.isNotBlank()) Line.Speech(m.reply) else null
        // While he listens the words so far show, muted (D-7.2-b); thinking shows nothing new: Bob shows it.
        s == Screen.Listening -> m.partial.takeIf { it.isNotBlank() }?.let { Line.Partial(it) }
        s == Screen.Thinking -> null
        // The follow-up window hears the next words without the wake word: Bob's attentive pose and halo say so, and his
        // answer stays to glance back at (row 8: its last line), else he asks for more.
        follow -> if (m.reply.isNotBlank()) Line.Speech(m.reply, said = true) else Line.Say("Anything else?", soft = true)
        s == Screen.Ready -> when {
            m.held != null && m.reply.isNotBlank() ->
                if (m.held.read) Line.Speech(m.reply, readAtMs = m.held.atMs) else Line.Speech(m.reply, said = true)
            m.lastNotice != null -> Line.Say(m.lastNotice, soft = false)
            m.timers.isNotEmpty() -> Line.Chip(m.timers.minBy { it.firesAtMs })
            else -> invite
        }
        s == Screen.Connecting -> Line.Say("Connecting…", soft = true)
        // The box keeps its timers while offline (E-17-a): the one line shows the soonest, as on Ready, else the reason.
        s is Screen.Offline -> m.timers.minByOrNull { it.firesAtMs }?.let { Line.Chip(it) }
            ?: Line.Say("I can't reach the internet. I'll keep trying.", soft = false)
        s is Screen.Error -> Line.Say("Oops, something went wrong. Tap to try again", soft = false)
        s == Screen.UpdateRequired -> Line.Say("This Bob needs an update", soft = false)
        else -> null
    }
}

/**
 * The line's place: along the bottom, [BobLayout.LINE_BOTTOM] up, or a clear line above Bob OS's dock while Bob is
 * [docked]; across [column] of the width from the left edge (all of it, or at rest on Home the part centred under him).
 */
@Composable
internal fun BoxScope.BottomLine(line: Line?, turn: Long, visuals: () -> BoxVisuals, docked: Boolean, column: () -> Float,
    onLayout: (TextLayoutResult) -> Unit = {}, onHeardTap: (String) -> Unit = {}, kitchen: Boolean = false) {
    val tapHeard by rememberUpdatedState(onHeardTap)
    val (bottom, room) = lineMargin(docked)
    // The bottom margin sits inside each line (not on the container, which clips), so the heard sentence's target can
    // reach down into it and never up over Bob's feet (D-7.3-b2).
    AnimatedContent(line, Modifier.align(Alignment.BottomStart).centredInWidthOf(column)
        .padding(start = BobLayout.MARGIN.dp, end = BobLayout.MARGIN.dp),
        transitionSpec = {
            (fadeIn(tween(240, 60, Out)) + slideInVertically(tween(240, 60, Out)) { 8 }) togetherWith
                (fadeOut(tween(120, easing = In)) + slideOutVertically(tween(120, easing = In)) { -6 })
        },
        contentKey = { l -> if (l is Line.Say) l.text else l?.let { it::class } },
        contentAlignment = Alignment.BottomCenter, label = "line") { l ->
        Box(Modifier.fillMaxWidth().padding(bottom = if (l is Line.Heard) 0.dp else bottom.dp),
            contentAlignment = Alignment.BottomCenter) {
            when (l) {
                // Kitchen grows the reply captions; the at-rest invitation is a hint, not a reply, and keeps its size.
                is Line.Say -> Caption(l.text, bottomStyle(l.soft, kitchen), onLayout)
                is Line.Speech -> Spoken(l.reply, turn, l.readAtMs, l.said, visuals, kitchenCaption(Type.caption, kitchen))
                is Line.Chip -> TimerChipView(l.timer, kitchen)
                is Line.Partial -> Caption(l.text, kitchenCaption(Type.partial, kitchen), onLayout)
                // Bob misheard? One tap on the sentence stops that turn (D-7.3-b). The words stay where they were; the
                // target, the shell's touch size (OsLayout.TARGET), reaches down into the margin under them, never up
                // over Bob's feet, where a tap while he listens means "I'm done" (D-7.3-b2).
                is Line.Heard -> HeardTarget(bottom, room, { tapHeard(l.turnRef) }, l.turnRef) {
                    Caption(l.text, kitchenCaption(Type.caption, kitchen), onLayout)
                }
                null -> Unit
            }
        }
    }
}

/** The bottom line's margin under its words ([bottom], dp) and the free [room] in it a tap may reach into (dp). */
internal data class LineMargin(val bottom: Int, val room: Int)

/**
 * Where the bottom line sits: [BobLayout.LINE_BOTTOM] up along the bottom, all of it free; or a clear line above Bob OS's
 * dock while [docked], only the gap above the dock free.
 */
internal fun lineMargin(docked: Boolean): LineMargin =
    if (docked) LineMargin(BobLayout.DOCKED_LINE_BOTTOM, BobLayout.DOCKED_LINE_BOTTOM - BobLayout.DOCK_H.toInt())
    else LineMargin(BobLayout.LINE_BOTTOM, BobLayout.LINE_BOTTOM)

/** TalkBack's name for a tap on the heard sentence: what it stops, short and kind (D-7.3-b2). */
internal const val HEARD_TAP_LABEL = "Cancel this question"

/**
 * How far the heard sentence's target reaches below its [textPx] tall words to be [targetPx] tall: down only, and no
 * further than the [roomPx] margin under them (D-7.3-b2).
 */
internal fun heardReach(textPx: Int, targetPx: Int, roomPx: Int): Int = (targetPx - textPx).coerceIn(0, maxOf(roomPx, 0))

/** How far the words sit above the bottom of the heard sentence's box, as a [Line.Say]'s padding puts its own. */
internal fun heardTextBottom(textPx: Int, bottomPx: Int): Int = heardHeight(textPx, bottomPx) - textPx

/**
 * The heard sentence's box height: the words, then the whole bottom margin under them (the dock's height and the gap
 * above it while docked), so the words sit where a caption's do; only the tap's reach ([heardReach]) stops short of the dock.
 */
internal fun heardHeight(textPx: Int, bottomPx: Int): Int = textPx + bottomPx

/**
 * The heard sentence and its tap target: the words on top, the target from their top edge down into the [room] margin
 * under them ([heardReach]), at least the shell's touch size wide. The whole takes the full [bottom] margin's height,
 * as the other lines do with their padding. Docked, the room above the dock is only 16dp, so the target is about 60dp
 * tall (the words and that gap), not the full touch size: intended, it never covers the dock's buttons.
 */
@Composable
private fun HeardTarget(bottom: Int, room: Int, onTap: () -> Unit, key: String, caption: @Composable () -> Unit) {
    val tap by rememberUpdatedState(onTap)
    Layout(content = {
        caption()
        Box(Modifier.pointerInput(key) { detectTapGestures(onTap = { tap() }) })
    }, modifier = Modifier.semantics(mergeDescendants = true) { onClick(HEARD_TAP_LABEL) { tap(); true } }) { ms, c ->
        val text = ms[0].measure(c.copy(minWidth = 0, minHeight = 0))
        val targetPx = OsLayout.TARGET.dp.roundToPx()
        val roomPx = room.dp.roundToPx()
        val bottomPx = bottom.dp.roundToPx()
        val reach = heardReach(text.height, targetPx, roomPx)
        val w = maxOf(text.width, targetPx).let { if (c.hasBoundedWidth) it.coerceAtMost(c.maxWidth) else it }
        val target = ms[1].measure(Constraints.fixed(w, text.height + reach))
        val width = maxOf(c.minWidth, w)
        layout(width, heardHeight(text.height, bottomPx)) {
            text.place((width - text.width) / 2, 0)
            target.place((width - w) / 2, 0)
        }
    }
}

/**
 * The line's [column] for Bob's [spot], read in layout: a surface change moves him between Home and an app's corner and
 * moves the line in placement and recomposes and re-measures nothing (row 32.2).
 */
@Composable
internal fun rememberColumn(spot: Spot): () -> Float {
    // Narrow, Bob stands centred at home too: his line is centred under him.
    val home by rememberUpdatedState(spot == Spot.HOME && !LocalNarrow.current)
    return remember { { if (home) BobLayout.HOME_COLUMN else 1f } }
}

/**
 * The line measured once across the full width and centred into [fraction] of it from the left edge in placement: a
 * switch between Home and an app moves it and never lays its text out again (row 32.2, 1201l: the width change re-ran
 * layoutText every switch). The line at Home is only his short invitation, which fits his column as it did when the
 * column was its width.
 */
private fun Modifier.centredInWidthOf(fraction: () -> Float): Modifier = layout { measurable, c ->
    val full = if (c.hasBoundedWidth) c.maxWidth else c.minWidth
    val placeable = measurable.measure(c.copy(minWidth = full, maxWidth = full))
    layout(placeable.width, placeable.height) {
        placeable.place(((full * fraction()).roundToInt() - full) / 2, 0)
    }
}

@Composable
private fun Caption(text: String, style: TextStyle, onLayout: (TextLayoutResult) -> Unit = {}) {
    // Narrow (a split half): the line may wrap to two, up into the room under Bob, rather than lose its end.
    val narrow = LocalNarrow.current
    Text(text, style = style, textAlign = TextAlign.Center, maxLines = if (narrow) 2 else 1, softWrap = narrow, overflow = TextOverflow.Ellipsis,
        onTextLayout = onLayout)
}

/**
 * The reply as he says it, one line of at most [Speech.MAX] characters at a time ([Speech.lines]), each shown when its
 * words are about to be heard: the reply's clock ([Speech.Clock]) is how much of his voice has been heard (the speaker's
 * playback position: a stall adds nothing, and a streamed reply's words, landing late, start where he is), so a line
 * never runs ahead of or behind the voice. The line changes with a 180 ms crossfade; the last stays. In Silent nothing is
 * heard: from [readAtMs] the lines keep reading time instead ([Speech.readAt]). Once all of it was [said] the last line
 * stays, even in a line drawn afresh.
 */
@Composable
private fun Spoken(reply: String, turn: Long, readAtMs: Long, said: Boolean, visuals: () -> BoxVisuals,
    style: TextStyle = Type.caption) {
    val lines = remember(reply) { Speech.lines(reply) }
    val latest by rememberUpdatedState(lines)
    val levels by rememberUpdatedState(visuals)
    val text by rememberUpdatedState(reply)
    val readAt by rememberUpdatedState(readAtMs)
    val done by rememberUpdatedState(said)
    var index by remember(turn) { mutableIntStateOf(if (said) lines.lastIndex.coerceAtLeast(0) else 0) }
    LaunchedEffect(turn) {
        val clock = Speech.Clock()
        while (true) {
            withFrameMillis {
                val heard = if (readAt > 0) Speech.readAt(text, System.currentTimeMillis() - readAt) else levels().heardMs
                val i = if (done) latest.lastIndex.coerceAtLeast(0) else Speech.lineAt(latest, clock.at(heard))
                if (i != index) index = i
            }
        }
    }
    AnimatedContent(lines.getOrElse(index) { lines.lastOrNull().orEmpty() }, transitionSpec = { fadeIn(tween(180)) togetherWith fadeOut(tween(180)) },
        contentAlignment = Alignment.BottomCenter, label = "spoken") { Caption(it, style) }
}

/**
 * The soonest timer under Bob at rest, counting down. In the Kitchen scene (plan 9.1, E-9.1-c) it reads huge: the label
 * small above a countdown set in the largest numeric token that fits on one line (numericXl, else numeric for "1:02:03").
 */
@Composable
private fun TimerChipView(t: TimerChip, kitchen: Boolean = false) {
    val now by ticking(1_000)
    val left = secondsLeft(t.firesAtMs, now)
    val label = t.label.ifBlank { if (t.kind == "alarm") "Alarm" else "Timer" }
    val text = countdown(left)
    if (kitchen) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.timer, null, tint = Bob.yellow, modifier = Modifier.size(32.dp))
                Text(label, style = Type.cardLabel)
            }
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val style = fitStyle(rememberTextMeasurer(), text, kitchenTimerSteps(), 1, constraints.maxWidth)
                Text(text, style = style.copy(color = Bob.paper), maxLines = 1, softWrap = false, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().lineBox(style.lineHeight))
            }
        }
        return
    }
    Row(Modifier.background(Bob.card, ChipShape).padding(horizontal = 30.dp, vertical = 14.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.timer, null, tint = Bob.yellow, modifier = Modifier.size(32.dp))
        Text("$label · $text", style = Type.chip)
    }
}

private val ChipShape = RoundedCornerShape(percent = 50)

/** Now, refreshed every [periodMs] while shown (a countdown's seconds; nothing else ticks). */
@Composable
internal fun ticking(periodMs: Long): State<Long> {
    // A render pins the wall time ([LocalWallTime]): it stands still there, so a countdown renders the same every run.
    val pinned = LocalWallTime.current
    val now = remember { mutableLongStateOf(pinned ?: System.currentTimeMillis()) }
    LaunchedEffect(periodMs, pinned) {
        while (pinned == null) {
            delay(periodMs - System.currentTimeMillis() % periodMs + 5)
            now.longValue = System.currentTimeMillis()
        }
    }
    return now
}
