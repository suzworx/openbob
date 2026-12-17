package `fun`.openbob.box.ui.os

import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Confirm
import `fun`.openbob.box.os.EdgeCommit
import `fun`.openbob.box.os.EdgeGestures
import `fun`.openbob.box.os.Gate
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.PeekBox
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Sum
import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.Spot
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * Row 4.3 (D29, E-4.3-c2): [Modifier.edgeGestures] driving the real [EdgeGestures] rule with real [MotionEvent]s on a
 * **minimal Compose host** — a full-screen `Box` with the modifier and a clickable grid under it — on the Portal's screen
 * (1280 x 800 at 160 dpi, so 1 px = 1 dp). One drag goes in through the host's own `dispatchTouchEvent` and comes back
 * as an [EdgeCommit]: the top edge opens quick settings, the left edge goes back, Bob's peek box and every press too
 * short to be a drag commit nothing, and the grid's taps arrive untouched. The host is fed exactly what
 * [BobOsScreen] feeds the modifier: `{ edgesOn(os) }` for its enabled check, and `edgeCommit(commit)?.let(onGesture)`
 * as the answer ([host]).
 *
 * **Why not compose the shell.** This class used to compose the whole [fun.openbob.box.ui.os.BobOs] twice: its first
 * composition alone cost minutes and retained Robolectric's trace sections, and the second one OOM'd the 1536 m unit
 * JVM (`java.lang.OutOfMemoryError` in `ShadowTrace.endSection` / Compose `Recomposer`; the uncaught error then failed
 * the next class, `NightClockBannerTest`, as `UncaughtExceptionsBeforeTest`). Measured 2026-12-03 on the integration
 * tree: the old suite 1623 s, of which t1 740.45 s and t7 882.585 s (the other five 0.02-0.04 s each). The gesture
 * answer is decided by [EdgeGestures], which is pure, so the shell adds nothing here: this host answers in seconds.
 *
 * **What is left to review, not compose:** that [BobOsScreen] passes `{ edgesOn(os) }` and
 * `edgeCommit(commit)?.let(onGesture)` is a two-line fact in `BobOs.kt` (E-4.3-c); the mapping itself is asserted here
 * cheaply ([t0_theShellMapsACommitToTheMovesOwnEvent]) and again in `ShellTest`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "w1280dp-h800dp-land-mdpi")
@LooperMode(LooperMode.Mode.PAUSED)
class EdgeGesturesInputTest {
    /** The host's window, when a test has built one ([host]); closed after every test so nothing outlives it. */
    private var screen: ComposeView? = null
    /** The shell model behind `{ edgesOn(os) }`, as `BobOsScreen` keeps it: flipping it stands the detector down. */
    private var os by mutableStateOf(OsModel())
    private val commits = mutableListOf<EdgeCommit>()
    private val events = mutableListOf<OsEvent>()
    /** The grid's taps, by tile: `row * COLS + col` of the tile the finger went down on. */
    private val taps = mutableListOf<Int>()

    /**
     * t0: the shell's wiring, pure — a commit is the very move a tap makes, with [Source.GESTURE] so the log tells them
     * apart; [EdgeCommit.None] is not an event. The same two lines `BobOsScreen` applies to the modifier's answer.
     */
    @Test fun t0_theShellMapsACommitToTheMovesOwnEvent() {
        assertEquals(OsEvent.Go("qs", source = Source.GESTURE), edgeCommit(EdgeCommit.QuickSettings))
        assertEquals(OsEvent.Back(Source.GESTURE), edgeCommit(EdgeCommit.Back))
        assertNull("nothing was committed: nothing is sent", edgeCommit(EdgeCommit.None))
    }

    /** t1: the top edge, dragged down far past the zone — quick settings, once, with the gesture's own source. */
    @Test fun t1_topEdgeDragCommitsQuickSettings() {
        host()
        drag(640f, 8f, 640f, 320f)
        assertEquals(listOf(EdgeCommit.QuickSettings), commits)
        assertEquals(listOf(OsEvent.Go("qs", source = Source.GESTURE)), events)
        assertTrue("the drag was a drag, never a tap on the grid", taps.isEmpty())
    }

