package `fun`.openbob.box.ui.os.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Gate
import `fun`.openbob.box.os.Sum
import `fun`.openbob.box.ui.Holder
import `fun`.openbob.box.ui.lineBox
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.solid
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsMotion
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsType

/**
 * The gate's number pad in reading order, three across: the digits as on a phone, the backspace under the 7 and the close
 * key under the 9. [label] is what a screen reader says.
 */
enum class GateKey(val digit: Int, val label: String) {
    K1(1, "1"), K2(2, "2"), K3(3, "3"), K4(4, "4"), K5(5, "5"), K6(6, "6"), K7(7, "7"), K8(8, "8"), K9(9, "9"),
    ERASE(-1, "Delete"), K0(0, "0"), CLOSE(-1, "Close");

    companion object {
        fun of(digit: Int): GateKey = entries.first { it.digit == digit }
    }
}

internal const val GATE_TITLE = "Grown-ups only"

/** The sum as the card writes it ("What is 7 × 6?") and as a screen reader says it. Never a hint. */
internal fun gateQuestion(sum: Sum): String = "What is ${sum.a} × ${sum.b}?"
internal fun gateSpoken(sum: Sum): String = "What is ${sum.a} times ${sum.b}?"

/** What a screen reader hears for the answer's two places. */
internal fun gateTyped(typed: String): String = if (typed.isEmpty()) "No digits yet" else "Typed $typed"

/**
 * The card's measures (dp), so a finger, a render and a test agree where each key is: a card [CARD_W] x [CARD_H] in the
 * middle of the screen; inside its [PAD] the title, the sum, the answer's two places and the pad, four rows of three keys
 * [KEY_W] x [KEY_H] (every key well over the 64 dp target), [GAP] apart.
 */
internal object GatePad {
    const val CARD_W = 520
    const val PAD = 32
    const val TITLE_H = 32
    const val QUESTION_H = 54
    const val SLOT_W = 64
    const val SLOT_H = 72
    const val KEY_W = 144
    const val KEY_H = 72
    const val GAP = 12
    const val COLS = 3
    /** From the card's top to the pad's: the title, 8, the sum, 16, the answer's places, 24. */
    const val PAD_TOP = PAD + TITLE_H + 8 + QUESTION_H + 16 + SLOT_H + 24
    const val CARD_H = PAD_TOP + 4 * KEY_H + 3 * GAP + PAD

    /** Where [key] is on a [w] x [h] screen: left, top, right, bottom. */
    fun box(key: GateKey, w: Int, h: Int): IntArray {
        val left = (w - CARD_W) / 2 + PAD + key.ordinal % COLS * (KEY_W + GAP)
        val top = (h - CARD_H) / 2 + PAD_TOP + key.ordinal / COLS * (KEY_H + GAP)
        return intArrayOf(left, top, left + KEY_W, top + KEY_H)
    }

    /** The key under ([x], [y]) on a [w] x [h] screen, or null. */
    fun keyAt(x: Int, y: Int, w: Int, h: Int): GateKey? =
        GateKey.entries.firstOrNull { k -> box(k, w, h).let { x >= it[0] && x < it[2] && y >= it[1] && y < it[3] } }

    /** The card itself: left, top, right, bottom. */
    fun card(w: Int, h: Int): IntArray = intArrayOf((w - CARD_W) / 2, (h - CARD_H) / 2, (w + CARD_W) / 2, (h + CARD_H) / 2)
}

/**
 * The grown-up gate's card (decision D28, plan section 36) on raised glass (glass-2, radius-l, no shadow): "Grown-ups
 * only", one times-table sum in tabular figures (numeric), the answer's two places, and a number pad (0-9, a backspace, a
 * close key) of glass keys. No hint, no OK: the second digit answers. Its rows keep [GatePad]'s measures exactly, so a
 * finger, a render and a test agree. A screen reader hears the sum as the card arrives and every key by its name.
 */
