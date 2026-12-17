package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Holder
import `fun`.openbob.box.ui.House
import `fun`.openbob.box.ui.In
import `fun`.openbob.box.ui.Motion
import `fun`.openbob.box.ui.Out
import `fun`.openbob.box.ui.os.Tone
import `fun`.openbob.box.ui.os.color

/** How a tone's light breathes: one full in-and-out every [periodMs], between [low] and [high] of its strength. */
internal data class Pulse(val periodMs: Int, val low: Float, val high: Float)

/**
 * Info and timer pulse gently; urgent pulses fast; the baby breathes slowly (Bob's night breath, duration-breath-night);
 * the neutral sky (a wake, a walk-up) breathes as Bob does at rest (duration-breath).
 */
internal fun pulseFor(tone: Tone): Pulse = when (tone) {
    Tone.INFO, Tone.TIMER -> Pulse(2_400, 0.55f, 1f)
    Tone.URGENT -> Pulse(1_000, 0.4f, 1f)
    Tone.BABY -> Pulse(5_000, 0.35f, 0.9f)
    Tone.NEUTRAL -> Pulse(`fun`.openbob.box.ui.BobDirector.BREATH_MS, 0.6f, 1f)
}

/**
 * The light (D7): the Portal Go has no LED ring, so an alert glows softly along the screen's edges in its tone. It fades
 * in over duration-state and out a little faster when [tone] goes null, and changes colour by cross-fading. With
 * [breathing] it pulses ([pulseFor]); under [reduced] motion it holds still. One layer draws it with gradient brushes,
 * rebuilt only when the colour changes; the pulse is the layer's alpha, so nothing recomposes or redraws per frame.
 * It is the light for alerts, remote control and a wake only: listening and thinking stay Bob's own to show. At [night]
 * the gentle tones (info, timer) glow at [NIGHT_GENTLE]; urgent and the baby stay full.
 */
@Composable
internal fun EdgeGlow(tone: Tone?, breathing: Boolean, reduced: Boolean, modifier: Modifier = Modifier, night: Boolean = false) {
    // The last tone stays on the light while it fades out.
    val shown = remember { Holder<Tone>() }.keep(tone)
    val on = animateFloatAsState(if (tone != null) 1f else 0f,
        if (tone != null) tween(Motion.STATE, easing = Out) else tween(Motion.CARD_OUT, easing = In), label = "glow")
    val color = animateColorAsState(shown?.color() ?: Color.Transparent, tween(Motion.STATE, easing = House), label = "glow-tone")
    val pulse = shown?.let(::pulseFor)
    val beat = if (pulse != null && breathing && !reduced) breath(pulse) else null
    Box(modifier
        .fillMaxSize()
        .graphicsLayer {
            val strength = if (pulse == null || beat == null) 1f else pulse.low + (pulse.high - pulse.low) * beat.value
            alpha = on.value * strength * if (night && (shown == Tone.INFO || shown == Tone.TIMER)) NIGHT_GENTLE else 1f
        }
        .drawWithCache {
            val w = size.width
            val h = size.height
            val t = THICKNESS.dp.toPx()
            val c = color.value
            // From the edge inward: full at the edge, under half by a fifth of the way, a whisper by half, gone at the
            // thickness. Steep, so the light hugs the edge and the strip's words (36 in) stay under about 15 % of it.
            val edge = arrayOf(0f to c.copy(alpha = PEAK), 0.2f to c.copy(alpha = PEAK * 0.45f), 0.5f to c.copy(alpha = PEAK * 0.12f),
                1f to c.copy(alpha = 0f))
            // A corner fades from its inner point outward, so the lit frame's inside edge is rounded and corners never double up.
            val corner = arrayOf(0f to c.copy(alpha = 0f), 0.5f to c.copy(alpha = PEAK * 0.12f), 0.8f to c.copy(alpha = PEAK * 0.45f),
                1f to c.copy(alpha = PEAK))
            val top = Brush.verticalGradient(*edge, startY = 0f, endY = t)
            val bottom = Brush.verticalGradient(*edge, startY = h, endY = h - t)
            val left = Brush.horizontalGradient(*edge, startX = 0f, endX = t)
            val right = Brush.horizontalGradient(*edge, startX = w, endX = w - t)
            val corners = listOf(Offset(t, t), Offset(w - t, t), Offset(t, h - t), Offset(w - t, h - t))
                .map { Brush.radialGradient(*corner, center = it, radius = t) }
            onDrawBehind {
                drawRect(top, Offset(t, 0f), Size(w - 2 * t, t))
                drawRect(bottom, Offset(t, h - t), Size(w - 2 * t, t))
                drawRect(left, Offset(0f, t), Size(t, h - 2 * t))
                drawRect(right, Offset(w - t, t), Size(t, h - 2 * t))
                drawRect(corners[0], Offset.Zero, Size(t, t))
                drawRect(corners[1], Offset(w - t, 0f), Size(t, t))
                drawRect(corners[2], Offset(0f, h - t), Size(t, t))
                drawRect(corners[3], Offset(w - t, h - t), Size(t, t))
            }
        })
}

/** The glow's depth inward from each edge (dp), and its strength at the very edge: enough that every tone, urgent's dark red
 * too, sits at least 0.08 of relative luminance over the ground by day and at night (E-11.2-c, OsGalleryShots.edgeGlow). */
private const val THICKNESS = 96
private const val PEAK = 0.66f

/** Info and timer at night: softer for a dark room, yet still over the remote glow's night light and 0.08 over the ground (E-11.2-c2). */
internal const val NIGHT_GENTLE = 0.85f

/** 1 at the top of a breath, 0 at its bottom, and back, on the house curve: it starts full, so a glow arrives bright. */
@Composable
private fun breath(pulse: Pulse): State<Float> = rememberInfiniteTransition(label = "glow-pulse")
    .animateFloat(1f, 0f, infiniteRepeatable(tween(pulse.periodMs / 2, easing = House), RepeatMode.Reverse), label = "breath")
