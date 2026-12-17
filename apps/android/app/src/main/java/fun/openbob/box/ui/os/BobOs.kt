package `fun`.openbob.box.ui.os

import `fun`.openbob.box.os.Slide
import java.io.File

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.fadeIn
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.IntOffset
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.LINK_MOMENT
import `fun`.openbob.box.Live
import `fun`.openbob.box.Moment
import `fun`.openbob.box.Screen
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.TourCue
import `fun`.openbob.box.moment
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.EdgeCommit
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.bannerBody
import `fun`.openbob.box.os.bannerTitle
import `fun`.openbob.box.os.MeetBob
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Pending
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.os.Unpinned
import `fun`.openbob.box.os.WhoPicker
import `fun`.openbob.box.ui.Attention
import `fun`.openbob.box.ui.BoxView
import `fun`.openbob.box.ui.Frame
import `fun`.openbob.box.ui.Holder
import `fun`.openbob.box.ui.Spot
import `fun`.openbob.box.ui.clockNow
import `fun`.openbob.box.ui.countdown
import `fun`.openbob.box.ui.hm
import `fun`.openbob.box.ui.propFor
import `fun`.openbob.box.ui.pushToTalkFor
import `fun`.openbob.box.ui.secondsLeft
import `fun`.openbob.box.ui.spokenTime
import `fun`.openbob.box.ui.ticking
import `fun`.openbob.box.ui.os.apps.AppIcons
import `fun`.openbob.box.ui.os.components.AnnounceStrip
import `fun`.openbob.box.ui.os.components.BannerSpec
import `fun`.openbob.box.ui.os.components.BannerStack
import `fun`.openbob.box.ui.os.components.BatteryState
import `fun`.openbob.box.ui.os.components.Dock
import `fun`.openbob.box.ui.os.components.DockItem
import `fun`.openbob.box.ui.os.components.GateKey
import `fun`.openbob.box.ui.os.components.EdgeGlow
import `fun`.openbob.box.ui.os.components.RemoteGlow
import `fun`.openbob.box.ui.os.components.OfflineBanner
import `fun`.openbob.box.ui.os.components.RemoteNotice
import `fun`.openbob.box.ui.os.components.GateLayer
import `fun`.openbob.box.ui.os.components.MeetBobCard
import `fun`.openbob.box.ui.os.components.PrivacyState
import `fun`.openbob.box.ui.os.components.StatusStrip
import `fun`.openbob.box.ui.os.components.WhoCard
import `fun`.openbob.box.ui.os.components.WifiState
import `fun`.openbob.box.ui.reducedMotion
import `fun`.openbob.box.wire.DeviceMode

/**
 * Bob OS on the screen (docs/plans/portal-bob-os-plan.md, Architecture): the status strip on top, the surface in the
 * middle (the home's tiles, an app, Recents) and the dock at the bottom, around Bob's stage ([BoxView], his conversation
 * layer, which draws inside the frame given here). While Bob has the floor (a turn, a ring, a card, a line he must say: [forward]) he stands
 * centre stage at his own size and the surface makes way; otherwise he rests beside the home's tiles or peeks from an
 * app's corner ([restSpot]) and comes forward when his next moment starts. Row 2.1/17 is the one exception: over the
 * slideshow the link being down leaves the cached show playing under the offline banner ([shellForward]), with Bob in his
 * corner and no second line ([shellQuiet]).
 *
 * One navigation model (D5): every tile, pin, Home and Recents button is [onGo] with a catalog target, the Back chevron
 * and the system's Back are [onBack], a card closed in Recents is [onCloseRecent]; nothing here moves the stack itself.
 * A tap talks only when it lands on Bob ([onTap]); tiles and the dock never start a turn. What is for grown-ups asks one
 * sum first (the gate's card, [onGate] its keys); while the box is unlocked the strip's open padlock locks it ([onLock]). The strip's privacy dot shows
 * whether Bob's own microphone stream and camera session are open ([Live.micOn], [Live.cameraOn]; not the Portal's
 * hardware switch, which he cannot read) on every face but a blank screen.
 *
 * Quick settings ([QuickSettingsLayer]) open from a tap on the strip or a drag down from the top edge ([edgeGestures],
 * the shell feeding [EdgeGestures] real pointer positions; D29: never from the bottom edge, which is Meta's on the
 * Portal); a risky move waits on the confirm card ([onConfirm]
 * answers it); [breath] is when privacy last came on, for the edge's one red breath, and [glow] is when someone walked up
 * (E-3.3-c): the edge's light answers in the info tone for 20 s and Bob glances up, once, never a sound.
 *
 * [onGesture] is that drag's answer as an event: `OsEvent.Go("qs", Source.GESTURE)` or `OsEvent.Back(Source.GESTURE)`,
 * so a gesture is told apart from a tap in the log. The shell sends only these two ([edgeCommit]).
 *
 * [aside] is the moment a person stepped past by navigating (OsController): Bob stays aside until his next one.
 */
