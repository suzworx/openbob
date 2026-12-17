package `fun`.openbob.box

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.os.SystemClock
import android.util.Log
import android.util.Size
import androidx.annotation.OptIn
import androidx.camera.camera2.Camera2Config
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraXConfig
import androidx.camera.core.ExperimentalRetryPolicy
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.RetryPolicy
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.Observer
import `fun`.openbob.box.ui.Out
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/**
 * The selfie camera: the front camera's live preview (PreviewView mirrors it, like a phone's) and one still JPEG,
 * not mirrored. On only from the countdown, once its preview shows, to the shot, on a lifecycle of its own. Called on
 * the main thread; the photo is decoded and encoded off it.
 */
class SelfieCamera(private val context: Context) {
    /** A photo to post: upright, at most [SelfieUpload.MAX_BYTES], and its picture for the preview. */
    class Photo(val jpeg: ByteArray, val bitmap: Bitmap)

    /**
     * One selfie's hold on the camera: CameraX binds the camera to it on [STANDBY] and opens it once it starts.
     * [onOpen] is [open]'s answer, until it is given.
     */
    private class Session(var onOpen: ((String?) -> Unit)?) : LifecycleOwner {
        private val registry = LifecycleRegistry(this).apply { currentState = STANDBY }
        override val lifecycle: Lifecycle get() = registry
        /** CameraX's bind is done: [cameraId] is the bound camera, null when it failed. */
        var bound = false
        var cameraId: String? = null
        /** For the first frame's log line: when the countdown asked for the camera, and when it started. */
        val openedAt = SystemClock.elapsedRealtime()
        var startedAt = 0L
        val started: Boolean get() = registry.currentState.isAtLeast(Lifecycle.State.STARTED)
        fun start() {
            registry.currentState = Lifecycle.State.RESUMED
            startedAt = SystemClock.elapsedRealtime()
        }
        fun close() {
            registry.currentState = Lifecycle.State.DESTROYED
        }
    }

