package `fun`.openbob.box.ui.os

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Unpinned
import `fun`.openbob.box.ui.os.apps.BobApps
import `fun`.openbob.box.ui.os.apps.Gallery
import `fun`.openbob.box.ui.os.apps.GalleryPhoto
import `fun`.openbob.box.ui.os.apps.LocalBobApps
import `fun`.openbob.box.ui.os.apps.PHOTOS
import `fun`.openbob.box.ui.os.apps.PhotoSource
import `fun`.openbob.box.ui.os.components.BACK
import `fun`.openbob.box.ui.os.components.HOME
import `fun`.openbob.box.ui.os.components.PrivacyState
import `fun`.openbob.box.ui.os.components.RECENTS
import `fun`.openbob.box.ui.os.components.STRIP_ACTION
import `fun`.openbob.box.ui.os.components.privacyLabel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * D-40.4-e4: the immersive slideshow end to end, in the real shell ([BobOs] around [fun.openbob.box.ui.BoxView]) under a
 * test clock. Three quiet seconds take the slideshow's controls away and the shell's chrome with them: the dock (its Home,
 * Recents) and the strip go, the privacy dot stays. A banner on top brings the dock and the strip back.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
class ShellImmersiveTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private var scenario: ActivityScenario<ComponentActivity>? = null

    /**
     * The whole shell keeps Bob's frame loop running, so Compose's shared main dispatcher always has a frame queued; a
     * looper cleared under it starves every later Compose test in this sandbox. Close the host, then let the last frames run.
     */
    @After fun drained() {
        scenario?.close()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    @Test
    fun theSlideshowHidesTheDockAndStripButKeepsTheDotUntilABanner() {
        val slideshow = OsMachine.step(OsMachine.step(OsModel(guestServer = true), OsEvent.Go(PHOTOS, null, Source.TOUCH), 0).model,
            OsEvent.Go(PHOTOS, Gallery.SLIDESHOW, Source.TOUCH), 0).model
        var os by mutableStateOf(slideshow)
        rule.mainClock.autoAdvance = false
        show {
            CompositionLocalProvider(LocalBobApps provides Apps) {
                BobOs(os, null, READY, LIVE, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onTap = {},
                    onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {}, onGesture = {})
            }
        }

        // Opened: the slideshow's controls, the dock and the strip are all there.
        rule.mainClock.advanceTimeByFrame()
        rule.onNodeWithContentDescription("Pause").assertExists()
        rule.onNodeWithText(HOME).assertExists()
        rule.onNodeWithText(RECENTS).assertExists()
        rule.onNodeWithContentDescription(STRIP_ACTION).assertExists()
        assertHeader(shown = true)

        // Quiet past the controls' time and the dock's exit: only the photo and the privacy dot stay.
        rule.mainClock.advanceTimeBy(Gallery.CONTROLS_MS + OsMotion.SHEET_OUT_MS + 1_000)
        rule.onNodeWithContentDescription("Pause").assertDoesNotExist()
        rule.onNodeWithText(HOME).assertDoesNotExist()
        rule.onNodeWithText(RECENTS).assertDoesNotExist()
        rule.onNodeWithContentDescription(STRIP_ACTION).assertDoesNotExist()
        assertHeader(shown = false)
        assertTrue("the privacy dot stays", rule.onAllNodesWithContentDescription(DOT).fetchSemanticsNodes().isNotEmpty())

        // A banner on top ends the hold: the dock and the strip come back (the dot never left).
        rule.runOnUiThread { os = os.copy(undo = Unpinned("app:music", 0, Long.MAX_VALUE)) }
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithText(HOME).assertExists()
        rule.onNodeWithText(RECENTS).assertExists()
        rule.onNodeWithContentDescription(STRIP_ACTION).assertExists()
        assertHeader(shown = true)
    }

    /** The Photos page's own header ([AppSurface] reads LocalImmersiveChrome): its Back chevron and its title heading. */
    private fun assertHeader(shown: Boolean) {
        val back = rule.onAllNodesWithContentDescription(BACK).fetchSemanticsNodes().isNotEmpty()
        val title = rule.onAllNodes(isHeading() and hasText(PHOTOS_TITLE)).fetchSemanticsNodes().isNotEmpty()
        assertEquals("the page's Back", shown, back)
        assertEquals("the page's title", shown, title)
    }

    /** Hosts [content] in a plain ComponentActivity, registered here (the unit tests have no merged test manifest). */
    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        val app = RuntimeEnvironment.getApplication()
        val host = ComponentName(app, ComponentActivity::class.java)
        shadowOf(app.packageManager).addActivityIfNotPresent(host)
        shadowOf(app.packageManager).addIntentFilterForActivity(host,
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        scenario = ActivityScenario.launch(ComponentActivity::class.java).onActivity { it.setContent(content = content) }
    }

    private object Photos : PhotoSource {
        override val state: StateFlow<PhotoSource.State> =
            MutableStateFlow(PhotoSource.State(listOf(GalleryPhoto("p0", 2), GalleryPhoto("p1", 1)), loading = false))
        override val hidden: StateFlow<Set<String>> = MutableStateFlow(emptySet())
        override suspend fun refresh() = Unit
        override suspend fun bitmap(id: String, maxPx: Int): Bitmap? = null
    }

    private object Apps : BobApps {
        override val gallery: PhotoSource = Photos
        override fun takePhoto(countdownS: Int) = Unit
        override fun cancelTimer(id: String) = Unit
        override fun saveDrawing(jpeg: ByteArray) = false
    }

    private companion object {
        val READY = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        /** The privacy dot's words while the mic is on and the camera off: the pill, and the dot-only strip, say them. */
        val DOT = privacyLabel(PrivacyState(micOn = true, cameraOn = false))
        /** The title the Photos page's header shows. */
        val PHOTOS_TITLE = Catalog.find(PHOTOS)!!.label
    }
}
