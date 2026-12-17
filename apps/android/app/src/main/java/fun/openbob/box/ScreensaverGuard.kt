package `fun`.openbob.box

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Settings
import android.util.Log

/**
 * Meta's screensaver would cover Bob, who keeps the screen on himself. `portal:provision` switches it off once; a Portal
 * update or Meta's Settings can switch it back on, so a Bob who is HOME switches it off again at every start. Only then,
 * and only with WRITE_SECURE_SETTINGS (granted over adb): an ordinary install never touches it.
 */
object ScreensaverGuard {
    /** Settings.Secure.SCREENSAVER_ENABLED (hidden in the SDK): the setting `portal:provision` records and restores. */
    const val KEY = "screensaver_enabled"
    /** What getInt answers for a setting that was never written (the Portal's default is on). */
    const val UNSET = -1

    fun shouldApply(home: Boolean, granted: Boolean, current: Int): Boolean = home && granted && current != 0

    fun apply(context: Context) {
        val granted = context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED
        val resolver = context.contentResolver
        if (!shouldApply(HomeAliasReceiver.isOn(context), granted, Settings.Secure.getInt(resolver, KEY, UNSET))) return
        try {
            Settings.Secure.putInt(resolver, KEY, 0)
            Log.i("BobBox", "screensaver guard applied")
        } catch (e: SecurityException) {
            Log.w("BobBox", "screensaver guard failed error=${e.javaClass.simpleName}")
        }
    }
}
