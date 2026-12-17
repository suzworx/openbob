package `fun`.openbob.box.ui.os

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.TweenSpec
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.SHEET_W as CAPTION_W

/*
 * The Bob design system's tokens on the box (the spec: docs/design/bob-os/, moving to design/bob/system/; names follow its
 * tokens.json, in Kotlin case). Quiet glass around a warm friend: a deep ink ground, three white glass layers for depth
 * (never borders or shadows), Bob's own palette with yellow as the one accent, Sora for words and Geist Mono for changing
 * numbers (BobType.kt), spring motion. The Portal Go is 1280 x 800 at 160 dpi, so 1 px = 1 dp.
 *
 * Two themes: day, and a warmer, dimmer night while the night's calm is in charge ([paletteFor]). Colours and styles
 * read the theme in force ([OsTheme.palette], snapshot state), so a draw or a composition that reads one follows a theme
 * change. The v3 names other code already uses are kept as aliases of the new tokens, so their screens re-skin.
 */

/** One theme's colours (tokens.json color.tokens). */
internal class OsPalette(
    val id: String,
    val ground: Color,
    val glass1: Color,
    val glass2: Color,
    val glass3: Color,
    val hairline: Color,
    val text: Color,
    val textMuted: Color,
    val yellow: Color,
    val onYellow: Color,
    val sky: Color,
    val grass: Color,
    val coral: Color,
    val alert: Color,
) {
    companion object {
        /**
         * The deep ink ground: Bob's ink (#173E57) taken down toward black, so the glass and Bob read on it. The one place
         * its value lives (the merge sets the final one here).
         */
        val GROUND = Color(0xFF0C2433)

        val DAY = OsPalette(
            id = "day",
            ground = GROUND,
            glass1 = Color.White.copy(alpha = 0.06f),
            glass2 = Color.White.copy(alpha = 0.11f),
            glass3 = Color.White.copy(alpha = 0.18f),
            hairline = Color.White.copy(alpha = 0.08f),
            text = Bob.paper,
            textMuted = Color(0xFF9FB3C2),
            yellow = Bob.yellow,
            onYellow = Bob.ink,
            sky = Bob.sky,
            grass = Bob.grass,
            coral = Bob.coral,
            alert = Color(0xFFFF9F43),
        )

        /** Warmer and dimmer: the glass tinted toward candlelight, text a warm paper, every accent a step down. */
        private val WARM = Color(0xFFFFD696)
        val NIGHT = OsPalette(
            id = "night",
            ground = Color(0xFF09141D),
            glass1 = WARM.copy(alpha = 0.05f),
            glass2 = WARM.copy(alpha = 0.09f),
            glass3 = WARM.copy(alpha = 0.14f),
            hairline = WARM.copy(alpha = 0.07f),
            text = Color(0xFFE8DCC8),
            textMuted = Color(0xFF9C8F7A),
            yellow = Color(0xFFD9B04F),
            onYellow = Color(0xFF140E00),
            sky = Color(0xFF8FB0C2),
            grass = Color(0xFF5F7F4C),
            coral = Color(0xFFD96A5C),
            alert = Color(0xFFD9873A),
        )
    }
}

/** The theme for the box now: night while it is night and the night's calm switch is on, else day. Pure (JVM-tested). */
internal fun paletteFor(night: Boolean, nightCalm: Boolean): OsPalette = if (night && nightCalm) OsPalette.NIGHT else OsPalette.DAY

/** The theme in force, set once per frame by the shell (BobOs) from [paletteFor]; read by every token getter. */
internal object OsTheme {
    var palette: OsPalette by mutableStateOf(OsPalette.DAY)
}

/** The alert tone (D7), declared beside [fun.openbob.box.os.AlertKind] so the kind-to-tone map lives in one place. */
internal typealias Tone = `fun`.openbob.box.os.Tone

/**
 * The tone's one colour. Each alert tone differs from the others by lightness as well as hue (D7): any two sit at least
 * 0.08 of relative luminance apart (urgent 0.24, info 0.33, baby 0.42, timer 0.51), so no colour-vision deficiency merges two.
 */
internal fun Tone.color(): Color = when (this) {
    Tone.INFO -> OsColor.info
    Tone.TIMER -> OsColor.timer
    Tone.URGENT -> OsColor.urgent
    Tone.BABY -> OsColor.baby
    Tone.NEUTRAL -> Bob.sky
}