@Composable
fun BobOs(os: OsModel, aside: Moment?, model: BoxModel, live: Live, visuals: () -> BoxVisuals, onGo: (target: String, value: String?) -> Unit,
    onBack: () -> Unit, onCloseRecent: (String) -> Unit, onTap: () -> Unit, onNightCalm: (Boolean) -> Unit, onGate: (GateKey) -> Unit,
    onLock: () -> Unit, onPreviewView: (PreviewView?) -> Unit, onInstallUpdate: () -> Unit, onLaterUpdate: () -> Unit,
    onConfirm: (Boolean) -> Unit = {}, breath: Long = 0, onUndo: (Boolean) -> Unit = {}, onDismissAlert: (String) -> Unit = {}, onStopRemote: () -> Unit = {},
    onAlertAction: (String) -> Unit = {}, onCancelPending: () -> Unit = {}, onHeardTap: (String) -> Unit = {},
    slides: List<Slide> = emptyList(), photo: (String) -> File? = { null }, onTouched: () -> Unit = {},
    onSelfieKeep: () -> Unit = {}, onSelfieRetake: () -> Unit = {}, onGesture: (OsEvent) -> Unit, tour: TourCue? = null,
    onSceneSuggest: (Boolean) -> Unit = {}, glow: Long = 0) {
    val reduced = reducedMotion()
    // The theme: night's warmer, dimmer glass while it is night and the night's calm switch is on (paletteFor).
    val palette = paletteFor(live.night, live.nightCalm)
    SideEffect { OsTheme.palette = palette }
    // The interface's sounds under their rules (Silent, do not disturb, night); none in renders.
    val inspecting = LocalInspectionMode.current
    val context = LocalContext.current
    val player = remember { if (inspecting) null else runCatching { UiSoundPlayer(context) }.getOrNull() }
    DisposableEffect(player) { onDispose { player?.release() } }
    SideEffect { player?.rules = SoundRules(silent = os.mode == Mode.SILENT, dnd = os.dnd, night = live.night, tapOn = os.touchSounds) }
    CompositionLocalProvider(LocalUiSound provides (player ?: NoSound)) {
        BobOsScreen(os, aside, model, live, visuals, onGo, onBack, onCloseRecent, onTap, onNightCalm, onGate, onLock, onPreviewView,
            onInstallUpdate, onLaterUpdate, onConfirm, breath, onUndo, onDismissAlert, onStopRemote, onAlertAction, onCancelPending, onHeardTap, reduced,
            slides, photo, onTouched, onSelfieKeep, onSelfieRetake, onGesture, tour, onSceneSuggest, glow)
    }
}

