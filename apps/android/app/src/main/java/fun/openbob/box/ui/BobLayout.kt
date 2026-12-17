package `fun`.openbob.box.ui

import androidx.compose.runtime.staticCompositionLocalOf
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Where Bob stands: centred, beside a card, riding the top of a sheet, smaller and lower at night; on Bob OS's Home beside
 * the tiles ([HOME]), and small in the corner above the dock while an app is open ([PEEK]).
 */
internal enum class Spot { CENTRE, BESIDE, SHEET, NIGHT, HOME, PEEK }

/** The rig's canvas on screen: its top-left in px and its scale, never above 1 (the art is never upscaled). */
internal data class Placement(val left: Float, val top: Float, val scale: Float) {
    val bodyX: Float get() = left + Rig.BODY_X * scale
    val feetY: Float get() = top + Rig.FEET_Y * scale
    val headY: Float get() = top + Rig.TOP_Y * scale

    fun lerp(to: Placement, k: Float): Placement = Placement(lerp(left, to.left, k), lerp(top, to.top, k), lerp(scale, to.scale, k))

    /**
     * His tap target here: his body's box on screen (button to feet, belly side to side), grown about its middle to at
     * least [side] px each way, so even small in the corner he is easy to touch.
     */
    fun hitBox(side: Float): Bounds {
        val l = left + Rig.BODY_LEFT * scale
        val r = left + Rig.BODY_RIGHT * scale
        val t = top + Rig.BODY_TOP * scale
        val b = top + Rig.BODY_BOTTOM * scale
        val gx = max(0f, side - (r - l)) / 2f
        val gy = max(0f, side - (b - t)) / 2f
        return Bounds(l - gx, t - gy, r + gx, b + gy)
    }
}

/** A box on screen, px. */
internal data class Bounds(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    val width: Float get() = right - left
    val height: Float get() = bottom - top

    fun contains(x: Float, y: Float): Boolean = x >= left && x <= right && y >= top && y <= bottom
}

/**
 * Where Bob stands on the Portal (1280 x 800 at 160 dpi, data/bob-ds-v2/SPEC.md): centred by his body with his feet on a
 * fixed line, at his own pixels; beside an answer card at 30 % of the width (the card takes the right 40 %); at 0.6 on
 * the top edge of a sheet so he stays in sight; asleep at 0.86 with his feet lower, clear of the night clock. Other
 * screens scale by [unit], and Bob never grows past his art. Rest places are whole pixels, so he rests crisp.
 *
 * Bob OS (docs/plans/portal-bob-os-plan.md): on Home he stands exactly where he stands beside a card ([Spot.HOME] is
 * [Spot.BESIDE]'s place: 30 % of the width, 0.8, the same feet line), so an answer card or the selfie's print on Home
 * never moves him, and the trip from the middle to Home is the trip to a card. While an app is open he peeks from the
 * bottom right ([Spot.PEEK], the dock's Home button owns the bottom left): 0.32 of his size, his body [PEEK_FROM_RIGHT]
 * in from the right edge, his feet on the dock's top edge ([DOCK_H] up), and there he is the talk button: his tap target
 * is at least [MIN_HIT] px each way ([hitBox]).
 */
internal object BobLayout {
    const val REF_W = 1280
    const val REF_H = 800
    const val SIDE_SCALE = 0.8f
    const val SHEET_SCALE = 0.6f
    const val NIGHT_SCALE = 0.86f
    const val PEEK_SCALE = 0.32f
    /** The dock: 88 px along the bottom at the reference size (1 px = 1 dp on the Portal). */
    const val DOCK_H = 88f
    /** At [Spot.PEEK] his body's middle is this far in from the right edge. */
    const val PEEK_FROM_RIGHT = 120f
    /** The smallest tap target on him, each way: 96 dp on the Portal, scaled with the layout elsewhere. */
    const val MIN_HIT = 96f
    /** On a sheet his feet stand this far into its edge (px at the reference size), so no gap shows under them. */
    const val SHEET_GAP = 4f
    /** The centred stage line (the canvas's ground row) 179 px above the bottom: his feet at 615, the caption under them. */
    private const val STAGE_FROM_BOTTOM = 179.2f
    private const val NIGHT_FEET_FROM_BOTTOM = 88f
    private const val SIDE_X = 0.30f
    /** The answer card: the right 40 %, inside the 48 px safe margin. */
    const val MARGIN = 48
    const val CARD_W = 512

    fun unit(width: Int, height: Int): Float = min(width / REF_W.toFloat(), height / REF_H.toFloat())

