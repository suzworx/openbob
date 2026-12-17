package `fun`.openbob.box.ui

import android.content.res.Resources
import androidx.annotation.DrawableRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.imageResource
import `fun`.openbob.box.R

/**
 * One cut-out of the owner's art (res/drawable-nodpi/rig_*.png, never redrawn), at its rest place on the rig's 480 x 480
 * canvas in art px, and the point it turns about. The parts are apps/cardputer/assets/bob/rig at the masters' 480 px
 * scale (head, belly and the arms as cut by apps/cardputer/scripts/bob_rig_build.py); the places are that build's own
 * (rig.json holds them at 0.41: RigTableTest checks every one). Put together at rest they are exactly
 * apps/cardputer/assets/bob/static, eyes included: rig_eye_l/rig_eye_r are the painted eyes the static poses carry
 * (bob_rig_build.static_eyes, the helper original's eyes on the visor), cut out with their own soft edge.
 */
internal enum class Part(@param:DrawableRes val res: Int, val x: Int, val y: Int, val w: Int, val h: Int, val pivotX: Float, val pivotY: Float,
    val front: Boolean = false) {
    FOOT_L(R.drawable.rig_foot_l, 122, 414, 99, 59, 171f, 438f),
    FOOT_R(R.drawable.rig_foot_r, 259, 414, 103, 59, 310f, 438f),
    BELLY(R.drawable.rig_belly, 86, 211, 309, 223, 240f, 428f),
    /** The head shell turns about the seam (the visor, eyes and button ride it). */
    HEAD(R.drawable.rig_head, 89, 27, 302, 251, 240f, 257f),
    VISOR(R.drawable.rig_visor, 160, 91, 159, 69, 238f, 124f),
    EYE_L(R.drawable.rig_eye_l, 184, 116, 30, 29, 198.17f, 130.04f),
    EYE_R(R.drawable.rig_eye_r, 263, 104, 29, 30, 276.74f, 118.28f),
    /** Turns about its base. */
    BUTTON(R.drawable.rig_button, 163, 6, 117, 36, 225f, 35f),
    // Arms turn about the shoulder; each sits where its own pose put it on the one body.
    ARM_L_DOWN(R.drawable.rig_arm_l_down, 19, 221, 104, 141, 99f, 250f),
    ARM_R_WAVE(R.drawable.rig_arm_r_wave, 362, 87, 106, 150, 380f, 214f),
    ARM_L_EAR(R.drawable.rig_arm_l_ear, 30, 129, 71, 138, 87f, 246f, front = true),
    ARM_R_DOWN(R.drawable.rig_arm_r_down, 373, 201, 91, 138, 397f, 216f),
    ARM_L_CHIN(R.drawable.rig_arm_l_chin, 55, 136, 127, 150, 122f, 262f, front = true),
    ARM_R_DOWN2(R.drawable.rig_arm_r_down2, 386, 227, 67, 137, 401f, 244f),
    ARM_L_UP(R.drawable.rig_arm_l_up, -6, 113, 118, 137, 94f, 222f),
    ARM_R_UP(R.drawable.rig_arm_r_up, 369, 108, 105, 143, 386f, 224f);

    /** The pivot as a fraction of the part's own box (a graphicsLayer's transformOrigin). */
    val originX: Float get() = (pivotX - x) / w
    val originY: Float get() = (pivotY - y) / h

    /** +1 when turning clockwise swings the hand toward the body's middle, -1 when anticlockwise does. */
    val tuck: Float
        get() {
            val handBelow = y + h / 2f > pivotY
            val leftSide = pivotX < Rig.BODY_X
            return if (handBelow == leftSide) -1f else 1f
        }
}

/**
 * The arm pairs Bob may wear: the four pose pairs of the owner's art and the rest pair (both arms down), the only pairs
 * whose lighting matches. Never a flipped arm: left and right are their own cuts.
 */
