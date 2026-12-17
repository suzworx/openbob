package `fun`.openbob.box.ui

import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.translate
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.OsModel
import kotlin.math.cos
import kotlin.math.sin

/**
 * What Bob wears or holds to show a state on his body (plan section 32.3, D19), one at a time: the rig's one prop slot.
 * A prop is procedural (never a redraw of Bob) and drawn in the rig's art px, in the layer it belongs to: [behindHead]
 * before the head shell (it rides his head turn, hidden where the shell covers it), [onHead] after the head (in front).
 * A new prop adds an entry and its drawing here; [RigPose.prop] and [RigPose.propA] carry it, [BobDirector.prop] fades
 * it in and out.
 */
internal enum class Prop {
    NONE,
    /** Mic off: fluffy coral earmuffs over his ears, so a child can see he can't hear. */
    EARMUFFS,
    /** Do not disturb: a little sleepy crescent moon floating by his head at 1 o'clock, so it reads "shh, resting". */
    MOON,
    /**
     * Silent: a gentle "shh", his thoughtful hand raised with one finger at the visor's lower edge (the mouth), held calm.
     * The arms wear it ([BobDirector.want], [Shh]): the finger is a cut of that hand's own clay, never a redraw.
     */
    SHH,
    /**
     * Camera on: a tiny clay camera floating at his 11 o'clock with a soft coral "on" dot, so anyone in the room can
     * tell at a glance that it is on. Honest, not spooky: its lens has a catch-light and it leans in toward him.
     */
    CAMERA,
}

/**
 * The one prop Bob OS's state puts on him (plan 32.3, D19), the stronger state winning: mic off (privacy too) the earmuffs,
 * then Silent's shh, then do not disturb's moon, then the camera while its session is live ([cameraLive], Live.cameraOn:
 * the camera toggle alone only allows it). Offline is not a prop: the droop is his pose (Act.OFFLINE), so a prop rides
 * on a drooping Bob and the two never fight. Push to talk is not a prop either ([pushToTalkFor]: his button's glow).
 */
internal fun propFor(os: OsModel, cameraLive: Boolean): Prop = when {
    !os.micOn -> Prop.EARMUFFS
    os.mode == Mode.SILENT -> Prop.SHH
    os.dnd -> Prop.MOON
    cameraLive && os.cameraOn -> Prop.CAMERA
    else -> Prop.NONE
}

/** The mode is Push to talk: his top button glows ([BobDirector.pushToTalk]), whatever prop he wears. */
internal fun pushToTalkFor(os: OsModel): Boolean = os.mode == Mode.PUSH_TO_TALK

/** The prop's part behind the head shell, alpha [a]. */
internal fun DrawScope.propBehindHead(prop: Prop, a: Float) {
    if (a <= 0f) return
    when (prop) {
        Prop.EARMUFFS -> drawArc(MUFF_SHADE, 180f, 180f, false, BAND_TOP_LEFT, BAND_SIZE, alpha = a,
            style = Stroke(width = BAND_W, cap = StrokeCap.Round))
        Prop.MOON, Prop.SHH, Prop.CAMERA, Prop.NONE -> Unit
    }
}

/** The prop's part in front of the head, alpha [a]. */
internal fun DrawScope.propOnHead(prop: Prop, a: Float) {
    if (a <= 0f) return
    when (prop) {
        // Fading, the poms are one layer, so the puffs' overlaps never show through.
        Prop.EARMUFFS -> faded(a) { for (c in Earmuffs.CUPS) muff(c) }
        Prop.MOON -> faded(a) { moon() }
        Prop.CAMERA -> faded(a) { camera() }
        Prop.SHH, Prop.NONE -> Unit
    }
}

/** The shh's finger, in the [Shh.ARM] cut's own px (drawn in its turn, so it rides the hand), alpha [a]. */
internal fun DrawScope.shhFinger(arm: ImageBitmap, a: Float) {
    if (a <= 0f) return
    // The clay comes from the hand just below the finger ([Shh.FROM]), so its grain and light are the cut's own.
    val brush = fingerClay?.takeIf { it.first === arm }?.second ?: ShaderBrush(ImageShader(arm)).also { fingerClay = arm to it }
    val f = Shh.FINGER
    translate(-Shh.FROM.x, -Shh.FROM.y) {
        drawRoundRect(brush, Offset(f.left + Shh.FROM.x, f.top + Shh.FROM.y), f.size, CornerRadius(f.width / 2), alpha = a)
    }
}

/** The finger's clay brush, made once per arm image (the frame allocates nothing). */
private var fingerClay: Pair<ImageBitmap, ShaderBrush>? = null

/** One earmuff: a fluffy coral pom (a scalloped edge of little puffs), a shade under it and a soft light on top. */
private fun DrawScope.muff(c: Offset, a: Float = 1f) {
    puffs(c, Offset(0f, SHADE_DROP), MUFF_SHADE, a)
    puffs(c, Offset.Zero, Bob.coral, a)
    drawOval(Bob.paper, Offset(c.x - Earmuffs.CUP_RX * 0.5f, c.y - Earmuffs.CUP_RY * 0.62f), Size(Earmuffs.CUP_RX * 0.62f, Earmuffs.CUP_RY * 0.42f),
        alpha = a * 0.4f)
}

/** The moon: a soft butter crescent, its bulge towards him, with a closed sleepy eye and a dot of blush. */
private fun DrawScope.moon() {
    val c = Moon.C
    drawPath(Moon.crescent, Bob.moon)
    // The closed eye: a small smile-shaped lid on the crescent's thick middle, and the blush just under it.
    drawArc(Bob.ink, 20f, 140f, false, Offset(c.x + Moon.EYE.x - 6f, c.y + Moon.EYE.y - 6f), Size(12f, 10f),
        style = Stroke(width = 3f, cap = StrokeCap.Round))
    drawCircle(Bob.coral, 4.5f, Offset(c.x + Moon.EYE.x - 3f, c.y + Moon.EYE.y + 10f), alpha = 0.7f)
}

