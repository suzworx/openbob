package `fun`.openbob.box

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.PixelCopy
import android.view.Window
import androidx.annotation.VisibleForTesting
import okhttp3.OkHttpClient
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * The live mirror's rules (row 15.2), pure: 1..5 frames a second, only while Bob's own window is resumed and unlocked,
 * a black frame while the camera is on (owner O12: the selfie preview is never mirrored), and frames no larger than the
 * route's 1 MiB. PixelCopy needs no MediaProjection and no PROJECT_MEDIA: it copies Bob's own window alone.
 */
object MirrorPolicy {
    const val FPS_MIN = 1
    const val FPS_MAX = 5
    /** The first JPEG quality the mirror tries; a frame over the cap is re-encoded lower and smaller. */
    const val JPEG_QUALITY = 60
    /** The route's cap (mirror-http.ts MIRROR_FRAME_MAX_BYTES): a hard limit on every frame. */
    const val MAX_BYTES = 1_048_576

    /** The (quality, scale) re-encodes tried, best first, when a frame is over [MAX_BYTES]. */
    private val TRIES = listOf(JPEG_QUALITY to 1f, 55 to 0.75f, 50 to 0.5f, 45 to 0.35f)

    /** [fps] as the mirror runs it: 1..5 (the dispatcher has already refused anything else). */
    fun fps(fps: Int): Int = fps.coerceIn(FPS_MIN, FPS_MAX)

    /** The delay between two frames at [fps]: 1000, 500, 333, 250 or 200 ms. */
    fun intervalMs(fps: Int): Long = 1_000L / fps(fps)

    /** Whether a frame may be copied now: Bob's window is resumed in front and the keyguard is not up. */
    fun mayCapture(resumed: Boolean, locked: Boolean): Boolean = resumed && !locked

    /** Whether the frame must be black: the camera is on, so its picture never reaches the mirror. */
    fun blackedOut(cameraOn: Boolean): Boolean = cameraOn

    /** [original] when it fits (null when it must be re-encoded anyway), else the first re-encode that does; null if none. */
    fun fit(original: ByteArray?, encode: (quality: Int, scale: Float) -> ByteArray): ByteArray? =
        (sequenceOf(original) + TRIES.asSequence().map { (quality, scale) -> encode(quality, scale) })
            .firstOrNull { it != null && it.isNotEmpty() && it.size <= MAX_BYTES }

    /** Why the mirror ended: the box logs the wire name, never a frame. */
    enum class Stop(val wire: String) {
        STOPPED("stopped"),
        REMOTE_ENDED("remote_ended"),
        LEFT_FOREGROUND("left_foreground"),
        LOCKED("locked"),
        NOT_MIRRORING("not_mirroring"),
        CLOSED("closed"),
    }
}

/**
 * The live mirror's loop (row 15.2), pure: a start, its fps, one upload in flight at a time, and the stop reasons. A
 * frame that comes due while one is in flight is dropped, never queued. The Android half ([MirrorCapture]) asks
 * [mayCapture], [due] and [blackedOut], hands the encoded frame to [offer], and reports the POST's status to [sent].
 * All on the main thread.
 */
