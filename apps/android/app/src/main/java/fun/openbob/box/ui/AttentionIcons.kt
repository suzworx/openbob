package `fun`.openbob.box.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen

/**
 * One exception the corner shows (data/bob-ds-v2/project/components/AttentionIcons), in severity order: problems, the
 * live mic, then the quiet states. [label] is what a screen reader says; [ink] the glyph's one colour: coral for off or
 * wrong only, sky for the live mic, paper at the icon opacity for the rest.
 */
internal enum class Attention(val label: String, val glyph: ImageVector, val ink: Color) {
    OFFLINE("Offline", Icons.cloudOff, Bob.coral),
    MIC_ON("Microphone is on", Icons.mic, Bob.sky),
    SOUND_OFF("Sound is off", Icons.volumeX, Bob.icon),
    DND("Do not disturb", Icons.moon, Bob.icon),
    BATTERY_LOW("Battery low", Icons.batteryLow, Bob.icon),
    UPDATE("An update is ready", Icons.update, Bob.icon),
}

/** At most this many glyphs at once; a fourth waits until one clears. */
internal const val MAX_ICONS = 3

/** Below this percent, not charging, the battery needs a look (here and in Bob OS's status strip). */
internal const val LOW_BATTERY = 15

/**
 * What needs a person now, from what the box already knows, most serious first: nothing when all is well. The mic shows
 * while Bob listens (a turn streams, or the follow-up window listens on); an update waits here only after "Later". The
 * box does not read the Portal's privacy switch yet, so there is no mic-off glyph, and the mic glyph can show while that
 * switch has the mic off.
 */
internal fun attentionFor(s: Screen, settings: DeviceSettings, live: Live): List<Attention> = buildList {
    if (s is Screen.Offline) add(Attention.OFFLINE)
    if (s == Screen.Listening || s is Screen.Reply) add(Attention.MIC_ON)
    if (settings.muted || settings.volume == 0) add(Attention.SOUND_OFF)
    if (settings.dnd) add(Attention.DND)
    val battery = live.batteryPct
    if (battery != null && battery < LOW_BATTERY && !live.charging) add(Attention.BATTERY_LOW)
    if (live.update?.later == true) add(Attention.UPDATE)
}.take(MAX_ICONS)

private const val ICON = 32
private const val GAP = 24

/** The row's top (dp): 32 px glyphs centred on icons-y. */
internal const val ICONS_TOP = Portal.ICONS_Y - ICON / 2

/** How far left of the corner slot [i] stands (dp): 32 px glyphs, 24 apart. */
internal fun slotOffset(i: Int): Int = i * (ICON + GAP)

/**
 * AttentionIcons: [shown] ([attentionFor]) as bare glyphs right-aligned in this row, the first in the corner; no discs,
 * no badges. A glyph arrives fading and growing from 0.9 over 350 ms and leaves faster (300 ms) where it stood; one
 * that changes place slides there. Nothing pulses. It all runs in the layer (alpha, scale, translation): nothing relays
 * out and Bob never recomposes for it. Under reduced motion the glyphs only fade.
 */
@Composable
internal fun AttentionIcons(shown: List<Attention>, reduced: Boolean, modifier: Modifier = Modifier) {
    Box(modifier.size((slotOffset(MAX_ICONS - 1) + ICON).dp, ICON.dp)) {
        for (kind in Attention.entries) Glyph(kind, shown.indexOf(kind), reduced)
    }
}

/** One glyph, in [slot] from the corner, or leaving (-1). */
@Composable
private fun BoxScope.Glyph(kind: Attention, slot: Int, reduced: Boolean) {
    val x = remember { Animatable(-slotOffset(slot.coerceAtLeast(0)).toFloat()) }
    val was = remember { IntArray(1) { slot } }
    LaunchedEffect(slot) {
        val from = was[0]
        was[0] = slot
        val to = -slotOffset(slot).toFloat()
        when {
            slot < 0 -> Unit
            from < 0 || reduced -> x.snapTo(to)
            else -> x.animateTo(to, tween(Motion.STATE, easing = House))
        }
    }
    val enter = tween<Float>(Motion.STATE, easing = Out)
    val exit = tween<Float>(Motion.CARD_OUT, easing = In)
    AnimatedVisibility(slot >= 0, Modifier.align(Alignment.CenterEnd).graphicsLayer { translationX = x.value * density },
        enter = if (reduced) fadeIn(enter) else fadeIn(enter) + scaleIn(enter, initialScale = 0.9f),
        exit = if (reduced) fadeOut(exit) else fadeOut(exit) + scaleOut(exit, targetScale = 0.9f), label = kind.name) {
        Icon(kind.glyph, kind.label, tint = kind.ink, modifier = Modifier.size(ICON.dp))
    }
}
