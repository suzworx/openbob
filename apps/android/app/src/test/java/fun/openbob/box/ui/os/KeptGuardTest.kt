package `fun`.openbob.box.ui.os

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.ComposeView
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.OsModel
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * A hidden kept surface takes no tap, and leaves it to the stage (row 32.2, B-32.2-d3, B-32.2-d4). Mid-exit the hidden
 * home is still placed and painted, so its tiles are off (LocalKeptShown), not its alpha, and a tap on one opens nothing.
 * The tap must still reach BoxScreen's own handler around the shell (a detectTapGestures on an ancestor): a guard that
 * ate every touch of a hidden kept surface starved it, and tapping Bob, stopping a ring and lifting the night's glow broke.
 * The real OsSurface under an ancestor tap handler as BoxScreen's, on the Portal's screen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class KeptGuardTest {
    @Test fun aHiddenHomeTileTakesNoTapAndTheStageGetsIt() {
        val taps = tapFirstTile(hide = true)
        assertEquals("tiles opened through a hidden home", emptyList<String>(), taps.gone)
        assertEquals("taps that reached the stage's handler", 1, taps.stage)
    }

    @Test fun anEmptySpotOverAHiddenHomeReachesTheStage() {
        val taps = tapFirstTile(hide = true, at = { w, h -> w - 40f to h / 2f })
        assertEquals("taps that reached the stage's handler", 1, taps.stage)
    }

    /** The probe: the home in front takes the tap on its tile, and the stage does not. */
    @Test fun aShownHomeTileTakesItsTap() {
        val taps = tapFirstTile(hide = false)
        assertEquals("tiles opened", listOf(OsModel().tiles.first()), taps.gone)
        assertEquals("taps that reached the stage's handler", 0, taps.stage)
    }

    private class Taps(val gone: List<String>, val stage: Int)

    /** The home shown, then (with [hide]) hidden and tapped 50 ms into its exit, at the first tile's middle unless [at]. */
    private fun tapFirstTile(hide: Boolean, at: ((Float, Float) -> Pair<Float, Float>)? = null): Taps {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var shown by mutableStateOf(true)
        val gone = mutableListOf<String>()
        var stage = 0
        val view = ComposeView(activity).apply {
            setContent {
                Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures(onTap = { stage++ }) }) {
                    OsSurface(shown, OsModel(), BOX, LIVE, reduced = false, onGo = { target, _ -> gone += target }, onBack = {},
                        onCloseRecent = {}, onNightCalm = {})
                }
            }
        }
        activity.setContentView(view)
        val looper = shadowOf(Looper.getMainLooper())
        looper.idleFor(Duration.ofSeconds(2))
        if (hide) {
            shown = false
            looper.idleFor(Duration.ofMillis(50))
        }
        val (x, y) = at?.invoke(view.width.toFloat(), view.height.toFloat())
            ?: ((OsLayout.tileX(0) + OsLayout.TILE_W / 2).toFloat() to (OsLayout.tileY(0) + OsLayout.TILE_H / 2).toFloat())
        val t = SystemClock.uptimeMillis()
        view.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0))
        view.dispatchTouchEvent(MotionEvent.obtain(t, t + 40, MotionEvent.ACTION_UP, x, y, 0))
        looper.idleFor(Duration.ofSeconds(1))
        return Taps(gone, stage)
    }

    private companion object {
        val BOX = BoxModel(screen = Screen.Ready, hasToken = true)
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
    }
}
