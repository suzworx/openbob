package `fun`.openbob.box.ui.motion

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.positionChangedIgnoreConsumed
import androidx.compose.ui.util.fastFirstOrNull
import `fun`.openbob.box.ui.BobState

/**
 * Feeds Bob the first finger on the screen, down, every move and up, in the stage's px: his eyes follow it, and on him it
 * pokes, drags or rubs him. It reads changes others consumed too, so the screen's taps, its long-press and every control
 * above him (a card's Stop, a sheet's slider) work as before while he watches the finger that works them; it consumes a
 * move only once the finger is his (a drag or a rub on him), so that finger is no tap and no long-press. Runs beside the
 * screen's tap detector in the same pointer block.
 */
internal suspend fun PointerInputScope.feedBob(bob: BobState) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        bob.touchDown(down.position.x, down.position.y)
        try {
            while (true) {
                val change = awaitPointerEvent().changes.fastFirstOrNull { it.id == down.id } ?: break
                if (change.changedToUpIgnoreConsumed() || !change.pressed) break
                if (change.positionChangedIgnoreConsumed() && bob.touchMove(change.position.x, change.position.y)) change.consume()
            }
        } finally {
            bob.touchUp()
        }
    }
}