/** [glass] laid over the ground: the same tone, opaque, for a surface over other things (a sheet, the gate card). */
internal fun solid(glass: Color): Color = glass.compositeOver(OsTheme.palette.ground)

/** The colours, by token name, in the theme in force; then the v3 names, mapped onto them. */
internal object OsColor {
    private val p: OsPalette get() = OsTheme.palette

    // ---- tokens.json
    val ground: Color get() = p.ground
    val glass1: Color get() = p.glass1
    val glass2: Color get() = p.glass2
    val glass3: Color get() = p.glass3
    val hairline: Color get() = p.hairline
    val text: Color get() = p.text
    val textMuted: Color get() = p.textMuted
    /** The one accent, Bob's top button: the primary action or the live thing. At most one yellow thing a screen. */
    val yellow: Color get() = p.yellow
    val onYellow: Color get() = p.onYellow
    /** Light, not paint: the listening ring, the touch glow, focus rings. */
    val sky: Color get() = p.sky
    /** State only: the mic is open (the privacy dot). */
    val grass: Color get() = p.grass
    /** State only: privacy on, the camera on, an error. Small; never red. */
    val coral: Color get() = p.coral
    /** State only: a ringing timer, an alert banner's edge. */
    val alert: Color get() = p.alert
    /** The dim behind a sheet or a card: the screen at 60 %. */
    val scrim: Color get() = Color.Black.copy(alpha = 0.4f)
    /** The touch glow: sky at 12 %. */
    val glow: Color get() = p.sky.copy(alpha = 0.12f)

    // ---- the alert tones (D7)
    val info = Color(0xFF33A2EC)
    val timer = Color(0xFFF0B23E)
    val urgent = Color(0xFFEF4B4B)
    val baby = Color(0xFFB99FF2)

    // ---- v3 names, kept for the screens that use them
    val micLive: Color get() = grass
    val cameraLive: Color get() = sky
    val sensorOff: Color get() = textMuted
    val stripShade: Color get() = Color.Transparent
    val chip: Color get() = glass1
    val privacyPill: Color get() = glass1
    val dock: Color get() = glass1
    val dockEdge: Color get() = Color.Transparent
    val dockActive: Color get() = glass2
    val tile: Color get() = glass1
    /** The press's glass step (glass-1 to glass-2): what lies over a pressed surface. */
    val pressLight: Color get() = p.glass2.copy(alpha = p.glass2.alpha - p.glass1.alpha)
    val disc: Color get() = Color.Transparent
    val stale: Color get() = textMuted
    val onSheet: Color get() = text
    val onSheetQuiet: Color get() = textMuted
    val control: Color get() = glass1
    val controlOn: Color get() = glass3
    val pressDark: Color get() = pressLight
    val banner: Color get() = solid(glass2)
    val bannerBehind: Color get() = solid(glass1)
    val babyCard = Color(0xFF352F5A)
    val babyCircle = baby.copy(alpha = 0.22f)
    val confirm: Color get() = solid(glass2)
    val quietOnDark: Color get() = glass1
    /** Row 15.4 (O11): someone else is acting on the box. The calm info blue laid over the banner's glass, its own colour,
     *  never a ringing timer's amber; paper words on it, a sky glyph and Stop as the one yellow action. */
    val remote: Color get() = remoteCard(p)
    val onRemote: Color get() = text
    val remoteGlyph: Color get() = sky
    val offline: Color get() = solid(glass2)
}

/** How much of the info blue tints the remote notice's glass (row 15.4, O11). */
internal const val REMOTE_TINT = 0.24f

/** The remote notice's card in palette [p]: [OsColor.info] at [REMOTE_TINT] over solid glass-2 (the banner's glass). */
internal fun remoteCard(p: OsPalette): Color = OsColor.info.copy(alpha = REMOTE_TINT).compositeOver(p.glass2.compositeOver(p.ground))

