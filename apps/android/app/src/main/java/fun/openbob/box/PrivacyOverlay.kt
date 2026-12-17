package `fun`.openbob.box

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.graphics.toArgb
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.solid

/**
 * The privacy dot over other apps (plan section 13, row 13.1): while another app is in front of Bob (Meta's Settings, a
 * call, a panel), a small pill in the top right corner says whether *any* app on the box is using the microphone or a
 * camera, never only Bob's (whose stream closes whenever he is not in front). It reads what Android 10 tells every app
 * without a permission: the active recordings ([AudioManager.getActiveRecordingConfigurations]) and each camera's
 * availability ([CameraManager.AvailabilityCallback]: unavailable while a client has it open). It needs the overlay
 * permission the provision grants (appops SYSTEM_ALERT_WINDOW); without it nothing shows and the log says so. It never
 * takes a touch or the focus.
 *
 * Its limit: a vendor's always-on wake word that listens in the audio DSP (a sound-trigger hotword, as an assistant's
 * may) records nothing Android lists, so it never lights the mic here; nor does the Portal's hardware privacy switch
 * show, which Android 10 gives an app no way to read.
 */
class PrivacyOverlay(private val context: Context) {
    /** What the pill shows: a microphone or a camera in use by any app on the box. */
    data class State(val micOn: Boolean, val cameraOn: Boolean)

    private val main = Handler(Looper.getMainLooper())
    private val windows = context.getSystemService(WindowManager::class.java)
    private val audio = context.getSystemService(AudioManager::class.java)
    private val cameras = context.getSystemService(CameraManager::class.java)
    private val busyCameras = HashSet<String>()
    private var recordings = 0
    private var view: PillView? = null

    private val recordingCallback = object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
            recordings = configs.size
            update()
        }
    }

    private val cameraCallback = object : CameraManager.AvailabilityCallback() {
        override fun onCameraAvailable(id: String) {
            if (busyCameras.remove(id)) update()
        }

        override fun onCameraUnavailable(id: String) {
            if (busyCameras.add(id)) update()
        }
    }

    /** Another app came in front: the pill shows, following the box's microphone and cameras. */
    fun show() {
        if (view != null) return
        if (!Settings.canDrawOverlays(context)) {
            Log.i(TAG, "privacy overlay not shown reason=no_overlay_permission")
            return
        }
        val pill = PillView(context)
        val density = context.resources.displayMetrics.density
        val params = WindowManager.LayoutParams(
            (PILL_W * density).toInt(), (PILL_H * density).toInt(), WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = (MARGIN * density).toInt()
            y = (MARGIN * density).toInt()
        }
        val added = runCatching { windows.addView(pill, params) }.isSuccess
        if (!added) {
            Log.i(TAG, "privacy overlay not shown reason=add_failed")
            return
        }
        view = pill
        busyCameras.clear()
        recordings = audio.activeRecordingConfigurations.size
        audio.registerAudioRecordingCallback(recordingCallback, main)
        // The callback tells each camera's state at once on registering.
        runCatching { cameras.registerAvailabilityCallback(cameraCallback, main) }
        update()
    }

    /** Bob is in front again (his own strip shows the dot), or going: the pill goes. */
    fun hide() {
        val pill = view ?: return
        view = null
        audio.unregisterAudioRecordingCallback(recordingCallback)
        runCatching { cameras.unregisterAvailabilityCallback(cameraCallback) }
        runCatching { windows.removeView(pill) }
        Log.i(TAG, "privacy overlay hidden")
    }

    private fun update() {
        val pill = view ?: return
        val state = stateOf(recordings, busyCameras.size)
        if (state == pill.state) return
        pill.state = state
        pill.invalidate()
        Log.i(TAG, "privacy overlay mic=${state.micOn} camera=${state.cameraOn}")
    }

    /** The pill's two lights, drawn as the strip's dot draws them: green for a mic, sky for a camera, grey when off. */
    private class PillView(context: Context) : View(context) {
        var state: State? = null
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val box = RectF()

        override fun onDraw(canvas: Canvas) {
            val s = state ?: return
            val h = height.toFloat()
            box.set(0f, 0f, width.toFloat(), h)
            paint.color = solid(OsColor.glass2).toArgb()
            canvas.drawRoundRect(box, h / 2, h / 2, paint)
            val r = h * DOT
            paint.color = (if (s.micOn) OsColor.micLive else OsColor.sensorOff).toArgb()
            canvas.drawCircle(width * 0.32f, h / 2, r, paint)
            paint.color = (if (s.cameraOn) OsColor.cameraLive else OsColor.sensorOff).toArgb()
            canvas.drawCircle(width * 0.68f, h / 2, r, paint)
        }
    }

    companion object {
        private const val TAG = "BobBox"
        /** The pill (dp): the strip's dot pill's height, in the strip's corner. */
        private const val PILL_W = 88
        private const val PILL_H = 48
        private const val MARGIN = 12
        private const val DOT = 0.22f
        /**
         * Plan 40.2: how far (dp) from the screen's right edge a split half's strip ends: the pill's margin, the pill, and
         * the normal margin again between the strip and the pill (D-40.2-e5: it was about 2 px).
         */
        const val CLEAR_END = MARGIN + PILL_W + MARGIN

        /**
         * Whether Bob, stopping, puts the pill up: only the box's own Bob ([home]: its HOME, not [local], the build beside
         * the household's) and never while he is [finishing] or [changing] configuration (a rotation comes straight back).
         */
        fun shows(home: Boolean, local: Boolean, finishing: Boolean, changing: Boolean): Boolean = home && !local && !finishing && !changing

        /** Any recording on the box is a microphone in use; any camera held open by a client is a camera in use. */
        fun stateOf(recordings: Int, camerasInUse: Int): State = State(micOn = recordings > 0, cameraOn = camerasInUse > 0)
    }
}
