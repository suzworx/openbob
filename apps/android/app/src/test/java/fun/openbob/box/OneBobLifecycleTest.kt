package `fun`.openbob.box

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Looper
import java.time.Duration
import `fun`.openbob.box.control.ControlBridge
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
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
 * Plan 40.2 (D-40.2-r6a): one Bob per process across the real hosts. HOME's [MainActivity] and the split half's
 * [SplitActivity], driven through the lifecycle orders Android delivers, share one [BobProcess] (one controller, one Bob
 * OS, one control bridge); a handover never stops him, a host alive behind keeps him, and only the last host finishing
 * closes him. The mic is never granted, so the controller never opens its socket or microphone.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class OneBobLifecycleTest {
    private val app = RuntimeEnvironment.getApplication() as BobApp
    private val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(app.packageName)
    private val live = ArrayList<ActivityController<out Activity>>()

    @get:Rule val frozen = FrozenBob()

    @Before fun permitted() {
        ShadowSettings.setCanDrawOverlays(true)
        // The merged manifest's signature permission for ControlBridge's not-exported receiver (granted on a device).
        shadowOf(app).grantPermissions("${app.packageName}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
    }

    /** As MainActivityBackToBobTest.drained(): destroy what is alive, then let the queued Compose frames run out. */
    @After fun drained() {
        for (c in live) if (!c.get().isDestroyed) c.pause().stop().destroy()
        // A launch still remembered while Bob is stopped (not closed) keeps the button's check re-posting: end it.
        app.boxOrNull?.backToBob?.hide()
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    private fun home(): ActivityController<MainActivity> =
        Robolectric.buildActivity(MainActivity::class.java, homeIntent).setup().also { live += it }

    /** The split half starts in front of HOME: its onStart comes before HOME's onStop. */
    private fun split(): ActivityController<SplitActivity> =
        Robolectric.buildActivity(SplitActivity::class.java).setup().also { live += it }

    private fun box(a: Activity): BobProcess = (a.application as BobApp).box

    private fun started(b: BobProcess): Boolean {
        val runtime = BobProcess::class.java.getDeclaredField("runtime").apply { isAccessible = true }.get(b) as BoxRuntime<*>
        return runtime.started
    }

    private fun bridges(): Int =
        shadowOf(app).registeredReceivers.count { it.intentFilter.hasAction(ControlBridge.ACTION) }

    private fun pillShown(b: BobProcess): Boolean =
        PrivacyOverlay::class.java.getDeclaredField("view").apply { isAccessible = true }.get(b.overlay) != null

    /** Bob provisioned as HOME (the pill shows only then). */
    private fun homeAliasOn() = app.packageManager.setComponentEnabledSetting(
        ComponentName(app, "fun.openbob.box.HomeAlias"), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)

    /** As MainActivityBackToBobTest.launched(): an app Bob launched is remembered. */
    private fun launched(b: BobProcess, pkg: String) =
        OsController::class.java.getDeclaredField("launched").apply { isAccessible = true }.set(b.os, pkg)

    /** The server's welcome, as the socket would land it: a guarded server, Bob ready. Then the shell's feed runs. */
    private fun welcomed(c: BoxController) {
        @Suppress("UNCHECKED_CAST")
        val model = BoxController::class.java.getDeclaredField("_model").apply { isAccessible = true }.get(c) as MutableStateFlow<BoxModel>
        model.value = model.value.copy(screen = Screen.Ready, welcomed = true, osSettings = true)
        shadowOf(Looper.getMainLooper()).idle()
    }

    /** A gated move at the box: the gate's sum is answered as a grown-up would, then any confirm card is a yes. */
    private fun grownUp(os: OsController) {
        repeat(3) {
            val gate = os.model.value.gate
            if (gate != null) "%02d".format(gate.sum.answer).forEach { os.gateDigit(it - '0') }
            if (os.model.value.confirm != null) os.confirm(true)
        }
    }

    @Test fun bothHostsShareOneBobProcess() {
        val h = home()
        val s = split()
        h.pause().stop()
        val b = box(h.get())
        assertSame(b, box(s.get()))
        assertSame(b, app.boxOrNull)
        assertSame(b.controller, box(s.get()).controller)
        assertSame(b.os, box(s.get()).os)
    }

    @Test fun oneControlBridgeReceiver() {
        val h = home()
        assertEquals(1, bridges())
        val s = split()
        h.pause().stop()
        assertEquals("split started", 1, bridges())
        h.restart().resume()
        s.get().finish()
        s.pause().stop().destroy()
        assertEquals("split ended", 1, bridges())
    }

    @Test fun homeThenSplitThenHomeStopped() {
        val h = home()
        val b = box(h.get())
        assertTrue(started(b))
        val s = split()
        assertTrue("split started", started(b))
        h.pause().stop()
        assertTrue("home behind the split", started(b))
        // Back home: HOME's onStart before the split's onStop, so the started set never empties (stop is never called).
        h.restart().resume()
        assertTrue("home back", started(b))
        s.pause().stop()
        assertTrue("split stopped", started(b))
        s.get().finish()
        s.destroy()
        assertTrue("split gone", started(b))
        assertSame(b, app.boxOrNull)
    }

    @Test fun splitFinishesWhileHomeAlive() {
        val h = home()
        val b = box(h.get())
        val s = split()
        h.pause().stop()
        // The split half finishes last (another app goes full screen): HOME is stopped but alive, so Bob never closes.
        s.get().finish()
        s.pause().stop().destroy()
        assertFalse("stopped, nothing started", started(b))
        assertSame("never closed", b, app.boxOrNull)
        h.restart().resume()
        assertSame("HOME restarts the same Bob", b, box(h.get()))
        assertTrue(started(b))
    }

    @Test fun finishingLastHostCloses() {
        val h = home()
        val s = split()
        h.pause().stop()
        h.restart().resume()
        s.get().finish()
        s.pause().stop().destroy()
        assertNotNull(app.boxOrNull)
        h.get().finish()
        h.pause().stop().destroy()
        assertNull(app.boxOrNull)
        assertEquals("the bridge went with him", 0, bridges())
    }

    @Test fun configChangeNoPillNoClose() {
        val h = home()
        val b = box(h.get())
        h.recreate()
        assertSame("never closed", b, app.boxOrNull)
        assertSame(b, box(h.get()))
        assertTrue("started again", started(b))
        assertFalse("no pill", pillShown(b))
        assertEquals(1, bridges())
    }

    @Test fun micOffSetInSplitHoldsAfterSplitEnd() {
        val h = home()
        val s = split()
        h.pause().stop()
        val os = box(s.get()).os
        os.go("qs:mic", "off")
        grownUp(os)
        assertFalse("mic off in the split", os.model.value.micOn)
        // The split ends: HOME starts before the split stops and goes.
        h.restart().resume()
        s.get().finish()
        s.pause().stop().destroy()
        assertSame(os, box(h.get()).os)
        assertFalse("HOME still has mic off", box(h.get()).os.model.value.micOn)
    }

    @Test fun guestSetInSplitHoldsAfterSplitEnd() {
        val h = home()
        val s = split()
        h.pause().stop()
        val os = box(s.get()).os
        // Guest mode starts only where the server keeps a guest's turns private (its welcome says so). The welcome goes on
        // the controller's own model: the shell's feed (OsController.follow) re-sends that model on every change, so a
        // welcome told to the OS alone is gone by the next one.
        welcomed(box(s.get()).controller)
        os.go("guest", "Grandma")
        grownUp(os)
        assertEquals("guest in the split", "Grandma", os.model.value.guest)
        h.restart().resume()
        s.get().finish()
        s.pause().stop().destroy()
        assertEquals("HOME still has the guest", "Grandma", box(h.get()).os.model.value.guest)
    }

    @Test fun pillStaysWhenSplitEndsAfterHomeStopped() {
        homeAliasOn()
        val h = home()
        val b = box(h.get())
        val s = split()
        s.pause().stop()
        h.pause().stop()
        assertTrue("HOME stopped last: the pill over the app in front", pillShown(b))
        // The split half's destroy lands after: it is not the split's pill to take away.
        s.get().finish()
        s.destroy()
        assertTrue("pill still shown after the split ended", pillShown(b))
        assertSame("never closed", b, app.boxOrNull)
    }

    @Test fun backToBobOnlyOnceNoHostStarted() {
        val h = home()
        val b = box(h.get())
        val s = split()
        launched(b, "com.example.zoo")
        h.pause().stop()
        assertFalse("the split still shows Bob: no button", b.backToBob.showing)
        s.pause().stop()
        assertTrue("no host started: the button leads back", b.backToBob.showing)
    }
}
