package `fun`.openbob.box.ui.os

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Slide
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.clockNow
import `fun`.openbob.box.ui.countdown
import `fun`.openbob.box.ui.secondsLeft
import `fun`.openbob.box.ui.ticking
import `fun`.openbob.box.ui.os.components.Tile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File

/** The slideshow's order, pure: which slide comes after [from], skipping those [bad] (a missing or broken photo). */
internal object SlideShow {
    /** The cross-fade between two photos; none under reduced motion. */
    const val FADE_MS = 1_200
    /** The drift's end: a few per cent larger, a little toward one corner. */
    const val DRIFT_SCALE = 1.08f

    /**
     * How long a slide stays, and how long its drift takes: the person's own [fun.openbob.box.os.AmbientSettings.slideMs]
     * (E-2.1-d: the web's slide length is the hold, never a number of the shell's).
     */
    fun holdMs(os: OsModel): Long = os.ambient.slideMs.coerceAtLeast(1)

    /** Every slide has a screen: the photos and the cards (tasks, timer, routine, agenda, no photos; row 2.1-f). */
    fun shown(slides: List<Slide>): List<Slide> = slides

    /** The index after [from], wrapping, skipping photos whose id is [bad]; null when every slide is bad (or none). */
    fun next(slides: List<Slide>, from: Int, bad: Set<String>): Int? {
        if (slides.isEmpty()) return null
        for (step in 1..slides.size) {
            val i = (from + step).mod(slides.size)
            if (!isBad(slides[i], bad)) return i
        }
        return null
    }

    /** Whether the show moves on by itself: not while a touch has [paused] it (the chrome is back, OsMachine). */
    fun advances(paused: Boolean): Boolean = !paused

    /** Whether the show's big clock shows: only while it plays; paused, the strip's clock is back (one time on the screen). */
    fun showsClock(paused: Boolean): Boolean = !paused

    /** While the show plays its chrome is gone (immersive); a touch pauses it and the strip and the dock come back. */
    fun immersive(os: OsModel): Boolean = os.top == Surface.Ambient && !os.ambient.paused

    /**
     * A card slide as a home tile says it (the one card design, [Tile]): its title, its line, its glyph and tone. A timer's
     * line counts down to [now]. A photo is no card (null).
     */
    fun face(slide: Slide, now: Long): CardFace? = when (slide) {
        is Slide.Photo -> null
        is Slide.Tasks -> CardFace("Tasks", "${slide.count} to do", OsIcons.listChecks)
        is Slide.Timer -> CardFace(timerLabel(slide.timer.label, slide.timer.kind), countdown(secondsLeft(slide.timer.firesAtMs, now)),
            OsIcons.timer, Tone.TIMER)
        is Slide.Routine -> CardFace(slide.item.title, slide.item.summary, OsIcons.sparkles)
        is Slide.Agenda -> CardFace(slide.item.title, if (slide.item.allDay) "All day" else slide.item.start, OsIcons.calendar)
        Slide.NoPhotos -> CardFace("Photos", "None yet", OsIcons.images)
    }

    /** Whether the slide is a photo that is missing or will not decode. */
    fun isBad(slide: Slide, bad: Set<String>): Boolean = slide is Slide.Photo && slide.id in bad
}

/** What a card slide shows on its tile. */
internal data class CardFace(val title: String, val line: String, val icon: ImageVector, val tone: Tone = Tone.NEUTRAL)

/**
 * The slideshow (Surface.Ambient, row 2.1): each cached photo full-bleed, drifting slowly larger over its [holdMs]
 * (Ken Burns) and cross-fading into the next; under [reduced] motion it stands still and simply swaps. A photo whose file
 * is missing or will not decode is skipped. It is drawn by the shell itself, full-bleed behind the strip and the dock (BobOsScreen),
 * with a soft scrim under each so they read over any photo. The clock always shows, above the dock; Bob rests small in the
 * corner (his PEEK spot). [holdMs] is the person's slide length ([SlideShow.holdMs]); the caller filters the slides to the
 * kinds they chose (Slides.build).
 * Photos decode off the main thread, sampled down to the screen.
 */