    fun scale(width: Int, height: Int): Float = min(1f, unit(width, height))

    /**
     * While Bob OS's dock is on screen his stage line stands this much higher (px at the reference size): at his own size
     * still, his caption a clear line above the dock, his head under the status strip. The night and the peek stand on
     * lines of their own.
     */
    const val DOCK_LIFT = 48f
    /** The caption's box ends this far above the screen's bottom (dp): 62 on the bare screen, 8 clear of the dock above it. */
    const val LINE_BOTTOM = 62
    const val DOCKED_LINE_BOTTOM = DOCK_H.toInt() + 16
    /** At rest on Home his line is centred under him: this share of the width, from the left edge. */
    const val HOME_COLUMN = 2 * SIDE_X

    /**
     * [sheetTop] (px from the top) only for [Spot.SHEET]: he stands on the sheet's edge ([SHEET_GAP] into it) when that is
     * above his stage line, else on the line (the stage aims him at the line and lets a sheet's live edge lift him).
     * [lift] (px) raises his stage line: [DOCK_LIFT], scaled with the layout, while the dock is under him.
     */
    fun place(width: Int, height: Int, spot: Spot, sheetTop: Float = height.toFloat(), lift: Float = 0f, density: Float = 1f): Placement {
        if (narrow(width, height, density) && (spot == Spot.CENTRE || spot == Spot.BESIDE || spot == Spot.HOME)) {
            return upper(width, height, lift, density)
        }
        val u = unit(width, height)
        val base = scale(width, height)
        val stage = height - STAGE_FROM_BOTTOM * u - lift
        return when (spot) {
            Spot.CENTRE -> at(width / 2f, stage - Rig.STAGE_Y * base, base)
            Spot.BESIDE, Spot.HOME -> (base * SIDE_SCALE).let { s -> at(width * SIDE_X, stage - Rig.STAGE_Y * s, s) }
            Spot.SHEET -> (base * SHEET_SCALE).let { s -> at(width / 2f, min(stage - Rig.STAGE_Y * s, sheetTop - SHEET_GAP * u - Rig.FEET_Y * s), s) }
            Spot.NIGHT -> (base * NIGHT_SCALE).let { s -> at(width / 2f, height - NIGHT_FEET_FROM_BOTTOM * u - Rig.FEET_Y * s, s) }
            Spot.PEEK -> (base * PEEK_SCALE).let { s -> at(width - PEEK_FROM_RIGHT * u, height - DOCK_H * u - Rig.FEET_Y * s, s) }
        }
    }

    /** His tap target at [spot] on a [width] x [height] screen: at least [MIN_HIT] (scaled with the layout) each way. */
    fun hitBox(width: Int, height: Int, spot: Spot, sheetTop: Float = height.toFloat()): Bounds =
        place(width, height, spot, sheetTop).hitBox(MIN_HIT * unit(width, height))

    /**
     * A narrow window (a split half, docs/plans/evidence/40.2/mock-split-2026-12-02.md (d)), [width] x [height] px at
     * [density]: [narrowWindow], the one rule the chrome reads too ([LocalNarrow]).
     */
    fun narrow(width: Int, height: Int, density: Float = 1f): Boolean = narrowWindow((width / density).toInt(), (height / density).toInt())

    /** Under this width (dp) the chrome goes compact: the mode chip a glyph, the dock's buttons glyphs. */
    const val NARROW_DP = 700
    /** In a narrow window Bob's feet stand on this share of the height, his canvas at most [NARROW_BOB] of it tall. */
    const val NARROW_FEET = 0.52f
    const val NARROW_BOB = 0.40f
    /** In a narrow window a card stands this far (dp) under his feet, as wide as fits between the margins. */
    const val NARROW_GAP = 16

    /** In a narrow window, centred, home and beside a card are one place: body-centred in the upper area, the line clear below. */
    private fun upper(width: Int, height: Int, lift: Float, density: Float): Placement {
        val s = min(1f, min(height * NARROW_BOB / Rig.CANVAS, (width - 2f * MARGIN * density) / Rig.CANVAS))
        return at(width / 2f, height * NARROW_FEET - lift - Rig.STAGE_Y * s, s)
    }

    private fun at(bodyX: Float, top: Float, s: Float) = Placement((bodyX - Rig.BODY_X * s).roundToInt().toFloat(), top.roundToInt().toFloat(), s)
}

/** The one narrowness rule (a split half): under [BobLayout.NARROW_DP] wide, or taller than wide, in dp. */
internal fun narrowWindow(widthDp: Int, heightDp: Int): Boolean = widthDp < BobLayout.NARROW_DP || heightDp > widthDp

