package `fun`.openbob.box.ui

import android.graphics.Bitmap
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import kotlinx.coroutines.delay
import kotlin.math.ceil

/** What the selfie shows now: nothing, the live camera (the countdown and the shot), the shot waiting in the review, or the photo as a print. */
internal enum class SelfieView { NONE, CAMERA, REVIEW, PRINT }

/** The camera until the photo is in hand; the review for the shot nobody has chosen yet; then the print beside Bob. */
internal fun selfieView(selfie: Selfie?, hasPhoto: Boolean): SelfieView = when {
    selfie == null -> SelfieView.NONE
    selfie.stage == SelfieStage.REVIEW && hasPhoto -> SelfieView.REVIEW
    selfie.stage == SelfieStage.PREVIEW && hasPhoto -> SelfieView.PRINT
    else -> SelfieView.CAMERA
}

/**
 * The print's one line: how the photo's trip to Photos went (the Camera app's own word). Ink on paper (11.07:1), slate while it sends
 * (5.55:1), a grass check once it is in; never coral on paper. [description] is what a screen reader hears.
 */
internal enum class PrintLine(val text: String, val ink: Color, val check: Boolean, val description: String) {
    SENDING("Saving it to Photos…", Bob.slate, false, "Your selfie, saving it to Photos"),
    SENT("Saved to Photos!", Bob.ink, true, "Your selfie, saved to Photos"),
    NOT_SENT("That didn't send. Try again?", Bob.ink, false, "Your selfie, not sent"),
    WAITING("I'll send it when we're back", Bob.slate, false, "Your selfie, waiting to send"),
}

/** The print's line for the selfie's caption (the machine's word for the upload). */
internal fun printLine(caption: String?): PrintLine = when (caption) {
    BoxMachine.SELFIE_SENT -> PrintLine.SENT
    BoxMachine.SELFIE_NOT_SENT -> PrintLine.NOT_SENT
    BoxMachine.SELFIE_WAITING -> PrintLine.WAITING
    else -> PrintLine.SENDING
}

/** The photo as taken and how its trip went. */
internal class Print(val photo: Bitmap, val line: PrintLine)

/** The print's width (dp): its 16:9 photo 24 in at the top and the sides, an 80 px band under it. */
internal const val PRINT_W = 560
private const val INSET = 24
private const val BAND = 80

internal fun printHeight(): Int = INSET + (PRINT_W - 2 * INSET) * 9 / 16 + BAND

/** The review's band under its photo: a quiet line, a gap, the two pills, and the paper's own room under them. */
private const val REVIEW_BAND = 16 + 36 + 16 + 84 + INSET

/** The review's paper (dp): the print's photo and inset, with [REVIEW_BAND] under it instead of the print's line. */
internal fun reviewHeight(): Int = INSET + (PRINT_W - 2 * INSET) * 9 / 16 + REVIEW_BAND

/** The review's two actions on the paper, the primary first, as the update sheet's buttons are. */
internal enum class ReviewAction(val label: String, val primary: Boolean) {
    KEEP("Keep", true), RETAKE("Retake", false)
}

/**
 * The review's quiet line while it waits ([BoxMachine.REVIEW_KEEP_MS]): how long before the box keeps the photo itself,
 * in Bob's own words, counting down once a second. Null outside the review, so nothing counts down anywhere else.
 */
internal fun reviewCue(selfie: Selfie?, now: Long): String? =
    if (selfie?.stage == SelfieStage.REVIEW) "I'll keep it in ${reviewLeft(selfie.reviewUntilMs, now)}…" else null

/** Whole seconds left in the review, at least 1 while it is up: the line never reads 0 or a minus. */
internal fun reviewLeft(untilMs: Long, now: Long): Int = ceil((untilMs - now) / 1000.0).toInt().coerceAtLeast(1)

/** The review's paper: the shot in hand and the selfie it belongs to (the countdown reads its [Selfie.reviewUntilMs]). */
internal class Review(val photo: Bitmap, val selfie: Selfie)

