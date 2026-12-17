package `fun`.openbob.box.ui

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.snapshots.Snapshot
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import java.time.Duration
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

/** The drift check's clock knob (D-41.5-b): the DebugDriver's `clock` commands and what the live UI reads from them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class DebugClockTest {
    private var live: ActivityController<ComponentActivity>? = null

    /** Agent contract, Android Gradle hygiene: no activity or queued frame outlives the test, and no pinned clock either. */
    @After fun drained() {
        DebugClock.reset()
        live?.let { if (!it.get().isDestroyed) it.pause().stop().destroy() }
        val looper = shadowOf(Looper.getMainLooper())
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    @Test fun theCommandsParseAndABadOneIsRefusedWithWhy() {
        assertNull(DebugClock.command("pin 1764633600000"))
        assertEquals(1_764_633_600_000L, DebugClock.wall.value)
        assertNull(DebugClock.command("  unpin "))
        assertNull(DebugClock.wall.value)
        for (bad in listOf("pin", "pin soon", "pin -5", "pin 1 2", "unpin 3", "freeze now", "unfreeze 1", "stop", "")) {
            assertNotNull("refused: '$bad'", DebugClock.command(bad))
        }
        assertNull("a refused command changes nothing", DebugClock.wall.value)
        assertNull(DebugClock.freeze.value)
    }

    @Test fun freezingHoldsBobAtPhaseZeroAndUnfreezingLetsHimGo() {
        assertNull(DebugClock.command("freeze"))
        val first = DebugClock.freeze.value
        assertNotNull(first)
        assertEquals("t 0: every idle cycle at phase 0", 0L, first!!.t)
        assertTrue("his idle life stays on, held at its first frame", first.idle)
        assertNull(DebugClock.command("freeze"))
        assertNotSame("a second freeze re-places him", first, DebugClock.freeze.value)
        assertNull(DebugClock.command("unfreeze"))
        assertNull(DebugClock.freeze.value)
    }

    @Test fun theLiveUiReadsThePinnedTimeAndTheRealClockAfterUnpin() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().also { live = it }.get()
        var wall = -1L
        var bob: PinnedTime? = null
        activity.setContent { DebugClock.Provide { wall = wallNow(); bob = LocalBobTime.current } }
        val looper = shadowOf(Looper.getMainLooper())
        // A write outside composition reaches it once the global snapshot is applied (a frame does it on a device).
        fun frame() { Snapshot.sendApplyNotifications(); looper.idle() }
        frame()
        assertTrue("the real clock before a pin", wall > PIN)
        assertNull(bob)

        DebugClock.command("pin $PIN")
        DebugClock.command("freeze")
        frame()
        assertEquals(PIN, wall)
        assertEquals(DebugClock.freeze.value, bob)

        DebugClock.command("unpin")
        DebugClock.command("unfreeze")
        frame()
        assertTrue("the real clock again", wall > PIN)
        assertNull(bob)
    }

    /** D-41.5-a found it on the mock: a pin that lands after the strip's clock composed left the strip at the real time. */
    @Test fun theStripClockFollowsAPinThatLandsAfterItComposed() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().also { live = it }.get()
        var shown = ""
        activity.setContent { DebugClock.Provide { shown = clockNow() } }
        val looper = shadowOf(Looper.getMainLooper())
        fun frame() { Snapshot.sendApplyNotifications(); looper.idle() }
        frame()
        val format = java.text.SimpleDateFormat(CLOCK_FORMAT, java.util.Locale.getDefault())
        DebugClock.command("pin $PIN")
        frame()
        assertEquals(format.format(java.util.Date(PIN)), shown)
        DebugClock.command("unpin")
        // The real minute read around the frame that unpins: either side of a minute boundary is the real clock.
        val before = format.format(java.util.Date(System.currentTimeMillis()))
        frame()
        val after = format.format(java.util.Date(System.currentTimeMillis()))
        assertTrue("the real clock again: '$shown' is $before or $after", shown == before || shown == after)
    }

    private companion object {
        /** 2020-01-01: before any real clock this test runs under. */
        const val PIN = 1_577_836_800_000L
    }
}
