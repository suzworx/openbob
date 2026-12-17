package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import android.util.DisplayMetrics
import android.view.View
import androidx.compose.ui.platform.LocalView
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.roundToInt
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.LocalNarrow
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType

/** A pinned app in the dock: its catalog [id] (what [Dock]'s onItem gets), its words, its glyph, and whether it is open. */
internal data class DockItem(val id: String, val label: String, val icon: ImageVector, val active: Boolean = false,
    /** What a screen reader says when the word under the glyph is not its name (a running timer's countdown). */
    val says: String? = null)

/** At most this many pins: the rest live in Apps. */
internal const val MAX_PINS = 4

internal const val HOME = "Home"
internal const val RECENTS = "Recents"
internal const val TALK = "Talk to Bob"

/**
 * The dock, 88 tall along the bottom of every surface (D5), one glass-1 band with no edge line: Home always at the bottom
 * left, up to four pinned apps in the middle (the open one on raised glass), Recents at the bottom right and, inside an
 * app where Bob is off screen, the round yellow Talk button beside it (the screen's one yellow thing). Every button is a
 * 72 dp target with the shared press.
 */
@Composable
internal fun Dock(items: List<DockItem>, onHome: () -> Unit, onItem: (String) -> Unit, onRecents: () -> Unit, onTalk: (() -> Unit)?,
    modifier: Modifier = Modifier) {
    Box(modifier
        .fillMaxWidth()
        .height(OsLayout.DOCK_H.dp)
        .background(OsColor.glass1)) {
        // Narrow (a split half): every button its glyph alone, 72 dp, evenly spaced from Home to Recents, so all fit in 635 dp.
        val narrow = LocalNarrow.current
        // D-40.3-h: another app's picture-in-picture may sit over the bottom-right corner: the dock's end stays clear of it.
        // The display's real short edge sizes the PiP window (the configuration's height leaves out the status inset).
        val pip = LocalPipCorner.current
        // LocalView only with a corner, and the window's width from the view's own resources: no LocalConfiguration read,
        // and a bare composition (the recomposition tests) with no PiP reads no Android local at all (D-40.2-j).
        val end = if (pip) LocalView.current.let { dockEndDp(true, narrow, realShortEdgeDp(it), it.resources.configuration.screenWidthDp) }
            else OsLayout.MARGIN
        val pad = if (end == OsLayout.MARGIN) Modifier.padding(horizontal = OsLayout.MARGIN.dp)
            else Modifier.padding(start = OsLayout.MARGIN.dp, end = end.dp)
        Row(Modifier.fillMaxSize().then(pad), verticalAlignment = Alignment.CenterVertically) {
            DockButton(OsIcons.home, HOME, active = false, role = Role.Button, narrow = narrow, onClick = onHome)
            if (!narrow) Spacer(Modifier.weight(1f))
            Row(Modifier.selectableGroup().then(if (narrow) Modifier.weight(1f) else Modifier),
                horizontalArrangement = if (narrow) Arrangement.SpaceEvenly else Arrangement.spacedBy(OsSpace.space3)) {
                for (item in items.take(MAX_PINS)) DockButton(item.icon, item.label, item.active, Role.Tab, item.says, narrow) { onItem(item.id) }
                if (narrow && onTalk != null) TalkButton(onTalk)
            }
            if (!narrow) Spacer(Modifier.weight(1f))
            if (!narrow && onTalk != null) TalkButton(onTalk, Modifier.padding(end = OsSpace.s24))
            DockButton(OsIcons.history, RECENTS, active = false, role = Role.Button, narrow = narrow, onClick = onRecents)
        }
    }
}

/**
 * One dock button, [DOCK_ITEM_W] x 72: its 24 dp glyph over its word (a caption). The open app's sits on raised glass
 * (glass-2) with text words, a shape as well as a colour; the rest are text glyphs and quiet words on the dock.
 */
