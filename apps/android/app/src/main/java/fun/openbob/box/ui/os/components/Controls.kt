package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** Where [value] sits along [range], 0 to 1. */
internal fun sliderFraction(value: Int, range: IntRange): Float =
    ((value - range.first).toFloat() / (range.last - range.first).coerceAtLeast(1)).coerceIn(0f, 1f)

/** The value under a finger at [x] on a track [width] wide whose knob is [knob] wide (its centre runs knob/2 from each end). */
internal fun sliderValueAt(x: Float, width: Float, knob: Float, range: IntRange): Int {
    val f = ((x - knob / 2f) / (width - knob).coerceAtLeast(1f)).coerceIn(0f, 1f)
    return range.first + (f * (range.last - range.first)).roundToInt()
}

/**
 * A quick-settings slider: its glyph, label and value (tabular figures) above a thick 56 dp glass track whose text-colour fill
 * follows the finger 1:1 from the first touch (a tap sets it too). It says each new value as it passes it ([onChange]),
 * and glides to the value on release or when the value changes elsewhere (voice, the phone). A screen reader hears a
 * slider with its range, and can set it.
 */
@Composable
internal fun OsSlider(value: Int, range: IntRange, icon: ImageVector, label: String, onChange: (Int) -> Unit, modifier: Modifier = Modifier) {
    val change by rememberUpdatedState(onChange)
    val current by rememberUpdatedState(value)
    val bounds by rememberUpdatedState(range)
    // The fill's end, 0 to 1: under the finger while it is down, else gliding to the value. Read only in the track's draw.
    val fill = remember { Animatable(sliderFraction(value, range)) }
    // A finger is on the track: the fill is the finger's until it lifts. Never read in composition, so it recomposes nothing.
    var held by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    // Already there (its first composition), nothing to glide or to write.
    LaunchedEffect(value, range) {
        val to = sliderFraction(value, range)
        if (!held && fill.value != to) fill.animateTo(to, OsMotion.quick())
    }
    Column(modifier.semantics(mergeDescendants = true) {
        contentDescription = label
        stateDescription = "$value"
        progressBarRangeInfo = ProgressBarRangeInfo(value.toFloat(), range.first.toFloat()..range.last.toFloat(),
            steps = (range.last - range.first - 1).coerceAtLeast(0))
        setProgress { target ->
            val v = target.roundToInt().coerceIn(range)
            if (v != current) change(v)
            true
        }
    }, verticalArrangement = Arrangement.spacedBy(OsSpace.space2)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(OsSpace.space2), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = OsColor.text, modifier = Modifier.size(24.dp))
            OneLine(label, OsType.qsLabel, Modifier.weight(1f))
            OneLine("$value", OsType.qsValue)
        }
        Box(Modifier
            .fillMaxWidth()
            .height(TRACK.dp)
            .clip(OsShape.pill)
            .background(OsColor.glass1)
            .pointerInput(Unit) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    held = true
                    var sent = current
                    fun follow(x: Float) {
                        val w = size.width.toFloat()
                        val k = size.height.toFloat()
                        scope.launch { fill.snapTo(((x - k / 2f) / (w - k).coerceAtLeast(1f)).coerceIn(0f, 1f)) }
                        val v = sliderValueAt(x, w, k, bounds)
                        if (v != sent) {
                            sent = v
                            change(v)
                        }
                    }
                    try {
                        down.consume()
                        follow(down.position.x)
                        while (true) {
                            val move = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                            if (!move.pressed) break
                            move.consume()
                            follow(move.position.x)
                        }
                    } finally {
                        // Lifted or cancelled: glide to the value the caller holds (a value it has not taken yet lands
                        // with its recomposition, through the effect above).
                        held = false
                        scope.launch { fill.animateTo(sliderFraction(current, bounds), OsMotion.release()) }
                    }
                }
            }
            .drawBehind {
                // The text-colour fill from the start to past the knob's centre (at least a full circle), then a ground knob.
                val k = size.height
                val centre = k / 2f + fill.value * (size.width - k)
                drawRoundRect(OsColor.text, Offset.Zero, Size(centre + k / 2f, k), CornerRadius(k / 2f))
                drawCircle(OsColor.ground, radius = k / 2f - OsSpace.s12.toPx(), center = Offset(centre, k / 2f))
            })
    }
}

