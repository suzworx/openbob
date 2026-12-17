package `fun`.openbob.box

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.util.Log

/**
 * The way out while Bob is the home screen: the Portal's own Settings, where Debug > ADB lives (Meta's Settings app,
 * not Android's). Any other tablet gets its system Settings.
 */
object PortalSettings {
    private const val META_SETTINGS = "com.facebook.alohaapps.settings"

    /** One way in: [action] (null = the app's launcher entry), only inside [pkg] when set. */
    data class Route(val action: String?, val pkg: String?)

    val ROUTES = listOf(
        Route(Settings.ACTION_SETTINGS, META_SETTINGS), // Meta's Settings, if it answers the standard action
        Route(null, META_SETTINGS), // Meta's Settings by its launcher entry (what `adb shell monkey -p` opens)
        Route(Settings.ACTION_SETTINGS, null), // any other tablet's Settings
    )

    /** The first route [start] manages to open, or null when this device has none. */
    fun open(start: (Route) -> Boolean): Route? = ROUTES.firstOrNull(start)

    /** Opens Settings; false when nothing here can show it. */
    fun open(context: Context): Boolean {
        val opened = open { start(context, it) }
        Log.i("BobBox", "portal settings route=${opened?.let(ROUTES::indexOf) ?: "none"}")
        return opened != null
    }

    private fun start(context: Context, route: Route): Boolean {
        val intent = if (route.action != null) Intent(route.action) else Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        route.pkg?.let(intent::setPackage)
        return try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }
}
