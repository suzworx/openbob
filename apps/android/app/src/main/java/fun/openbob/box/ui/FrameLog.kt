package `fun`.openbob.box.ui

import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.FrameMetrics
import android.view.Window

/**
 * The screen's smoothness on the device: every frame's total time from the window's FrameMetrics, logged once a minute
 * as `ui frame p95=<ms> jank=<n> frames=<n>` (BobBox tag, [FrameStats]). Counts only, on its own thread, while shown.
 */
class FrameLog(private val window: Window) {
    private var thread: HandlerThread? = null
    private var listener: Window.OnFrameMetricsAvailableListener? = null

    fun start() {
        if (listener != null) return
        @Suppress("DEPRECATION")
        val hz = window.windowManager.defaultDisplay.refreshRate.takeIf { it >= 1f } ?: 60f
        val stats = FrameStats(refreshNs = (1e9 / hz).toLong())
        val t = HandlerThread("bob-frames").also { it.start() }
        val l = Window.OnFrameMetricsAvailableListener { _, m, _ ->
            stats.add(m.getMetric(FrameMetrics.TOTAL_DURATION), m.getMetric(FrameMetrics.INTENDED_VSYNC_TIMESTAMP))?.let { Log.i(TAG, it) }
        }
        window.addOnFrameMetricsAvailableListener(l, Handler(t.looper))
        thread = t
        listener = l
    }

    fun stop() {
        listener?.let { runCatching { window.removeOnFrameMetricsAvailableListener(it) } }
        listener = null
        thread?.quitSafely()
        thread = null
    }

    private companion object {
        const val TAG = "BobBox"
    }
}