class MirrorLoop(
    private val send: (jpeg: ByteArray) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    var fps: Int = MirrorPolicy.FPS_MIN
        private set
    /** A mirror_start was accepted and no stop has come since. */
    var requested: Boolean = false
        private set
    /** Why the mirror ended, null while it may still capture. */
    var stop: MirrorPolicy.Stop? = null
        private set
    /** Frames handed to the uploader, and frames dropped (one in flight, or over the cap). */
    var frames: Int = 0
        private set
    var dropped: Int = 0
        private set
    private var inFlight = false
    private var lastAt = 0L
    /** The last upload status, so a persistent failure logs once, not at the mirror's fps. */
    private var lastStatus = 0

    /** An accepted start: [fps] bounded, the first frame due at once. A new start clears a previous end. */
    fun start(fps: Int) {
        this.fps = MirrorPolicy.fps(fps)
        requested = true
        stop = null
        lastAt = 0L
        lastStatus = 0
        log("mirror start fps=${this.fps}")
    }

    /** Whether a frame may be taken: requested, not ended, Bob's window resumed and unlocked. */
    fun mayCapture(resumed: Boolean, locked: Boolean): Boolean =
        requested && stop == null && MirrorPolicy.mayCapture(resumed, locked)

    /** A frame is due: nothing in flight and the last one an interval ago (the first at once). */
    fun due(nowMs: Long = now()): Boolean =
        requested && stop == null && !inFlight && (lastAt == 0L || nowMs - lastAt >= MirrorPolicy.intervalMs(fps))

    /** The camera is on: the frame is black, never the camera's own picture. */
    fun blackedOut(cameraOn: Boolean): Boolean = MirrorPolicy.blackedOut(cameraOn)

    /** Hands a captured frame to the uploader: false when dropped (ended, one in flight, or over the route's cap). */
    fun offer(jpeg: ByteArray): Boolean {
        if (!requested || stop != null) return false
        if (jpeg.size > MirrorPolicy.MAX_BYTES) {
            dropped += 1
            log("mirror frame dropped reason=too_large bytes=${jpeg.size}")
            return false
        }
        if (inFlight) {
            dropped += 1
            return false
        }
        inFlight = true
        lastAt = now()
        frames += 1
        send(jpeg)
        return true
    }

    /** An upload finished: a 409 ends the loop (the server is no longer mirroring); anything else keeps it running. */
    fun sent(status: Int) {
        inFlight = false
        if (status == 409) stop(MirrorPolicy.Stop.NOT_MIRRORING, status)
        else if (status !in 200..299 && status != lastStatus) log("mirror frame status=$status")
        lastStatus = status
    }

    /** Ends the loop: idempotent, the first reason kept and logged once if it was running (counts only, never a frame). */
    fun stop(reason: MirrorPolicy.Stop, status: Int? = null) {
        if (stop != null) return
        val running = requested
        stop = reason
        requested = false
        if (running) log("mirror ended reason=${reason.wire}${status?.let { " status=$it" }.orEmpty()} frames=$frames dropped=$dropped")
    }

    /** Bob's window left the foreground (a pause): the mirror ends. */
    fun foreground(on: Boolean) {
        if (!on) stop(MirrorPolicy.Stop.LEFT_FOREGROUND)
    }
}

/**
 * The box's half of the live mirror (row 15.2), in Bob's UI process: PixelCopy of Bob's own window (never
 * MediaProjection and never another app's screen), JPEG at [MirrorPolicy.JPEG_QUALITY] under [MirrorPolicy.MAX_BYTES],
 * at the fps the control channel asked, posted to POST /v2/device/mirror/frame with the device bearer. The host hands
 * the window on resume; a pause, the lock screen, mirror_stop, the box's Stop, a remote end or a 409 ends it. While the
 * camera is on the frame is black (owner O12), never the preview. Call on the main thread.
 */
