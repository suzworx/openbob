package `fun`.openbob.box.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.tween
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import `fun`.openbob.box.R
import `fun`.openbob.box.ui.os.SansFamily
import kotlin.math.roundToInt

/**
 * design/bob/tokens.json palette, plus the ground's shades and the v2 surfaces (data/bob-ds-v2/SPEC.md; the critiques in
 * data/bob-ds hold the measured contrasts). Every text pair is at least 4.5:1 on its ground.
 */
internal object Bob {
    val ink = Color(0xFF173E57)
    val paper = Color(0xFFFFFDF6)
    val yellow = Color(0xFFF0C75E)
    val sky = Color(0xFFBBDDF0)
    val grass = Color(0xFF72965B)
    val coral = Color(0xFFF07A6A)
    /** Coral's shade under a coral prop (coral-shade): the earmuffs' band and the poms' shadow. */
    val coralShade = Color(0xFFC85A4B)
    /** The do-not-disturb moon's soft butter (moon): calmer than the yellow button, so one yellow thing still leads. */
    val moon = Color(0xFFF6E7B4)
    /** The ground's light middle and dark edge, the night's, and the deep ink of dims and the camera's pill. */
    val inkLight = Color(0xFF1C4865)
    val inkEdge = Color(0xFF11324A)
    val nightLight = Color(0xFF10283A)
    val night = Color(0xFF0A1C29)
    val deep = Color(0xFF0A1C29)
    /** Secondary text on paper (5.55:1). */
    val slate = Color(0xFF4D6B7E)
    /** The quiet clock: paper at 86 % (8.5:1 on ink). */
    val quiet = paper.copy(alpha = 0.86f)
    /** A raised card on the ground: paper text 7.7:1, sky 5.4:1, the yellow arc 4.8:1, its track 3.3:1. */
    val card = Color(0xFF2A5775)
    /** The TimerRing's empty track (ring-track): 3.28:1 on the card. */
    val ringTrack = Color(0xFF88AEC5)
    /** A quiet status glyph: paper at the icon opacity (opacity-icon), 5.30:1 on the ground. */
    val icon = paper.copy(alpha = 0.62f)
    /** The dim under a sheet: over the ground and the words, never over Bob. */
    val scrim = night.copy(alpha = 0.5f)
    /** The "Camera on" pill's fill over the live camera (scrim-pill): paper on it 9.10:1 even over a white wall. */
    val scrimPill = night.copy(alpha = 0.8f)
}

/** The Bob website's curve, for every gesture and transition on the box. */
internal val House = CubicBezierEasing(0.45f, 0f, 0.55f, 1f)
/** Entrances and sheets, and exits. */
internal val Out = CubicBezierEasing(0.16f, 1f, 0.3f, 1f)
internal val In = CubicBezierEasing(0.5f, 0f, 0.75f, 0f)

internal fun <T> house(ms: Int = 450, delayMs: Int = 0): FiniteAnimationSpec<T> = tween(ms, delayMs, House)

/** The v2 duration tokens of these screens, ms (data/bob-ds-v2 tokens.json duration). */
internal object Motion {
    const val TAP = 120
    /** Text, cards and icons follow Bob's lead by 60 to 120 ms (the choreography). */
    const val FOLLOW = 120
    const val CAPTION = 180
    const val CARD_OUT = 300
    const val STATE = 350
    const val CARD_IN = 450
    const val GESTURE = 650
}

/** The v2 layout on the Portal's 1280 x 800, 1 px = 1 dp (data/bob-ds-v2 tokens.json layout and spacing). */
internal object Portal {
    /** An answer card: from the card zone (card-zone-x, 768) to the safe margin, with space-6 inside. */
    const val CARD_W = 1280 - 768 - BobLayout.MARGIN
    const val CARD_PAD = 40
    /** icons-y: the status row's centre line, top right (the v2 day clock's figure midline). */
    const val ICONS_Y = 82
}

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun nunito(weight: Int) = Font(R.font.nunito, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight)))

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
internal val Nunito = FontFamily(nunito(300), nunito(400), nunito(600), nunito(700), nunito(800), nunito(900))

private const val TABULAR = "tnum"

/**
 * One line's box as the v2 type tokens mean it (CSS line-height): [lineHeight] tall with the text centred in it, its
 * ink free to overflow as in CSS. Compose keeps a lone line at least the font's own height (Nunito's 1.364 em, even with
 * a LineHeightStyle), so a 56/64 title would stand 76 px tall and a sheet sized from the tokens would push its buttons
 * off the screen.
 */
internal fun Modifier.lineBox(lineHeight: TextUnit): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
    val h = lineHeight.toPx().roundToInt()
    layout(placeable.width, h) { placeable.place(0, (h - placeable.height) / 2) }
}

/**
 * Nunito at the v2 sizes, read from the sofa (2-3 m; 1 px = 1 dp on the Portal): one caption line at 44, a quiet clock
 * at 72, a card's value at 128 and its label at 32, nothing under 28.
 */
