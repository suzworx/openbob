package `fun`.openbob.box

import android.app.Activity
import android.content.Intent
import android.os.Looper
import android.view.View
import android.view.WindowManager
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSettings

/**
 * D-40.2-e6: Android 10 force-shows the system bars while a split is visible, so Bob's split half must not lay out under
 * them (the clock and icons drew over Bob's top-left). HOME Bob stays immersive and fullscreen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@Suppress("DEPRECATION")
class SplitBarsTest {
    private val app = RuntimeEnvironment.getApplication()
    private val live = ArrayList<ActivityController<out Activity>>()

    @get:Rule val frozen = FrozenBob()

    @Before fun permitted() {
        ShadowSettings.setCanDrawOverlays(true)
        shadowOf(app).grantPermissions("${app.packageName}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
    }

    /** Same drain as MainActivityBackToBobTest: Bob's frame loop must not leave a dropped frame for later tests. */
    @After fun drained() {
        for (c in live) if (!c.get().isDestroyed) c.pause().stop().destroy()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    private val fullscreenLayout = View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
        View.SYSTEM_UI_FLAG_FULLSCREEN

    private fun <T : Activity> shown(c: ActivityController<T>): T {
        live += c
        c.setup()
        c.get().onWindowFocusChanged(true)
        return c.get()
    }

    @Test fun theSplitHalfNeverAsksForAFullscreenLayout() {
        val a = shown(Robolectric.buildActivity(SplitActivity::class.java))
        assertEquals("no fullscreen layout flags", 0, a.window.decorView.systemUiVisibility and fullscreenLayout)
        assertEquals("no FLAG_FULLSCREEN", 0, a.window.attributes.flags and WindowManager.LayoutParams.FLAG_FULLSCREEN)
    }

    @Test fun homeBobStaysImmersiveAndFullscreen() {
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(app.packageName)
        val a = shown(Robolectric.buildActivity(MainActivity::class.java, home))
        assertEquals("fullscreen layout flags", fullscreenLayout, a.window.decorView.systemUiVisibility and fullscreenLayout)
        assertTrue("FLAG_FULLSCREEN", a.window.attributes.flags and WindowManager.LayoutParams.FLAG_FULLSCREEN != 0)
    }
}
