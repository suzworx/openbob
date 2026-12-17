package `fun`.openbob.box

import androidx.annotation.OptIn
import androidx.camera.core.CameraUnavailableException
import androidx.camera.core.CameraXConfig
import androidx.camera.core.ExperimentalRetryPolicy
import androidx.camera.core.InitializationException
import androidx.camera.core.RetryPolicy
import androidx.camera.core.impl.CameraValidator
import androidx.lifecycle.Lifecycle
import `fun`.openbob.box.SelfieCamera.Companion.answersOpen
import `fun`.openbob.box.SelfieCamera.Companion.frontCameraId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.ExecutionException

@OptIn(ExperimentalRetryPolicy::class)
class SelfieCameraTest {
    /** The Portal lists "1" (4032x3016, held by Meta's aiservice) before "0" (the free 1280x720 smart camera). */
    @Test
    fun theSelfieUsesTheFrontCameraWithTheLowestId() {
        assertEquals("0", frontCameraId(listOf("1" to true, "0" to true)))
        assertEquals("0", frontCameraId(listOf("0" to true, "1" to true)))
        assertEquals("10", frontCameraId(listOf("10" to true, "2" to false, "11" to true)))
    }

    @Test
    fun noFrontCameraMeansNoSelfie() {
        assertEquals(null, frontCameraId(listOf("0" to false, "1" to false)))
        assertEquals(null, frontCameraId(emptyList()))
    }

    /**
     * CameraX's first start-up check on a Portal Go: the device says it has a back camera, but an app sees only the
     * front camera "0" ([cameras] found), so the check misses (logcat: CameraIdListIncorrectException, Cams:1).
     */
    private fun portalCheck(cameras: Int) = object : RetryPolicy.ExecutionState {
        override fun getStatus() = RetryPolicy.ExecutionState.STATUS_CAMERA_UNAVAILABLE
        override fun getCause(): Throwable =
            CameraValidator.CameraIdListIncorrectException("Expected camera missing from device.", cameras, IllegalArgumentException())
        override fun getExecutedTimeInMillis() = 300L
        override fun getNumOfAttempts() = 1
    }

    /**
     * That check misses on every try. CameraX's default policy retried it for 6 s before starting with the camera it
     * found, so the 3 s countdown ended first and the shot had no camera (capture error 4). Bob's starts at once.
     */
    @Test
    fun cameraXStartsWithThePortalsOneCameraAfterTheFirstCheck() {
        val decision = SelfieCamera.initRetryPolicy().onRetryDecisionRequested(portalCheck(cameras = 1))
        assertFalse(decision.shouldRetry())
        assertTrue(decision.shouldCompleteWithoutFailure())
    }

    /** No camera at all still fails the start, at once: the selfie ends with its kind caption. */
    @Test
    fun noCameraAtAllStillFailsTheStart() {
        val decision = SelfieCamera.initRetryPolicy().onRetryDecisionRequested(portalCheck(cameras = 0))
        assertFalse(decision.shouldRetry())
        assertFalse(decision.shouldCompleteWithoutFailure())
    }

    /**
     * Bob's app hands CameraX this setup: the camera-camera2 default, that start policy, warnings and errors only, and
     * every camera visible (a front-only camera limit makes CameraX drop camera "0" whenever camera "1" reads as a
     * front camera, and on a Portal both do). CameraXConfig needs android.util.ArrayMap, which JVM tests only stub, so
     * the setup is read from the source.
     */
    @Test
    fun bobsAppHandsCameraXThisSetup() {
        assertTrue(CameraXConfig.Provider::class.java.isAssignableFrom(BobApp::class.java))
        assertTrue(File("src/main/java/fun/openbob/box/Autostart.kt").readText().contains("getCameraXConfig(): CameraXConfig = SelfieCamera.cameraXConfig()"))
        val setup = File("src/main/java/fun/openbob/box/SelfieCamera.kt").readText().substringAfter("fun cameraXConfig()").substringBefore(".build()")
        assertTrue(setup.contains("CameraXConfig.Builder.fromConfig(Camera2Config.defaultConfig())"))
        assertTrue(setup.contains(".setCameraProviderInitRetryPolicy(initRetryPolicy())"))
        assertTrue(setup.contains(".setMinimumLoggingLevel(Log.WARN)"))
        assertFalse(setup.contains("Limiter"))
    }

