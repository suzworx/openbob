package `fun`.openbob.box.ui.os

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import `fun`.openbob.box.os.EdgeCommit
import `fun`.openbob.box.os.EdgeDrag
import `fun`.openbob.box.os.EdgeGestures
import `fun`.openbob.box.os.PeekBox
import `fun`.openbob.box.ui.BobLayout
import `fun`.openbob.box.ui.Spot

/**
 * Row 4.3 (D29, E-4.3-c): real pointer input for [EdgeGestures], the pure rule, from the shell's own full-screen box
 * ([BobOsScreen]'s root). It watches every press on the screen at [PointerEventPass.Initial] — before anything under it
 * sees the event — keeps where the finger went down and where it is now, and asks [EdgeGestures.commit] on every move of
 * that press, with the window's size, the node's density (px per dp) and Bob's own box ([bobsPeekBox]).
 *
 * **When it commits:** on the first move whose answer is not [EdgeCommit.None], once for one press. The rule is safe to
 * ask on every move, and the first non-[EdgeCommit.None] answer is the only moment that cannot happen twice: after it
 * fires this detector stops asking for the rest of the press (a `fired` latch) and takes every remaining event, so one
 * drag is one [EdgeCommit] and the answer arrives while the finger is still down instead of on the lift.
 *
 * **A tap is never touched:** until an answer is not [EdgeCommit.None] nothing is consumed, so a press that never
 * travels [EdgeGestures.MIN_TRAVEL_DP] reaches the strip, Bob, the home grid, the dock, the sheet, the gate card and
 * the picture surface exactly as it did before this detector existed. Only a committed drag consumes, from the move
 * that committed it onwards, so nothing under it fires a second answer for the same finger.
 *
 * [enabled] is read **at the event, not at composition** ([BobOsScreen] passes `{ edgesOn(os) }`): quick settings, the
 * gate's card or a confirm coming up mid-press hands that press straight to them without waiting for a frame, and a
 * model change can never leave this detector acting on a stale answer.
 */
internal fun Modifier.edgeGestures(enabled: () -> Boolean, onCommit: (EdgeCommit) -> Unit): Modifier = composed {
    val commit by rememberUpdatedState(onCommit)
    val active by rememberUpdatedState(enabled)
    pointerInput(Unit) {
        awaitEachGesture {
            val press = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val start = press.position
            val pxPerDp = density
            var fired = false
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val change = event.changes.firstOrNull { it.id == press.id } ?: return@awaitEachGesture
                if (fired) {
                    // The press belongs to the commit now: the rest of it never reaches the children either.
                    event.changes.forEach { it.consume() }
                    if (!change.pressed) return@awaitEachGesture
                    continue
                }
                if (!change.pressed) return@awaitEachGesture
                // Quick settings, the gate's card or a confirm is up: this press is theirs, never the edge's.
                if (!active()) return@awaitEachGesture
                val answer = EdgeGestures.commit(
                    EdgeDrag(
                        startX = start.x,
                        startY = start.y,
                        currentX = change.position.x,
                        currentY = change.position.y,
                        screenWidth = size.width.toFloat(),
                        screenHeight = size.height.toFloat(),
                        density = pxPerDp,
                        peek = bobsPeekBox(size.width, size.height),
                    ),
                )
                if (answer != EdgeCommit.None) {
                    fired = true
                    event.changes.forEach { it.consume() }
                    commit(answer)
                }
            }
        }
    }
}

/** Bob's own touch box at [Spot.PEEK] on a [width] x [height] window, in the same px the pointer events are in. */
internal fun bobsPeekBox(width: Int, height: Int): PeekBox =
    BobLayout.hitBox(width, height, Spot.PEEK).let { PeekBox(it.left, it.top, it.right, it.bottom) }
