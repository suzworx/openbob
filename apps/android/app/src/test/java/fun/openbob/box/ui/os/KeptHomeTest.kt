package `fun`.openbob.box.ui.os

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.os.components.RECENTS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * The home stays composed under an app and while Bob has the floor (row 32.2, KeptHome), and is then out of reach and out
 * of the screen reader's tree: a tap anywhere on the Portal's screen reaches only what is in front, and none of the home's
 * tiles is read out. A hidden home that took touches would open the Camera or Photos from under Timers, for a child
 * tapping an empty part of the screen. The real AndroidComposeView on the Portal's screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class KeptHomeTest {
    private val home = OsModel()
    private val timers = home.copy(stack = home.stack + Surface.App(TIMERS), recents = listOf(TIMERS))

    @Test fun aHomeUnderAnAppTakesNoTapAndIsNotRead() {
        val shell = show(after = timers, shown = true)
        assertEquals("the hidden home's tiles read out", emptyList<String>(), shell.labels.filter { it in HOME_ONLY })
        assertEquals("taps that reached the hidden home's tiles", emptyList<String>(), shell.gone.filter { it in home.tiles })
        assertTrue("the taps reached the app in front (its Back)", shell.backs > 0)
    }

    @Test fun aHomeThatMadeWayForBobTakesNoTapAndIsNotRead() {
        val shell = show(after = home, shown = false)
        assertEquals(emptyList<String>(), shell.labels.filter { it in HOME_ONLY })
        assertEquals("taps through a home that made way for Bob", emptyList<String>(), shell.gone)
    }

    /** The probe itself: with the home in front (back from the app), the same taps reach its tiles and they are read. */
    @Test fun theHomeInFrontTakesTheTapsAndIsRead() {
        val shell = show(after = home, shown = true, via = timers)
        assertEquals("every home-only tile read out", HOME_ONLY.toSet(), shell.labels.filter { it in HOME_ONLY }.toSet())
        assertTrue("the taps reached every tile: ${shell.gone.toSet()}", shell.gone.toSet().containsAll(home.tiles))
    }

    /** Recents, kept once opened (row 32.2), behind the home it went back to: its cards and Back take no tap, none is read. */
    @Test fun aKeptRecentsBehindTheHomeTakesNoTapAndIsNotRead() {
        val recents = home.copy(stack = home.stack + Surface.Recents, recents = listOf(TIMERS))
        val shell = show(after = home, shown = true, via = recents)
        assertEquals("the hidden Recents read out", emptyList<String>(), shell.labels.filter { it == RECENTS })
        assertEquals("taps that reached the hidden Recents' Back", 0, shell.backs)
    }

    /** All apps likewise: its tiles the home does not show take no tap and are not read, and its Back takes none. */
    @Test fun aKeptAllAppsBehindTheHomeTakesNoTapAndIsNotRead() {
        val apps = home.copy(stack = home.stack + Surface.App(Catalog.APPS), recents = listOf(Catalog.APPS))
        val shell = show(after = home, shown = true, via = apps)
        val appsOnly = home.apps.filter { it !in home.tiles }
        assertTrue("All apps has tiles the home lacks", appsOnly.isNotEmpty())
        assertEquals("the hidden All apps' tiles read out", emptyList<String>(), shell.labels.filter { it in appsOnly.mapNotNull { a -> Catalog.find(a)?.label } })
        assertEquals("taps that reached the hidden All apps' tiles", emptyList<String>(), shell.gone.filter { it in appsOnly })
        assertEquals("taps that reached the hidden All apps' Back", 0, shell.backs)
    }

    private class Shell(val labels: List<String>, val gone: List<String>, val backs: Int)

    /** The home shown first (as every start), then [via] and [after] with the surface [shown] or not; a tap every 40 px. */
    private fun show(after: OsModel, shown: Boolean, via: OsModel? = null): Shell {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var os by mutableStateOf(home)
        var visible by mutableStateOf(true)
        val gone = mutableListOf<String>()
        var backs = 0
        val view = ComposeView(activity).apply {
            setContent {
                OsSurface(visible, os, BOX, LIVE, reduced = false, onGo = { target, _ -> gone += target }, onBack = { backs++ },
                    onCloseRecent = {}, onNightCalm = {})
            }
        }
        activity.setContentView(view)
        val looper = shadowOf(Looper.getMainLooper())
        // Every move settles (the surface spring about 350 ms, a fade 200 ms).
        looper.idleFor(Duration.ofSeconds(2))
        for (next in listOfNotNull(via, after)) {
            os = next
            looper.idleFor(Duration.ofSeconds(2))
        }
        visible = shown
        looper.idleFor(Duration.ofSeconds(2))
        val root = view.getChildAt(0) as ViewRootForTest
        val labels = root.semanticsOwner.getAllSemanticsNodes(mergingEnabled = true).flatMap { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } + node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
        }
        for (x in 20 until view.width step 40) for (y in 20 until view.height step 40) {
            val t = SystemClock.uptimeMillis()
            view.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x.toFloat(), y.toFloat(), 0))
            view.dispatchTouchEvent(MotionEvent.obtain(t, t + 20, MotionEvent.ACTION_UP, x.toFloat(), y.toFloat(), 0))
            looper.idleFor(Duration.ofMillis(400))
        }
        assertTrue("the view is the Portal's screen (${view.width} x ${view.height})", view.width >= 1200 && view.height >= 700)
        return Shell(labels, gone, backs)
    }

    private companion object {
        val BOX = BoxModel(screen = Screen.Ready, hasToken = true)
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        /** The home's tiles whose words the Timers app does not show (Photos, Camera, Settings, Games, ... All apps). */
        val HOME_ONLY = OsModel().tiles.filter { it != TIMERS }.mapNotNull { Catalog.find(it)?.label }
    }
}
