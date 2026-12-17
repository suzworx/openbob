package `fun`.openbob.box

import android.graphics.Bitmap
import android.view.PixelCopy
import okhttp3.OkHttpClient
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Row 15.2: the mirror's Android half must survive its own shutdown (a late PixelCopy callback after close). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class MirrorCaptureTest {
    /**
     * close() shuts the encode executor down; the PixelCopy callback can still arrive afterwards. It must drop the
     * frame, never submit to the shut-down executor (which would throw RejectedExecutionException on the main thread).
     */
    @Test
    fun aCopyThatFinishesAfterCloseIsDroppedWithoutThrowing() {
        val capture = MirrorCapture(RuntimeEnvironment.getApplication(), OkHttpClient(),
            "wss://api.heybob.xyz/v2/cardputer", token = { "token" }, cameraOn = { false })
        capture.close()
        capture.onCopied(Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888), PixelCopy.SUCCESS)
    }
}
