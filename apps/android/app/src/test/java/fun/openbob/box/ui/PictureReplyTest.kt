package `fun`.openbob.box.ui

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.DpRect
import androidx.test.core.app.ActivityScenario
import `fun`.openbob.box.PictureShow
import `fun`.openbob.box.PictureWait
import `fun`.openbob.box.wire.Server
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * I-42.1-e: while the picture is up and Bob speaks, his reply line and the picture's caption and source are both on
 * screen, the reply above the caption, never overlapping it (the mock hid his reply under the caption's strip).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
class PictureReplyTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private var scenario: ActivityScenario<ComponentActivity>? = null

    @After fun drained() {
        scenario?.close()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(5) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    @Test
    fun theReplySitsAboveTheCaptionAndNeitherCoversTheOther() {
        show { PictureSurface(PICTURE, image(), onTap = {}, reply = { Text(REPLY) }, reduced = false) }
        rule.waitForIdle()

        val reply = rule.onNodeWithText(REPLY).getUnclippedBoundsInRoot()
        val caption = rule.onNodeWithText(CAPTION).getUnclippedBoundsInRoot()
        val source = rule.onNodeWithText(SOURCE).getUnclippedBoundsInRoot()
        assertTrue("the reply has room: $reply", reply.right > reply.left && reply.bottom > reply.top)
        assertTrue("the caption has room: $caption", caption.right > caption.left && caption.bottom > caption.top)
        assertTrue("reply $reply clear of caption $caption", !overlaps(reply, caption))
        assertTrue("reply $reply clear of source $source", !overlaps(reply, source))
        assertTrue("the reply stands above the caption", reply.bottom <= caption.top)
    }

    @Test
    fun withoutAReplyTheCaptionStaysAlone() {
        show { PictureSurface(PICTURE, image(), onTap = {}, reduced = false) }
        rule.waitForIdle()
        rule.onNodeWithText(CAPTION).assertExists()
        rule.onNodeWithText(REPLY).assertDoesNotExist()
    }

    /** Row 42.1 B3: the loading surface holds the ground, its corner Bob and Bob's reply while the one sweep runs. */
    @Test
    fun theWaitSurfaceShowsItsBobAndReplyWhileTheSweepRuns() {
        show { PictureSurface(null, null, onTap = {}, reply = { Text(REPLY) }, wait = WAIT, reduced = false) }
        rule.waitForIdle()
        rule.onNodeWithContentDescription(PICTURE_FINDING).assertExists()
        rule.onNodeWithText(REPLY).assertExists()
    }

    /** Reduced motion stills the same surface: the ground, the corner Bob and the reply, with no moving sweep. */
    @Test
    fun theWaitSurfaceUnderReducedMotionKeepsEverythingButTheSweep() {
        show { PictureSurface(null, null, onTap = {}, reply = { Text(REPLY) }, wait = WAIT, reduced = true) }
        rule.waitForIdle()
        rule.onNodeWithContentDescription(PICTURE_FINDING).assertExists()
        rule.onNodeWithText(REPLY).assertExists()
        assertNull("reduced motion draws no sweep", pictureSweep(reduced = true, progress = 0.4f))
    }

    private fun image(): Bitmap = Bitmap.createBitmap(120, 80, Bitmap.Config.ARGB_8888)

    private fun overlaps(a: DpRect, b: DpRect): Boolean = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

    /** Hosts [content] in a plain ComponentActivity, registered here (the unit tests have no merged test manifest). */
    private fun show(content: @Composable () -> Unit) {
        val app = RuntimeEnvironment.getApplication()
        val host = ComponentName(app, ComponentActivity::class.java)
        shadowOf(app.packageManager).addActivityIfNotPresent(host)
        shadowOf(app.packageManager).addIntentFilterForActivity(host,
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        scenario = ActivityScenario.launch(ComponentActivity::class.java).onActivity { it.setContent(content = content) }
    }

    private companion object {
        const val CAPTION = "The Moon over a quiet sea"
        const val SOURCE = "Saved picture"
        const val REPLY = "I couldn't find that, here's a saved picture of the Moon"
        val PICTURE = PictureShow("6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab", CAPTION, SOURCE, Server.Picture.Layout.FULL, 0, 12_000,
            shown = true, seconds = 12)
        val WAIT = PictureWait("turn_0123456789abcdef0123", 4_000)
    }
}
