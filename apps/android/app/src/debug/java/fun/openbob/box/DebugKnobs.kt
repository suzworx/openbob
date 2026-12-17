package `fun`.openbob.box

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Debug-build tuning, from adb only (the receiver needs android.permission.DUMP):
 * `adb shell am broadcast -a fun.openbob.box.DEBUG_KNOBS -n fun.openbob.box/.DebugKnobs --ei mic_source 1 --ei wake_cutoff 0`
 * (wake_cutoff 0 = the model's own). Applied on Bob's next launch.
 */
class DebugKnobs : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = context.getSharedPreferences(BoxController.PREFS, Context.MODE_PRIVATE).edit()
        if (intent.hasExtra("mic_source")) prefs.putInt(BoxController.KEY_MIC_SOURCE, intent.getIntExtra("mic_source", 1))
        if (intent.hasExtra("wake_cutoff")) prefs.putInt(BoxController.KEY_WAKE_CUTOFF, intent.getIntExtra("wake_cutoff", 0))
        prefs.apply()
        Log.i("BobBox", "debug knobs saved (next launch)")
    }
}
