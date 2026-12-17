package `fun`.openbob.box.ui

import android.graphics.Bitmap
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseInOut
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import `fun`.openbob.box.PictureShow
import `fun`.openbob.box.PictureWait
import `fun`.openbob.box.wire.Server
import `fun`.openbob.box.ui.os.OsApps
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.apps.AppBob
import `fun`.openbob.box.ui.os.apps.happy
import `fun`.openbob.box.ui.os.solid

/** A picture's decode size: the screen's long side ([OsLayout.WIDTH], 1 px = 1 dp on the Portal). */
internal const val PICTURE_PX = OsLayout.WIDTH

/** What a screen reader hears while the picture surface is finding a picture (row 42.1 B3): the screen holds no text. */
internal const val PICTURE_FINDING = "Finding a picture"

/**
 * Row 42.1 A6: the picture's `inSampleSize` for an image of [width] x [height] shown fitted to a screen [maxPx] wide.
 * The decoded long side must stay at or above [maxPx]; the largest power-of-two sample that still clears it halves
 * decode time and memory without a visible downscale. A 640 or 960 source (what the server sends) is sample 1.
 * Pure arithmetic, pinned by a JVM test in [PictureSurfaceTest].
 */
internal fun pictureSampleSize(width: Int, height: Int, maxPx: Int): Int {
    if (maxPx <= 0 || width <= 0 || height <= 0) return 1
    var sample = 1
    while (maxOf(width, height) / (sample * 2) >= maxPx) sample *= 2
    return sample
}

/**
 * The picture Bob found (row 42.1, owner item 1: "a matching picture full screen ... with a caption and its source"): the
 * picture over the whole screen, fitted, on the ground; for [Server.Picture.Layout.FULL] the caption and its source on one
 * line at the bottom, for a CLUE (a game's picture) the source only, so the answer stays hidden; and a small Bob in the
 * corner. Shown only once [image] is [picture]'s own bytes. A tap anywhere closes it ([onTap]: the machine's call).
 * While Bob says his reply ([reply]: his one spoken line, as under him), it sits in its own glass pill just above the
 * caption's, so the picture covers nothing he says and keeps the whole screen (I-42.1-e).
 *
 * [wait] is the loading state after the box's own picture ask (row 42.1 B3): while the vetted picture is on its way, the
 * surface shows the ground, a quiet one-way shimmer and the same corner Bob at once (no white flash), and swaps to the
 * picture the moment its bytes land. Without a wait, and with no picture, it draws nothing. [reduced] is the screen's own
 * reduced-motion decision (`BoxView`'s `reduced`, read once from the system's animation scale); it stills the sweep.
 */
@Composable
internal fun PictureSurface(picture: PictureShow?, image: Bitmap?, onTap: () -> Unit, reply: (@Composable () -> Unit)? = null,
    wait: PictureWait? = null, reduced: Boolean) {
    if (picture != null && image != null) {
        val clue = picture.layout == Server.Picture.Layout.CLUE
        Box(Modifier.fillMaxSize().background(OsColor.ground).pointerInput(picture.id) { detectTapGestures(onTap = { onTap() }) }) {
            Image(image.asImageBitmap(), contentDescription = if (clue) picture.source else picture.caption,
                contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
            Column(Modifier.align(Alignment.BottomStart).padding(OsSpace.space5).padding(end = OsApps.pictureBob),
                verticalArrangement = Arrangement.spacedBy(OsSpace.space3)) {
                if (reply != null) Box(Modifier.clip(OsShape.pill).background(solid(OsColor.glass2))
                    .padding(horizontal = OsSpace.space5, vertical = OsSpace.space2)) { reply() }
                Row(Modifier.clip(OsShape.pill).background(solid(OsColor.glass2)).padding(horizontal = OsSpace.space4, vertical = OsSpace.space2),
                    horizontalArrangement = Arrangement.spacedBy(OsSpace.space3), verticalAlignment = Alignment.CenterVertically) {
                    if (!clue) Text(picture.caption, style = OsType.label, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    Text(picture.source, style = OsType.caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            AppBob(OsApps.pictureBob, moving = false, modifier = Modifier.align(Alignment.BottomEnd).padding(OsSpace.space3)) { happy() }
        }
        return
    }
    if (wait != null) PictureWaitSurface(reply, reduced)
}

/**
 * The picture surface's loading state (row 42.1 B3): the ground at once, one soft sweep across it (still under [reduced]
 * motion) and Bob small in the corner he waits at ([OsApps.pictureBob]); his reply, when he says it before the picture
 * lands, stands in its pill above the sweep so it is never covered. No words of the subject ever reach the screen.
 */
@Composable
private fun PictureWaitSurface(reply: (@Composable () -> Unit)?, reduced: Boolean) {
    // One quiet sweep, not a loop: the picture is a moment away, and a screen that keeps moving while Bob thinks is noise.
    val sweep = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(reduced) {
        if (!reduced) sweep.animateTo(1f, tween(PICTURE_SWEEP_MS, easing = EaseInOut))
    }
    Box(Modifier.fillMaxSize().background(OsColor.ground)
        .semantics { contentDescription = PICTURE_FINDING }
        .drawBehind {
            // Reduced motion stills the surface: the ground and Bob stay, the moving light never starts.
            val at = pictureSweep(reduced, sweep.value) ?: return@drawBehind
            val band = size.width * PICTURE_SWEEP_WIDTH
            val x = -band + (size.width + band) * at
            drawRect(Brush.horizontalGradient(listOf(Color.Transparent, OsColor.glass1, Color.Transparent), startX = x, endX = x + band))
        }) {
        Column(Modifier.align(Alignment.BottomStart).padding(OsSpace.space5).padding(end = OsApps.pictureBob),
            verticalArrangement = Arrangement.spacedBy(OsSpace.space3)) {
            if (reply != null) Box(Modifier.clip(OsShape.pill).background(solid(OsColor.glass2))
                .padding(horizontal = OsSpace.space5, vertical = OsSpace.space2)) { reply() }
        }
        AppBob(OsApps.pictureBob, moving = false, modifier = Modifier.align(Alignment.BottomEnd).padding(OsSpace.space3)) { happy() }
    }
}

/** The one sweep's length: long enough to read as light moving, short enough to be gone before the answer. */
private const val PICTURE_SWEEP_MS = 900
/** How much of the screen's width the sweep covers. */
private const val PICTURE_SWEEP_WIDTH = 0.32f

/**
 * Where the sweep's leading edge is for [progress] 0..1, or null when [reduced] motion leaves the loading surface still
 * (its ground, corner Bob and Bob's reply stay; only the moving light goes). Pure, so the freeze is tested without a
 * render.
 */
internal fun pictureSweep(reduced: Boolean, progress: Float): Float? = if (reduced) null else progress