@Composable
private fun BobOsScreen(os: OsModel, aside: Moment?, model: BoxModel, live: Live, visuals: () -> BoxVisuals, onGo: (String, String?) -> Unit,
    onBack: () -> Unit, onCloseRecent: (String) -> Unit, onTap: () -> Unit, onNightCalm: (Boolean) -> Unit, onGate: (GateKey) -> Unit,
    onLock: () -> Unit, onPreviewView: (PreviewView?) -> Unit, onInstallUpdate: () -> Unit, onLaterUpdate: () -> Unit,
    onConfirm: (Boolean) -> Unit, breath: Long, onUndo: (Boolean) -> Unit, onDismissAlert: (String) -> Unit, onStopRemote: () -> Unit,
    onAlertAction: (String) -> Unit, onCancelPending: () -> Unit, onHeardTap: (String) -> Unit, reduced: Boolean,
    slides: List<Slide>, photo: (String) -> File?, onTouched: () -> Unit, onSelfieKeep: () -> Unit, onSelfieRetake: () -> Unit,
    onGesture: (OsEvent) -> Unit, tour: TourCue?, onSceneSuggest: (Boolean) -> Unit, glow: Long) {
    // An app opening plays open; going back up the stack plays close.
    val sound = LocalUiSound.current
    val depth = remember { mutableIntStateOf(os.stack.size) }
    LaunchedEffect(os.stack.size) {
        if (os.stack.size != depth.intValue) sound.play(if (os.stack.size > depth.intValue) UiSound.OPEN else UiSound.CLOSE)
        depth.intValue = os.stack.size
    }
    // The system's Back goes one step up, as the chevron does. Always taken: at Home the machine goes nowhere, and Bob,
    // the Portal's HOME, is never closed by it (the activity's own Back would finish him).
    if (LocalOnBackPressedDispatcherOwner.current != null) BackHandler { onBack() }
    // The alerts and the Undo banner (a few seconds after an unpin, plan section 4) under the strip; under the night's calm only
    // urgent and baby alerts show (C-19-j). Bob points at a new top one (row 32.1), but not asleep, while it is night
    // (live.night) or under a ring (cues).
    val banners = shellBanners(os, calm = live.calm)
    // An app's own empty state has the stage (its own Bob, [WantsStage]): the corner Bob steps out and the dock's Talk stands
    // in. Only the top app's holder counts: an exiting app still drawn by AnimatedContent never hides the next app's Bob.
    val stageHolders = remember { mutableStateMapOf<String, Int>() }
    val stage = stageHeld(os.top, stageHolders)
    // A page of the top app that wants the whole screen ([WantsImmersive]): the frame hides the strip and the dock.
    val immersiveHolders = remember { mutableStateMapOf<String, Int>() }
    // Row 2.1/17: over the cached show the link being down leaves the floor to the slideshow (and its banner is the one
    // message); every other moment comes forward as before.
    val moment = model.moment()
    val quiet = shellQuiet(os, moment)
    val frame = Frame(
        forward = shellForward(os, moment, aside),
        lineHidden = quiet,
        rest = restSpot(os.top, os.scene),
        restHidden = { stageHeld(os.top, stageHolders) },
        surface = { shown ->
            // The slideshow, full-bleed behind the strip and the dock (BoxView's whole screen, under Bob), only while it is on top.
            AnimatedVisibility(shown && os.top == Surface.Ambient, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit()),
                label = "ambient") { AmbientSlideshow(slides, SlideShow.holdMs(os), photo, reduced, os.ambient.paused, onTouched) }
            OsSurface(shown, os, model, live, reduced, onGo, onBack, onCloseRecent, onNightCalm)
        },
        dock = { shown ->
            val pins = rememberDock(os)
            OsDock(shown, pins, openPin(os, pins), model.timers, reduced, onGo,
                onTalk = onTap.takeIf { talkInDock(modeNow(model.settings, live.wakePhrase), os.top, stage) })
        },
        strip = { chrome ->
            if (chrome.dot) OsStrip(model.screen, model.settings, live, os.strip(), dotOnly = !chrome.strip,
                onTap = remember(onGo) { { onGo("qs", null) } }, onLock = onLock.takeIf { os.unlocked })
        },
        banner = banners.firstOrNull()?.id,
        dawn = os.dawnHeld,
        privacy = os.notificationPrivacy,
        immersive = { SlideShow.immersive(os) || stageHeld(os.top, immersiveHolders) },
        prop = propFor(os, live.cameraOn),
        pushToTalk = pushToTalkFor(os),
        scene = os.scene,
        tour = tour,
        glow = glow,
        personality = os.personality,
    )
    // A drag on an edge commits through the pure rule (E-4.3-c: [edgeGestures] feeding [EdgeGestures] the pointer's own
    // positions, window size, density and Bob's box). It stands down while quick settings, the gate's card or a confirm
    // is up ([edgesOn], read at the event), so those keep every touch; nothing else about the box below changes.
    Box(Modifier.fillMaxSize().edgeGestures({ edgesOn(os) }) { commit -> edgeCommit(commit)?.let(onGesture) }) {
        CompositionLocalProvider(LocalStage provides stageHolders, LocalImmersive provides immersiveHolders) {
            BoxView(model, live, onTap = onTap, onPreviewView = onPreviewView, onInstallUpdate = onInstallUpdate, onLaterUpdate = onLaterUpdate,
                visuals = visuals, frame = frame, onHeardTap = onHeardTap, onSelfieKeep = onSelfieKeep, onSelfieRetake = onSelfieRetake)
        }
        // Quick settings over the shell (Bob dimmed under its scrim), the confirm card over them, the gate over everything,
        // and the edge's light on top: privacy's one red breath, and the sky's answer to the wake word.
        // Meet Bob's card sits over the shell and under all of these, so the moves it asks for (Home, Back, the top edge)
        // still land, and Skip is always one tap away.
        MeetBobLayer(os.meetBob, onGo)
        // Row 26.1: the "Who's this?" greeting at a session's start, under quick settings, the confirm card and the gate.
        WhoLayer(os.who, onGo)
        QuickSettingsLayer(os, live, reduced, onGo)
        ShellTop(banners, os.undo?.let(::undoId), onUndo, onDismissAlert, os.remote, onStopRemote, reduced, Modifier.align(Alignment.TopCenter),
            onAlertAction, os.pending, onCancelPending, offline = model.screen is Screen.Offline && !live.calm,
            scene = { if (!os.quickSettings) SceneChips(os.sceneSuggest, os.sceneAuto, onSceneSuggest, onGo) })
        ConfirmLayer(os.confirm, reduced, onConfirm, guestApps(os))
        // The grown-up gate (decision D28): over everything, until it is answered, closed, or one of Bob's moments takes the
        // screen (the controller closes it under a ring, the selfie and the update's card; the machine at a turn's start).
        GateLayer(os.gate, reduced, onGate)
        // The top alert's light (row 11.2): its tone along the edge, breathing gently (steady under reduced motion); none without one;
        // info and timer softer at night (E-11.2-c2).
        EdgeGlow(OsMachine.edgeTone(os), breathing = true, reduced = reduced, night = live.night)
        // A quiet, steady edge light in the remote notice's blue while someone controls Bob from afar (row 15.4).
        RemoteGlow(os.remote != null, live.night, reduced)
        EdgeBreath(breath, Tone.URGENT, reduced)
        // The edge's sky breathes once on every verified wake word (row 3.1): seen from across the room, and the only answer
        // where the chime is silent (night, Silent, do not disturb; plan sections 18, 35).
        EdgeBreath(model.wakeAckAt, Tone.NEUTRAL, reduced)
        // A walk-up's light (row 3.3, E-3.3-c): the edge answers in the info tone for 20 s while Bob glances up; no sound.
        WalkGlow(glow, reduced, night = live.night)
    }
}