@Composable
private fun DockButton(icon: ImageVector, label: String, active: Boolean, role: Role, says: String? = null, narrow: Boolean = false,
    onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    val click = if (role == Role.Tab) Modifier.selectable(active, interaction, indication = null, role = role, onClick = onClick)
    else Modifier.clickable(interaction, indication = null, role = role, onClick = onClick)
    Column(Modifier
        .pressScale(press)
        .width(if (narrow) OsLayout.DOCK_BUTTON.dp else DOCK_ITEM_W.dp)
        .height(OsLayout.DOCK_BUTTON.dp)
        .pressSurface(interaction, press, OsShape.radiusS, if (active) OsColor.glass2 else Color.Transparent)
        .then(click)
        .then(if (says == null && !narrow) Modifier else Modifier.semantics { contentDescription = says ?: label }),
        verticalArrangement = Arrangement.spacedBy(OsSpace.s4, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, tint = OsColor.text, modifier = Modifier.size(24.dp))
        if (!narrow) OneLine(label, if (active) OsType.caption.copy(color = OsColor.text) else OsType.caption,
            Modifier.padding(horizontal = OsSpace.s8).then(if (says == null) Modifier else Modifier.clearAndSetSemantics {}))
    }
}

/** A dock button's width (dp): Home, four pins, Talk and Recents still leave room between the margins. */
internal const val DOCK_ITEM_W = 120

/**
 * Whether another app's picture-in-picture window may be over the bottom-right corner (D-40.3-h): MainActivity provides
 * [fun.openbob.box.OsController.pipCorner]; false everywhere else, so renders keep the plain dock.
 */
internal val LocalPipCorner = staticCompositionLocalOf { false }

/**
 * The dock's end padding (dp) on a display whose real short edge is [shortEdgeDp]. Plain: [OsLayout.MARGIN]. With a
 * [pipCorner], wide: clear of Android 10's default PiP window (16:9, [PIP_SIZE] of the short edge tall, [PIP_INSET] in
 * from the corner; on the mock 327 x 184 at x 937) plus a [PIP_GAP], so Recents sits left of it and nothing is clipped. A
 * narrow split half keeps the plain margin: its seven 72 dp buttons need the whole width. D-40.3-h3: never more than
 * [widthDp] minus the start margin and [DOCK_WIDEST], so a narrower wide window never squeezes Recents.
 */
internal fun dockEndDp(pipCorner: Boolean, narrow: Boolean, shortEdgeDp: Int, widthDp: Int): Int {
    if (!pipCorner || narrow) return OsLayout.MARGIN
    val pipW = ceil(shortEdgeDp * PIP_SIZE * 16f / 9f).toInt()
    return maxOf(OsLayout.MARGIN, minOf(pipW + PIP_INSET + PIP_GAP, widthDp - OsLayout.MARGIN - DOCK_WIDEST))
}

/** The widest wide dock (dp): Home, four pins 16 dp apart, Talk (72 dp and its 24 dp end) and Recents. */
internal const val DOCK_WIDEST = DOCK_ITEM_W + MAX_PINS * DOCK_ITEM_W + (MAX_PINS - 1) * 16 + 72 + 24 + DOCK_ITEM_W

/** The display's real short edge in dp (status inset included), what the system sizes the PiP window from. */
@Suppress("DEPRECATION")
private fun realShortEdgeDp(view: View): Int {
    val m = DisplayMetrics()
    val display = view.display ?: return min(view.resources.configuration.screenWidthDp, view.resources.configuration.screenHeightDp)
    display.getRealMetrics(m)
    return (min(m.widthPixels, m.heightPixels) / m.density).roundToInt()
}

internal const val PIP_SIZE = 0.23f
internal const val PIP_INSET = 16
internal const val PIP_GAP = 8

/** Talk: a 72 dp yellow circle with an ink speech bubble (the one primary), for talking to Bob from inside an app. */
@Composable
private fun TalkButton(onTalk: () -> Unit, modifier: Modifier = Modifier) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(modifier
        .pressScale(press, 0.92f)
        .size(OsLayout.DOCK_BUTTON.dp)
        .pressSurface(interaction, press, OsShape.pill, OsColor.yellow)
        .clickable(interaction, indication = null, role = Role.Button, onClick = onTalk)
        .semantics { contentDescription = TALK }, contentAlignment = Alignment.Center) {
        Icon(OsIcons.messageCircle, null, tint = OsColor.onYellow, modifier = Modifier.size(32.dp))
    }
}