/** The camera: an ivory clay body with a little viewfinder bump, a sky-ringed lens with a catch-light, a coral dot. */
private fun DrawScope.camera() {
    val c = Camera.C
    rotate(Camera.DEG, c) {
        val b = Camera.BODY.translate(c)
        val bump = Camera.BUMP.translate(c)
        // A shade under the clay (like the poms'), then the body and its bump as one soft shape.
        drawRoundRect(Bob.slate, bump.topLeft + Offset(0f, SHADE_DROP), bump.size, CornerRadius(6f))
        drawRoundRect(Bob.slate, b.topLeft + Offset(0f, SHADE_DROP), b.size, CornerRadius(Camera.CORNER))
        drawRoundRect(Bob.paper, bump.topLeft, bump.size, CornerRadius(6f))
        drawRoundRect(Bob.paper, b.topLeft, b.size, CornerRadius(Camera.CORNER))
        val lens = c + Camera.LENS
        drawCircle(Bob.sky, Camera.LENS_R, lens)
        drawCircle(Bob.ink, Camera.LENS_R - 5f, lens)
        drawCircle(Bob.paper, 3.5f, lens + Offset(-4f, -4f), alpha = 0.9f)
        // The "on" dot: coral with a soft glow, top right.
        val dot = c + Camera.DOT
        drawCircle(Bob.coral, 8f, dot, alpha = 0.3f)
        drawCircle(Bob.coral, 4.5f, dot)
    }
}

/** [body] at alpha [a], through one layer while it is not opaque. */
private inline fun DrawScope.faded(a: Float, body: DrawScope.() -> Unit) {
    if (a >= 1f) return body()
    val canvas = drawContext.canvas
    canvas.saveLayer(Rect(Offset.Zero, size), Paint().apply { alpha = a })
    body()
    canvas.restore()
}

private fun DrawScope.puffs(c: Offset, by: Offset, color: Color, a: Float) {
    val rx = Earmuffs.CUP_RX - PUFF_R
    val ry = Earmuffs.CUP_RY - PUFF_R
    drawOval(color, Offset(c.x + by.x - rx, c.y + by.y - ry), Size(rx * 2, ry * 2), alpha = a)
    for (k in 0 until PUFFS) {
        val t = 2.0 * Math.PI * k / PUFFS
        drawCircle(color, PUFF_R, Offset(c.x + by.x + rx * cos(t).toFloat(), c.y + by.y + ry * sin(t).toFloat()), alpha = a)
    }
}

/** The earmuffs' place on the rig (art px): one cup over each side of the head shell at the visor's lower edge. */
internal object Earmuffs {
    /** The head shell's outer edge at [CUP_Y] is x 93 (left) and 379 (right), measured on rig_head.png. */
    const val CUP_Y = 166f
    const val CUP_RX = 28f
    const val CUP_RY = 36f
    val CUPS = listOf(Offset(96f, CUP_Y), Offset(377f, CUP_Y))
}

/** The moon's place on the rig (art px): floating at his 1 o'clock, clear of the head shell and the visor. */
internal object Moon {
    val C = Offset(414f, 56f)
    const val R = 36f
    /** The bite out of the full disc that leaves the crescent: up and away from him. */
    private val CUT = Offset(18f, -14f)
    private const val CUT_R = 30f
    /** The eye, from [C], on the crescent's thick middle (towards him and down). */
    val EYE = Offset(-18f, 9f)

    val crescent: Path by lazy {
        val disc = Path().apply { addOval(Rect(C, R)) }
        val bite = Path().apply { addOval(Rect(C + CUT, CUT_R)) }
        Path.combine(PathOperation.Difference, disc, bite)
    }
}

/** The camera's place on the rig (art px): floating at his 11 o'clock (the moon's mirror), clear of the shell and visor. */
internal object Camera {
    val C = Offset(62f, 62f)
    /** Leaning in toward him, a little. */
    const val DEG = 10f
    /** The body and its viewfinder bump, from [C]. */
    val BODY = Rect(-30f, -18f, 30f, 22f)
    val BUMP = Rect(-20f, -26f, -4f, -14f)
    const val CORNER = 12f
    val LENS = Offset(-2f, 3f)
    const val LENS_R = 14f
    val DOT = Offset(20f, -9f)

    /** Everything it draws, from [C] before the lean. */
    val BOUNDS: Rect get() = BODY.copy(top = BUMP.top, bottom = BODY.bottom + SHADE_DROP)
}

/** The shh's place on the rig: the thoughtful hand turned up to the visor, a finger raised from it. */
internal object Shh {
    val ARM = Part.ARM_L_CHIN
    /** The hand's extra turn (clockwise) once up: the finger then sits on the visor's lower-left edge, under his eye. */
    const val DEG = 8f
    /** The finger, in [ARM]'s own px: upright in the cut, it leans a little toward his middle once the hand turns. */
    val FINGER = Rect(106.5f, 3f, 119.5f, 36f)
    /** Where its clay comes from: the hand this far below and in from the finger. */
    val FROM = Offset(3f, 24f)
}

private const val PUFFS = 12
private const val PUFF_R = 9f
private const val SHADE_DROP = 3f
private const val BAND_W = 9f
/** The band: an arc over the top of the head shell, its ends in the cups' tops. */
private val BAND_TOP_LEFT = Offset(84f, 14f)
private val BAND_SIZE = Size(306f, 316f)
private val MUFF_SHADE = Bob.coralShade