    private val main = ContextCompat.getMainExecutor(context)
    private val work = Executors.newSingleThreadExecutor { Thread(it, "bob-selfie") }
    /** About 1280x720 (else the closest), so the shot and its decode, turn and re-encode stay small. */
    private val size = ResolutionSelector.Builder()
        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
        .setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
        .build()
    private val preview = Preview.Builder().setResolutionSelector(size).build()
    private val still = ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).setResolutionSelector(size).build()
    private var provider: ProcessCameraProvider? = null
    private var session: Session? = null
    /** The overlay's PreviewView while it shows, and whether the camera faded in on it. */
    private var view: PreviewView? = null
    private var revealed = false
    /** The preview's first frame is on screen (the countdown starts from it); on the main thread. */
    var onFirstFrame: (() -> Unit)? = null

    /** The camera fades in at its first frame, once; until then the overlay's own ground shows through. */
    private val onStream = Observer<PreviewView.StreamState> { state ->
        val v = view
        if (v == null || revealed || state != PreviewView.StreamState.STREAMING) return@Observer
        revealed = true
        session?.let { s ->
            val now = SystemClock.elapsedRealtime()
            Log.i(TAG, "selfie preview first_frame_ms=${now - s.openedAt} start_ms=${s.startedAt - s.openedAt}")
        }
        v.animate().alpha(1f).setDuration(REVEAL_MS).setInterpolator { Out.transform(it) }.start()
        onFirstFrame?.invoke()
    }

    /**
     * The overlay's PreviewView while it shows, null once it goes. PreviewView paints itself black until the camera's
     * first frame; here it stays see-through and hidden until then, so the overlay's own ground shows, and the camera
     * fades in at that frame. The countdown's camera starts only once this preview is here ([answersOpen]).
     */
    fun attach(view: PreviewView?) {
        this.view?.let { old ->
            old.previewStreamState.removeObserver(onStream)
            old.animate().cancel()
        }
        this.view = view
        revealed = false
        if (view != null) {
            view.setBackgroundColor(Color.TRANSPARENT)
            // Hidden by alpha, never INVISIBLE: the TextureView inside must still draw to make the camera's surface.
            view.alpha = 0f
            view.previewStreamState.observeForever(onStream)
        }
        preview.setSurfaceProvider(view?.surfaceProvider)
        // Once the overlay's composition, which hands the view over, is done.
        if (view != null) main.execute { startIfReady() }
    }

    /**
     * Opens the front camera with the lowest id ([frontCameraId]) for the countdown: CameraX binds it now, and it
     * starts once its preview is on screen. [onOpen] gets its id then, or null when it could not be bound.
     */
    @OptIn(ExperimentalCamera2Interop::class)
    fun open(onOpen: (String?) -> Unit) {
        release()
        val s = Session(onOpen).also { session = it }
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            // CameraX's own start: logged even when this selfie stopped waiting for it (the countdown may end first).
            val p = try {
                future.get()
            } catch (e: Exception) {
                Log.w(TAG, "selfie camera init failed cause=${initFailureCause(e)}")
                null
            }
            if (session !== s) return@addListener
            s.cameraId = if (p == null) null else try {
                provider = p
                val front = CameraSelector.Builder().addCameraFilter { cameras ->
                    val id = frontCameraId(cameras.map { Camera2CameraInfo.from(it).cameraId to (it.lensFacing == CameraSelector.LENS_FACING_FRONT) })
                    cameras.filter { Camera2CameraInfo.from(it).cameraId == id }
                }.build()
                Camera2CameraInfo.from(p.bindToLifecycle(s, front, preview, still).cameraInfo).cameraId
            } catch (e: Exception) {
                Log.w(TAG, "selfie camera failed error=${e.javaClass.simpleName}")
                null
            }
            s.bound = true
            startIfReady()
        }, main)
    }

    /** Starts the countdown's camera and answers [open], once [answersOpen] allows it. */
    private fun startIfReady() {
        val s = session ?: return
        val onOpen = s.onOpen ?: return
        if (!answersOpen(s.bound, s.cameraId, previewShown = view != null)) return
        s.onOpen = null
        if (s.cameraId != null) s.start()
        onOpen(s.cameraId)
    }

    /** Takes the photo, then releases the camera. [onDone] gets null when it failed; never after [release]. */
    fun capture(onDone: (Photo?) -> Unit) {
        val s = session
        fun done(photo: Photo?) = main.execute {
            if (session !== s) return@execute
            release()
            onDone(photo)
        }
        // A camera that never started (its preview never showed) has no photo to give.
        if (s == null || !s.started) return done(null)
        still.takePicture(work, object : ImageCapture.OnImageCapturedCallback() {
            override fun onCaptureSuccess(image: ImageProxy) {
                done(try { image.use(::photoOf) } catch (e: Exception) {
                    Log.w(TAG, "selfie photo failed error=${e.javaClass.simpleName}")
                    null
                })
            }

            override fun onError(e: ImageCaptureException) {
                Log.w(TAG, "selfie capture failed error=${e.imageCaptureError}")
                done(null)
            }
        })
    }

    fun release() {
        provider?.unbindAll()
        session?.close()
        session = null
    }

    /** For good. */
    fun close() {
        release()
        work.shutdown()
    }

    /** The JPEG as taken when it is upright and fits, else turned upright and re-encoded until it fits. */
    private fun photoOf(image: ImageProxy): Photo? {
        val buffer = image.planes[0].buffer
        val jpeg = ByteArray(buffer.remaining()).also(buffer::get)
        val turn = image.imageInfo.rotationDegrees
        val taken = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size) ?: return null
        val upright = if (turn == 0) taken
        else Bitmap.createBitmap(taken, 0, 0, taken.width, taken.height, Matrix().apply { postRotate(turn.toFloat()) }, true)
        val fitted = SelfieUpload.fit(jpeg.takeIf { turn == 0 }) { quality, scale -> encode(upright, quality, scale) } ?: return null
        return Photo(fitted, upright)
    }

    private fun encode(bitmap: Bitmap, quality: Int, scale: Float): ByteArray {
        val sized = if (scale == 1f) bitmap
        else Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt(), (bitmap.height * scale).toInt(), true)
        return ByteArrayOutputStream().also { sized.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
    }

    companion object {
        private const val TAG = "BobBox"

        /**
         * The front camera to bind, from (camera id, is front) pairs: the lowest numeric id, null when there is none.
         * On the Portal "0" is the free 1280x720 smart camera and "1" (4032x3016) is held by Meta's aiservice.
         */
        fun frontCameraId(cameras: List<Pair<String, Boolean>>): String? =
            cameras.filter { it.second }.minByOrNull { it.first.toIntOrNull() ?: Int.MAX_VALUE }?.first

        /**
         * CameraX's setup for Bob's process: [BobApp] hands it over, and CameraX asks for it only when the first selfie
         * starts the camera (never at app start, never in :control). The camera-camera2 default, [initRetryPolicy],
         * warnings and errors only. Every camera stays visible: CameraX limited to front cameras drops camera "0"
         * whenever camera "1" reads as a front camera, and on a Portal both do.
         */
        @OptIn(ExperimentalRetryPolicy::class)
        fun cameraXConfig(): CameraXConfig = CameraXConfig.Builder.fromConfig(Camera2Config.defaultConfig())
            .setCameraProviderInitRetryPolicy(initRetryPolicy())
            .setMinimumLoggingLevel(Log.WARN)
            .build()

        /**
         * CameraX's start policy without its 6 s of retries. CameraX checks at start for a back camera whenever the
         * device says it has one: a Portal says so but shows an app only its front camera "0" (Meta keeps "1"), so the
         * check misses on every try, and the default goes on with the cameras found only after 6 s, when the selfie's
         * 3 s countdown is long over. Here the first miss ends it: CameraX starts with the cameras found, or fails at
         * once when there is none. [INIT_RETRY_MS] is 1, not 0: 0 means no limit.
         */
        @OptIn(ExperimentalRetryPolicy::class)
        fun initRetryPolicy(): RetryPolicy = RetryPolicy.Builder(RetryPolicy.DEFAULT).setTimeoutInMillis(INIT_RETRY_MS).build()

        /** What stopped CameraX's start, for one log line without the stack: the innermost cause's class name. */
        fun initFailureCause(e: Throwable): String = generateSequence(e) { it.cause }.take(8).last().javaClass.simpleName

        /**
         * A selfie's session until its preview shows: CameraX binds the preview and the still to it, but opens the
         * camera only once the session reaches STARTED (CameraX activates a lifecycle's cameras at ON_START), so a
         * camera on standby is off.
         */
        val STANDBY: Lifecycle.State = Lifecycle.State.CREATED

        /**
         * Whether the countdown's [open] is answered now: once CameraX has [bound] the camera and the overlay's preview
         * is on screen. So the camera starts with the preview in its first session (CameraX 1.6 builds the session
         * again for a preview that comes after the start, which holds back the first frame), and it never runs without
         * its preview and "Camera on" light. A camera that could not be bound ([cameraId] null) is answered at once.
         */
        fun answersOpen(bound: Boolean, cameraId: String?, previewShown: Boolean): Boolean =
            bound && (cameraId == null || previewShown)

        private const val INIT_RETRY_MS = 1L
        /** The camera's fade-in at its first frame: as long as the overlay's own, on the same curve. */
        private const val REVEAL_MS = 320L
    }
}
