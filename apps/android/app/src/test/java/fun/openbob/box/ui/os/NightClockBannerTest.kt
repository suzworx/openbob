package `fun`.openbob.box.ui.os

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.ui.CLOCK_FORMAT
import `fun`.openbob.box.ui.LocalWallTime
import `fun`.openbob.box.ui.NIGHT_CLOCK_BASELINE
import `fun`.openbob.box.ui.Type
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.text.SimpleDateFormat
import java.time.Duration
import java.util.Date
import java.util.Locale

/**
 * E-11.3-a2: under the night's calm a baby (or urgent) banner never covers the big NightClock. The clock steps out while a
 * banner shows and comes back once it goes; at no point does the clock's box intersect the banner's.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
class NightClockBannerTest {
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
    fun theNightClockNeverSitsUnderABabyOrUrgentBanner() {
        var os by mutableStateOf(OsModel())
        rule.mainClock.autoAdvance = false
        show {
            CompositionLocalProvider(LocalWallTime provides AT) {
                BobOs(os, null, READY, NIGHT, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onTap = {},
                    onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {}, onGesture = {})
            }
        }
        rule.mainClock.advanceTimeBy(SETTLE_MS)
        assertTrue("the night clock shows with no banner", clock() != null)

        for (kind in listOf(AlertKind.BABY, AlertKind.URGENT)) {
            rule.runOnUiThread { os = OsModel(alerts = listOf(Alert("a1", kind, "Wake up", atMs = 5))) }
            rule.mainClock.advanceTimeBy(SETTLE_MS)
            val banner = banner()
            assertTrue("$kind: its banner shows under the calm", banner != null)
            val c = clock()
            assertFalse("$kind: the clock $c sits under the banner $banner", c != null && c.overlaps(banner!!))

            rule.runOnUiThread { os = OsModel() }
            rule.mainClock.advanceTimeBy(SETTLE_MS)
            assertTrue("$kind: the clock comes back once the banner goes", clock() != null)
        }
    }

    /**
     * The NightClock's box while it is on screen (the node that reads the pinned time; the strip is only its dot under the
     * calm): its figures' band, from night-clock-y to their baseline, across the screen. From the tokens, not the node's
     * bounds, which Robolectric measures with a stand-in font a few pixels wide.
     */
    private fun clock(): Rect? = rule.onAllNodes(hasText(TIME)).fetchSemanticsNodes().firstOrNull()
        ?.let { Rect(0f, NIGHT_CLOCK_BASELINE - 0.705f * Type.nightClock.fontSize.value, 1280f, NIGHT_CLOCK_BASELINE) }

    /** The banner's box: the alert card's live region (assertive for urgent and baby). */
    private fun banner(): Rect? = rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
        .fetchSemanticsNodes().firstOrNull()?.boundsInRoot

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
        /** A pinned wall time, so the clock's words are known. */
        const val AT = 1_700_000_000_000L
        val TIME: String = SimpleDateFormat(CLOCK_FORMAT, Locale.getDefault()).format(Date(AT / 60_000 * 60_000))
        /** Past every fade and beat (Motion.STATE in, the surface spring, the exit). */
        const val SETTLE_MS = 2_000L
        val READY = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
        val NIGHT = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true, night = true, calm = true)
    }
}