/**
 * Meet Bob's card over the shell while the tour runs (plan section 34): the card showing's words, its dots, Skip always on
 * screen and Next. It hangs bottom-right above the dock, so Bob on Home's left, the dock's Home and both edge gestures
 * stay in reach; it sits under quick settings, the confirm card and the gate, because the tour asks for those moves.
 */
@Composable
internal fun MeetBobLayer(tour: MeetBob?, onGo: (String, String?) -> Unit) {
    // The card keeps its last words while it fades out, as the announce strip does.
    val shown = remember { Holder<MeetBob>() }.keep(tour)
    AnimatedVisibility(tour != null, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit()), label = "meet") {
        if (shown != null) {
            Box(Modifier.fillMaxSize().padding(end = OsLayout.MARGIN.dp, bottom = (OsLayout.DOCK_H + OsLayout.GRID_GAP).dp),
                contentAlignment = Alignment.BottomEnd) {
                MeetBobCard(OsMachine.meetCards(shown), shown.card, onNext = { onGo(Catalog.MEET_NEXT, null) },
                    onSkip = { onGo(Catalog.MEET_SKIP, null) })
            }
        }
    }
}

/**
 * Row 26.1: the "Who's this?" card while a session's first turn has not been answered. It hangs bottom-right above the
 * dock, as the tour's card does, so Bob on Home's left, the dock and the tiles stay reachable; it is not a scrim and never
 * holds a move. Just Bob and Close answer it for this session (Close leaves it to be asked again next turn); a name is
 * kept on the box and greeted on it; Guest goes on through Guest mode's own gate and confirm.
 */
@Composable
internal fun WhoLayer(who: WhoPicker?, onGo: (String, String?) -> Unit) {
    val shown = remember { Holder<WhoPicker>() }.keep(who)
    AnimatedVisibility(who != null, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit()), label = "who") {
        if (shown != null) {
            Box(Modifier.fillMaxSize().padding(end = OsLayout.MARGIN.dp, bottom = (OsLayout.DOCK_H + OsLayout.GRID_GAP).dp),
                contentAlignment = Alignment.BottomEnd) {
                WhoCard(shown.names, onPick = { onGo(OsMachine.WHO_PICK, it) }, onJustBob = { onGo(OsMachine.WHO_PICK, null) },
                    onGuest = { onGo(Catalog.GUEST, null) }, onClose = { onGo(OsMachine.WHO_CLOSE, null) })
            }
        }
    }
}

/**
 * The edge detector is on only while nothing of its own is up: quick settings, the grown-up gate's card or a confirm
 * card ([BobOsScreen]'s root box). Those take every touch themselves, so a drag over them is theirs, not the edge's.
 */
internal fun edgesOn(os: OsModel): Boolean = !os.quickSettings && os.gate == null && os.confirm == null

/**
 * One drag's [EdgeCommit] as the event the same move makes anywhere else: quick settings opening is the strip's own
 * `Go("qs")` and Back is the chevron's own, both with [Source.GESTURE] so the log tells a gesture from a tap (E-4.3-c).
 * [EdgeCommit.None] is not an event: nothing was committed and nothing is sent.
 */
internal fun edgeCommit(commit: EdgeCommit): OsEvent? = when (commit) {
    EdgeCommit.QuickSettings -> OsEvent.Go("qs", source = Source.GESTURE)
    EdgeCommit.Back -> OsEvent.Back(Source.GESTURE)
    EdgeCommit.None -> null
}

/**
 * The shell's banners, the top first (row 19, C-19-i): urgent and baby alerts, then the Undo banner for a just-made unpin
 * (it lasts seconds and answers the person's own touch), then the other alerts, newest first ([OsModel.alerts] is ranked).
 */
internal fun shellBanners(os: OsModel, calm: Boolean = false): List<BannerSpec> {
    val (urgent, rest) = os.alerts.partition { it.kind.urgent }
    // Under the night's calm (C-19-j) info and timer alerts wait, kept in the model, until someone wakes the screen.
    return urgent.map { alertBanner(it, os.notificationPrivacy) } + listOfNotNull(os.undo?.let(::undoBanner)) +
        (if (calm) emptyList() else rest.map { alertBanner(it, os.notificationPrivacy) })
}

/**
 * The shell's [BannerStack]: the Undo banner (exactly [undoId], the current unpin's) undoes on its action and keeps the unpin
 * on its dismiss; any other banner is an alert, whose dismiss is [onDismissAlert], whatever its id looks like, and whose
 * action is [onAlertAction] (C-19-k).
 */
