package `fun`.openbob.box

import android.content.ActivityNotFoundException
import android.content.ContextWrapper
import android.content.Intent
import android.media.AudioManager
import android.os.Looper
import java.time.Duration
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.ResolveInfo
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import `fun`.openbob.box.os.OsEffect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSettings
import org.robolectric.shadows.ShadowWindowManagerImpl

/**
 * D-40.1-b: the floating "Back to Bob" button. The Launch runner remembers the package (memory only), Bob stopping after
 * it puts the button up, Bob resuming takes it down and forgets the launch, so a later stop for another reason (a Meta
 * panel) shows nothing. No overlay permission: nothing shows and nothing crashes. A tap starts Bob's HOME.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class BackToBobOverlayTest {
    private val app = RuntimeEnvironment.getApplication()
    private val windows: ShadowWindowManagerImpl = Shadow.extract(app.getSystemService(WindowManager::class.java))
    private val logs = ArrayList<String>()
    private val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    private fun resolve(pkg: String): ResolveInfo = ResolveInfo().apply {
        nonLocalizedLabel = "Label of $pkg"
        activityInfo = ActivityInfo().apply {
            packageName = pkg
            name = "$pkg.Main"
            applicationInfo = ApplicationInfo().apply { packageName = pkg }
        }
    }

    private fun controller(): OsController {
        val pm = shadowOf(app.packageManager)
        pm.addResolveInfoForIntent(launcher, resolve("com.example.zoo"))
        pm.addResolveInfoForIntent(Intent(launcher).setPackage("com.example.zoo"), resolve("com.example.zoo"))
        return OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, context = app)
    }

    private fun overlay() = BackToBobOverlay(app, log = { logs += it })

    @Before fun permitted() = ShadowSettings.setCanDrawOverlays(true)

    @Test fun aLaunchThenBobStoppingShowsTheButton() {
        val os = controller()
        val button = overlay()
        os.run(OsEffect.Launch("com.example.zoo"))
        shadowOf(app).nextStartedActivity

        assertEquals("com.example.zoo", os.launched)
        button.stopped(os.launched, inCall = false, guest = false)

        assertTrue(button.showing)
        assertEquals(1, windows.views.size)
    }

    @Test fun bobResumingHidesItAndForgetsTheLaunchSoAMetaPanelShowsNothing() {
        val os = controller()
        val button = overlay()
        os.run(OsEffect.Launch("com.example.zoo"))
        button.stopped(os.launched, inCall = false, guest = false)

        os.resumed()
        button.hide()

        assertNull(os.launched)
        assertFalse(button.showing)
        assertEquals(0, windows.views.size)
        // Later Bob stops for another reason (a Meta panel): no launch is remembered, so nothing shows.
        button.stopped(os.launched, inCall = false, guest = false)
        assertFalse(button.showing)
        assertEquals(0, windows.views.size)
    }

    @Test fun noOverlayPermissionShowsNothingAndLogsOneLineWithoutAPackage() {
        ShadowSettings.setCanDrawOverlays(false)
        val button = overlay()

        button.stopped("com.example.zoo", inCall = false, guest = false)

        assertFalse(button.showing)
        assertEquals(0, windows.views.size)
        assertEquals(listOf("back to bob not shown reason=no_overlay_permission"), logs)
    }

    @Test fun aCallOrGuestModeShowsNothing() {
        val button = overlay()
        button.stopped("com.example.zoo", inCall = true, guest = false)
        assertFalse(button.showing)
        button.stopped("com.example.zoo", inCall = false, guest = true)
        assertFalse(button.showing)
    }

    @Test fun aTapStartsBobsHome() {
        val button = overlay()
        button.stopped("com.example.zoo", inCall = false, guest = false)

        windows.views.single().performClick()

        val started = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_MAIN, started.action)
        assertTrue(started.hasCategory(Intent.CATEGORY_HOME))
        assertEquals(app.packageName, started.`package`)
    }

    /** D24: when the accessibility service is bound, Home is its global action, not a background activity start. */
    @Test fun aTapTakesTheAccessibilityHomeWhenTheServiceIsThere() {
        var used = 0
        val button = BackToBobOverlay(app, log = { logs += it }, globalHome = { used++; true })
        button.stopped("com.example.zoo", inCall = false, guest = false)

        windows.views.single().performClick()

        assertEquals(1, used)
        assertNull(shadowOf(app).nextStartedActivity)
        assertTrue(logs.contains("back to bob home=accessibility"))
    }

    // D-40.1-b2: only a tap inside the disc goes home; the window's corners (the shadow's room) do nothing.
    @Test fun aTapAtACornerDoesNothingAndATapAtTheCentreGoesHome() {
        val button = overlay()
        button.stopped("com.example.zoo", inCall = false, guest = false)
        val view = windows.views.single()
        val px = (BackToBobOverlay.SIZE * app.resources.displayMetrics.density).toInt()
        view.measure(View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, px, px)
        fun tap(x: Float, y: Float) {
            val t = SystemClock.uptimeMillis()
            view.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0))
            view.dispatchTouchEvent(MotionEvent.obtain(t, t + 50, MotionEvent.ACTION_UP, x, y, 0))
            shadowOf(Looper.getMainLooper()).idle()
        }

        tap(1f, 1f)
        assertNull("corner", shadowOf(app).nextStartedActivity)

        tap(px / 2f, px / 2f)
        assertTrue("centre", shadowOf(app).nextStartedActivity.hasCategory(Intent.CATEGORY_HOME))
        button.hide()
    }

    // D-40.1-b fix: while the button is up it keeps checking, so a call or guest mode that starts over the launched app
    // takes it down (never over Meta's call screen), and it comes back after the call.
    private val audio = app.getSystemService(AudioManager::class.java)
    private var guest = false
    private fun watched() = BackToBobOverlay(app, log = { logs += it },
        inputs = { BackToBobOverlay.Inputs("com.example.zoo", CallState.inCall(app), guest) })
    private fun advance() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_600))

    @Test fun aCallOverTheLaunchedAppHidesTheButtonAndItComesBackAfter() {
        val button = watched()
        button.stopped("com.example.zoo", inCall = false, guest = false)
        assertTrue(button.showing)

        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        advance()
        assertFalse("hidden over a call", button.showing)
        assertEquals(0, windows.views.size)

        audio.mode = AudioManager.MODE_NORMAL
        advance()
        assertTrue("back after the call", button.showing)
        button.hide()
    }

    @Test fun guestModeStartingWhileShownHidesIt() {
        val button = watched()
        button.stopped("com.example.zoo", inCall = false, guest = false)
        guest = true
        advance()
        assertFalse(button.showing)
        button.hide()
    }

    @Test fun aLaunchWhoseStartThrowsRemembersNothing() {
        controller()
        val throwing = object : ContextWrapper(app) {
            override fun startActivity(intent: Intent) = throw ActivityNotFoundException()
        }
        val os = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, context = throwing)
        os.run(OsEffect.Launch("com.example.zoo"))
        assertNull(os.launched)
    }
}
