package `fun`.openbob.box.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.paddingFromBaseline
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import `fun`.openbob.box.Screen
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import `fun`.openbob.box.UpdatePrompt
import `fun`.openbob.box.turnInProgress
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.components.Glyph
import kotlinx.coroutines.launch
import kotlin.math.hypot

/** A sheet's paper: as wide as the caption column (caption-width), 40 inside at the sides and the bottom (space-6). */
internal const val SHEET_W = 960
private const val SHEET_PAD = 40
private const val SHEET_BOTTOM = SHEET_PAD
/** Above the content: 16 (space-3), the 48 x 5 grabber, then 24 (space-4). */
private const val GRABBER_TOP = 16
private const val SHEET_TOP = GRABBER_TOP + 5 + 24
/** A pill button: the 36 px label with 24 above and below (84). */
private const val BUTTON_H = 36 + 2 * 24

/** The update sheet's height (dp): its title (64), 32, its line (56), 32 and the buttons, so its top is at y 447. */
internal const val UPDATE_SHEET_H = SHEET_TOP + 64 + 32 + 56 + 32 + BUTTON_H + SHEET_BOTTOM

/** Back, or a keyboard's Escape, puts a sheet away; Enter and Space stay with the control in focus. */
internal fun closesSheet(key: Key): Boolean = key == Key.Back || key == Key.Escape

/**
 * The screen edge a paper sheet hangs from: Bob's own sheets rise from the bottom; the shell's quick settings drop from the
 * top. A sheet follows a drag only away from its edge, and goes past [DISMISS_PX] or a [FLING] that way.
 */
internal enum class SheetEdge(private val away: Float, val align: Alignment, val shape: Shape) {
    BOTTOM(1f, Alignment.BottomCenter, RoundedCornerShape(topStart = 32.dp, topEnd = 32.dp)),
    TOP(-1f, Alignment.TopCenter, RoundedCornerShape(bottomStart = 32.dp, bottomEnd = 32.dp));

    /** Where the sheet sits for a drag of [px] from rest. */
    fun follow(px: Float): Float = if (px * away > 0f) px else 0f

    fun dismisses(px: Float, velocity: Float): Boolean = px * away > DISMISS_PX || velocity * away > FLING

    /** Where a sheet [height] px tall slides in from and out to: past its own edge. */
    fun offscreen(height: Int): Int = (height * away).toInt()

    /**
     * The grabber row's depth (dp) on the free edge: v2's on a sheet from the bottom (its X reaches into the first row, as
     * it always has); at a top sheet's foot, deep enough to hold a [closeTarget] dp X whole, [CLOSE_INSET] in from the
     * edge, so it never reaches the last row. Null: no X.
     */
    fun grabberRow(closeTarget: Int?): Int = if (this == BOTTOM || closeTarget == null) SHEET_TOP else maxOf(SHEET_TOP, closeTarget + CLOSE_INSET)
}

/**
 * A paper sheet's place on the screen, for Bob to stand on: its slide ([up]: 0 away, 1 in), the finger's drag ([drag],
 * px) and its height. The sheet reads its slide and drag in its own layer block and Bob's stage reads [top] in his: the
 * same values in the same frame, so he rides a bottom sheet's live edge and his feet never sink behind it. A sheet from
 * the top is never under him.
 */
@Stable
internal class SheetPlace(open: Boolean) {
    val up = Animatable(if (open) 1f else 0f)
    val drag = Animatable(0f)
    var open by mutableStateOf(open)
    var heightPx by mutableFloatStateOf(0f)
    var reduced by mutableStateOf(false)
    /** It rises from the bottom (one of Bob's own sheets): only such a sheet carries him. */
    var bottom by mutableStateOf(true)

    /**
     * Its top edge now on a [screenH] px screen, past the bottom while it is away or hangs from the top: it rises and drops
     * a full screen (under reduced motion it fades in place: there while open).
     */
    fun top(screenH: Float): Float = when {
        !bottom -> screenH * 2f
        reduced -> if (open) screenH - heightPx + drag.value else screenH * 2f
        up.value <= 0f -> screenH * 2f
        else -> screenH - heightPx + (1f - up.value) * screenH + drag.value
    }
}

