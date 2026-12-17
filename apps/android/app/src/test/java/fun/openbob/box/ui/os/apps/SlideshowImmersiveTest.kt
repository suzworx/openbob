package `fun`.openbob.box.ui.os.apps

import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performTouchInput
import `fun`.openbob.box.ui.os.LocalImmersive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * D-40.4-e2: the slideshow page under a test clock. Three quiet seconds take its controls away and claim the whole screen
 * (the immersive holder); a touch brings the controls back and drops the claim, and so does leaving the page. A photo page
 * opened from the grid keeps its controls.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class SlideshowImmersiveTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    /** Hosts [content] in a plain ComponentActivity, registered here (the unit tests have no merged test manifest). */
    private fun show(content: @Composable () -> Unit) {
        val app = RuntimeEnvironment.getApplication()
        val host = ComponentName(app, ComponentActivity::class.java)
        shadowOf(app.packageManager).addActivityIfNotPresent(host)
        shadowOf(app.packageManager).addIntentFilterForActivity(host,
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        ActivityScenario.launch(ComponentActivity::class.java).onActivity { it.setContent(content = content) }
    }

    private val holders = mutableStateMapOf<String, Int>()
    private val photos = listOf(GalleryPhoto("p0", 2), GalleryPhoto("p1", 1))

    private object NoPictures : PhotoSource {
        override val state: StateFlow<PhotoSource.State> = MutableStateFlow(PhotoSource.State(loading = false))
        override val hidden: StateFlow<Set<String>> = MutableStateFlow(emptySet())
        override suspend fun refresh() = Unit
        override suspend fun bitmap(id: String, maxPx: Int): Bitmap? = null
    }

    private fun held(): Int = holders[PHOTOS] ?: 0

    @Test
    fun quietSecondsMakeTheSlideshowImmersiveAndATouchOrLeavingEndsIt() {
        var open by mutableStateOf(true)
        rule.mainClock.autoAdvance = false
        show {
            CompositionLocalProvider(LocalImmersive provides holders) {
                if (open) PhotoViewer(photos, 0, slideshow = true, repo = NoPictures, onDelete = null)
            }
        }

        rule.mainClock.advanceTimeByFrame()
        rule.onNodeWithContentDescription("Pause").assertExists()
        assertEquals(0, held())

        rule.mainClock.advanceTimeBy(Gallery.CONTROLS_MS + 1_000)
        rule.onNodeWithContentDescription("Pause").assertDoesNotExist()
        assertEquals(1, held())

        rule.onRoot().performTouchInput { click(Offset(width / 2f, height / 2f)) }
        // The touch's state write reaches composition at the next sync (no clock is advanced by it).
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(100)
        rule.onNodeWithContentDescription("Pause").assertExists()
        assertEquals(0, held())

        rule.mainClock.advanceTimeBy(Gallery.CONTROLS_MS + 1_000)
        assertEquals(1, held())
        rule.runOnUiThread { open = false }
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(100)
        assertEquals(0, held())
    }

    @Test
    fun aPhotoPageFromTheGridKeepsItsControls() {
        rule.mainClock.autoAdvance = false
        show {
            CompositionLocalProvider(LocalImmersive provides holders) {
                PhotoViewer(photos, 0, slideshow = false, repo = NoPictures, onDelete = null)
            }
        }

        rule.mainClock.advanceTimeBy(Gallery.CONTROLS_MS + 2_000)
        rule.onNodeWithContentDescription("Slideshow").assertExists()
        assertEquals(0, held())
    }
}
