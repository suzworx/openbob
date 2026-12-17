package `fun`.openbob.box

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log

/**
 * Bob switches his own HOME alias (.HomeAlias): on Android 10 the shell may enable or disable only whole packages, never
 * another app's component (`pm enable fun.openbob.box/.HomeAlias` is a SecurityException). `npm run portal:provision` and
 * `portal:restore` send
 * `adb shell am broadcast -n fun.openbob.box/.HomeAliasReceiver -a fun.openbob.box.action.SET_HOME --ez enabled true|false`.
 *
 * Why the manifest guards it with android.permission.DUMP: the receiver must be exported for the shell to reach it, and
 * an unguarded one would let any installed app flip Bob into (or out of) HOME. DUMP is a signature|privileged|development
 * permission: the adb shell holds it, a third-party app cannot, and it needs no permission of Bob's own. DebugKnobs uses
 * the same guard.
 */
class HomeAliasReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val state = stateFor(if (intent.hasExtra(EXTRA_ENABLED)) intent.getBooleanExtra(EXTRA_ENABLED, false) else null)
        if (state == null) {
            Log.w("BobBox", "home alias: no $EXTRA_ENABLED extra, unchanged")
            return
        }
        context.packageManager.setComponentEnabledSetting(ComponentName(context, ALIAS), state, PackageManager.DONT_KILL_APP)
        Log.i("BobBox", "home alias enabled=${state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED}")
    }

    companion object {
        const val ACTION = "fun.openbob.box.action.SET_HOME"
        const val EXTRA_ENABLED = "enabled"
        private const val ALIAS = "fun.openbob.box.HomeAlias"

        /** The component state for `enabled`; null (no extra) leaves the alias as it is. */
        fun stateFor(enabled: Boolean?): Int? = when (enabled) {
            true -> PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            false -> PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            null -> null
        }

        /** Only an explicit ENABLED is HOME: DEFAULT is the manifest's android:enabled="false". */
        fun isOn(state: Int): Boolean = state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED

        /** Whether Bob is provisioned as this device's home screen. */
        fun isOn(context: Context): Boolean =
            isOn(context.packageManager.getComponentEnabledSetting(ComponentName(context, ALIAS)))

        /**
         * Once Bob is HOME, a launch that is not the HOME launch (the app icon, `am start -n`, an old autostart) would
         * start a second, standard task with its own controller, mic and socket: MainActivity forwards it to HOME.
         */
        fun forwardToHome(aliasState: Int, categories: Set<String>?): Boolean =
            isOn(aliasState) && categories?.contains(Intent.CATEGORY_HOME) != true

        /** The HOME intent, pinned to Bob so it never opens another launcher. */
        fun homeIntent(context: Context): Intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            .setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** [forwardToHome] for this device and [intent]. */
        fun forwardToHome(context: Context, intent: Intent?): Boolean =
            forwardToHome(context.packageManager.getComponentEnabledSetting(ComponentName(context, ALIAS)), intent?.categories)
    }
}