/**
 * A paper sheet from the bottom ([edge]), [height] dp tall (null: as tall as its content), [width] wide, with a grabber.
 * The dim is the screen's (under Bob, never over him); here a tap anywhere outside the sheet, or a swipe on it away from
 * its edge, is [onDismiss], so neither starts a turn; so are Back and Escape, and with [close] (its spoken label) a Close
 * button at the grabber's end, so the sheet never needs a gesture. It rises on the surface spring and drops in 220 ms
 * without a bounce ([sheetMotion]); under [reduced] motion it only fades. From the top it is the same
 * sheet mirrored: the grabber and the X at its foot. The X is a [closeTarget] dp target. Its slide and drag live in
 * [place], where Bob reads a bottom sheet's edge. [look] dresses it: v2's paper by default, or the design system's glass
 * (quick settings).
 */
@Composable
internal fun PaperSheet(open: Boolean, height: Int?, reduced: Boolean, onDismiss: () -> Unit, close: String? = null,
    edge: SheetEdge = SheetEdge.BOTTOM, width: Int = SHEET_W, closeTarget: Int = CLOSE_TARGET,
    place: SheetPlace = remember { SheetPlace(open) }, look: SheetLook = SheetLook.PAPER, content: @Composable () -> Unit) {
    val dismiss by rememberUpdatedState(onDismiss)
    // The system's Back (and a keyboard's Escape, which falls back to it); the JVM renders have no dispatcher.
    if (LocalOnBackPressedDispatcherOwner.current != null) BackHandler(enabled = open) { dismiss() }
    if (open) Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { dismiss() }) })
    SideEffect {
        place.open = open
        place.reduced = reduced
        place.bottom = edge == SheetEdge.BOTTOM
    }
    LaunchedEffect(open) {
        if (open) place.drag.snapTo(0f)
        place.up.animateTo(if (open) 1f else 0f, sheetMotion(look, open, reduced))
    }
    val shown by remember(open) { derivedStateOf { open || place.up.value > 0f } }
    if (!shown) return
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxSize().graphicsLayer {
        val k = place.up.value
        if (reduced) alpha = k else translationY = (1f - k) * edge.offscreen(size.height.toInt())
    }, contentAlignment = edge.align) {
        Column(Modifier
            .graphicsLayer { translationY = place.drag.value }
            .width(width.dp)
            .then(if (height != null) Modifier.height(height.dp) else Modifier)
            .onSizeChanged { place.heightPx = it.height.toFloat() }
            .then(if (look.shadow) Modifier.shadow(24.dp, look.shape(edge), ambientColor = Bob.deep, spotColor = Bob.deep) else Modifier)
            .background(look.fill(), look.shape(edge))
            .pointerInput(Unit) { detectTapGestures() }
            .draggable(rememberDraggableState { dy -> scope.launch { place.drag.snapTo(edge.follow(place.drag.value + dy)) } },
                Orientation.Vertical, onDragStopped = { velocity ->
                    if (edge.dismisses(place.drag.value, velocity)) onDismiss()
                    else place.drag.animateTo(0f, spring(dampingRatio = 0.8f, stiffness = 400f))
                })
            // Focus inside the sheet sees the key first.
            .onKeyEvent { e -> closesSheet(e.key).also { if (it && e.type == KeyEventType.KeyUp) dismiss() } }
            .padding(start = SHEET_PAD.dp, end = SHEET_PAD.dp, top = (if (edge == SheetEdge.TOP) SHEET_BOTTOM else 0).dp,
                bottom = (if (edge == SheetEdge.BOTTOM) SHEET_BOTTOM else 0).dp)) {
            if (edge == SheetEdge.BOTTOM) Grabber(edge, close, closeTarget, look) { dismiss() }
            content()
            if (edge == SheetEdge.TOP) Grabber(edge, close, closeTarget, look) { dismiss() }
        }
    }
}

