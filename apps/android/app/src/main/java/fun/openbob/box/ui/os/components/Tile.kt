package `fun`.openbob.box.ui.os.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.Tone
import `fun`.openbob.box.ui.os.color

/**
 * A tile's glyph colour (v3 name kept): a calm tile's glyph is the text colour; a toned one (a running timer, the baby)
 * is its tone, the live thing on the screen. The first of the pair is the disc, gone in the glass design (transparent).
 */
internal fun discColors(tone: Tone): Pair<Color, Color> =
    OsColor.disc to if (tone == Tone.NEUTRAL) OsColor.text else tone.color()

/**
 * A home tile: glass-1 with no border and no shadow, a 28 dp line glyph at the top, its title (label) and an optional
 * live line (caption: "3 due today", "Pasta 4:12") at the foot. It presses in on the first frame, steps up a glass layer,
 * glows where the finger lands, and acts on release; a long-press does [onLongClick], which a screen reader calls
 * "Unpin" while the tile is [pinned] in the dock and "Pin" while it is not. [tone] colours the glyph when something is
 * going on; calm tiles stay quiet. [stale] dims the line and puts the history glyph before it, so the caller words the
 * line as its age ("5 min ago"). A screen reader hears its title and line as one button. A [big] tile (a card slide on the
 * slideshow, read across the room) scales its words with it: the title in title, the line in display (a toned line, a
 * changing number, in numericXl), stepping down rather than cutting off ([BigLine]).
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun Tile(title: String, line: String?, icon: ImageVector, onClick: () -> Unit, modifier: Modifier = Modifier,
    tone: Tone = Tone.NEUTRAL, onLongClick: (() -> Unit)? = null, pinned: Boolean = false, stale: Boolean = false,
    big: Boolean = false) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    val glyph = discColors(tone).second
    Column(modifier
        .sizeIn(minWidth = OsLayout.TARGET.dp, minHeight = OsLayout.TARGET.dp)
        .pressScale(press)
        .pressSurface(interaction, press, OsShape.radiusM, OsColor.glass1, glow = true)
        .combinedClickable(interaction, indication = null, role = Role.Button, onLongClickLabel = pinLabel(pinned).takeIf { onLongClick != null },
            onLongClick = onLongClick, onClick = onClick)
        .padding(OsSpace.space4)) {
        Glyph(icon, glyph, ICON.dp)
        Spacer(Modifier.weight(1f))
        OneLine(title, if (big) OsType.title else OsType.label)
        if (line != null) Row(Modifier.padding(top = OsSpace.space1), horizontalArrangement = Arrangement.spacedBy(OsSpace.space1),
            verticalAlignment = Alignment.CenterVertically) {
            if (stale) Glyph(OsIcons.history, OsColor.textMuted, 16.dp)
            val toned = tone != Tone.NEUTRAL && !stale
            if (big) BigLine(line, toned, glyph, Modifier.weight(1f, fill = false)) else OneLine(line, lineStyle(toned, glyph))
        }
    }
}

/** A tile's live line: a toned one is a changing number (Geist Mono), a calm one words. */
private fun lineStyle(toned: Boolean, glyph: Color): TextStyle = if (toned) OsType.numericS.copy(color = glyph) else OsType.caption

/**
 * A big tile's line, read across the room and never cut off (E-2.1-f3): words in display wrap to two lines, then step
 * down to title; a number (an hour-long "1:02:03") stays on one line in numericXl, else numeric.
 */
@Composable
private fun BigLine(line: String, toned: Boolean, glyph: Color, modifier: Modifier) {
    BoxWithConstraints(modifier) {
        val (styles, lines) = bigLineSteps(toned)
        val style = fitStyle(rememberTextMeasurer(), line, styles, lines, constraints.maxWidth)
        Text(line, style = if (toned) style.copy(color = glyph) else style, maxLines = lines, softWrap = lines > 1,
            overflow = TextOverflow.Ellipsis)
    }
}

/** The tokens a big line steps down through, largest first, and how many lines it may take. */
internal fun bigLineSteps(toned: Boolean): Pair<List<TextStyle>, Int> =
    if (toned) listOf(OsType.numericXl, OsType.numeric) to 1 else listOf(OsType.display, OsType.title) to 2

/** The first of [styles] that sets [text] in [maxLines] lines within [maxWidth] px with nothing cut off; else the smallest. */
internal fun fitStyle(measurer: TextMeasurer, text: String, styles: List<TextStyle>, maxLines: Int, maxWidth: Int): TextStyle =
    styles.firstOrNull { !measurer.measure(text, it, maxLines = maxLines, softWrap = maxLines > 1,
        constraints = Constraints(maxWidth = maxWidth)).hasVisualOverflow } ?: styles.last()

/** A tile's glyph (README: 28 px, line, 2 px stroke). */
private const val ICON = 28


/** What a long-press on a tile does, as a screen reader says it: take it out of the dock, or put it there. */
internal fun pinLabel(pinned: Boolean): String = if (pinned) "Unpin" else "Pin"
