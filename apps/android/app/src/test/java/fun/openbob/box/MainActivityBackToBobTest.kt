package `fun`.openbob.box

import android.content.Intent
import android.os.Looper
import java.time.Duration
import `fun`.openbob.box.os.OsModel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.After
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
import org.robolectric.shadows.ShadowLog
import org.robolectric.shadows.ShadowSettings

/**
 * D-40.1-b3: MainActivity's Back to Bob hooks on the real activity. Bob stopping after a launch of his shows the button,
 * Bob resuming hides it and forgets the launch, a finish or a configuration change never shows it, and guest mode
 * starting over the launched app brings Bob's HOME to the front (plan 40.1). The mic is never granted, so the
 * controller never starts its socket or microphone.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class MainActivityBackToBobTest {
    private val app = RuntimeEnvironment.getApplication()
    private val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(app.packageName)

    @get:Rule val frozen = FrozenBob()

    @Before fun permitted() {
        ShadowSettings.setCanDrawOverlays(true)
        // The merged manifest's signature permission for ControlBridge's not-exported receiver (granted on a device).
        shadowOf(app).grantPermissions("${app.packageName}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
        ShadowLog.clear()
    }

    private val live = ArrayList<ActivityController<MainActivity>>()

    private fun started(): ActivityController<MainActivity> =
        Robolectric.buildActivity(MainActivity::class.java, home).setup().also { live += it }

    /**
     * The whole shell keeps Bob's frame loop running, so Compose's shared main dispatcher always has a frame queued.
     * Robolectric clears the main looper between tests, which would drop that queued frame while the dispatcher still
     * believes it is scheduled, and every later Compose test in this sandbox would get no frames. So: destroy every
     * activity still alive, then let the last frames run until nothing more is queued.
     */
    @After fun drained() {
        for (c in live) if (!c.get().isDestroyed) c.pause().stop().destroy()
        // A launch still remembered while Bob is stopped (not closed) keeps the button's check re-posting: end it.
        (app as BobApp).boxOrNull?.backToBob?.hide()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    private fun os(a: MainActivity): OsController =
        (a.application as BobApp).box.os

    /** A launch of Bob's (what OsController's launch runner records) without a second app to start. */
    private fun launched(a: MainActivity, pkg: String?) =
        OsController::class.java.getDeclaredField("launched").apply { isAccessible = true }.set(os(a), pkg)

    private fun button(a: MainActivity): BackToBobOverlay =
        (a.application as BobApp).box.backToBob

    private fun shownLines() = ShadowLog.getLogsForTag("BobBox").count { it.msg == "back to bob shown" }

    @Test fun aLaunchThenStopShowsTheButtonAndResumeHidesItAndForgetsTheLaunch() {
        val c = started()
        launched(c.get(), "com.example.zoo")
        c.pause().stop()
        assertTrue("shown after the stop", button(c.get()).showing)

        c.restart().resume()
        assertFalse("hidden on resume", button(c.get()).showing)
        assertNull("launch forgotten", os(c.get()).launched)
        c.pause().stop().destroy()
    }

    @Test fun finishingNeverShowsTheButton() {
        val c = started()
        launched(c.get(), "com.example.zoo")
        c.get().finish()
        c.pause().stop()
        assertEquals(0, shownLines())
        c.destroy()
    }

    @Test fun aConfigurationChangeNeverShowsTheButton() {
        val c = started()
        launched(c.get(), "com.example.zoo")
        c.recreate()
        assertEquals(0, shownLines())
        c.pause().stop().destroy()
    }

    @Test fun guestModeStartingOverTheLaunchedAppBringsBobFront() {
        val c = started()
        launched(c.get(), "com.example.zoo")
        c.pause().stop()
        val shadow = shadowOf(app)
        while (shadow.nextStartedActivity != null) Unit

        @Suppress("UNCHECKED_CAST")
        val model = OsController::class.java.getDeclaredField("_model").apply { isAccessible = true }.get(os(c.get())) as MutableStateFlow<OsModel>
        model.value = model.value.copy(guest = "Grandma")
        shadowOf(Looper.getMainLooper()).idle()

        val next = shadow.nextStartedActivity
        assertTrue("Bob's HOME started", next?.hasCategory(Intent.CATEGORY_HOME) == true)
        assertEquals(app.packageName, next?.`package`)
        c.destroy()
    }
}