/**
 * How a sheet is dressed: its [fill] and its grabber's and X's [quiet] colour (read as it draws, so a theme change
 * follows), its corner [radius], whether it casts v2's shadow, and its slide in and out.
 */
internal class SheetLook(val fill: () -> Color, val quiet: () -> Color, val radius: Dp, val shadow: Boolean,
    val enter: FiniteAnimationSpec<Float>, val exit: FiniteAnimationSpec<Float>) {
    fun shape(edge: SheetEdge): Shape = if (radius == PAPER_RADIUS) edge.shape else when (edge) {
        SheetEdge.BOTTOM -> RoundedCornerShape(topStart = radius, topEnd = radius)
        SheetEdge.TOP -> RoundedCornerShape(bottomStart = radius, bottomEnd = radius)
    }

    companion object {
        private val PAPER_RADIUS = 32.dp
        val PAPER = SheetLook({ Bob.paper }, { Bob.slate }, PAPER_RADIUS, shadow = true, OsMotion.surface(), OsMotion.exit())
    }
}

/**
 * A sheet's slide in ([open]) or out (row 32.1): in on its look's spring, out quick and never a bounce; under [reduced]
 * motion only the fade, both ways. No beat: a sheet answers a tap (or the grown-up's Back), it never follows a Bob move.
 */
internal fun sheetMotion(look: SheetLook, open: Boolean, reduced: Boolean): FiniteAnimationSpec<Float> = when {
    reduced -> OsMotion.fade()
    open -> look.enter
    else -> look.exit
}

private const val DISMISS_PX = 120f
private const val FLING = 1_200f
/** v2's X: a 56 dp target. */
private const val CLOSE_TARGET = 56
/** How far in from the sheet's free edge its X's target starts (dp). */
internal const val CLOSE_INSET = 8

/** The grabber row on the sheet's free edge ([SheetEdge.grabberRow] deep), and with [close] a [closeTarget] dp X at its end. */
@Composable
private fun Grabber(edge: SheetEdge, close: String?, closeTarget: Int, look: SheetLook, onClose: () -> Unit) {
    val top = edge == SheetEdge.BOTTOM
    Box(Modifier.fillMaxWidth().height(edge.grabberRow(closeTarget.takeIf { close != null }).dp)) {
        // The grabber says which way it swipes: on-sheet-quiet, 16 in from the sheet's free edge.
        Box(Modifier.align(if (top) Alignment.TopCenter else Alignment.BottomCenter)
            .padding(top = (if (top) GRABBER_TOP else 0).dp, bottom = (if (top) 0 else GRABBER_TOP).dp)
            .size(48.dp, 5.dp).background(look.quiet(), CircleShape))
        // Its X lines up with the rows' ends beside it; its target starts at the sheet's free edge.
        if (close != null) {
            CloseButton(close, Modifier.align(if (top) Alignment.TopEnd else Alignment.BottomEnd)
                .offset(x = 12.dp, y = (if (top) CLOSE_INSET else -CLOSE_INSET).dp), tint = look.quiet(), target = closeTarget.dp) { onClose() }
        }
    }
}

/**
 * A quiet X (the chevron's slate on a sheet; [tint] on a dark card), a [target] dp round target: on a sheet, at its
 * grabber's end, the first stop for Tab, a switch or a screen reader.
 */