private const val TRACK = 56

/**
 * A quick-settings toggle tile, 112 tall: its glyph and a small switch, then its label. On, the tile is glass-3 and the
 * switch a text-colour track with its knob at the right; off, glass-1 and a glass track with a quiet knob at the left: the
 * state shows in tone and in shape. Disabled, it fades to 40 % and does nothing.
 */
@Composable
internal fun OsToggle(on: Boolean, label: String, icon: ImageVector, onChange: (Boolean) -> Unit, modifier: Modifier = Modifier,
    enabled: Boolean = true) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    val words = OsColor.text
    Column(modifier
        .graphicsLayer { alpha = if (enabled) 1f else DISABLED }
        .pressScale(press)
        .heightIn(min = TOGGLE_H.dp)
        .pressSurface(interaction, press, OsShape.radiusM, if (on) OsColor.glass3 else OsColor.glass1)
        .toggleable(on, interaction, indication = null, enabled = enabled, role = Role.Switch, onValueChange = onChange)
        .padding(OsSpace.space3), verticalArrangement = Arrangement.SpaceBetween) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, null, tint = words, modifier = Modifier.size(28.dp))
            Spacer(Modifier.weight(1f))
            SwitchMark(on)
        }
        OneLine(label, OsType.qsLabel.copy(color = words))
    }
}

private const val TOGGLE_H = 112
private const val DISABLED = 0.4f

/**
 * The toggle's switch, drawn: on, a text-colour track with a ground knob at the right; off, a glass track with a smaller
 * quiet knob centred in the left knob's place.
 */
@Composable
private fun SwitchMark(on: Boolean) {
    Box(Modifier.size(SWITCH_W.dp, SWITCH_H.dp).background(if (on) OsColor.text else OsColor.glass3, OsShape.pill).padding(OsSpace.s4),
        contentAlignment = if (on) Alignment.CenterEnd else Alignment.CenterStart) {
        Box(Modifier.size(KNOB.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.size((if (on) KNOB else OFF_KNOB).dp).background(if (on) OsColor.ground else OsColor.textMuted, OsShape.pill))
        }
    }
}

private const val SWITCH_W = 48
private const val SWITCH_H = 28
private const val KNOB = 20
private const val OFF_KNOB = 16

/**
 * A choice chip, a 72 dp target: selected is glass-3 with a check in front (in place of its [icon]); not selected is
 * glass-1. Text words on both. One of a [ChipRow], a screen reader hears it as a radio button.
 */
@Composable
internal fun OsChip(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null,
    onLongClick: (() -> Unit)? = null) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    val words = OsColor.text
    Row(modifier
        .pressScale(press)
        .heightIn(min = OsLayout.CHIP_H.dp)
        .pressSurface(interaction, press, OsShape.radiusS, if (selected) OsColor.glass3 else OsColor.glass1)
        .then(if (onLongClick == null) Modifier.selectable(selected, interaction, indication = null, role = Role.RadioButton, onClick = onClick)
            else Modifier.combinedClickable(interaction, indication = null, role = Role.RadioButton, onLongClick = onLongClick, onClick = onClick))
        .padding(horizontal = OsSpace.space3), horizontalArrangement = Arrangement.spacedBy(OsSpace.space2), verticalAlignment = Alignment.CenterVertically) {
        val lead = if (selected) OsIcons.check else icon
        if (lead != null) Icon(lead, null, tint = words, modifier = Modifier.size(20.dp))
        OneLine(label, OsType.chip.copy(color = words))
    }
}

/** One choice in a [ChipRow]: its catalog [id] (what onSelect gets) and its words. */
internal data class ChipOption(val id: String, val label: String, val icon: ImageVector? = null)

/** A single choice (the five modes, do not disturb's lengths, the scenes): chips that wrap onto a second line, never scroll. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChipRow(options: List<ChipOption>, selected: String?, onSelect: (String) -> Unit, modifier: Modifier = Modifier,
    onLongSelect: ((String) -> Unit)? = null) {
    FlowRow(modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(OsSpace.space2), verticalArrangement = Arrangement.spacedBy(OsSpace.space2)) {
        for (o in options) OsChip(o.label, o.id == selected, onClick = { onSelect(o.id) }, icon = o.icon,
            onLongClick = onLongSelect?.let { f -> { f(o.id) } })
    }
}
