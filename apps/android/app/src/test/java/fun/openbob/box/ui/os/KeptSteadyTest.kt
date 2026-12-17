package `fun`.openbob.box.ui.os

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.ComposeView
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
 * Showing or hiding a kept surface only places and draws it again, never measures it (row 32.2, B-32.2-i). On the Portal
 * the measure and place of the whole tree on a switch cost 8 to 11 ms: Kept's modifier chain and measure policy changed
 * with its visibility, so the root Layout was measured again. A measure-counting modifier on the kept surface's own node.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class KeptSteadyTest {
    @Test fun aSwitchMeasuresTheKeptSurfaceNoMore() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var visible by mutableStateOf(true)
        var measures = 0
        val view = ComposeView(activity).apply {
            setContent {
                val count = remember { Modifier.layout { m, c -> measures++; val p = m.measure(c); layout(p.width, p.height) { p.place(0, 0) } } }
                Kept(visible, grow = true, modifier = count) { Box(Modifier.fillMaxSize()) }
            }
        }
        activity.setContentView(view)
        val looper = shadowOf(Looper.getMainLooper())
        // Robolectric draws no frame of its own: each frame of the switch is drawn by hand, which lays the tree out first.
        looper.idleFor(Duration.ofSeconds(1))
        val canvas = Canvas(Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888))
        fun frames(n: Int) = repeat(n) { looper.idleFor(Duration.ofMillis(16)); view.draw(canvas) }
        frames(60)
        measures = 0
        for (next in listOf(false, true)) {
            visible = next
            frames(60)
        }
        assertEquals("measures of the kept surface on a hide and a show", 0, measures)
    }
}
