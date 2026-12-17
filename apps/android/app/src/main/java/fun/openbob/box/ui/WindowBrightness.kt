package `fun`.openbob.box.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalContext
import `fun`.openbob.box.NightCalm

/**
 * Holds the window's backlight at [NightCalm.brightness]. Only the window can turn an LCD backlight down:
 * a dark scrim over the screen would leave it glowing. [blank] (the control channel's screen off) takes it to the
 * panel's lowest; the screen stays on even then (ForegroundGuardTest). [own] is the brightness set in quick settings
 * (0..100). Runs again only when one of its inputs changes.
 */
@Composable
fun WindowBrightness(calm: Boolean, dnd: Boolean, resting: Boolean, blank: Boolean, own: Int? = null, dawn: Boolean = false,
    idle: Boolean = false) {
    val activity = LocalContext.current.activity() ?: return
    SideEffect {
        val target = NightCalm.brightness(calm, dnd, resting, systemBrightness(activity), blank, own?.let { it / 100f }, dawn, idle)
        val window = activity.window
        val attrs = window.attributes
        if (attrs.screenBrightness != target) {
            attrs.screenBrightness = target
            window.attributes = attrs
        }
    }
}

/** The person's own brightness, 0..1 (Settings.System holds 0..255). */
internal fun systemBrightness(context: Context): Float =
    Settings.System.getInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 255).coerceIn(0, 255) / 255f

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}