@Composable
internal fun ShellBanners(banners: List<BannerSpec>, undoId: String?, onUndo: (Boolean) -> Unit, onDismissAlert: (String) -> Unit,
    reduced: Boolean, modifier: Modifier = Modifier, onAlertAction: (String) -> Unit = {}) {
    BannerStack(banners, onAction = { id -> if (id == undoId) onUndo(true) else onAlertAction(id) },
        onDismiss = { id -> if (id == undoId) onUndo(false) else onDismissAlert(id) }, reduced = reduced, modifier = modifier)
}

/**
 * The shell's top: the [scene] chips first (plan 9.2: an alert stacks under them rather than covering them), then the
 * [ShellBanners] and, in its own slot directly under them, the remote notice (row 15.4), so it never covers an urgent or
 * baby alert, the Undo banner or their X. With no banner the notice sits where the first one would. Last and quietest,
 * while the box is [offline] (row 17, E-17-c), the [OfflineBanner]: words only, so it takes no touch, and in the column's
 * own slot under everything else, so it never covers an alert, the Undo banner or the remote notice.
 */
@Composable
internal fun ShellTop(banners: List<BannerSpec>, undoId: String?, onUndo: (Boolean) -> Unit, onDismissAlert: (String) -> Unit,
    remote: String?, onStopRemote: () -> Unit, reduced: Boolean, modifier: Modifier = Modifier, onAlertAction: (String) -> Unit = {},
    pending: Pending? = null, onCancelPending: () -> Unit = {}, offline: Boolean = false, scene: @Composable () -> Unit = {}) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        scene()
        ShellAnnounce(pending, onCancelPending, reduced)
        ShellBanners(banners, undoId, onUndo, onDismissAlert, reduced, onAlertAction = onAlertAction)
        ShellRemote(remote, onStopRemote, Modifier.padding(top = if (banners.isEmpty()) 0.dp else OsSpace.s12))
        if (offline) OfflineBanner(Modifier.padding(top = if (banners.isEmpty() && remote == null) 0.dp else OsSpace.s12))
    }
}

/**
 * D-37-f: the announce strip for a held voice move, first in the shell's top (where the first banner would be), 960 wide,
 * clear of the dock and Bob. It fades in and out (keeping its last words while it leaves); silent.
 */
@Composable
internal fun ShellAnnounce(pending: Pending?, onCancel: () -> Unit, reduced: Boolean) {
    AnimatedVisibility(pending != null, enter = if (reduced) fadeIn(OsMotion.fade()) else fadeIn(OsMotion.fade()) + expandVertically(OsMotion.surface()),
        exit = if (reduced) fadeOut(OsMotion.exit()) else fadeOut(OsMotion.exit()) + shrinkVertically(OsMotion.exit())) {
        val shown = remember { Holder<Pending>() }.keep(pending) ?: return@AnimatedVisibility
        AnnounceStrip(shown, onCancel, Modifier.padding(top = OsLayout.BANNER_TOP.dp).width(OsLayout.BANNER_W.dp))
    }
}

/** Row 15.4: the remote notice while someone ([by]) controls the box from afar; its Stop ends it. */
@Composable
internal fun ShellRemote(by: String?, onStop: () -> Unit, modifier: Modifier = Modifier) {
    if (by != null) RemoteNotice(by, onStop, modifier.width(OsLayout.BANNER_W.dp))
}

/** The Undo banner's id for [u]: one id per unpin, matched exactly so an alert's id can never be taken for it. */
internal fun undoId(u: Unpinned): String = "undo:${u.app}"

/** The Undo banner for an app just unpinned: its glyph, "Timers is off the dock", and Undo. */
internal fun undoBanner(u: Unpinned): BannerSpec =
    BannerSpec(undoId(u), Tone.INFO, appIcon(u.app), "${Catalog.find(u.app)?.label ?: "It"} is off the dock", actionLabel = UNDO)

internal const val UNDO = "Undo"

/** An alert's action button (C-19-k): it opens the alert's target. */
internal const val OPEN = "Open"

/**
 * The banner for [alert] under the saved notification [privacy] (row 19): its title is [bannerTitle]'s and its line
 * [bannerBody]'s, so under PRIVATE (and AUTO, decision O6) neither the alert's own title nor its body reaches the screen or
 * a screen reader. Nobody is recognised yet, so
 * householdPresent is false.
 */
internal fun alertBanner(alert: Alert, privacy: NotificationPrivacy): BannerSpec {
    val icon = when (alert.kind) {
        AlertKind.INFO -> OsIcons.bell
        AlertKind.TIMER -> OsIcons.timer
        AlertKind.URGENT -> OsIcons.triangleAlert
        AlertKind.BABY -> OsIcons.baby
    }
    return BannerSpec(alert.id, alert.kind.tone, icon, bannerTitle(alert, privacy), bannerBody(alert, privacy, householdPresent = false).ifEmpty { null },
        actionLabel = alert.action?.let { OPEN })
}

/**
 * Bob has the floor: he has a [moment] (a turn, a ring, a line he must say) that nobody stepped past ([aside] is the
 * moment a person navigated away from). One that holds (a ring, the selfie) keeps the floor whatever was stepped past.
 */
