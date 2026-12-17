package `fun`.openbob.box.ui.os

import `fun`.openbob.box.ui.os.components.DOCK_ITEM_W
import `fun`.openbob.box.ui.os.components.DOCK_WIDEST
import `fun`.openbob.box.ui.os.components.MAX_PINS
import `fun`.openbob.box.ui.os.components.dockEndDp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D-40.3-h (row 40.3): another app's picture-in-picture window over Bob's bottom-right corner never hides Recents. The mock
 * measured the pinned stack at Rect(937, 600 - 1264, 784) on 1280 x 800; the dock's end clears it and its widest content
 * (Home, four pins, Talk, Recents) still fits, so nothing is clipped. With no PiP the dock keeps its plain margin.
 * D-40.3-h3: a narrower wide window caps the end so the widest dock still fits.
 */
class DockPipCornerTest {
    private val w = 1280
    private val h = 800

    @Test fun noPipKeepsThePlainMargin() {
        assertEquals(OsLayout.MARGIN, dockEndDp(pipCorner = false, narrow = false, shortEdgeDp = h, widthDp = w))
    }

    @Test fun aNarrowHalfKeepsThePlainMargin() {
        assertEquals(OsLayout.MARGIN, dockEndDp(pipCorner = true, narrow = true, shortEdgeDp = h, widthDp = w / 2))
    }

    @Test fun recentsSitsLeftOfThePipWindow() {
        val end = dockEndDp(pipCorner = true, narrow = false, shortEdgeDp = h, widthDp = w)
        val pipLeft = 937 // the mock's pinned stack (dp = px at its density)
        assertTrue("Recents' right edge ${w - end} must be left of the PiP at $pipLeft", w - end + 8 <= pipLeft)
    }

    @Test fun theWidestDockStillFits() {
        val end = dockEndDp(pipCorner = true, narrow = false, shortEdgeDp = h, widthDp = w)
        val gap = 16 // OsSpace.space3 between pins
        val talk = 72 + 24 // the Talk circle and its end padding
        val widest = DOCK_ITEM_W + MAX_PINS * DOCK_ITEM_W + (MAX_PINS - 1) * gap + talk + DOCK_ITEM_W
        assertEquals(widest, DOCK_WIDEST)
        val room = w - OsLayout.MARGIN - end
        assertTrue("widest dock $widest must fit in $room", widest <= room)
    }

    @Test fun aNarrowerWideWindowNeverSqueezesRecents() {
        val narrower = 1100
        val end = dockEndDp(pipCorner = true, narrow = false, shortEdgeDp = h, widthDp = narrower)
        assertTrue("end $end", end >= OsLayout.MARGIN)
        assertTrue("widest dock must fit in ${narrower - OsLayout.MARGIN - end}", DOCK_WIDEST <= narrower - OsLayout.MARGIN - end)
    }
}
