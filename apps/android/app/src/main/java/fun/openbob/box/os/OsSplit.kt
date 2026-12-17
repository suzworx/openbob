package `fun`.openbob.box.os

import android.app.ActivityOptions
import android.content.Context
import android.content.Intent
import android.os.Bundle
import `fun`.openbob.box.SplitActivity

/**
 * Plan 40.2: Bob beside another app, in two public launches: Bob's own [SplitActivity] in split-screen primary (the left
 * half), then the other app in secondary. Bob is primary so ending the split is just finishing him: on Android 10 an
 * empty primary stack dismisses split and turns every secondary stack fullscreen (evidence/40.2/aosp-q.md). The windowing
 * mode is the public options key `android.activity.windowingMode`; no permission and no hidden API.
 */
object OsSplit {
    const val KEY_WINDOWING_MODE = "android.activity.windowingMode"
    const val SPLIT_PRIMARY = 3
    const val SPLIT_SECONDARY = 4

    data class Launch(val intent: Intent, val options: Bundle)

    fun options(windowingMode: Int): Bundle = ActivityOptions.makeBasic().toBundle().apply { putInt(KEY_WINDOWING_MODE, windowingMode) }

    /** The two launches, in order: Bob's half in primary, then [other] (its launch intent) in secondary. */
    fun launches(context: Context, other: Intent): List<Launch> = listOf(
        Launch(Intent(context, SplitActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), options(SPLIT_PRIMARY)),
        Launch(Intent(other).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), options(SPLIT_SECONDARY)),
    )

    fun start(context: Context, other: Intent) {
        launches(context, other).forEach { context.startActivity(it.intent, it.options) }
    }
}
