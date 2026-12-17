package `fun`.openbob.box.ui

import androidx.compose.animation.core.SpringSpec
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 32.1 and motion.md: Bob leads, the AnswerCard follows him by Motion.FOLLOW, and the NightClock comes in once the
 * day clock has gone (Motion.STATE), one clock at a time. [beatLate] holds that beat on a virtual clock: still hidden one
 * millisecond before it, shown at it, and hidden on the very frame its target drops. The arrival itself is the surface spring.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EntranceMotionTest {
    @Test fun theCardFollowsBobByTheFollowBeat() = runTest { beat(Motion.FOLLOW) }

    @Test fun theNightClockWaitsForTheDayClockToGo() = runTest { beat(Motion.STATE) }

    // The call sites themselves, so a call site cannot drop its beat.
    @Test fun theAnswerCardCallSiteFollowsByTheFollowBeat() = runTest { beat(Motion.FOLLOW) { cardShown(it) } }

    @Test fun theNightClockCallSiteWaitsForTheDayClock() = runTest { beat(Motion.STATE) { nightClockShown(it) } }

    // Morning plays the evening back: the day clock waits for the NightClock to go, one clock at a time.
    @Test fun theDayClockCallSiteWaitsForTheNightClockInTheMorning() = runTest {
        beat(Motion.STATE) { day -> dayClockShown(camera = false, calm = !day) }
    }

    @Test fun upWhenFirstComposedIsThereAtOnce() = runTest {
        val recomposer = Recomposer(coroutineContext)
        launch(BroadcastFrameClock()) { recomposer.runRecomposeAndApplyChanges() }
        runCurrent()
        var seen = false
        val composition = Composition(Nowhere(), recomposer)
        composition.setContent { seen = beatLate(true, Motion.FOLLOW) }
        runCurrent()
        assertEquals("a screen that opens on a card shows it at once", true, seen)
        composition.dispose()
        recomposer.cancel()
    }

    @Test fun theyArriveOnTheSurfaceSpring() {
        assertTrue(arrival<Float>(reduced = false) is SpringSpec<*>)
    }

    private fun TestScope.beat(beatMs: Int, shownFor: @Composable (Boolean) -> Boolean = { beatLate(it, beatMs) }) {
        val vsync = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext)
        launch(vsync) { recomposer.runRecomposeAndApplyChanges() }
        runCurrent()
        var target by mutableStateOf(false)
        var seen = false
        val composition = Composition(Nowhere(), recomposer)
        composition.setContent { seen = shownFor(target) }
        var t = 0L
        fun frame() {
            // Whatever is due now runs (the beat's delay), then its writes reach the Recomposer, then one vsync.
            runCurrent()
            Snapshot.sendApplyNotifications()
            runCurrent()
            t += 16_666_667L
            vsync.sendFrame(t)
            runCurrent()
        }
        frame()
        assertEquals("hidden while the target is false", false, seen)

        target = true
        frame()
        assertEquals("not on the frame the target turns true", false, seen)
        testScheduler.advanceTimeBy(beatMs - 1L)
        frame()
        assertEquals("still hidden at ${beatMs - 1} ms", false, seen)
        testScheduler.advanceTimeBy(1L)
        frame()
        assertEquals("shown at $beatMs ms", true, seen)

        target = false
        frame()
        assertEquals("hidden on the frame the target drops", false, seen)

        // Back up again: the beat starts over, it is not remembered from last time.
        target = true
        frame()
        assertEquals("the beat starts over", false, seen)
        testScheduler.advanceTimeBy(beatMs.toLong())
        frame()
        assertEquals("shown a beat later again", true, seen)

        composition.dispose()
        recomposer.cancel()
    }

    private class Nowhere : AbstractApplier<Any>(Unit) {
        override fun insertTopDown(index: Int, instance: Any) = Unit
        override fun insertBottomUp(index: Int, instance: Any) = Unit
        override fun remove(index: Int, count: Int) = Unit
        override fun move(from: Int, to: Int, count: Int) = Unit
        override fun onClear() = Unit
    }
}