/** The type scale (tokens.json type.groups) in the theme's text colour; one set a theme, built once. */
internal class OsTypeSet(private val p: OsPalette) {
    private fun sans(size: Int, line: Int, weight: Int, spacing: Float = 0f, color: Color = p.text) =
        TextStyle(fontFamily = SansFamily, fontWeight = FontWeight(weight), fontSize = size.sp, lineHeight = line.sp, color = color,
            letterSpacing = spacing.em)
    private fun mono(size: Int, line: Int, weight: Int, spacing: Float = 0f, family: FontFamily = MonoFamily) =
        TextStyle(fontFamily = family, fontWeight = FontWeight(weight), fontSize = size.sp, lineHeight = line.sp, color = p.text,
            letterSpacing = spacing.em, fontFeatureSettings = TABULAR)

    val displayXl = sans(120, 120, 200, -0.03f)
    val display = sans(56, 60, 300, -0.02f)
    val title = sans(32, 38, 600, -0.01f)
    val body = sans(22, 30, 400)
    val label = sans(22, 28, 600)
    val caption = sans(17, 22, 400, 0.01f, p.textMuted)
    val numericXl = mono(96, 96, 300, -0.04f)
    val numeric = mono(40, 44, 400)
    /** The strip's clock, a chip's time and a slider's value: label-sized numbers. */
    val numericS = mono(22, 28, 500)
}

private const val TABULAR = "tnum"

/** The type, by token name, then the v3 names mapped onto the scale. Nothing on the box under 17 (read from across the room). */
internal object OsType {
    private val day = OsTypeSet(OsPalette.DAY)
    private val night = OsTypeSet(OsPalette.NIGHT)
    private val s: OsTypeSet get() = if (OsTheme.palette === OsPalette.NIGHT) night else day

    val displayXl: TextStyle get() = s.displayXl
    val display: TextStyle get() = s.display
    val title: TextStyle get() = s.title
    val body: TextStyle get() = s.body
    val label: TextStyle get() = s.label
    val caption: TextStyle get() = s.caption
    val numericXl: TextStyle get() = s.numericXl
    val numeric: TextStyle get() = s.numeric
    val numericS: TextStyle get() = s.numericS

    // ---- v3 names
    val stripTime: TextStyle get() = numericS
    val stripText: TextStyle get() = label.copy(color = OsColor.textMuted)
    val stripStatus: TextStyle get() = caption
    val tileTitle: TextStyle get() = label
    val tileLine: TextStyle get() = caption
    val appTitle: TextStyle get() = title
    val timerValue: TextStyle get() = numeric
    val dockLabel: TextStyle get() = caption
    val bannerTitle: TextStyle get() = label
    val bannerBody: TextStyle get() = caption
    val qsLabel: TextStyle get() = label
    val qsValue: TextStyle get() = numericS
    val chip: TextStyle get() = label
    val confirm: TextStyle get() = title
    val notice: TextStyle get() = label
    val buttonSmall: TextStyle get() = label
}

/** Spacing (tokens.json spacing), then the v3 4/8 names. */
internal object OsSpace {
    /** Icon to its label. */
    val space1 = 4.dp
    /** Inside chips; between a title and its second line. */
    val space2 = 8.dp
    /** Inside tiles and rows. */
    val space3 = 16.dp
    /** Between tiles; inside sheets. */
    val space4 = 24.dp
    /** The screen's gutter. */
    val space5 = 32.dp
    /** Between groups; above a screen's title. */
    val space6 = 48.dp
    /** The smallest touch target. */
    val space7 = 72.dp

    val s4 = space1
    val s8 = space2
    val s12 = 12.dp
    val s16 = space3
    val s24 = space4
    val s32 = space5
    val s48 = space6
}

/** Corner radii (tokens.json radius), then the v3 names. */
internal object OsRadius {
    val radiusS = 14.dp
    val radiusM = 24.dp
    val radiusL = 36.dp
    val medium = radiusS
    val large = radiusM
}

internal object OsShape {
    /** Chips, the gate's keys. */
    val radiusS = RoundedCornerShape(OsRadius.radiusS)
    /** Tiles and app cards. */
    val radiusM = RoundedCornerShape(OsRadius.radiusM)
    /** Sheets and the gate card. */
    val radiusL = RoundedCornerShape(OsRadius.radiusL)
    /** Pills, dots and switches. */
    val pill = RoundedCornerShape(percent = 50)
    val medium = radiusS
    val large = radiusM
}