/**
 * The PolaroidPrint (data/bob-ds-v2/project/components/PolaroidPrint): right after the shot, the photo as a soft paper
 * print, mirrored as the person saw themselves, turned -2.5 degrees, standing beside Bob where a card would (he glides
 * aside), for the selfie's preview (duration-print). It rises 120 px and turns from -6 degrees as it fades in, the line
 * cross-fades when the upload lands, and it drops 40 px as it fades out; under reduced motion it only fades. A tap
 * anywhere closes it early ([onClose]) and starts nothing else. [held] keeps the print while it leaves, and lets go of
 * it (and its photo) once it has gone, so the photo never outlives the print.
 *
 * The review ([review], E-10-b) is the same paper a beat earlier: the shot big, with Keep and Retake under it and a
 * quiet line counting down to the keep nobody answered. It is placed as the print is, by the print's own height, so
 * the photo never moves when a tap turns the band into the print's line. The two papers share one arrival and one
 * departure, and a tap anywhere in either reaches [onClose] (the machine decides nothing in the review).
 */
@Composable
internal fun PolaroidPrint(print: Print?, reduced: Boolean, onClose: () -> Unit, review: Review? = null,
    onKeep: () -> Unit = {}, onRetake: () -> Unit = {}, held: Holder<Print> = remember { Holder() }, docked: Boolean = false) {
    val up = print != null || review != null
    val visible = remember { MutableTransitionState(up) }
    visible.targetState = up
    val gone = visible.isIdle && !visible.currentState
    val shown = held.keep(print, gone = gone)
    // The review keeps its photo while it leaves too (a Retake has no print behind it), and lets go of it once it has
    // gone, so the photo never outlives the paper that shows it.
    val heldReview = remember { Holder<Review>() }
    val leaving = heldReview.keep(review, gone = gone)
    val close by rememberUpdatedState(onClose)
    if (up) Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { close() }) })
    val density = LocalDensity.current
    val rise = with(density) { 120.dp.roundToPx() }
    val drop = with(density) { 40.dp.roundToPx() }
    val enter = tween<Float>(Motion.CARD_IN, easing = Out)
    val exit = tween<Float>(Motion.CARD_OUT, easing = In)
    // Placed by the print's height in both cases: the review only hangs its taller band below the photo, so the shot
    // stays exactly where the person left it when a tap turns the band into the print's line.
    AnimatedVisibility(visible, Modifier.besideBob(PRINT_W, docked, anchor = printHeight()),
        enter = if (reduced) fadeIn(enter) else fadeIn(enter) + slideInVertically(tween(Motion.CARD_IN, easing = Out)) { rise },
        exit = if (reduced) fadeOut(exit) else fadeOut(exit) + slideOutVertically(tween(Motion.CARD_OUT, easing = In)) { drop },
        label = "print") {
        // The turn settles as it arrives; leaving, it holds, timed as the exit (a 450 ms hold kept the photo 150 ms longer).
        val tilt = transition.animateFloat({ if (targetState == EnterExitState.Visible) tween(Motion.CARD_IN, easing = Out) else tween(Motion.CARD_OUT) },
            label = "tilt") { if (it == EnterExitState.PreEnter && !reduced) -6f else -2.5f }
        when {
            review != null -> ReviewPaper(review, tilt, onKeep, onRetake)
            // A review on its way out (a Retake): it holds its own paper until it has gone, as the print does.
            print == null && leaving != null -> ReviewPaper(leaving, tilt, onKeep, onRetake)
            shown != null -> Paper(shown, tilt)
        }
    }
}

private val PrintShape = RoundedCornerShape(10.dp)
private val PhotoShape = RoundedCornerShape(5.dp)

/**
 * Room (dp) around the paper in its layer for its turn (up to 6 degrees as it lands) and its shadow, which can fall about
 * 110 px beyond the paper's lower right edge (32 px of elevation, the light at the top middle of the screen).
 */
private const val ROOM = 112

/**
 * The paper (the most lifted thing on screen), the photo and its band; the turn is read in the layer only. All of it,
 * turn and shadow included, is drawn into a layer of its own with [ROOM] around the paper, and the screen only composites
 * that layer: it is drawn again when the print changes (it turns as it lands, its line cross-fades), never at rest.
 * Drawn turned straight to the screen, its shadow, rounded clip and words took Skia's slow paths for a turned shape every
 * frame: the Portal's RenderThread spent 11-12 ms a frame at rest (5-6 ms of it issuing GL), 6-8 ms (under 2) since.
 */
