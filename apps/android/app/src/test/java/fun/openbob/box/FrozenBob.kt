package `fun`.openbob.box

import android.os.Looper
import `fun`.openbob.box.ui.DebugClock
import org.junit.Assert.fail
import org.junit.rules.ExternalResource
import org.robolectric.Shadows.shadowOf

/**
 * Stops Bob's frame loop for a Robolectric test that builds the whole shell (MainActivity, SplitActivity). Robolectric's
 * Choreographer runs each frame as soon as it is asked for, and BobStage's `while (true) withFrameMillis` asks again from
 * inside every frame, so the paused main looper never goes idle: each `setup()` and `idle()` ground through animation
 * frames for minutes. [DebugClock.freeze] is the seam the drift check uses on the device (debug builds only): Bob stands at
 * t 0 and his loop never starts. Reset after the test, past its own @After drain, then drain once more: the reset is a
 * state write, and Compose's global snapshot manager answers it with a message on the main looper. Robolectric clears the
 * looper between tests, so a message left queued is dropped while Compose still believes it is scheduled, and every later
 * Compose test in the sandbox stops applying state (a pin never lands, a read never runs).
 */
class FrozenBob : ExternalResource() {
    override fun before() {
        DebugClock.command("freeze")
    }

    override fun after() {
        DebugClock.reset()
        val looper = shadowOf(Looper.getMainLooper())
        // Frames and delayed posts too (idle() runs only what is due now): with Bob frozen nothing re-posts forever.
        repeat(MAX_STEPS) { if (looper.nextScheduledTaskTime.isZero) return; looper.runOneTask() }
        // Still busy after MAX_STEPS: something re-posts forever (a frame loop the freeze missed), and the next test would
        // inherit its queue. Fail here, where the cause is, not in a later test.
        if (!looper.nextScheduledTaskTime.isZero) fail("FrozenBob: the main looper still had work after $MAX_STEPS tasks; something re-posts forever")
    }

    private companion object {
        const val MAX_STEPS = 10_000
    }
}