    /** A failed start is logged as one line naming its innermost cause, never the stack. */
    @Test
    fun aFailedStartIsNamedByItsInnermostCause() {
        val failed = ExecutionException(InitializationException(CameraUnavailableException(CameraUnavailableException.CAMERA_ERROR, "x")))
        assertEquals("CameraUnavailableException", SelfieCamera.initFailureCause(failed))
        assertEquals("IllegalStateException", SelfieCamera.initFailureCause(IllegalStateException()))
    }

    /**
     * The black second (Portal, 2026-11-26): PreviewView paints itself black until the camera's first frame, and that
     * black filled the overlay from its fade-in until then, about a second. The view is now see-through and hidden
     * until the first frame (the overlay's own ground shows), and the camera fades in at that frame. PreviewView needs
     * a device, so its setup is read from the source.
     */
    @Test
    fun untilItsFirstFrameTheSelfieShowsTheOverlaysGroundNeverBlack() {
        val attach = cameraSource("fun attach(")
        assertTrue(attach.contains("setBackgroundColor(Color.TRANSPARENT)"))
        assertTrue(attach.contains("alpha = 0f"))
        assertTrue(attach.contains("previewStreamState.observeForever("))
    }

    /** At that first frame (STREAMING) the camera fades in, once, and stays: nothing hides it again. */
    @Test
    fun theCameraFadesInAtItsFirstFrameAndStays() {
        val reveal = cameraSource("val onStream")
        assertTrue(reveal.contains("state != PreviewView.StreamState.STREAMING"))
        assertTrue(reveal.contains("animate().alpha(1f)"))
        assertFalse(reveal.contains("alpha(0f)"))
    }

    /**
     * The countdown's camera starts once CameraX has bound it and the overlay's preview is on screen. Started before
     * the preview, CameraX 1.6 builds the camera's session without it and builds it again when the preview arrives,
     * which holds back the first frame; and the camera never runs without its preview and "Camera on" light. A camera
     * that could not be bound answers at once, so the selfie ends with its kind caption.
     */
    @Test
    fun theCameraStartsOnceItIsBoundAndItsPreviewIsOnScreen() {
        assertFalse(answersOpen(bound = false, cameraId = null, previewShown = true))
        assertFalse(answersOpen(bound = true, cameraId = "0", previewShown = false))
        assertTrue(answersOpen(bound = true, cameraId = "0", previewShown = true))
        assertTrue(answersOpen(bound = true, cameraId = null, previewShown = false))
    }

    /**
     * Either can come last: on a process's first selfie CameraX's start ends after the preview arrives, on later ones
     * the bind ends first. So both try to start the camera, the preview once the overlay's composition is done.
     */
    @Test
    fun bothTheBindAndThePreviewTryToStartTheCamera() {
        val open = cameraSource("fun open(")
        assertTrue(open.contains("s.bound = true"))
        assertTrue(open.contains("startIfReady()"))
        assertTrue(cameraSource("fun attach(").contains("main.execute { startIfReady() }"))
    }

    /**
     * Until then the bound camera is off: CameraX opens a camera only once its session reaches STARTED (it activates a
     * lifecycle's cameras at ON_START), and a session on standby stays below it.
     */
    @Test
    fun aBoundCameraStaysOffUntilItsPreviewShows() {
        assertFalse(SelfieCamera.STANDBY.isAtLeast(Lifecycle.State.STARTED))
    }

    /** SelfieCamera.kt from [start] to the end of that member: what needs a device is read from the source. */
    private fun cameraSource(start: String): String =
        File("src/main/java/fun/openbob/box/SelfieCamera.kt").readText().substringAfter(start).substringBefore("\n    }\n")
}