/**
 * Whether the window is narrow ([narrowWindow]), for the chrome (the strip's mode, the dock, the caption): wide unless the
 * shell provides it (MainActivity, from the window's size), so a composition without Android's locals stays wide.
 */
internal val LocalNarrow = staticCompositionLocalOf { false }

/** How far the dock lifts his stage line on a [width] x [height] screen (px): [BobLayout.DOCK_LIFT] while he is [docked]. */
internal fun dockLift(docked: Boolean, width: Int, height: Int): Float = if (docked) BobLayout.DOCK_LIFT * BobLayout.unit(width, height) else 0f

/**
 * The reply as Bob says it: one line at a time under him, never more than [MAX] characters (a sentence split at a
 * clause, else between words), each shown when it is about to be heard and held about as long as it takes to say
 * (Bob's voice runs near 14 characters a second, never under 1.2 s a line); the last stays until he is done.
 */
internal object Speech {
    const val MAX = 42
    private const val MS_PER_CHAR = 72L
    private const val MIN_MS = 1_200L
    private val END = Regex("(?<=[.!?…])\\s+")
    private val CLAUSE = listOf(", ", "; ", ": ", " — ", " - ")

    fun sentences(reply: String): List<String> = reply.trim().split(END).map(String::trim).filter(String::isNotEmpty)

    fun lines(reply: String): List<String> = sentences(reply).flatMap { split(it) }

    fun holdMs(line: String): Long = maxOf(MIN_MS, line.length * MS_PER_CHAR)

    /** A Silent reply, unheard: each line held as if said, the last a little longer, within [READ_MIN_MS]..[READ_MAX_MS]. */
    const val READ_MIN_MS = 3_000L
    const val READ_MAX_MS = 15_000L
    private const val READ_TAIL_MS = 1_500L

    /** How long a Silent [reply] stays up to read. */
    fun readMs(reply: String): Long = (lines(reply).sumOf(::holdMs) + READ_TAIL_MS).coerceIn(READ_MIN_MS, READ_MAX_MS)

    /** How far into a Silent [reply] [elapsedMs] of reading is, for [lineAt]: a long one runs faster so every line shows. */
    fun readAt(reply: String, elapsedMs: Long): Long {
        val said = lines(reply).sumOf(::holdMs)
        return maxOf(elapsedMs, elapsedMs * said / (readMs(reply) - READ_TAIL_MS))
    }

    /** Which line shows [elapsedMs] into the reply (each from the moment the lines before it have been said). */
    fun lineAt(lines: List<String>, elapsedMs: Long): Int {
        var at = 0L
        for (i in 0 until lines.size - 1) {
            at += holdMs(lines[i])
            if (elapsedMs < at) return i
        }
        return (lines.size - 1).coerceAtLeast(0)
    }

    /** When the line after [index] starts, in ms into the reply (Long.MAX_VALUE for the last). */
    fun nextAt(lines: List<String>, index: Int): Long {
        if (index >= lines.size - 1) return Long.MAX_VALUE
        var at = 0L
        for (i in 0..index) at += holdMs(lines[i])
        return at
    }

    /**
     * How far into the reply his voice is, for [lineAt]: how much of it has been heard ([fun.openbob.box.BoxVisuals.heardMs],
     * the speaker's playback position), so a stall adds nothing and words that land after one start where he is. Never
     * back: a stopped reply keeps its line as it fades out.
     */
    class Clock {
        private var said = 0L

        fun at(heardMs: Long): Long {
            said = maxOf(said, heardMs)
            return said
        }
    }

    private fun split(sentence: String): List<String> {
        if (sentence.length <= MAX) return listOf(sentence)
        // The latest clause break that leaves a first line of at least a third, else the last space that fits.
        var cut = -1
        for (c in CLAUSE) {
            var i = sentence.lastIndexOf(c, MAX - c.trimEnd().length)
            while (i > 0 && i + c.trimEnd().length > MAX) i = sentence.lastIndexOf(c, i - 1)
            if (i >= MAX / 3 && i + c.trimEnd().length > cut) cut = i + c.trimEnd().length
        }
        if (cut < 0) cut = sentence.lastIndexOf(' ', MAX).takeIf { it > 0 } ?: MAX
        val head = sentence.substring(0, cut).trim()
        val rest = sentence.substring(cut).trim()
        return if (rest.isEmpty()) listOf(head) else listOf(head) + split(rest)
    }
}