internal fun forward(moment: Moment?, aside: Moment?): Boolean = moment != null && (moment.holds || moment != aside)

/**
 * Row 2.1/17: the floor the shell gives Bob ([forward]), except over the slideshow while the link is down or coming up
 * ([LINK_MOMENT]): there the cached show keeps playing under the offline banner, so its surface stays visible and Bob
 * peeks from his corner. Every other moment (a ring, the selfie, a turn, pairing, an update) takes the floor as it does
 * anywhere; with no moment he rests, as [forward] says.
 */
internal fun shellForward(os: OsModel, moment: Moment?, aside: Moment?): Boolean =
    forward(moment, aside) && !shellQuiet(os, moment)

/**
 * Row 2.1/17: in that same state the shell keeps the floor quiet: the offline banner is the one message, with no second
 * line under Bob. On Home and every other surface the line stays (the reason, the soonest timer).
 */
internal fun shellQuiet(os: OsModel, moment: Moment?): Boolean =
    os.top == Surface.Ambient && moment?.key == LINK_MOMENT

/**
 * Where Bob rests while the shell's surface has the screen: beside the home's tiles, else peeking from the corner. In the
 * Call scene he stays small in the corner even at home, out of the call's way (plan section 9).
 */
internal fun restSpot(top: Surface, scene: String? = null): Spot = when (top) {
    Surface.Home -> if (scene == OsMachine.CALL) Spot.PEEK else Spot.HOME
    // The slideshow has the screen: he rests small in the corner, out of the photo's way.
    Surface.Ambient, is Surface.App, Surface.Recents -> Spot.PEEK
}

/**
 * The dock's pins as it shows them ([OsModel.dock]): each by its catalog label and its glyph, the app in front raised.
 * While a timer runs the Timers pin carries the soonest one's countdown in place of its word (at [now]), so a timer is in
 * sight from inside any app; a screen reader still hears whose it is.
 */
internal fun dockItems(os: OsModel, timers: List<TimerChip> = emptyList(), now: Long = 0): List<DockItem> =
    dockItems(os.dock, (os.top as? Surface.App)?.app, timers, now)

/** The dock's buttons from what it shows: its [pins] and the [open] app (raised when pinned). */
internal fun dockItems(pins: List<String>, open: String?, timers: List<TimerChip>, now: Long): List<DockItem> {
    val soonest = timers.minByOrNull { it.firesAtMs }
    return pins.map { id ->
        val label = Catalog.find(id)?.label.orEmpty()
        if (id == TIMERS && soonest != null) {
            val left = secondsLeft(soonest.firesAtMs, now)
            DockItem(id, countdown(left), appIcon(id), active = id == open, says = "$label, ${spokenTime(left)} left")
        } else DockItem(id, label, appIcon(id), active = id == open)
    }
}

/**
 * The dock's pins, the same list while they are equal: [OsModel.dock] is a new list on every read, and a new list would
 * recompose the dock on every surface change (row 32.2: 2 to 6.5 ms of a switch frame on the Portal).
 */
@Composable
internal fun rememberDock(os: OsModel): List<String> {
    val pins = os.dock
    return remember(pins) { pins }
}

/** The app open in front when the dock holds it (raised there); any other surface changes nothing the dock shows. */
internal fun openPin(os: OsModel, pins: List<String>): String? = (os.top as? Surface.App)?.app?.takeIf { it in pins }

/**
 * In push to talk, inside an app or Recents, nothing but the small Bob in the corner says a tap talks: the dock then
 * carries its round Talk button too. Hands-free needs none (the wake word is the invitation), and at home Bob is big.
 * When an app's empty state has the stage ([stage]: the corner Bob steps out) the dock carries Talk in every mode, so a
 * tap to talk always has a visible target (C-4.1-g).
 */
internal fun talkInDock(mode: Mode, top: Surface, stage: Boolean = false): Boolean =
    (mode == Mode.PUSH_TO_TALK || stage) && restSpot(top) == Spot.PEEK

/** Per app id, how many of its shown screens now want the stage ([WantsStage]); null outside Bob OS (an app rendered alone). */
internal val LocalStage = staticCompositionLocalOf<SnapshotStateMap<String, Int>?> { null }

/** Whether the corner Bob steps out now: only for the top app ([top]) while one of its own screens holds the stage (C-4.1-m). */
internal fun stageHeld(top: Surface, holders: Map<String, Int>): Boolean =
    (top as? Surface.App)?.app?.let { (holders[it] ?: 0) > 0 } == true

/**
 * An app's empty state that draws its own Bob calls this with its [app] id: while that app is on top the corner Bob
 * ([Spot.PEEK]) fades out and the dock's Talk button stands in for him (C-4.1-g, C-4.1-m). A kept surface out of sight
 * ([LocalKeptShown]) wants nothing.
 */