@Composable
internal fun CloseButton(label: String, modifier: Modifier, tint: Color = Bob.slate, target: Dp = CLOSE_TARGET.dp, onClick: () -> Unit) {
    Box(modifier.requiredSize(target).clip(CircleShape).clickable(role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        Glyph(Icons.close, tint, 32.dp, description = label)
    }
}

/**
 * The UpdateSheet (data/bob-ds-v2 UpdateSheet): "A fresh Bob is ready", one line and Install (yellow) / Later, the
 * sheet's top at y 447 with Bob riding it. [UpdatePrompt.blocked]: Android does not let Bob install apps yet, so it says
 * what to allow, with one "OK". A tap on the dim beside it, a swipe down, Back or Escape is "Later". No version number:
 * that lives in the companion app.
 */
@Composable
internal fun UpdateSheet(prompt: UpdatePrompt?, onInstall: () -> Unit, onLater: () -> Unit, reduced: Boolean = false,
    place: SheetPlace = remember { SheetPlace(prompt != null) }) {
    // The last prompt stays on the sheet while it slides away.
    val p = remember { Holder<UpdatePrompt>() }.keep(prompt)
    PaperSheet(prompt != null, UPDATE_SHEET_H, reduced, onLater, place = place) {
        if (p == null) return@PaperSheet
        Text(UPDATE_TITLE, style = Type.sheetTitle, maxLines = 1, modifier = Modifier.lineBox(Type.sheetTitle.lineHeight))
        Text(updateLine(p), style = Type.sheetBody, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 32.dp).lineBox(Type.sheetBody.lineHeight))
        Row(Modifier.padding(top = 32.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            for ((i, button) in updateButtons(p).withIndex()) Pill(button.label, primary = i == 0, onClick = if (button.installs) onInstall else onLater)
        }
    }
}

internal const val UPDATE_TITLE = "A fresh Bob is ready"

/** The sheet's one line, at most about 40 characters so it fits the paper's 880 px at 44 px. */
internal fun updateLine(p: UpdatePrompt): String =
    if (p.blocked) "Allow app installs in Portal settings." else "It takes about a minute. Bob is right back."

/** The sheet's buttons, one word each: [installs] starts Android's installer; the others put the sheet away. */
internal enum class UpdateButton(val label: String, val installs: Boolean) { INSTALL("Install", true), LATER("Later", false), OK("OK", false) }

/** One or two buttons, the primary first. */
internal fun updateButtons(p: UpdatePrompt): List<UpdateButton> =
    if (p.blocked) listOf(UpdateButton.OK) else listOf(UpdateButton.INSTALL, UpdateButton.LATER)

/**
 * The offer to show now: only at rest, never over a turn (its follow-up window included), a selfie, a blank screen, the
 * night's calm (a tap there brightens Bob first, then it shows) or a ring, and not after Later.
 */
internal fun updateFor(prompt: UpdatePrompt?, s: Screen, selfie: Boolean, blank: Boolean, calm: Boolean, ringing: Boolean = false): UpdatePrompt? =
    prompt?.takeIf { !it.later && !s.turnInProgress && s !is Screen.Reply && !selfie && !blank && !calm && !ringing }

/** A pill's fill: the one primary in accent yellow (ink on it 7.00:1); the quiet one an 8 % ink tint, never an outline. */
internal fun pillFill(primary: Boolean): Color = if (primary) Bob.yellow else Bob.ink.copy(alpha = 0.08f)

/**
 * What a part shows as it leaves: the value it is given, then its last one while it fades, then nothing once it has
 * [gone][keep], so nothing it held (a photo) outlives it. Kept between frames, never observed.
 */
internal class Holder<T> {
    var value: T? = null
        private set

    fun keep(now: T?, gone: Boolean = false): T? {
        if (now != null) value = now else if (gone) value = null
        return now ?: value
    }
}

/** A pill's room round its label: 64 at the sides, 24 above and below the 36 px line (84 tall). */
internal val PILL_PADDING = PaddingValues(horizontal = 64.dp, vertical = 24.dp)

/**
 * A pill button, 84 px tall, that gives under the finger (0.97 over duration-tap) and springs back (the sheets, a ring's
 * Stop): the one [primary] in accent yellow, the others the quiet tint ([pillFill]).
 */
@Composable
internal fun Pill(label: String, primary: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) =
    Pill(label, pillFill(primary), onClick, modifier)

/** A pill in its own [fill], [words] and [padding]: the shell's buttons. */
@Composable
internal fun Pill(label: String, fill: Color, onClick: () -> Unit, modifier: Modifier = Modifier, words: TextStyle = Type.button,
    padding: PaddingValues = PILL_PADDING) {
    val press = remember { MutableInteractionSource() }
    val pressed by press.collectIsPressedAsState()
    val scale = animateFloatAsState(if (pressed) 0.97f else 1f, tween(Motion.TAP, easing = Out), label = "press")
    val shape = RoundedCornerShape(percent = 50)
    Box(modifier
        .graphicsLayer { scaleX = scale.value; scaleY = scale.value }
        .clip(shape)
        .background(fill)
        .clickable(press, indication = null, role = Role.Button, onClick = onClick)
        .padding(padding), contentAlignment = Alignment.Center) {
        Text(label, style = words, modifier = Modifier.lineBox(words.lineHeight))
    }
}

/**
 * "Bob, take a selfie" (data/bob-ds-v2 SelfieOverlay): the live, mirrored front camera with a "Camera on" light, a big
 * 3, 2, 1 low in the frame (the face stays clear) and a white flash at the shot. [selfie] while the camera is up; null
 * once it has closed (the PolaroidPrint takes over) or the selfie ended, when it fades out with its light. It fades in
 * over Bob's pop. Under [reduced] motion the numerals only fade; the flash stays, as it marks the shot. Takes every
 * touch: a tap cancels it.
 */
@Composable
internal fun SelfieOverlay(selfie: Selfie?, reduced: Boolean, onTap: () -> Unit, onPreviewView: (PreviewView?) -> Unit, light: Boolean = true) {
    val shown = remember { Holder<Selfie>() }.keep(selfie)
    AnimatedVisibility(selfie != null, enter = EnterTransition.None, exit = fadeOut(tween(Motion.STATE, easing = Out)), label = "camera") {
        if (shown != null) CameraView(shown, reduced, onTap, onPreviewView, light)
    }
}

@Composable
private fun CameraView(selfie: Selfie, reduced: Boolean, onTap: () -> Unit, onPreviewView: (PreviewView?) -> Unit, light: Boolean) {
    val counting = selfie.stage == SelfieStage.COUNTDOWN
    // The count's clock, read only in the numeral's layer: its look changes every frame, its text once a second.
    // A render pins the wall time: the count stands still at it. A render provides both LocalInspectionMode and
    // LocalWallTime, so this frame loop stops on the pinned LocalWallTime, not on inspection mode.
    val pinned = LocalWallTime.current
    val now = remember { mutableLongStateOf(pinned ?: System.currentTimeMillis()) }
    var numeral by remember { mutableIntStateOf(selfie.digit(now.longValue)) }
    LaunchedEffect(counting, selfie.countdownAtMs) {
        while (counting && pinned == null) withFrameMillis {
            val t = System.currentTimeMillis()
            now.longValue = t
            val d = selfie.digit(t)
            if (d != numeral) numeral = d
        }
    }
    val shot = selfie.stage >= SelfieStage.CAPTURING
    val flash = remember { Animatable(0f) }
    // One flash at the shot, from 0.9 (duration-card-in, the entrance curve); a screen that opens on the preview (a
    // restart) does not replay it.
    LaunchedEffect(shot) { if (shot && selfie.stage == SelfieStage.CAPTURING) { flash.snapTo(0.9f); flash.animateTo(0f, tween(Motion.CARD_IN, easing = Out)) } }
    // The camera's view fades in as Bob pops up (in a JVM render it is simply there).
    val inspecting = LocalInspectionMode.current
    val view = remember { Animatable(if (inspecting) 1f else 0f) }
    LaunchedEffect(Unit) { view.animateTo(1f, tween(Motion.STATE, delayMillis = 380, easing = Out)) }

    Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { onTap() }) }) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = view.value }.background(Bob.ink)) {
            Camera(onPreviewView)
            // A soft vignette, clear to 45 % then the scrim at the edges, keeps the numerals and the pill readable.
            Box(Modifier.fillMaxSize().drawWithCache {
                val r = hypot(size.width, size.height) / 2
                val scrim = Brush.radialGradient(0.45f to Color.Transparent, 1f to Bob.scrim, center = Offset(size.width / 2, size.height / 2), radius = r)
                onDrawBehind { drawRect(scrim) }
            })
            // The numerals wait for the camera's first frame, so the 3-2-1 always plays over the person's own face.
            if (counting && selfie.seen && numeral > 0) {
                Text("$numeral", style = Type.countdown, modifier = Modifier.align(Alignment.TopCenter).paddingFromBaseline(top = COUNT_BASELINE.dp)
                    .graphicsLayer {
                        val look = numeralLook(selfie, now.longValue, reduced)
                        alpha = look.alpha
                        scaleX = look.scale
                        scaleY = look.scale
                    })
            }
        }
        // On from the overlay's first frame: never later than the camera itself.
        if (light) CameraOn(Modifier.align(Alignment.TopEnd).padding(top = PILL_TOP.dp, end = BobLayout.MARGIN.dp))
        Box(Modifier.fillMaxSize().drawBehind { if (flash.value > 0f) drawRect(Bob.paper, alpha = flash.value) })
    }
}

