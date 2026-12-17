package `fun`.openbob.box.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.text.TextLayoutResult
import `fun`.openbob.box.BoxVisuals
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
 * The line under Bob is laid out once: a switch Home -> Timers -> Home moves it between his column and the full width in
 * placement and never lays its text out again (row 32.2, the Portal's 1201l profile: 11 to 17 layoutText samples a round).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class LineLayoutTest {
    @Test fun aSwitchThereAndBackLaysTheLineOutOnce() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var spot by mutableStateOf(Spot.HOME)
        var layouts = 0
        val counted: (TextLayoutResult) -> Unit = { layouts++ }
        val visuals = { BoxVisuals() }
        val view = ComposeView(activity).apply {
            setContent {
                // As the screen calls it: the switch recomposes the call site, and the line (all its inputs equal) skips.
                Box(Modifier.fillMaxSize()) {
                    BottomLine(SAY, 0L, visuals, docked = true, rememberColumn(spot), onLayout = counted)
                }
            }
        }
        activity.setContentView(view)
        val looper = shadowOf(Looper.getMainLooper())
        looper.idleFor(Duration.ofSeconds(2))
        val canvas = Canvas(Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888))
        for (next in listOf(Spot.PEEK, Spot.HOME)) {
            spot = next
            looper.idleFor(Duration.ofSeconds(2))
            // Robolectric draws no frame, and Compose measures what changed as it draws: draw one as the Portal would.
            view.draw(canvas)
            looper.idleFor(Duration.ofSeconds(2))
        }
        assertEquals("text layouts of the line over Home -> Timers -> Home", 1, layouts)
    }

    private companion object {
        val SAY = Line.Say("Tap to talk", soft = true)
    }
}