@Composable
internal fun WantsStage(app: String) {
    val holders = LocalStage.current ?: return
    if (!LocalKeptShown.current) return
    DisposableEffect(holders, app) {
        holders[app] = (holders[app] ?: 0) + 1
        onDispose { holders[app] = (holders[app] ?: 1) - 1 }
    }
}

/** Per app id, how many of its shown pages want the whole screen ([WantsImmersive]); null outside Bob OS. */
internal val LocalImmersive = staticCompositionLocalOf<SnapshotStateMap<String, Int>?> { null }

/**
 * A page of [app] that wants the whole screen calls this (D-40.4-e2: the slideshow while its controls are gone): while
 * that app is on top the strip, its header and the dock hide and only the privacy dot and Bob at PEEK stay over it.
 */
@Composable
internal fun WantsImmersive(app: String) {
    val holders = LocalImmersive.current ?: return
    if (!LocalKeptShown.current) return
    DisposableEffect(holders, app) {
        holders[app] = (holders[app] ?: 0) + 1
        onDispose { holders[app] = (holders[app] ?: 1) - 1 }
    }
}

/** An app's glyph, on its tile, its pin and its card in Recents. */
internal fun appIcon(app: String): ImageVector = when (app) {
    "app:tasks" -> OsIcons.listChecks
    "app:time:timers" -> OsIcons.timer
    "app:calendar" -> OsIcons.calendar
    "app:media:gallery" -> OsIcons.image
    "app:music" -> OsIcons.music
    "app:smarthome" -> OsIcons.lightbulb
    "app:baby" -> OsIcons.baby
    "app:calls" -> OsIcons.video
    "app:media:camera" -> OsIcons.camera
    "app:settings" -> OsIcons.slidersHorizontal
    "app:play:games" -> OsIcons.gamepad
    "app:play:draw" -> AppIcons.palette
    "app:calm:breathe" -> AppIcons.wind
    "app:time:clock" -> AppIcons.clock
    "app:play:stories" -> AppIcons.book
    "app:family:board" -> OsIcons.messageCircle
    "app:info:weather" -> AppIcons.cloudSun
    else -> OsIcons.layoutGrid
}

/** The mode's glyph, the strip's mode in a narrow window ([fun.openbob.box.ui.LocalNarrow]): one of its own for each mode. */
internal fun modeIcon(mode: Mode): ImageVector = when (mode) {
    Mode.HANDS_FREE -> OsIcons.mic
    Mode.PUSH_TO_TALK -> OsIcons.hand
    Mode.ANNOUNCE_ONLY -> OsIcons.bell
    Mode.MIC_OFF -> OsIcons.micOff
    Mode.SILENT -> `fun`.openbob.box.ui.Icons.volumeX
}

/** The mode in the strip's chip, as quick settings will name it (D6). */
internal fun modeLabel(mode: Mode): String = when (mode) {
    Mode.HANDS_FREE -> "Hands-free"
    Mode.PUSH_TO_TALK -> "Push to talk"
    Mode.ANNOUNCE_ONLY -> "Announce only"
    Mode.MIC_OFF -> "Mic off"
    Mode.SILENT -> "Silent"
}

/**
 * What the strip reads of Bob OS, and nothing else: it recomposes when one of these changes, not on every touch (each
 * stamps [OsModel.lastTouchMs]).
 */
internal data class StripOs(val scene: String, val micOn: Boolean, val silent: Boolean, val privacy: Boolean, val dndUntilMs: Long,
    val guest: String?, val who: String? = null)

internal fun OsModel.strip(): StripOs = StripOs(scene, micOn, mode == Mode.SILENT, privacy, dndUntilMs, guest,
    // Row 26.1: the current household person, on the box only, while no guest is visiting (their chip is the guest's).
    who = person?.takeIf { it.isNotEmpty() && guest == null })

/**
 * The mode in the strip's chip: Mic off whenever Bob OS holds the mic off (the mode, or privacy: the stream is closed
 * either way), Silent as it holds it (no sound of his own), else what the wire's mode really is here ([modeNow]).
 */
internal fun stripMode(os: StripOs, settings: DeviceSettings, wakePhrase: String?): Mode = when {
    !os.micOn -> Mode.MIC_OFF
    os.silent -> Mode.SILENT
    else -> modeNow(settings, wakePhrase)
}

/**
 * The privacy dot: what Bob's own stream and camera session really do ([Live.micOn], [Live.cameraOn]), and "Privacy on"
 * only once privacy is on and both really are off, so the dot never shows a setting the box has not carried out.
 */
internal fun privacyState(os: StripOs, live: Live): PrivacyState =
    PrivacyState(micOn = live.micOn, cameraOn = live.cameraOn, killed = os.privacy && !live.micOn && !live.cameraOn)

/** Do not disturb in the strip: its end as a time when it has one, "" when on with none, null when off. */
internal fun dndUntil(os: StripOs, settings: DeviceSettings, hm: (Long) -> String): String? = when {
    !settings.dnd && os.dndUntilMs == 0L -> null
    os.dndUntilMs in 1 until Long.MAX_VALUE -> hm(os.dndUntilMs)
    else -> ""
}