/** A countdown numeral at a moment: which one, and how far it has faded in (or out) and settled. */
internal data class NumeralLook(val digit: Int, val alpha: Float, val scale: Float)

/**
 * The numeral at [now]: each has its own second (duration-count), in step with Bob counting aloud. It fades in and
 * settles from 1.12 over duration-state on the entrance curve, holds, and fades out over the last duration-tap of its
 * second on the exit curve; under [reduced] motion it only fades. Nothing shows before the count or at the shot (0).
 */
internal fun numeralLook(selfie: Selfie, now: Long, reduced: Boolean): NumeralLook {
    val digit = selfie.digit(now)
    val since = now - selfie.countdownAtMs
    if (digit <= 0 || since < 0) return NumeralLook(digit, 0f, 1f)
    val u = since % COUNT_MS
    val inK = Out.transform((u / Motion.STATE.toFloat()).coerceAtMost(1f))
    val outK = In.transform(((u - (COUNT_MS - Motion.TAP)) / Motion.TAP.toFloat()).coerceIn(0f, 1f))
    return NumeralLook(digit, inK * (1f - outK), if (reduced) 1f else 1.12f - 0.12f * inK)
}

private const val COUNT_MS = 1_000L

/** The numerals' baseline (dp from the top): their 220 px figures (cap height 0.705 em) centred on countdown-y, 600. */
internal const val COUNT_BASELINE = 600f + 0.705f * 220f / 2f