internal enum class Arms(val left: Part, val right: Part) {
    REST(Part.ARM_L_DOWN, Part.ARM_R_DOWN),
    WAVE(Part.ARM_L_DOWN, Part.ARM_R_WAVE),
    EAR(Part.ARM_L_EAR, Part.ARM_R_DOWN),
    CHIN(Part.ARM_L_CHIN, Part.ARM_R_DOWN2),
    UP(Part.ARM_L_UP, Part.ARM_R_UP),
}

/** The rig's numbers that are not one part's. */
internal object Rig {
    const val CANVAS = 480
    /** The body's centre column, the feet's lowest row and the line his ground shadow sits on. */
    const val BODY_X = 240
    const val TOP_Y = 6
    const val FEET_Y = 471
    const val STAGE_Y = 476
    /** The root breathes, squashes and leans about the top of the feet: they stay planted. */
    const val ROOT_PIVOT_Y = 440f
    /** The backflip turns the whole figure about its middle. */
    const val FLIP_PIVOT_Y = 250f
    /**
     * How far each painted eye can move and stay 2 px inside the visor's glass (measured on rig_visor.png): the gaze
     * never asks for more than [GAZE_X] x [GAZE_Y].
     */
    const val EYE_ROOM_X = 12f
    const val EYE_ROOM_Y = 6f
    const val GAZE_X = 9f
    const val GAZE_Y = 4f
    /** His body's box on the canvas, art px: the belly's sides, the button's top, the feet's bottom (a tap target). */
    val BODY_LEFT = Part.BELLY.x.toFloat()
    val BODY_RIGHT = (Part.BELLY.x + Part.BELLY.w).toFloat()
    val BODY_TOP = Part.BUTTON.y.toFloat()
    val BODY_BOTTOM = (Part.FOOT_L.y + Part.FOOT_L.h).toFloat()
    /** The middle between his painted eyes, art px: where he looks from. */
    val EYES_X = (Part.EYE_L.pivotX + Part.EYE_R.pivotX) / 2f
    val EYES_Y = (Part.EYE_L.pivotY + Part.EYE_R.pivotY) / 2f

    /**
     * Whether canvas point ([x], [y]) is on him, within [margin] art px: the head shell (an ellipse in its box), the belly,
     * the feet or the button. A finger there pokes him; anywhere else he only watches it.
     */
    fun onBody(x: Float, y: Float, margin: Float = 12f): Boolean {
        val head = Part.HEAD
        val hx = (x - head.x - head.w / 2f) / (head.w / 2f + margin)
        val hy = (y - head.y - head.h / 2f) / (head.h / 2f + margin)
        if (hx * hx + hy * hy <= 1f) return true
        if (x >= Part.BELLY.x - margin && x <= Part.BELLY.x + Part.BELLY.w + margin && y >= Part.BELLY.y && y <= Part.BELLY.y + Part.BELLY.h) return true
        if (x >= Part.FOOT_L.x - margin && x <= Part.FOOT_R.x + Part.FOOT_R.w + margin && y >= Part.FOOT_L.y && y <= BODY_BOTTOM + margin) return true
        return x >= Part.BUTTON.x - margin && x <= Part.BUTTON.x + Part.BUTTON.w + margin && y >= BODY_TOP - margin && y <= Part.BUTTON.y + Part.BUTTON.h
    }
}

/** Every part's image, in [Part] order (a JVM test passes stand-ins: it composes the stage and never draws it). */
@Stable
internal class RigArt(private val images: Array<ImageBitmap>) {
    /** Every part, decoded once at its own pixels (drawable-nodpi: never scaled) and uploaded before the first frame. */
    constructor(res: Resources) : this(Part.entries.map { ImageBitmap.imageResource(res, it.res) }.toTypedArray()) {
        for (image in images) {
            // Mipmaps keep the clay grain and the weave clean when Bob is drawn smaller (beside a card, on a sheet).
            image.asAndroidBitmap().setHasMipMap(true)
            image.prepareToDraw()
        }
    }

    operator fun get(part: Part): ImageBitmap = images[part.ordinal]
}

@Composable
internal fun rememberRigArt(): RigArt {
    val res = LocalResources.current
    return remember(res) { RigArt(res) }
}
