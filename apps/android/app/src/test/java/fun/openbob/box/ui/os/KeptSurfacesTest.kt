package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsModel
import kotlinx.coroutines.runBlocking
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

/** All apps, kept once opened (row 32.2, B-32.2-g), opens at the top every time, never where it was left. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class KeptSurfacesTest {
    @Test fun allAppsOpensAtTheTopEveryTime() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var shown by mutableStateOf(true)
        val scroll = ScrollState(0)
        val view = ComposeView(activity).apply {
            setContent {
                CompositionLocalProvider(LocalKeptShown provides shown) { AppsApp(EVERY_APP, BOX, { _, _ -> }, scroll) }
            }
        }
        activity.setContentView(view)
        val looper = shadowOf(Looper.getMainLooper())
        looper.idleFor(Duration.ofSeconds(1))
        assertTrue("All apps scrolls here (max ${scroll.maxValue})", scroll.maxValue > 0)
        runBlocking { scroll.scrollTo(scroll.maxValue) }
        looper.idleFor(Duration.ofSeconds(1))
        shown = false
        looper.idleFor(Duration.ofSeconds(1))
        shown = true
        looper.idleFor(Duration.ofSeconds(1))
        assertEquals("All apps reopened scrolled", 0, scroll.value)
    }

    private companion object {
        val BOX = BoxModel(screen = Screen.Ready, hasToken = true)
        val EVERY_APP = OsModel(enabledApps = Catalog.appIds)
    }
}