@Composable
internal fun AmbientSlideshow(slides: List<Slide>, holdMs: Long, photo: (String) -> File?, reduced: Boolean, paused: Boolean = false,
    onTouched: () -> Unit = {}, modifier: Modifier = Modifier) {
    val shown = remember(slides) { SlideShow.shown(slides) }
    var bad by remember(shown) { mutableStateOf(emptySet<String>()) }
    var index by remember(shown) { mutableIntStateOf(0) }
    // A tap anywhere on the show pauses it (the chrome comes back); a second one leaves it (OsMachine, OsEvent.Touched).
    BoxWithConstraints(modifier.fillMaxSize().pointerInput(onTouched) { detectTapGestures { onTouched() } }) {
        val px = with(LocalDensity.current) { maxWidth.roundToPx() to maxHeight.roundToPx() }
        val current = shown.getOrNull(index)?.takeIf { !SlideShow.isBad(it, bad) }
        if (current == null) {
            LaunchedEffect(shown, bad, index) { SlideShow.next(shown, index, bad)?.let { if (it != index) index = it } }
        } else if (SlideShow.advances(paused)) {
            LaunchedEffect(index, shown, holdMs) {
                delay(holdMs)
                SlideShow.next(shown, index, bad)?.let { index = it }
            }
        }
        Crossfade(current, animationSpec = if (reduced) snap() else tween(SlideShow.FADE_MS), label = "ambientSlide") { slide ->
            when (slide) {
                null -> Unit
                is Slide.Photo -> PhotoSlide(slide.id, photo, px, holdMs, reduced, onBad = { bad = bad + slide.id })
                else -> CardSlide(slide, onTouched)
            }
        }
        // The scrims: the photo darkens softly under the strip and the dock, so their words and icons read over any sky.
        Box(Modifier.align(Alignment.TopCenter).fillMaxWidth().height((OsLayout.STRIP_H * 2).dp)
            .background(Brush.verticalGradient(listOf(OsColor.scrim, Color.Transparent))))
        Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height((OsLayout.DOCK_H * 3).dp)
            .background(Brush.verticalGradient(listOf(Color.Transparent, OsColor.scrim))))
        // The clock stands a gutter above the dock, never on it; while paused the strip's clock is back, so this one steps aside.
        if (SlideShow.showsClock(paused)) Text(clockNow(), style = OsType.displayXl.copy(color = OsColor.text),
            modifier = Modifier.align(Alignment.BottomStart).padding(start = OsSpace.space5, bottom = OsLayout.DOCK_H.dp + OsSpace.space5))
    }
}

/** A card slide: its home tile ([Tile], the one card design), big and centred on the ground; a tap on it pauses the show too. */
@Composable
private fun CardSlide(slide: Slide, onTouched: () -> Unit) {
    // Only a timer's card ticks, once a second.
    val now = if (slide is Slide.Timer) ticking(1_000).value else 0L
    val face = SlideShow.face(slide, now) ?: return
    Box(Modifier.fillMaxSize().background(OsColor.ground), contentAlignment = Alignment.Center) {
        Tile(face.title, face.line, face.icon, onClick = onTouched, modifier = Modifier.size(OsLayout.TILE_BIG.dp), tone = face.tone,
            big = true)
    }
}

@Composable
private fun PhotoSlide(id: String, photo: (String) -> File?, px: Pair<Int, Int>, holdMs: Long, reduced: Boolean, onBad: () -> Unit) {
    // A render (inspection mode) decodes at once, so the shot has its photo; the box decodes off the main thread.
    // (A render's coroutines need a later frame that a still shot may never take: E-2.1-e2.) Both run the same [decode].
    // A decode that finished is a [Decoded] (its bitmap null when the file is missing or broken); null while it runs.
    val decoded: Decoded? = if (LocalInspectionMode.current) {
        remember(id) { Decoded(photo(id)?.let { decode(it, px.first, px.second) }) }
    } else {
        produceState<Decoded?>(null, id) { value = Decoded(withContext(Dispatchers.IO) { photo(id)?.let { decode(it, px.first, px.second) } }) }.value
    }
    LaunchedEffect(decoded) { if (decoded != null && decoded.bitmap == null) onBad() }
    val bitmap = decoded?.bitmap
    val drift = remember(id) { Animatable(0f) }
    if (!reduced) LaunchedEffect(id, holdMs) { drift.animateTo(1f, tween((holdMs + SlideShow.FADE_MS).toInt(), easing = LinearEasing)) }
    val image = bitmap ?: return
    Image(image.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop,
        modifier = Modifier.fillMaxSize().graphicsLayer {
            val k = drift.value
            val s = 1f + (SlideShow.DRIFT_SCALE - 1f) * k
            scaleX = s
            scaleY = s
            // A gentle pan toward one corner, within the extra the scale gives (so no edge ever shows).
            translationX = -size.width * (s - 1f) * 0.25f
            translationY = -size.height * (s - 1f) * 0.25f
        })
}

private class Decoded(val bitmap: Bitmap?)

/** [file] decoded at the smallest power-of-two sample that still covers [w] x [h]; null when it is not an image. */
internal fun decode(file: File, w: Int, h: Int): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    file.inputStream().use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= w && bounds.outHeight / (sample * 2) >= h) sample *= 2
    file.inputStream().use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
}.getOrNull()