    /** t2: the left edge, dragged right — Back, once, with the gesture's own source. */
    @Test fun t2_leftEdgeDragCommitsBack() {
        host()
        drag(8f, 400f, 320f, 400f)
        assertEquals(listOf(EdgeCommit.Back), commits)
        assertEquals(listOf(OsEvent.Back(Source.GESTURE)), events)
        assertTrue(taps.isEmpty())
    }

    /** t3: Bob's own box, mapped exactly as the modifier maps it — a drag starting in it commits nothing. */
    @Test fun t3_dragFromBobsPeekBoxCommitsNothing() {
        host()
        val window = screen!!
        val box = BobLayout.hitBox(window.width, window.height, Spot.PEEK)
        assertEquals(PeekBox(box.left, box.top, box.right, box.bottom), bobsPeekBox(window.width, window.height))
        assertTrue("his box sits clear of both edge zones", box.left > EdgeGestures.ZONE_DP && box.top > EdgeGestures.ZONE_DP)
        val cx = ((box.left + box.right) / 2f).coerceIn(0f, window.width - 1f)
        val cy = ((box.top + box.bottom) / 2f).coerceIn(0f, window.height - 1f)
        assertTrue("his box is on the screen", box.contains(cx, cy))
        // A long drag out of his box towards the top edge: the start is what decides, and it is his.
        drag(cx, cy, 640f, 8f)
        assertEquals(emptyList<EdgeCommit>(), commits)
        assertTrue(events.isEmpty())
    }

    /** t4: a press that never travels is a tap — the grid's tile takes it exactly as before the detector. */
    @Test fun t4_aTapReachesTheGrid() {
        host()
        tap(640f, 400f)
        assertEquals("the tile under the finger took the tap", listOf(TAP_TILE), taps)
        assertEquals("a tap is never a gesture", emptyList<EdgeCommit>(), commits)
        assertTrue(events.isEmpty())
    }

    /**
     * t5: short of the zone's 24 dp travel, even from the very edge, the edge rule commits nothing and the press is
     * passed straight through — the tile's own tap takes it, exactly as it was before the detector.
     */
    @Test fun t5_aPressShorterThan24dpCommitsNothingAndReachesTheGrid() {
        host()
        drag(640f, 8f, 640f, 14f, steps = 3)
        assertEquals("the edge rule committed nothing", emptyList<EdgeCommit>(), commits)
        assertEquals("the same press is the tile's own tap", listOf(TAP_TILE_TOP), taps)
        assertTrue(events.isEmpty())
    }

    /** t6: one drag, however far the finger keeps travelling past the commit, is one event. */
    @Test fun t6_oneDragIsOneCommit() {
        host()
        drag(640f, 8f, 640f, 700f, steps = 12)
        assertEquals(1, commits.size)
        assertEquals(EdgeCommit.QuickSettings, commits.first())
        assertEquals(listOf(OsEvent.Go("qs", source = Source.GESTURE)), events)
    }

    /**
     * t7: with quick settings, the gate's card or a confirm up, `{ edgesOn(os) }` answers false and the detector stands
     * down entirely (read at the event, not at composition): the same top-edge drag commits nothing, three times over.
     */
    @Test fun t7_withAnOverlayUpNothingCommits() {
        host()
        val overlays = listOf(
            OsModel(quickSettings = true),
            OsModel(gate = Gate(Sum(4, 3), "qs", null, Source.TOUCH, Long.MAX_VALUE)),
            OsModel(confirm = Confirm("privacy", "on", Long.MAX_VALUE)),
        )
        for (model in overlays) {
            os = model
            settle()
            assertFalse("the detector is off with $model up", edgesOn(model))
            drag(640f, 8f, 640f, 320f)
            assertEquals("with $model up the drag is theirs", emptyList<EdgeCommit>(), commits)
            assertTrue(events.isEmpty())
        }
    }