@Composable
private fun Paper(p: Print, tilt: State<Float>) {
    val image = remember(p.photo) { p.photo.asImageBitmap() }
    Box(Modifier
        .fillMaxWidth()
        .outset(ROOM.dp)
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .padding(ROOM.dp)) {
        Column(Modifier
            .fillMaxWidth()
            .graphicsLayer { rotationZ = tilt.value }
            .shadow(32.dp, PrintShape, ambientColor = Bob.deep, spotColor = Bob.deep)
            .background(Bob.paper, PrintShape)
            .padding(start = INSET.dp, end = INSET.dp, top = INSET.dp)
            .clearAndSetSemantics { contentDescription = p.line.description }) {
            Image(image, null, contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(PhotoShape).graphicsLayer { scaleX = -1f })
            Box(Modifier.fillMaxWidth().height(BAND.dp), contentAlignment = Alignment.Center) {
                Crossfade(p.line, animationSpec = tween(Motion.CAPTION, easing = House), label = "print-line") { line ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (line.check) Icon(Icons.check, null, tint = Bob.grass, modifier = Modifier.size(32.dp))
                        Text(line.text, style = Type.print.copy(color = line.ink), maxLines = 1, modifier = Modifier.lineBox(Type.print.lineHeight))
                    }
                }
            }
        }
    }
}

/**
 * The review's paper (E-10-b): the shot big and mirrored as the person saw it, Keep and Retake under it in one row
 * (the sheets' pills, the primary first, a word each and 84 px tall so a hand from across the room finds one), and
 * above them [reviewCue] counting down to the keep nobody answered, so a quiet screen never looks stuck. The screen
 * reader hears the photo, the line and two buttons; the paper's own tap box still takes a stray tap, which decides
 * nothing.
 */
@Composable
private fun ReviewPaper(r: Review, tilt: State<Float>, onKeep: () -> Unit, onRetake: () -> Unit) {
    val image = remember(r.photo) { r.photo.asImageBitmap() }
    val pinned = LocalWallTime.current
    var cue by remember(r.selfie) { mutableStateOf(reviewCue(r.selfie, pinned ?: System.currentTimeMillis())) }
    // Once a second, while nothing else moves it: a render's clock is pinned, so it never ticks there.
    LaunchedEffect(r.selfie, pinned) {
        while (pinned == null) {
            delay(1_000)
            cue = reviewCue(r.selfie, System.currentTimeMillis())
        }
    }
    Box(Modifier
        .fillMaxWidth()
        .outset(ROOM.dp)
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .padding(ROOM.dp)) {
        Column(Modifier
            .fillMaxWidth()
            .graphicsLayer { rotationZ = tilt.value }
            .shadow(32.dp, PrintShape, ambientColor = Bob.deep, spotColor = Bob.deep)
            .background(Bob.paper, PrintShape)
            .padding(start = INSET.dp, end = INSET.dp, top = INSET.dp)) {
            Image(image, SELFIE_PHOTO, contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f).clip(PhotoShape).graphicsLayer { scaleX = -1f })
            Column(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = INSET.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(cue ?: "", style = Type.print.copy(color = Bob.slate), maxLines = 1, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().lineBox(Type.print.lineHeight))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(24.dp, Alignment.CenterHorizontally)) {
                    for (action in ReviewAction.entries) Pill(action.label, action.primary,
                        onClick = if (action == ReviewAction.KEEP) onKeep else onRetake)
                }
            }
        }
    }
}

/** What a screen reader hears for the photo in the review: the shot itself, before the line and the two choices. */
private const val SELFIE_PHOTO = "Your selfie"

/** Lays its content out [by] larger on every side, for what it draws there; its parent sees the size and place it had. */
private fun Modifier.outset(by: Dp): Modifier = layout { measurable, constraints ->
    val r = by.roundToPx()
    val placeable = measurable.measure(constraints.offset(2 * r, 2 * r))
    layout(placeable.width - 2 * r, placeable.height - 2 * r) { placeable.place(-r, -r) }
}
