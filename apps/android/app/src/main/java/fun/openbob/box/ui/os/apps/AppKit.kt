package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.BobDirector
import `fun`.openbob.box.ui.Rig
import `fun`.openbob.box.ui.RigPose
import `fun`.openbob.box.ui.drawRig
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.components.pressAmount
import `fun`.openbob.box.ui.os.components.pressScale
import `fun`.openbob.box.ui.os.components.pressTint
import `fun`.openbob.box.ui.rememberRigArt
import `fun`.openbob.box.ui.rigHeart
import `fun`.openbob.box.ui.os.OsApps

/*
 * What Bob's own apps (Draw, Calm, Clock) share: their glyphs (Lucide, ISC, as OsIcons builds them), a round icon button,
 * and Bob drawn inside an app from the same cut-outs as the stage (never redrawn), posed by the app.
 */

internal object AppIcons {
    val palette = OsIcons.icon("palette",
        "M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z",
        "M14 6.5a.5.5 0 1 1-1 0a.5.5 0 1 1 1 0", "M18 10.5a.5.5 0 1 1-1 0a.5.5 0 1 1 1 0", "M7 12.5a.5.5 0 1 1-1 0a.5.5 0 1 1 1 0",
        "M9 7.5a.5.5 0 1 1-1 0a.5.5 0 1 1 1 0")
    val wind = OsIcons.icon("wind", "M12.8 19.6A2 2 0 1 0 14 16H2", "M17.5 8a2.5 2.5 0 1 1 2 4H2", "M9.8 4.4A2 2 0 1 1 11 8H2")
    val clock = OsIcons.icon("clock", "M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0", "M12 6v6l4 2")
    val undo = OsIcons.icon("undo-2", "M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11")
    val trash = OsIcons.icon("trash-2", "M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2")
    val plus = OsIcons.icon("plus", "M5 12h14", "M12 5v14")
    // Stories' pictures (row 39.10).
    val book = OsIcons.icon("book-open", "M12 7v14",
        "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z")
    val rocket = OsIcons.icon("rocket", "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z",
        "m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z",
        "M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0", "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5")
    val crown = OsIcons.icon("crown",
        "M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z",
        "M5 21h14")
    val truck = OsIcons.icon("truck", "M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2", "M15 18H9",
        "M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14",
        "M19 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0", "M9 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0")
    val cloudSun = OsIcons.icon("cloud-sun", "M12 2v2", "m4.93 4.93 1.41 1.41", "M20 12h2", "m19.07 4.93-1.41 1.41",
        "M15.947 12.65a4 4 0 0 0-5.925-4.128", "M13 22H7a5 5 0 1 1 4.9-6H13a3 3 0 0 1 0 6Z")
    val minus = OsIcons.icon("minus", "M5 12h14")
}

/** A round icon button (at least the shell's touch target), quiet glass on the ground; it gives under the finger. */
@Composable
internal fun RoundIconButton(icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val interaction = remember { MutableInteractionSource() }
    val press = pressAmount(interaction)
    Box(modifier
        .pressScale(press)
        .size(OsApps.iconButton)
        .clip(OsShape.pill)
        .background(OsColor.chip)
        .pressTint(press, OsColor.pressLight)
        .clickable(interaction, indication = null, enabled = enabled, role = Role.Button, onClickLabel = label, onClick = onClick),
        contentAlignment = Alignment.Center) {
        Icon(icon, label, tint = if (enabled) Bob.paper else OsColor.sensorOff, modifier = Modifier.size(OsApps.icon))
    }
}

/**
 * Bob inside an app, [size] square, from the stage's own parts and drawing ([drawRig]); [pose] sets his channels for the
 * moment ms since he appeared. While [moving] a frame clock redraws him (his canvas only, never a recomposition); in a
 * preview, or still, he holds the pose at 0. He is never drawn past his own pixels: keep [size] times any growth under
 * the rig's 480.
 */
@Composable
internal fun AppBob(size: Dp, moving: Boolean, modifier: Modifier = Modifier, pose: RigPose.(ms: Long) -> Unit) {
    val art = rememberRigArt()
    val heart = remember { rigHeart() }
    val clock = remember { mutableLongStateOf(0L) }
    val still = !moving || LocalInspectionMode.current
    LaunchedEffect(still) {
        if (still) return@LaunchedEffect
        val start = withFrameMillis { it }
        while (true) withFrameMillis { clock.longValue = it - start }
    }
    Spacer(modifier.size(size).drawBehind {
        val p = RigPose().apply { pose(clock.longValue) }
        val k = this.size.minDimension / Rig.CANVAS
        scale(k, k, pivot = Offset.Zero) { drawRig(p, art, heart) }
    })
}

/** His happy eyes (the director's: lids part-closed and lifted, `^ ^`), at [k] 0..1. */
internal fun RigPose.happy(k: Float = 1f) {
    eyeLOpen = 1f - BobDirector.HAPPY * k
    eyeROpen = eyeLOpen
    eyeY -= BobDirector.HAPPY_LIFT * k
}