/** No shadows: depth is the glass layers. Kept at zero for the code that still names an elevation. */
@Deprecated("Depth comes from the glass layers; no shadows.")
internal object OsElevation {
    val raised = 0.dp
    val overlay = 0.dp
}

/**
 * The frame on the Portal's 1280 x 800 (dp): the status strip (40) on top, the dock (88) at the bottom, the safe margin,
 * and the home's tiles right of Bob, three to a row at most: tiles of 184, a space-4 apart, ending at the margin.
 */
internal object OsLayout {
    const val WIDTH = BobLayout.REF_W
    const val HEIGHT = BobLayout.REF_H
    const val MARGIN = BobLayout.MARGIN
    const val STRIP_H = 40
    const val DOCK_H = BobLayout.DOCK_H.toInt()
    /** A dock button: the smallest target, square. */
    const val DOCK_BUTTON = 72
    /** The smallest touch target anywhere (space-7). */
    const val TARGET = 72
    /** A chip's height (dp), and a field drawn as one: a little under [TARGET], its row's gap making up the rest. */
    const val CHIP_H = 56
    const val GRID_COLS = 3
    const val GRID_ROWS = 3
    const val GRID_GAP = 24
    const val TILE_W = 184
    const val TILE_H = 184
    const val GRID_RIGHT = WIDTH - MARGIN
    const val GRID_LEFT = GRID_RIGHT - GRID_COLS * TILE_W - (GRID_COLS - 1) * GRID_GAP
    /** The grid's top: a group's space (space-6) under the strip. */
    const val GRID_INSET = 48
    const val GRID_TOP = STRIP_H + GRID_INSET
    const val GRID_BOTTOM = GRID_TOP + GRID_ROWS * TILE_H + (GRID_ROWS - 1) * GRID_GAP
    /** The Camera's shutter: one big round button, a child's whole hand. */
    const val SHUTTER = 168
    /** A glyph on a big button (the shutter, the Gallery's actions). */
    const val ICON_BIG = 56
    /** The Gallery's grid: square photos the size of a home tile, the same gap. */
    const val PHOTO = TILE_W
    /** A big friendly tile (the Games app's): two home tiles and their gap, square, for a small hand from the floor. */
    const val TILE_BIG = 2 * TILE_W + GRID_GAP
    /** A banner: as wide as v2's caption column (960), centred, its top 8 under the strip. */
    const val BANNER_W = CAPTION_W
    const val BANNER_TOP = STRIP_H + 8
    /** Quick settings: the safe width, hanging from the top edge. */
    const val SHEET_W = WIDTH - 2 * MARGIN

    /** A grid tile's left edge (dp) in column [col], and its top in row [row]. */
    fun tileX(col: Int): Int = GRID_LEFT + col * (TILE_W + GRID_GAP)
    fun tileY(row: Int): Int = GRID_TOP + row * (TILE_H + GRID_GAP)
}

/** The design system's one ease-out curve (0.2, 0, 0, 1). */
internal val EaseOut = CubicBezierEasing(0.2f, 0f, 0f, 1f)

/**
 * Motion (motion.md): the interface moves briefly, on springs or the one ease-out curve, never linear; Bob carries the
 * personality. Under reduced motion every transition is [fade].
 */
internal object OsMotion {
    const val PRESS_MS = 90
    const val QUICK_MS = 160
    const val SHEET_OUT_MS = 220
    const val FADE_MS = 200

    /** How far a pressed control gives. */
    const val PRESS_SCALE = 0.97f

    /** motion-press: a tile, key or chip pressing in. */
    fun <T> pressIn(): TweenSpec<T> = tween(PRESS_MS, easing = EaseOut)
    /** motion-release: back to rest. */
    fun <T> release(): SpringSpec<T> = spring(dampingRatio = 0.7f, stiffness = 800f)
    /** motion-quick: chips, switches, a value changing. */
    fun <T> quick(): TweenSpec<T> = tween(QUICK_MS, easing = EaseOut)
    /** motion-standard: opening an app, a tile moving. */
    fun <T> standard(threshold: T? = null): SpringSpec<T> = spring(dampingRatio = 0.85f, stiffness = 400f, visibilityThreshold = threshold)
    /** motion-fade: content swaps; the only motion with reduced motion on. */
    fun <T> fade(): FiniteAnimationSpec<T> = tween(FADE_MS)

