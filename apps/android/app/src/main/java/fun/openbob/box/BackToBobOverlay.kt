package `fun`.openbob.box

import android.content.Context
import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import androidx.compose.ui.graphics.toArgb
import `fun`.openbob.box.access.BobAccessibility
import `fun`.openbob.box.os.BackToBob
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.Part
import kotlin.math.hypot

/**
 * Row 40.1 (D-40.1-b, D41): the floating "Back to Bob" button over an app Bob launched. It follows [PrivacyOverlay]'s
 * pattern: a TYPE_APPLICATION_OVERLAY window under the overlay permission the provision grants (appops
 * SYSTEM_ALERT_WINDOW); without it nothing shows and one log line says so. When it shows is [BackToBob]'s rule; a tap
 * starts Bob's HOME. Its look and TalkBack label: [ButtonView] (D-40.1-b2).
 */
class BackToBobOverlay(
    private val context: Context,
    private val log: (String) -> Unit = { Log.i(TAG, it) },
    /**
     * What [stopped] is re-asked with every [POLL_MS] while a launch is remembered (null: never re-asked). A call or guest
     * mode can start while the launched app is in front, and Bob hears nothing of it: Meta's calls are VoIP on API 29,
     * so the audio mode ([CallState.inCall]) is the signal. The button hides during the call and comes back after it.
     */
    private val inputs: (() -> Inputs)? = null,
    /**
     * D24: Home through Bob's accessibility service when it is bound, which needs no background-start exemption and
     * reaches any app. False (no service) falls back to Bob's own HOME intent, the overlay grant's way.
     */
    private val globalHome: () -> Boolean = { BobAccessibility.home() },
) {
    /** [stopped]'s inputs, read fresh at each check. */
    data class Inputs(val launched: String?, val inCall: Boolean, val guest: Boolean)

    private val windows = context.getSystemService(WindowManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var view: View? = null
    private val poll = Runnable { inputs?.invoke()?.let { stopped(it.launched, it.inCall, it.guest) } }

    val showing: Boolean get() = view != null

    /**
     * Bob stopped (or a check while he is stopped): the button shows when [BackToBob.shows] says so, and hides otherwise.
     * While a launch is remembered it checks again in [POLL_MS]; with none it stops checking.
     */
    fun stopped(launched: String?, inCall: Boolean, guest: Boolean) {
        if (BackToBob.shows(launched, bobStopped = true, inCall = inCall, guest = guest)) show() else remove()
        main.removeCallbacks(poll)
        if (launched != null && inputs != null) main.postDelayed(poll, POLL_MS)
    }

    private fun show() {
        if (view != null) return
        if (!Settings.canDrawOverlays(context)) return log("back to bob not shown reason=no_overlay_permission")
        val button = ButtonView(context, log).apply { setOnClickListener { home() } }
        val size = (SIZE * context.resources.displayMetrics.density).toInt()
        val params = WindowManager.LayoutParams(
            size, size, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            x = (MARGIN * context.resources.displayMetrics.density).toInt()
        }
        if (runCatching { windows.addView(button, params) }.isFailure) return log("back to bob not shown reason=add_failed")
        view = button
        log("back to bob shown")
    }

    /** Bob is in front again, or going: the button goes and the checks stop. */
    fun hide() {
        main.removeCallbacks(poll)
        remove()
    }

    private fun remove() {
        val button = view ?: return
        view = null
        runCatching { windows.removeView(button) }
        log("back to bob hidden")
    }

    /** Starts Bob's HOME: the button's tap, and guest mode starting over a launched app ([BackToBob.bringsFront]). */
    fun home(reason: String = "tapped") {
        log("back to bob $reason")
        if (globalHome()) return log("back to bob home=accessibility")
        runCatching { context.startActivity(HomeAliasReceiver.homeIntent(context)) }
            .onFailure { log("back to bob failed error=${it.javaClass.simpleName}") }
    }

    /**
     * D-40.1-b2: Bob peeking in. His own head (the shell, button, visor and eyes cut from the owner's art, the same rig
     * parts the box draws, never redrawn) on a disc of his ink with a thin yellow rim and a soft shadow, so it floats
     * friendly over any app. The window is [SIZE] dp (the touch target) with the disc and its shadow inside it; only a tap
     * inside the disc goes home. TalkBack reads "Back to Bob", button.
     */
    internal class ButtonView(
        context: Context,
        log: (String) -> Unit = {},
        load: (Part) -> Bitmap? = { BitmapFactory.decodeResource(context.resources, it.res) },
    ) : View(context) {
        private val density = context.resources.displayMetrics.density
        private val disc = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Bob.ink.toArgb()
            setShadowLayer(SHADOW * density, 0f, SHADOW * density / 2, SHADOW_COLOR)
        }
        private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2 * density
            color = Bob.yellow.toArgb()
        }
        private val art = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        /** A part that fails to load is left out: the disc and the rest still draw (never a crash over another app). */
        private val parts = HEAD.map { part ->
            part to runCatching { load(part) }.getOrNull().also { if (it == null) log("back to bob art missing part=${part.name}") }
        }
        /** The disc's diameter in px: what a tap must land inside. */
        val discPx: Float get() = DISC * density
        private val left = HEAD.minOf { it.x }
        private val top = HEAD.minOf { it.y }
        private val headW = HEAD.maxOf { it.x + it.w } - left
        private val headH = HEAD.maxOf { it.y + it.h } - top
        private val dst = RectF()

        init {
            setLayerType(LAYER_TYPE_SOFTWARE, null) // the shadow layer draws only in software
            contentDescription = LABEL
            isClickable = true
            isFocusable = true
        }

        override fun getAccessibilityClassName(): CharSequence = Button::class.java.name

        /** A press outside the disc (the shadow, the corners) is not a tap: no click follows it. */
        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_DOWN &&
                hypot(event.x - width / 2f, event.y - height / 2f) > discPx / 2) return false
            return super.onTouchEvent(event)
        }

        override fun onDraw(canvas: Canvas) {
            val cx = width / 2f
            val cy = height / 2f
            val r = discPx / 2
            canvas.drawCircle(cx, cy, r, disc)
            canvas.drawCircle(cx, cy, r - rim.strokeWidth / 2, rim)
            // The head fills ~76 % of the disc's width, a touch low, as if he peeks up over its edge.
            val scale = 2 * r * 0.76f / headW
            canvas.save()
            canvas.translate(cx - headW * scale / 2, cy - headH * scale / 2 + r * 0.06f)
            canvas.scale(scale, scale)
            for ((part, bitmap) in parts) {
                bitmap ?: continue
                dst.set((part.x - left).toFloat(), (part.y - top).toFloat(), (part.x - left + part.w).toFloat(), (part.y - top + part.h).toFloat())
                canvas.drawBitmap(bitmap, null, dst, art)
            }
            canvas.restore()
        }
    }

    companion object {
        private const val TAG = "BobBox"
        /** The window (dp): a comfortable touch target at the screen's left edge, the disc's shadow inside it. */
        const val SIZE = 64
        /** The disc (dp), leaving room in the window for its shadow. */
        const val DISC = 58
        private const val SHADOW = 3
        /** The shadow under the disc: black at 35 %. */
        private val SHADOW_COLOR = Color.argb(90, 0, 0, 0)
        private const val MARGIN = 12
        const val LABEL = "Back to Bob"
        /** Bob's head, back to front: shell, button, visor, eyes. */
        private val HEAD = listOf(Part.HEAD, Part.BUTTON, Part.VISOR, Part.EYE_L, Part.EYE_R)
        /** How often the button re-checks for a call or guest mode while Bob is stopped after a launch. */
        const val POLL_MS = 1_500L
    }
}
