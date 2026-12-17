package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsMotion
import kotlinx.coroutines.launch

/*
 * Touch (touch.md), the one press every pressable thing shares: it presses in on the first frame of the touch (to 0.97 on
 * motion-press) and its surface steps up a glass layer; a soft sky glow grows from the finger on tiles and Bob; the action
 * waits for the release (clickable's own), which springs back on motion-release; and the press plays the tap sound
 * ([pressAmount] asks for it), under the sound rules.
 */

/** The press's numbers, pure, so the JVM tests own them. */
internal object PressFeel {
    /** The touch glow: a 96 dp disc of sky at 12 %, growing from the finger and gone in 240 ms. */
    const val GLOW_MS = 240
    const val GLOW_D = 96

    /** The animation toward pressed (in, [OsMotion.pressIn]) or released (back, [OsMotion.release]). */
    fun spec(pressed: Boolean): AnimationSpec<Float> = if (pressed) OsMotion.pressIn() else OsMotion.release()

    /** The scale at press amount [k] (0 at rest, 1 held) for a control that gives to [to]. */
    fun scale(k: Float, to: Float = OsMotion.PRESS_SCALE): Float = 1f - (1f - to) * k

    /** The glow's radius (dp) and its strength (0..1 of its 12 %) at [u] (0 the touch, 1 gone): grows fast, fades out. */
    fun glowRadius(u: Float): Float = GLOW_D / 2f * (0.4f + 0.6f * (1f - (1f - u.coerceIn(0f, 1f)).let { it * it }))
    fun glowAlpha(u: Float): Float = 1f - u.coerceIn(0f, 1f)
}

/**
 * The surface a pressable sits on, pressed or not: [shape] clipped, [rest] glass under it, the press's glass step over it
 * (glass-1 to glass-2 as it presses in) and, with [glow], the touch glow from the finger. Pair it with [pressScale] before
 * it and a clickable (indication null, the same [interaction]) after it.
 */
@Composable
internal fun Modifier.pressSurface(interaction: MutableInteractionSource, press: State<Float>, shape: Shape, rest: Color,
    glow: Boolean = false): Modifier {
    val base = clip(shape).background(rest).pressTint(press, OsColor.pressLight)
    return if (glow) base.touchGlow(interaction) else base
}

/** The touch glow (tiles and Bob only): a sky disc that grows from where the finger landed and fades in 240 ms. */
@Composable
internal fun Modifier.touchGlow(interaction: MutableInteractionSource): Modifier {
    val at = remember { mutableStateOf(Offset.Unspecified) }
    val u = remember { Animatable(1f) }
    LaunchedEffect(interaction) {
        interaction.interactions.collect { i ->
            if (i is PressInteraction.Press) {
                at.value = i.pressPosition
                launch {
                    u.snapTo(0f)
                    u.animateTo(1f, tween(PressFeel.GLOW_MS, easing = LinearEasing))
                }
            }
        }
    }
    return drawWithContent {
        drawContent()
        val k = u.value
        if (k < 1f && at.value != Offset.Unspecified) {
            drawCircle(OsColor.glow, PressFeel.glowRadius(k).dp.toPx(), at.value, alpha = PressFeel.glowAlpha(k))
        }
    }
}
