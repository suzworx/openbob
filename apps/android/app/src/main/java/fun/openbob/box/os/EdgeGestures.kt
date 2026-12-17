package `fun`.openbob.box.os

import kotlin.math.abs

/**
 * Row 4.3 (D29): what one edge drag commits to. Pure: px in, one of three answers out — no Compose, no clock, no
 * Android. The shell (E-4.3-c) feeds it real pointer positions and turns the answer into the one event every other
 * move uses: [QuickSettings] -> `OsEvent.Go("qs", Source.GESTURE)`, [Back] -> `OsEvent.Back(Source.GESTURE)`,
 * [None] -> nothing.
 *
 * The two zones are the top [EdgeGestures.ZONE_DP] and the left [EdgeGestures.ZONE_DP] of the **screen** — measured
 * from the screen's own edge, not from below a safe-area inset: Bob is immersive and reads no insets
 * (docs/plans/evidence/41.2/differences.md), so his window's y 0 is the screen's top today; if he ever starts
 * reading insets the coordinates this rule is given move with him and this must be revisited. There is no bottom
 * zone: on the Portal the bottom edge belongs to Meta's panel and Home is the dock's button (D29).
 */
sealed interface EdgeCommit {
    /** Started in the top zone and dragged down: open quick settings (the strip's tap does the same). */
    data object QuickSettings : EdgeCommit

    /**
     * Started in the left zone and dragged right: Back. Kept only until it proves reliable on the device
     * (D29, E-4.3-e); the dock's Home and the app's Back chevron are always on screen.
     */
    data object Back : EdgeCommit

    /**
     * Anything else: a tap or a resting finger's jitter, too little travel, the wrong or a merely sideways
     * direction, a start outside both zones, or a start on Bob's own box.
     */
    data object None : EdgeCommit
}

/** Bob's touch box in px, screen coordinates, inclusive on all four sides (the shell maps its `Bounds` onto this). */
data class PeekBox(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    fun contains(x: Float, y: Float): Boolean = x >= left && x <= right && y >= top && y <= bottom
}

/**
 * One drag handed to [EdgeGestures.commit]: where the finger went down ([startX], [startY]) and where it is now
 * ([currentX], [currentY]), in px in the same space the pointer events use, on a [screenWidth] x [screenHeight]
 * screen. [density] is pixels per dp (`LocalDensity.density`); the rule converts its own dp constants with it, so the
 * caller never measures an edge itself. [peek] is Bob's own touch box in px (`BobLayout.hitBox(...)` mapped to
 * [PeekBox]), or null when he has no box on this screen.
 */
data class EdgeDrag(
    val startX: Float,
    val startY: Float,
    val currentX: Float,
    val currentY: Float,
    val screenWidth: Float,
    val screenHeight: Float,
    val density: Float,
    val peek: PeekBox? = null,
)

/**
 * Row 4.3 (D29): the pure edge-gesture commit rule — top-edge drag down opens quick settings, left-edge drag right
 * goes Back, Bob's peek area and everything else commit to nothing. One function, no state: the shell decides *when*
 * to ask (on drag end, or once the answer first becomes non-[EdgeCommit.None]).
 */
object EdgeGestures {
    /** The edge zone's width in dp: a drag must START inside it (top: `y < this`, left: `x < this`). */
    const val ZONE_DP = 24

    /**
     * How far (dp) a drag must travel along its edge before it commits. Equal to [ZONE_DP] on purpose: any start
     * inside a zone plus this much travel lands at or past the zone's inner edge, so a committed drag has always
     * carried the finger out of the strip it started in; and 24 dp is three times Android's usual touch slop
     * (~8 dp), so a tap, a resting finger or the Kid's jitter never opens a panel or goes back.
     */
    const val MIN_TRAVEL_DP = 24

    /**
     * What [drag] commits to. The start point decides everything: it must be on the screen, off Bob's box, and inside
     * one of the two zones. The current point only has to prove the drag — at least [MIN_TRAVEL_DP] along the edge's
     * own direction, and at least as far that way as across it, so a swipe *along* the top strip that merely starts
     * there does not open quick settings. Where the zones overlap (the top-left corner) the top zone is asked first,
     * so a perfect diagonal opens quick settings. A non-positive [EdgeDrag.density] simply has no zone and commits
     * [EdgeCommit.None].
     */
    fun commit(drag: EdgeDrag): EdgeCommit {
        if (drag.startX < 0f || drag.startX > drag.screenWidth || drag.startY < 0f || drag.startY > drag.screenHeight) {
            return EdgeCommit.None
        }
        if (drag.peek?.contains(drag.startX, drag.startY) == true) return EdgeCommit.None
        val zone = ZONE_DP * drag.density
        val min = MIN_TRAVEL_DP * drag.density
        val dx = drag.currentX - drag.startX
        val dy = drag.currentY - drag.startY
        if (drag.startY < zone && dy >= min && dy >= abs(dx)) return EdgeCommit.QuickSettings
        if (drag.startX < zone && dx >= min && dx >= abs(dy)) return EdgeCommit.Back
        return EdgeCommit.None
    }
}
