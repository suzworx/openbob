package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.LocalUiSound
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.UiSound

/** Holds every control pressed in the JVM gallery: each owns its interaction source (none is a parameter), so a render cannot press it. */
internal val LocalPressPreview = staticCompositionLocalOf { false }

/**
 * How far a control is pressed in: 0 at rest, 1 held, on the press spring (in fast, back with a small overshoot). Read it
 * only in a layer or a draw block ([pressScale], [pressTint]): the press then recomposes once each way, never per frame.
 */
@Composable
internal fun pressAmount(interaction: MutableInteractionSource): State<Float> {
    val pressed by interaction.collectIsPressedAsState()
    val sound = LocalUiSound.current
    // The tap sound on the press itself, never the release (touch.md); the sound rules decide whether it plays.
    LaunchedEffect(interaction, sound) {
        interaction.interactions.collect { if (it is PressInteraction.Press) sound.play(UiSound.TAP) }
    }
    val down = pressed || LocalPressPreview.current
    return animateFloatAsState(if (down) 1f else 0f, PressFeel.spec(down), label = "press")
}

/** The give under the finger: the control shrinks to [scale] in its layer (no layout, no recomposition). */
internal fun Modifier.pressScale(press: State<Float>, scale: Float = OsMotion.PRESS_SCALE): Modifier = graphicsLayer {
    val s = PressFeel.scale(press.value, scale)
    scaleX = s
    scaleY = s
}

/** The pressed surface: [tint] over the control's fill, at the press amount, in its draw pass only (clip it first). */
internal fun Modifier.pressTint(press: State<Float>, tint: Color): Modifier = drawBehind {
    // The tint's own alpha is its full strength; the press scales it.
    val k = press.value.coerceIn(0f, 1f)
    if (k > 0f) drawRect(tint, alpha = k)
}

/**
 * A button's colours: the one primary (yellow, ink words: the screen's one yellow thing), quiet glass (text words), the
 * raised glass (INK, its v3 name), or the baby's own lavender (ink words), soft at night where yellow would glare.
 */
internal enum class OsButtonStyle {
    PRIMARY, QUIET, INK, BABY;

    val fill: Color get() = when (this) {
        PRIMARY -> OsColor.yellow
        QUIET -> OsColor.glass1
        INK -> OsColor.glass2
        BABY -> OsColor.baby
    }
    val words: Color get() = when (this) {
        PRIMARY -> OsColor.onYellow
        QUIET, INK -> OsColor.text
        BABY -> Bob.ink
    }
}

/**
 * A pill button, at least the 72 dp target: [big] carries a body-sized word for a confirm read across the room, else a
 * label. It presses in on the first frame (the shared press) and acts on release. Not [enabled], it does nothing and a
 * screen reader hears it as disabled (the caller fades it).
 */
@Composable
internal fun OsButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, style: OsButtonStyle = OsButtonStyle.PRIMARY,
    big: Boolean = false, enabled: Boolean = true) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    val words = (if (big) OsType.body else OsType.label).copy(color = style.words)
    Box(modifier
        .pressScale(press)
        .heightIn(min = OsLayout.TARGET.dp)
        .pressSurface(interaction, press, OsShape.pill, style.fill)
        .clickable(interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
        .padding(horizontal = if (big) OsSpace.space6 else OsSpace.space5), contentAlignment = Alignment.Center) {
        Text(label, style = words, maxLines = 1, modifier = Modifier.lineBox(words.lineHeight))
    }
}

/** One line in its token's line box, ending in an ellipsis when it does not fit. */
@Composable
internal fun OneLine(text: String, style: TextStyle, modifier: Modifier = Modifier) {
    Text(text, style = style, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis, modifier = modifier.lineBox(style.lineHeight))
}