    // ---- v3 names
    /** The release spring (a press's way back); [pressIn] is its way in. */
    fun <T> press(): SpringSpec<T> = release()
    fun <T> surface(threshold: T? = null): SpringSpec<T> = standard(threshold)
    fun <T> banner(threshold: T? = null): SpringSpec<T> = standard(threshold)
    /** A surface's way out (a sheet, a card): quick, on the ease-out curve, never a bounce; a sheet comes in on [surface] (row 32.1). */
    fun <T> exit(): FiniteAnimationSpec<T> = tween(SHEET_OUT_MS, easing = EaseOut)
}

/**
 * Bob's apps (rows 39.x: Draw, Calm, Clock): the few looks the shell's tokens above do not have yet, named here so a new
 * design system swaps them in one place. Colours come from Bob's palette and the alert tones wherever they can.
 */
internal object OsApps {
    /**
     * Draw's paints: eight big, bright colours a 4-year-old tells apart, on the paper page. The last is cocoa (trees, hair,
     * a dog), the one colour outside Bob's palette: ink, the dark one a page needs, vanished into the ground as a button.
     */
    val paints: List<Color> = listOf(Bob.coral, OsColor.timer, Bob.yellow, OsColor.micLive, Bob.grass, OsColor.info, OsColor.baby,
        Color(0xFF8B5E3C))
    /** Draw's page. */
    val page = Bob.paper
    /** Draw's one big brush (its stroke width) and a paint's round button. */
    val brush = 28.dp
    val swatch = 72.dp
    /** A round icon button in an app (undo, clear, add, remove) and its glyph. */
    val iconButton = 72.dp
    val icon = 40.dp
    /** The ring round the paint in use. */
    val swatchRing = 6.dp
    val swatchRingColor = Bob.paper
    /** Draw's own Bob, when "Show Bob" calls him over the page, and how long he cheers before the page comes back. */
    val drawBob = 420.dp
    const val CHEER_MS = 2_400
    /** Calm's Bob at rest (he grows by Calm.GROW from it, never past his own pixels) and his soft circle behind him. */
    val calmBob = 400.dp
    val calmCircle = Bob.sky.copy(alpha = 0.16f)
    /** Calm's breath words, read from the sofa. */
    val calmWords: TextStyle get() = TextStyle(fontFamily = SansFamily, fontWeight = FontWeight(300), fontSize = 52.sp, lineHeight = 60.sp,
        color = OsColor.text, letterSpacing = (-0.02).em)
    /** Clock: the face, its dial, ticks and hands, and the big digits beside it. */
    val clockFace = 400.dp
    val clockDial = Bob.paper.copy(alpha = 0.08f)
    val clockTick = Bob.sky
    val hourHand = 14.dp
    val minuteHand = 10.dp
    val secondHand = 4.dp
    val handColor = Bob.paper
    val secondColor = OsColor.timer
    val clockDigits: TextStyle get() = OsType.numericXl.copy(fontSize = 120.sp, lineHeight = 120.sp)
    /** A world clock's time on its row. */
    val worldTime: TextStyle get() = OsType.numeric.copy(fontSize = 48.sp, lineHeight = 52.sp)
    /** Weather: today's picture, a next day's picture (and the umbrella), the day name's column and the next days' glass. */
    val weatherToday = 240.dp
    val weatherSmall = 96.dp
    val weatherDayName = 96.dp
    val weatherCard: Color get() = OsColor.glass1
    /** Weather's picture colours: a yellow sun (and a storm's bolt), paper clouds and snow, sky rain, a coral umbrella. */
    val weatherSun = Bob.yellow
    val weatherCloud = Bob.paper
    val weatherRain = Bob.sky
    val weatherUmbrella = Bob.coral
    val weatherHandle = Bob.paper
    /** Weather's temperature now, read from the sofa; and Bob when he cannot see the sky. */
    val weatherNow: TextStyle get() = OsType.numericXl
    val weatherBob = 320.dp
    /** The small, still Bob in the corner of a picture he found (row 42.1). */
    val pictureBob = 120.dp
    /** Tasks: a task card's glyph (beside the title) and its due chip's glyph. */
    val taskGlyph = 32.dp
    val dueGlyph = 24.dp
}
