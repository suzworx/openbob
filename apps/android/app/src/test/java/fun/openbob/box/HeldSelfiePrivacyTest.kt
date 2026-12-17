package `fun`.openbob.box

import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

/**
 * E-10-c2: a photo kept across a restart is dropped the moment privacy comes on — the camera switch off, or a guest
 * arriving — though no selfie is on screen for an `EndSelfie` to drop. It is never sent later.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class HeldSelfiePrivacyTest {
    private val app = RuntimeEnvironment.getApplication() as BobApp
    private val dir get() = File(app.filesDir, "held-selfie")

    /** The files a previous run left behind: one JPEG and when it was taken, as [HeldSelfie] writes them. */
    private fun keptAcrossARestart() {
        dir.mkdirs()
        File(dir, "selfie.jpg").writeBytes(ByteArray(64) { 1 })
        File(dir, "selfie.taken").writeText(System.currentTimeMillis().toString())
        assertTrue("kept across the restart", dir.listFiles().orEmpty().isNotEmpty())
    }

    @Test
    fun theCameraGoingOffDropsAPhotoKeptAcrossARestart() {
        keptAcrossARestart()
        BoxController(app).allowCamera(false)
        assertTrue("the camera switch drops it", dir.listFiles().orEmpty().isEmpty())
        // The next run finds nothing to send, either.
        assertTrue(dir.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun aGuestArrivingDropsAPhotoKeptAcrossARestart() {
        keptAcrossARestart()
        BoxController(app).osState(guest = true, dndUntilMs = null, personality = null)
        assertTrue("the guest drops it", dir.listFiles().orEmpty().isEmpty())
    }
}
