package `fun`.openbob.box.ui.os

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.net.RoutineItem
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Slide
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.LocalWallTime
import `fun`.openbob.box.ui.os.components.OFFLINE_LINE
import `fun`.openbob.box.ui.os.components.PrivacyState
import `fun`.openbob.box.ui.os.components.STRIP_ACTION
import `fun`.openbob.box.ui.os.components.privacyLabel
import org.junit.After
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
 * Rows 2.1/17: over the cached slideshow a socket loss keeps the show on screen under the offline banner — the banner is
 * the one message (no second line under Bob), and the shell's surface is not hidden behind Bob's offline face.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
class AmbientOfflineTest {
    @get:Rule
    val rule = createEmptyComposeRule()

    private var scenario: ActivityScenario<ComponentActivity>? = null

    /** Bob's frame loop keeps a frame queued: close the host, then let the last frames run (ShellImmersiveTest's drain). */
    @After fun drained() {
        scenario?.close()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    @Test
    fun theCachedShowStaysOnScreenOfflineWithTheBannerAsItsOneMessage() {
        val os = OsModel(stack = listOf(Surface.Home, Surface.Ambient))
        val model = BoxModel(screen = Screen.Offline(AT + 4_000), hasToken = true, welcomed = true)
        rule.mainClock.autoAdvance = false
        show {
            CompositionLocalProvider(LocalWallTime provides AT) {
                BobOs(os, null, model, LIVE, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onTap = {},
                    onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {}, onGesture = {},
                    slides = listOf(Slide.Routine(RoutineItem("Morning news", "Sunny, 18 degrees", 1))))
            }
        }
        rule.mainClock.advanceTimeByFrame()
        // The cached show keeps the stage: its card's words are composed (the surface stays visible).
        rule.onNodeWithText("Morning news").assertExists()
        // The offline banner is the one message; Bob's offline line under him is gone.
        rule.onNodeWithText(OFFLINE_LINE).assertExists()
        rule.onAllNodesWithText("I can't reach the internet. I'll keep trying.").fetchSemanticsNodes().let {
            assertTrue("the offline reason is still under Bob: $it", it.isEmpty())
        }
        // The chrome is the slideshow's own (only the privacy dot), not Bob's offline face's full strip: the show has the stage.
        rule.onAllNodesWithContentDescription(STRIP_ACTION).fetchSemanticsNodes().let {
            assertTrue("the full strip is back over the show: $it", it.isEmpty())
        }
        rule.onAllNodesWithContentDescription(DOT).fetchSemanticsNodes().let {
            assertTrue("the privacy dot stays: $it", it.isNotEmpty())
        }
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

    private companion object {
        /** A pinned wall time, so no clock reads the real one. */
        const val AT = 1_700_000_000_000L
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true, online = false)
        /** The privacy dot's words while the mic is on and the camera off: the dot-only strip says them. */
        val DOT = privacyLabel(PrivacyState(micOn = true, cameraOn = false))
    }
}