@Composable
internal fun GateCard(sum: Sum, typed: String, onKey: (GateKey) -> Unit, modifier: Modifier = Modifier) {
    Column(modifier
        .size(GatePad.CARD_W.dp, GatePad.CARD_H.dp)
        .background(solid(OsColor.glass2), OsShape.radiusL)
        .semantics { paneTitle = GATE_TITLE }
        .padding(GatePad.PAD.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.height(GatePad.TITLE_H.dp), contentAlignment = Alignment.Center) { OneLine(GATE_TITLE, OsType.caption) }
        Spacer(Modifier.height(8.dp))
        Box(Modifier.height(GatePad.QUESTION_H.dp), contentAlignment = Alignment.Center) {
            Text(gateQuestion(sum), style = OsType.numeric, maxLines = 1, softWrap = false, modifier = Modifier
                .lineBox(OsType.numeric.lineHeight)
                .clearAndSetSemantics {
                    contentDescription = gateSpoken(sum)
                    liveRegion = LiveRegionMode.Assertive
                })
        }
        Spacer(Modifier.height(16.dp))
        Row(Modifier.height(GatePad.SLOT_H.dp).clearAndSetSemantics { contentDescription = gateTyped(typed) },
            horizontalArrangement = Arrangement.spacedBy(GatePad.GAP.dp)) {
            for (place in 0..1) {
                Box(Modifier.size(GatePad.SLOT_W.dp, GatePad.SLOT_H.dp).background(OsColor.glass1, OsShape.radiusS), contentAlignment = Alignment.Center) {
                    Text(typed.getOrNull(place)?.toString().orEmpty(), style = OsType.numeric, maxLines = 1,
                        modifier = Modifier.lineBox(OsType.numeric.lineHeight))
                }
            }
        }
        Spacer(Modifier.height(24.dp))
        Column(verticalArrangement = Arrangement.spacedBy(GatePad.GAP.dp)) {
            for (row in GateKey.entries.chunked(GatePad.COLS)) {
                Row(horizontalArrangement = Arrangement.spacedBy(GatePad.GAP.dp)) { for (key in row) Key(key) { onKey(key) } }
            }
        }
    }
}

/** One key of the pad: glass-1 on the card (radius-s) with the shared press but no glow, its digit in tabular figures, or its glyph. */
@Composable
private fun Key(key: GateKey, onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(Modifier
        .pressScale(press)
        .size(GatePad.KEY_W.dp, GatePad.KEY_H.dp)
        .pressSurface(interaction, press, OsShape.radiusS, OsColor.glass1)
        .clickable(interaction, indication = null, role = Role.Button, onClick = onClick)
        .semantics { contentDescription = key.label }, contentAlignment = Alignment.Center) {
        when (key) {
            GateKey.ERASE -> Icon(OsIcons.delete, null, tint = OsColor.text, modifier = Modifier.size(28.dp))
            GateKey.CLOSE -> Icon(OsIcons.x, null, tint = OsColor.text, modifier = Modifier.size(28.dp))
            else -> Text(key.label, style = OsType.numeric, maxLines = 1, modifier = Modifier.lineBox(OsType.numeric.lineHeight).clearAndSetSemantics {})
        }
    }
}

/**
 * The gate over everything Bob OS shows: the dim, and the card in the middle. A tap beside the card closes it, as its
 * close key does (a child who taps around gets his Bob back). It fades in with the card growing from 0.94 and leaves
 * faster; under [reduced] motion it only fades.
 */
@Composable
internal fun GateLayer(gate: Gate?, reduced: Boolean, onKey: (GateKey) -> Unit) {
    // The last sum stays on the card while it fades away.
    val shown = remember { Holder<Gate>() }.keep(gate)
    AnimatedVisibility(gate != null, enter = fadeIn(OsMotion.fade()), exit = fadeOut(OsMotion.exit()), label = "gate") {
        Box(Modifier.fillMaxSize().background(OsColor.scrim).pointerInput(Unit) { detectTapGestures { onKey(GateKey.CLOSE) } },
            contentAlignment = Alignment.Center) {
            if (shown != null) GateCard(shown.sum, shown.typed, onKey, Modifier
                .animateEnterExit(enter = if (reduced) fadeIn(OsMotion.fade()) else fadeIn(OsMotion.fade()) + slideInVertically(OsMotion.surface(IntOffset.VisibilityThreshold)) { it / 6 },
                    exit = fadeOut(OsMotion.exit()))
                // A tap on the card between its keys is the card's own: it never closes it.
                .pointerInput(Unit) { detectTapGestures { } })
        }
    }
}
