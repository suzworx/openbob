package `fun`.openbob.box

import android.os.Bundle
import android.view.WindowManager
import java.lang.ref.WeakReference

/**
 * Plan 40.2: Bob in one half of a split screen. Android 10 gives a HOME task only the minimised dock, so Bob's half is
 * this non-HOME activity in its own task (manifest: own affinity, resizeable), launched by [fun.openbob.box.os.OsSplit]
 * into split-screen primary (the left half) before the other app. It shows the process's one Bob ([BobProcess]) as HOME does; finishing it is "back to full screen" ([end]).
 */
class SplitActivity : BobHostActivity() {
    override val split: Boolean = true

    /**
     * D-40.2-e6: Android 10 force-shows the system bars while a split is visible (immersive cannot hide them), so this
     * half never lays out under them: no fullscreen layout flags, and the theme's FLAG_FULLSCREEN is cleared in onCreate.
     * Bob's half then starts below the status bar instead of under its clock and icons.
     */
    override val barFlags: Int = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        window.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        super.onCreate(savedInstanceState)
        current = WeakReference(this)
    }

    override fun onDestroy() {
        if (current?.get() === this) current = null
        super.onDestroy()
    }

    companion object {
        @Volatile private var current: WeakReference<SplitActivity>? = null

        /**
         * Back to full screen: finishes Bob's half, the split's primary. Android then dismisses split and the other app
         * goes fullscreen by itself; HOME Bob takes the mic back when the user returns home. False when no split is up.
         */
        fun end(): Boolean {
            val half = current?.get() ?: return false
            half.finish()
            return true
        }
    }
}