    /**
     * Builds the host for one test: a plain [ComponentActivity] (the unit tests have no merged manifest), a full-screen
     * `Box` carrying the real [Modifier.edgeGestures] and, under it, a [COLS] x [ROWS] grid of clickable [TILE] dp tiles
     * that record their own taps. The modifier is given the shell's own two expressions ([BobOsScreen]'s
     * `{ edgesOn(os) }` and `edgeCommit(commit)?.let(onGesture)`), so what a person's finger does here is what it does
     * on the box, without composing the box.
     */
    private fun host() {
        commits.clear()
        events.clear()
        taps.clear()
        os = OsModel()
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val view = ComposeView(activity).apply { setContent { Host() } }
        screen = view
        activity.setContentView(view)
        settle(WINDOW_MS)
        // The first pass may not have measured yet; one more beat, then the window is the size the rule is given.
        if (view.width == 0) settle(WINDOW_MS)
        assertEquals("the host is the Portal's screen", PORTAL_W, view.width)
        assertEquals(PORTAL_H, view.height)
    }

    @Composable
    private fun Host() {
        Box(Modifier.fillMaxSize().edgeGestures({ edgesOn(os) }) { commit ->
            commits += commit
            edgeCommit(commit)?.let { events += it }
        }) {
            Column {
                repeat(ROWS) { row ->
                    Row {
                        repeat(COLS) { col ->
                            Box(
                                Modifier.size(TILE.dp).clickable(
                                    interactionSource = remember { MutableInteractionSource() },
                                    indication = null,
                                ) { taps += row * COLS + col },
                            )
                        }
                    }
                }
            }
        }
    }

    /** One drag: down at ([fromX], [fromY]), [steps] moves to ([toX], [toY]), up, then the looper runs what it woke. */
    private fun drag(fromX: Float, fromY: Float, toX: Float, toY: Float, steps: Int = 6) {
        val at = SystemClock.uptimeMillis()
        send(MotionEvent.ACTION_DOWN, fromX, fromY, at)
        for (i in 1..steps) {
            val k = i / steps.toFloat()
            send(MotionEvent.ACTION_MOVE, fromX + (toX - fromX) * k, fromY + (toY - fromY) * k, at + i * STEP_MS)
        }
        send(MotionEvent.ACTION_UP, toX, toY, at + (steps + 1) * STEP_MS)
        settle()
    }

    /** One tap: down and up at the same point, with no travel between them. */
    private fun tap(x: Float, y: Float) {
        val at = SystemClock.uptimeMillis()
        send(MotionEvent.ACTION_DOWN, x, y, at)
        send(MotionEvent.ACTION_UP, x, y, at + STEP_MS)
        settle()
    }

    private fun send(action: Int, x: Float, y: Float, at: Long) {
        screen!!.dispatchTouchEvent(MotionEvent.obtain(at, at, action, x, y, 0))
    }

    /** Runs the main looper for a bounded [ms]: the host's own few frames, never an endless request. */
    private fun settle(ms: Long = DRAG_MS) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    /** Takes this test's host away and lets its last frames run, so nothing of it outlives the test. */
    @After
    fun closeHost() {
        screen?.let { view -> (view.parent as? ViewGroup)?.removeView(view) }
        screen = null
        val looper = shadowOf(Looper.getMainLooper())
        repeat(4) { looper.idleFor(Duration.ofMillis(16)) }
        looper.idle()
    }

    private companion object {
        const val PORTAL_W = 1280
        const val PORTAL_H = 800
        /** One grid tile: five columns of 256 dp fill the Portal's width; three rows cover the taps used here. */
        const val TILE = 256
        const val COLS = 5
        const val ROWS = 3
        /** The tile under (640, 400): column 2 (512..768) of row 1 (256..512). */
        const val TAP_TILE = COLS + 2
        /** The tile under the top-edge press at (640, 8..14): column 2 of row 0. */
        const val TAP_TILE_TOP = 2
        const val STEP_MS = 16L
        /** After a gesture: enough frames for the batched input to be delivered. */
        const val DRAG_MS = 32L
        /** After the window is up: enough frames to measure, lay out and settle. */
        const val WINDOW_MS = 160L
    }
}
