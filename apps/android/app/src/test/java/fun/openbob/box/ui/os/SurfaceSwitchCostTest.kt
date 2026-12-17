package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.ComposeView
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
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
 * One surface switch does only the shell work it needs (B-32.2-e). Every surface fills the screen, so the surface switch
 * animates no size: a SizeTransform there added a size animation to every switch, its states written as each frame
 * measured, on the Portal's main thread. The real AndroidComposeView on the Portal's screen; the home to Timers and back.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class SurfaceSwitchCostTest {
    @Test fun aSwitchThereAndBackWritesNoSizeAnimation() {
        val home = OsModel()
        val timers = home.copy(stack = home.stack + Surface.App("app:time:timers"), recents = listOf("app:time:timers"))
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var os by mutableStateOf(home)
        var measures = 0
        val view = ComposeView(activity).apply {
            setContent {
                Box(Modifier.layout { m, c -> measures++; val p = m.measure(c); layout(p.width, p.height) { p.place(0, 0) } }) {
                    OsSurface(true, os, BOX, LIVE, reduced = false, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onNightCalm = {})
                }
            }
        }
        activity.setContentView(view)
        val looper = shadowOf(Looper.getMainLooper())
        looper.idleFor(Duration.ofSeconds(2))
        var writes = 0
        val watch = Snapshot.registerApplyObserver { changed, _ -> writes += changed.size }
        measures = 0
        for (next in listOf(timers, home)) {
            os = next
            looper.idleFor(Duration.ofSeconds(2))
        }
        watch.dispose()
        println("B-32.2-e one switch there and back: $writes state writes, $measures root measures")
        assertTrue("state objects written by one switch there and back: $writes", writes <= SWITCH_WRITES)
    }

    private companion object {
        val BOX = BoxModel(screen = Screen.Ready, hasToken = true)
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        /**
         * Measured without the size animation (1336 with it, on 61c2d4938); 1332 since B-32.2-i, whose kept home holds its
         * visibility in one state (written once a switch) so a switch never measures it again.
         */
        const val SWITCH_WRITES = 1332
    }
}