internal const val CAMERA_ON = "Camera on"
/** The pill's dot: sky like every live sensor; never coral or red, which on the Portal mean its camera and mic are off. */
internal val CAMERA_DOT = Bob.sky
/** The pill's top (dp): 68 px (its 36 px line, 16 above and below) centred on icons-y (82). */
internal const val PILL_TOP = Portal.ICONS_Y - (36 + 2 * 16) / 2

/** The live, mirrored front camera; in a JVM render, a calm stand-in. */
@Composable
private fun Camera(onPreviewView: (PreviewView?) -> Unit) {
    if (LocalInspectionMode.current) {
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0xFF8A9DA8), Color(0xFF6F8594), Color(0xFF56697A)))))
        return
    }
    AndroidView(factory = { context ->
        PreviewView(context).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }.also(onPreviewView)
    }, onRelease = { onPreviewView(null) }, modifier = Modifier.fillMaxSize())
}

/**
 * The camera light, on whenever the camera is: "Camera on" in paper on the dark pill (scrim-pill, 9.10:1 even over a
 * white wall) with a sky dot half the text's size, where the status glyphs stand.
 */
@Composable
private fun CameraOn(modifier: Modifier) {
    Row(modifier.background(Bob.scrimPill, RoundedCornerShape(percent = 50)).padding(horizontal = 24.dp, vertical = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(18.dp).background(CAMERA_DOT, CircleShape))
        Text(CAMERA_ON, style = Type.pill, modifier = Modifier.lineBox(Type.pill.lineHeight))
    }
}
