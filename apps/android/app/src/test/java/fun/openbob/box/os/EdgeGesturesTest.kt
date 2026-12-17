package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Row 4.3 (D29): the pure edge-gesture commit rule. Every shape of drag — the two edges, Bob's peek box, a tap, the
 * wrong direction, a start outside both zones, the exact 24 dp boundary on both of its sides — decided by one pure
 * function. No Robolectric: the rule needs only a density as a plain float, and the Portal is 160 dpi (density 1),
 * so px and dp are the same number in the base cases. No clock, no sleeps.
 */
class EdgeGesturesTest {
    // The Portal: 1280x800 at 160 dpi, density 1 (evidence/41.1 portal-display, 41.2 differences).
    private val screen = EdgeDrag(
        startX = 0f, startY = 0f, currentX = 0f, currentY = 0f,
        screenWidth = 1280f, screenHeight = 800f, density = 1f,
    )

    private fun drag(
        startX: Float,
        startY: Float,
        currentX: Float,
        currentY: Float,
        peek: PeekBox? = null,
        density: Float = 1f,
    ): EdgeCommit = EdgeGestures.commit(
        screen.copy(startX = startX, startY = startY, currentX = currentX, currentY = currentY, peek = peek, density = density),
    )

    // The two commits.

    @Test fun topEdgeDragDownOpensQuickSettings() {
        assertEquals(EdgeCommit.QuickSettings, drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 120f))
    }

    @Test fun leftEdgeDragRightGoesBack() {
        assertEquals(EdgeCommit.Back, drag(startX = 5f, startY = 400f, currentX = 160f, currentY = 400f))
    }

    // The start decides the zone; the finger may leave it.

    @Test fun aStartAtTheEdgeThatLeavesTheZoneStillCommits() {
        assertEquals("down from the top strip, well past it", EdgeCommit.QuickSettings,
            drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 300f))
        assertEquals("right from the left strip, well past it", EdgeCommit.Back,
            drag(startX = 5f, startY = 400f, currentX = 500f, currentY = 400f))
    }

    // Bob's peek area: excluded wherever the shell defines it.

    @Test fun aStartInBobsPeekAreaCommitsNothing() {
        // His own box as the shell defines it while an app is open: bottom right, above the dock.
        val peek = PeekBox(left = 1040f, top = 560f, right = 1240f, bottom = 740f)
        assertEquals(EdgeCommit.None, drag(startX = 1150f, startY = 650f, currentX = 1150f, currentY = 10f, peek = peek))
    }

    @Test fun bobsPeekBoxWinsOverAnEdgeZoneItOverlaps() {
        // Wherever the shell defines his box: even a box laid over the top edge zone yields nothing there.
        val peekOverTheTopEdge = PeekBox(left = 500f, top = 0f, right = 700f, bottom = 40f)
        assertEquals(EdgeCommit.None,
            drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 120f, peek = peekOverTheTopEdge))
        assertEquals("outside his box the same drag still commits", EdgeCommit.QuickSettings,
            drag(startX = 800f, startY = 5f, currentX = 800f, currentY = 120f, peek = peekOverTheTopEdge))
    }

    @Test fun withoutAPeekBoxThereIsNoExclusion() {
        assertEquals(EdgeCommit.QuickSettings, drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 120f, peek = null))
    }

    // Anything else commits to nothing.

    @Test fun aSmallMovementCommitsNothing() {
        assertEquals(EdgeCommit.None, drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 10f))
        assertEquals(EdgeCommit.None, drag(startX = 5f, startY = 400f, currentX = 10f, currentY = 400f))
    }

    @Test fun theWrongDirectionCommitsNothing() {
        assertEquals("up from the top edge", EdgeCommit.None,
            drag(startX = 600f, startY = 5f, currentX = 600f, currentY = -60f))
        assertEquals("left from the left edge", EdgeCommit.None,
            drag(startX = 5f, startY = 400f, currentX = -60f, currentY = 400f))
    }

    @Test fun aSwipeAlongTheEdgeAndNotAwayFromItCommitsNothing() {
        assertEquals("mostly right, some down", EdgeCommit.None,
            drag(startX = 600f, startY = 10f, currentX = 760f, currentY = 60f))
        assertEquals("mostly down, some right", EdgeCommit.None,
            drag(startX = 10f, startY = 400f, currentX = 60f, currentY = 560f))
    }

    @Test fun aStartOutsideBothEdgeZonesCommitsNothing() {
        assertEquals(EdgeCommit.None, drag(startX = 600f, startY = 400f, currentX = 600f, currentY = 700f))
        assertEquals(EdgeCommit.None, drag(startX = 600f, startY = 400f, currentX = 900f, currentY = 400f))
    }

    @Test fun aStartOffTheScreenCommitsNothing() {
        assertEquals(EdgeCommit.None, drag(startX = -1f, startY = 5f, currentX = -1f, currentY = 300f))
        assertEquals(EdgeCommit.None, drag(startX = 600f, startY = 801f, currentX = 600f, currentY = 300f))
    }

    // The exact 24 dp boundary, on both sides: in at 23.99, out at 24.00 (the zone is `start < zone`).

    @Test fun theExactBoundaryOfTheTopZoneOnBothSides() {
        assertEquals("23.99 dp down is in the zone", EdgeCommit.QuickSettings,
            drag(startX = 600f, startY = 23.99f, currentX = 600f, currentY = 120f))
        assertEquals("24.00 dp down is out of it", EdgeCommit.None,
            drag(startX = 600f, startY = 24f, currentX = 600f, currentY = 120f))
    }

    @Test fun theExactBoundaryOfTheLeftZoneOnBothSides() {
        assertEquals("23.99 dp in from the left is in the zone", EdgeCommit.Back,
            drag(startX = 23.99f, startY = 400f, currentX = 160f, currentY = 400f))
        assertEquals("24.00 dp in from the left is out of it", EdgeCommit.None,
            drag(startX = 24f, startY = 400f, currentX = 160f, currentY = 400f))
    }

    @Test fun theExactMinimumTravelOnBothSides() {
        // MIN_TRAVEL_DP = 24: 24 dp of travel commits (>=), 23.99 does not.
        assertEquals(EdgeCommit.QuickSettings, drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 29f))
        assertEquals(EdgeCommit.None, drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 28.99f))
        assertEquals(EdgeCommit.Back, drag(startX = 5f, startY = 400f, currentX = 29f, currentY = 400f))
        assertEquals(EdgeCommit.None, drag(startX = 5f, startY = 400f, currentX = 28.99f, currentY = 400f))
    }

    // The zone is 24 dp, not 24 px: it scales with the density the caller passes in.

    @Test fun theZoneIsMeasuredInDpAndScalesWithTheDensity() {
        val density = 2f // 320 dpi: a dp is two px, so the zone is 48 px and the minimum travel 48 px.
        assertEquals("20 px = 10 dp, inside the 24 dp zone", EdgeCommit.QuickSettings,
            drag(startX = 600f, startY = 20f, currentX = 600f, currentY = 200f, density = density))
        assertEquals("40 px = 20 dp, still inside", EdgeCommit.QuickSettings,
            drag(startX = 600f, startY = 40f, currentX = 600f, currentY = 200f, density = density))
        assertEquals("48 px = 24 dp, out of the zone", EdgeCommit.None,
            drag(startX = 600f, startY = 48f, currentX = 600f, currentY = 200f, density = density))
        assertEquals("40 px of travel = 20 dp, under the minimum", EdgeCommit.None,
            drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 45f, density = density))
        assertEquals("48 px of travel = 24 dp, exactly the minimum", EdgeCommit.QuickSettings,
            drag(startX = 600f, startY = 5f, currentX = 600f, currentY = 53f, density = density))
    }

    @Test fun aNonPositiveDensityHasNoZoneAndCommitsNothing() {
        assertEquals(EdgeCommit.None, drag(startX = 5f, startY = 5f, currentX = 5f, currentY = 300f, density = 0f))
        assertEquals(EdgeCommit.None, drag(startX = 5f, startY = 5f, currentX = 300f, currentY = 5f, density = -1f))
    }

    // Where the two zones overlap (the top-left corner) the top zone is asked first.

    @Test fun theTopLeftCornerAsksTheTopZoneFirst() {
        assertEquals("a balanced diagonal opens quick settings", EdgeCommit.QuickSettings,
            drag(startX = 10f, startY = 10f, currentX = 40f, currentY = 40f))
        assertEquals("a rightward pull from the corner goes back", EdgeCommit.Back,
            drag(startX = 10f, startY = 10f, currentX = 200f, currentY = 30f))
        assertEquals("a downward pull from the corner opens quick settings", EdgeCommit.QuickSettings,
            drag(startX = 10f, startY = 10f, currentX = 30f, currentY = 200f))
    }
}