internal object Type {
    val clock = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(400), fontSize = 72.sp, lineHeight = 72.sp, color = Bob.quiet,
        letterSpacing = (-0.01).em, fontFeatureSettings = TABULAR)
    /**
     * The NightClock: warm, solid and big in the dark, the night theme's text (yellow, 10.76:1 on the night ground),
     * dimmed only by the backlight, never by alpha (alpha turned the old 42 % yellow clock olive).
     */
    val nightClock = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(300), fontSize = 168.sp, lineHeight = 168.sp,
        color = Bob.yellow, letterSpacing = (-0.02).em, fontFeatureSettings = TABULAR)
    val caption = TextStyle(fontFamily = SansFamily, fontWeight = FontWeight(500), fontSize = 32.sp, lineHeight = 40.sp, color = Bob.paper)
    val hint = caption.copy(color = Bob.sky)
    /** The words so far while Bob listens: muted, paper at the icon opacity (5.30:1 on the ground). */
    val partial = caption.copy(color = Bob.icon)
    val chip = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(700), fontSize = 30.sp, lineHeight = 30.sp, color = Bob.paper,
        fontFeatureSettings = TABULAR)
    /** The answer card: what it is (sentence case), its value, one line. */
    val cardLabel = TextStyle(fontFamily = SansFamily, fontWeight = FontWeight(600), fontSize = 22.sp, lineHeight = 28.sp, color = Bob.sky)
    val cardValue = TextStyle(fontFamily = SansFamily, fontWeight = FontWeight(800), fontSize = 128.sp, lineHeight = 128.sp, color = Bob.paper,
        letterSpacing = (-0.02).em, fontFeatureSettings = TABULAR)
    val cardLine = TextStyle(fontFamily = SansFamily, fontWeight = FontWeight(400), fontSize = 22.sp, lineHeight = 28.sp, color = Bob.sky)
    /** Sheets on paper: a title and one line read from the sofa, the buttons at touch distance. */
    val sheetTitle = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(800), fontSize = 56.sp, lineHeight = 64.sp, color = Bob.ink,
        letterSpacing = (-0.01).em)
    val sheetBody = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(600), fontSize = 44.sp, lineHeight = 56.sp, color = Bob.slate)
    val button = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(800), fontSize = 36.sp, lineHeight = 36.sp, color = Bob.ink)
    /** The selfie: the camera pill (a v2-button line, paper), the big count, the print's line. */
    val pill = button.copy(color = Bob.paper)
    val countdown = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(800), fontSize = 220.sp, lineHeight = 220.sp, color = Bob.paper,
        letterSpacing = (-0.03).em, shadow = Shadow(Bob.deep.copy(alpha = 0.5f), Offset(0f, 8f), 32f), fontFeatureSettings = TABULAR)
    /** The print's line is a v2-button line, as the sheets' buttons. */
    val print = button
}

/** Lucide icons (ISC): the v2 set (data/bob-ds-v2 assets/Icons) and the few it inlines. One ink: a tint paints them. */
internal object Icons {
    /** [paths] stroked; [filled] stroked and filled too (the filled glyphs stay filled: the mic's capsule). */
    private fun icon(name: String, stroke: Float, vararg paths: String, filled: List<String> = emptyList()): ImageVector {
        val b = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        for (d in paths) b.addPath(addPathNodes(d), stroke = SolidColor(Color.White), strokeLineWidth = stroke,
            strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        for (d in filled) b.addPath(addPathNodes(d), fill = SolidColor(Color.White), stroke = SolidColor(Color.White), strokeLineWidth = stroke,
            strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        return b.build()
    }

    val cloudOff = icon("cloud-off", 2f, "M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057",
        "M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78", "m2 2 20 20")
    val mic = icon("mic", 2f, "M12 19v3", "M19 10v2a7 7 0 0 1-14 0v-2", filled = listOf("M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Z"))
    val volumeX = icon("volume-x", 2f, "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z",
        "M22 9l-6 6", "M16 9l6 6")
    val volume = icon("volume-2", 2f, "M11 5 6 9H2v6h4l5 4V5Z", "M15.54 8.46a5 5 0 0 1 0 7.07", "M19.07 4.93a10 10 0 0 1 0 14.14")
    val moon = icon("moon", 2f, "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401")
    val bed = icon("bed", 2f, "M2 4v16", "M2 8h18a2 2 0 0 1 2 2v10", "M2 17h20", "M6 8v9")
    val batteryLow = icon("battery-low", 2f, "M4 6h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z", "M22 14v-4", "M6 14v-4")
    val update = icon("circle-arrow-down", 2f, "M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0", "M12 8v8", "m8 12 4 4 4-4")
    val timer = icon("timer", 2f, "M20 13a8 8 0 1 1-16 0a8 8 0 1 1 16 0", "M12 9v4l2 2", "M9 2h6")
    val settings = icon("settings", 2f, "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
        "M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0")
    val check = icon("check", 3f, "M20 6 9 17l-5-5")
    val chevron = icon("chevron-right", 2f, "m9 18 6-6-6-6")
    val close = icon("x", 2f, "M18 6 6 18", "m6 6 12 12")
}