class MirrorCapture(
    private val app: Context,
    private val client: OkHttpClient,
    serverUrl: String,
    private val token: () -> String?,
    private val cameraOn: () -> Boolean,
    private val log: (String) -> Unit = { Log.i(TAG, it) },
) {
    private val main = Handler(Looper.getMainLooper())
    private val work = Executors.newSingleThreadExecutor { Thread(it, "bob-mirror") }
    private val url = MirrorUpload.url(serverUrl)
    private val loop = MirrorLoop(::upload, now = SystemClock::elapsedRealtime, log = log)
    private var window: Window? = null
    private var resumed = false
    private var closed = false
    /** A PixelCopy or a JPEG encode is running: no second one starts over it (its frame would only be dropped). */
    private var busy = false
    /** The frame buffer, reused while Bob's window keeps its size. */
    private var buffer: Bitmap? = null

    private val tick = object : Runnable {
        override fun run() {
            if (closed || !loop.requested) return
            capture()
            if (!closed && loop.requested) main.postDelayed(this, MirrorPolicy.intervalMs(loop.fps))
        }
    }

    /** A host's onResume: the window the mirror copies while Bob is in front. */
    fun resumed(window: Window) {
        if (closed) return
        this.window = window
        resumed = true
    }

    /** A host's onPause: nothing is copied behind another app or the lock screen, and the mirror ends. */
    fun paused() {
        resumed = false
        window = null
        main.removeCallbacks(tick)
        loop.foreground(false)
    }

    /** A mirror_start the UI accepted; false when Bob's window is not in front and unlocked, so it cannot start. */
    fun start(fps: Int): Boolean {
        if (closed || !resumed || window == null) return false
        if (locked()) {
            log("mirror start refused reason=locked")
            return false
        }
        loop.start(fps)
        main.removeCallbacks(tick)
        main.post(tick)
        return true
    }

    /** mirror_stop, the box's Stop, a remote end, or Bob closing: the loop ends and nothing new is copied. */
    fun stop(reason: MirrorPolicy.Stop) {
        main.removeCallbacks(tick)
        loop.stop(reason)
    }

    /** For good (Bob's process closes). */
    fun close() {
        if (closed) return
        closed = true
        main.removeCallbacks(tick)
        loop.stop(MirrorPolicy.Stop.CLOSED)
        work.shutdown()
        buffer = null
    }

    private fun capture() {
        val w = window ?: return
        if (!resumed) {
            loop.stop(MirrorPolicy.Stop.LEFT_FOREGROUND)
            return
        }
        if (locked()) {
            loop.stop(MirrorPolicy.Stop.LOCKED)
            return
        }
        if (busy || !loop.due() || !loop.mayCapture(true, false)) return
        val view = w.decorView
        val width = view.width
        val height = view.height
        if (width <= 0 || height <= 0) return
        val bitmap = buffer?.takeIf { it.width == width && it.height == height }
            ?: Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { buffer = it }
        busy = true
        if (loop.blackedOut(cameraOn())) {
            // Owner O12: while the camera is on, the mirror shows black, never the preview (PixelCopy is not even asked).
            bitmap.eraseColor(Color.BLACK)
            encode(bitmap)
            return
        }
        try {
            PixelCopy.request(w, bitmap, { result -> onCopied(bitmap, result) }, main)
        } catch (e: Exception) {
            busy = false
            log("mirror copy failed error=${e.javaClass.simpleName}")
        }
    }

    /**
     * A PixelCopy finished. Extracted from the callback so a test can deliver the late one after [close] (which must not
     * submit to the shut-down executor); on the main thread.
     */
    @VisibleForTesting
    internal fun onCopied(bitmap: Bitmap, result: Int) {
        if (result != PixelCopy.SUCCESS) {
            busy = false
            log("mirror frame failed result=$result")
            return
        }
        encode(bitmap)
    }

    /** The JPEG off the main thread; back on it to offer the frame to the loop. */
    private fun encode(bitmap: Bitmap) {
        // A PixelCopy may finish after close: the executor is shut down, so a late callback must not submit to it.
        if (closed) {
            busy = false
            return
        }
        try {
            work.execute {
                val jpeg = try {
                    MirrorPolicy.fit(null) { quality, scale -> encode(bitmap, quality, scale) }
                } catch (e: Exception) {
                    log("mirror encode failed error=${e.javaClass.simpleName}")
                    null
                }
                main.post {
                    busy = false
                    if (jpeg == null) log("mirror frame dropped reason=not_encoded")
                    else loop.offer(jpeg)
                }
            }
        } catch (_: RejectedExecutionException) {
            // close() raced the submit: the frame is dropped, never thrown on the main thread.
            busy = false
        }
    }

    private fun encode(bitmap: Bitmap, quality: Int, scale: Float): ByteArray {
        val sized = if (scale == 1f) bitmap
        else Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt().coerceAtLeast(1),
            (bitmap.height * scale).toInt().coerceAtLeast(1), true)
        val out = ByteArrayOutputStream()
        // A compression that fails is an empty frame, which fit treats as no frame at all.
        return if (sized.compress(Bitmap.CompressFormat.JPEG, quality, out)) out.toByteArray() else ByteArray(0)
    }

    /** A frame's upload, off the main thread: one POST (DeviceHttp retries a dead answer once), then its status. */
    private fun upload(jpeg: ByteArray) {
        val token = token()
        if (token == null) {
            main.post { loop.sent(0) }
            return
        }
        work.execute {
            val status = MirrorUpload.post(client, url, token, jpeg)
            main.post { loop.sent(status) }
        }
    }

    private fun locked(): Boolean = app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

    private companion object {
        const val TAG = "BobBox"
    }
}