/**
 * The mode the box is really in: hands-free only while a wake word listens for it (a build with no wake model takes
 * taps), push to talk otherwise. Mic off and Silent join once something on the box carries them out.
 */
internal fun modeNow(settings: DeviceSettings, wakePhrase: String?): Mode =
    if (settings.mode == DeviceMode.WAKE && wakePhrase != null) Mode.HANDS_FREE else Mode.PUSH_TO_TALK

/**
 * The strip (plan 13.1: the privacy dot always, on every face that shows anything): the clock, the mode the box is in,
 * Wi-Fi, do not disturb, the battery when it needs a look, a guest, and whether Bob's own microphone stream and camera
 * session are open. A tap on it ([onTap]) opens quick settings. [dotOnly] in the night's calm and over the selfie's camera.
 */
@Composable
internal fun BoxScope.OsStrip(screen: Screen, settings: DeviceSettings, live: Live, os: StripOs, dotOnly: Boolean, onTap: (() -> Unit)? = null,
    onLock: (() -> Unit)? = null) {
    // The same list while nothing it reads changes, so the strip skips when only something else did.
    val notes = remember(screen is Screen.Offline, settings.muted, settings.volume == 0, live.online, live.update?.later) {
        stripNotes(screen, settings, live)
    }
    val mode = stripMode(os, settings, live.wakePhrase)
    StatusStrip(time = clockNow(), scene = sceneLabel(os.scene), mode = modeLabel(mode), modeIcon = modeIcon(mode),
        privacy = privacyState(os, live), wifi = if (live.online) WifiState.CONNECTED else WifiState.OFF,
        dndUntil = dndUntil(os, settings, ::hm), battery = live.batteryPct?.let { BatteryState(it, live.charging) },
        guest = os.guest?.let(::guestLabel), noisy = false, onTap = onTap.takeIf { !dotOnly }, modifier = Modifier.align(Alignment.TopCenter),
        dotOnly = dotOnly,
        notes = notes, onLock = onLock, who = os.who)
}

/**
 * What the bare stage's corner icons said and the strip has no other glyph for, in their order: Bob's server out of reach
 * while the Wi-Fi is up (with no Wi-Fi the slashed glyph already says it), the sound off, an update waiting after "Later".
 */
internal fun stripNotes(screen: Screen, settings: DeviceSettings, live: Live): List<Attention> = buildList {
    if (screen is Screen.Offline && live.online) add(Attention.OFFLINE)
    if (settings.muted || settings.volume == 0) add(Attention.SOUND_OFF)
    if (live.update?.later == true) add(Attention.UPDATE)
}

/** The strip's guest chip (plan section 26): "Guest", or "Guest Grandma" for a guest who gave a name. */
internal fun guestLabel(name: String): String = name.trim().let { n ->
    when {
        n.isEmpty() -> "Guest"
        n.length > GUEST_NAME_MAX -> "Guest ${n.take(GUEST_NAME_MAX - 1).trimEnd()}…"
        else -> "Guest $n"
    }
}

/** The longest guest's name the strip shows whole; a longer one ends in an ellipsis. */
internal const val GUEST_NAME_MAX = 16

/** The dock (D5: Home always, the pins, Recents): it slides away under a ring, a sheet, the camera and the night's calm. */
@Composable
internal fun BoxScope.OsDock(shown: Boolean, pins: List<String>, open: String?, timers: List<TimerChip>, reduced: Boolean,
    onGo: (String, String?) -> Unit, onTalk: (() -> Unit)? = null) {
    // Only a running timer on a pinned Timers makes the dock tick, once a second.
    val now = if (timers.isNotEmpty() && TIMERS in pins) ticking(1_000).value else 0L
    val items = remember(pins, open, timers, now) { dockItems(pins, open, timers, now) }
    // A render (inspection mode) shows the settled dock: one frame never plays its enter or exit.
    if (LocalInspectionMode.current) {
        if (shown) Box(Modifier.align(Alignment.BottomCenter)) {
            Dock(items, onHome = { onGo("home", null) }, onItem = { onGo(it, null) }, onRecents = { onGo("recents", null) }, onTalk = onTalk)
        }
        return
    }
    AnimatedVisibility(shown, Modifier.align(Alignment.BottomCenter),
        enter = if (reduced) fadeIn(OsMotion.fade()) else fadeIn(OsMotion.fade()) + slideInVertically(OsMotion.surface(IntOffset.VisibilityThreshold)) { it },
        exit = if (reduced) fadeOut(OsMotion.exit()) else fadeOut(OsMotion.exit()) + slideOutVertically(OsMotion.exit()) { it },
        label = "dock") {
        // Bob peeks from an app's corner and is the talk button there (D20); in push to talk the dock says so too, and while
        // the top app's empty state has the stage (the corner Bob steps out, C-4.1-g/m) it carries Talk in every mode ([talkInDock]).
        Dock(items, onHome = { onGo("home", null) }, onItem = { onGo(it, null) }, onRecents = { onGo("recents", null) }, onTalk = onTalk)
    }
}
