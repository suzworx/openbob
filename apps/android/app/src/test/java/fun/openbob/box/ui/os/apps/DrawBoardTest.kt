package `fun`.openbob.box.ui.os.apps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** Draw's pure part (row 39.5): a stroke keeps only points a finger really moved to; undo and clear never lose work for good. */
class DrawBoardTest {
    private fun stroke(color: Int, vararg xy: Float): Stroke {
        val b = StrokeBuilder(color, xy[0], xy[1])
        for (i in 2 until xy.size step 2) b.add(xy[i], xy[i + 1])
        return b.build()
    }

    @Test fun aStrokeKeepsItsStartAndSkipsTheJitterUnderAStillFinger() {
        val b = StrokeBuilder(color = 2, x = 10f, y = 10f)
        assertFalse("a wobble under the finger is no new point", b.add(10f + DrawBoard.MIN_STEP / 2, 10f))
        assertTrue(b.add(30f, 10f))
        assertTrue(b.add(30f, 40f))
        val s = b.build()
        assertEquals(2, s.color)
        assertEquals(listOf(10f, 10f, 30f, 10f, 30f, 40f), s.points)
        assertEquals(3, s.size)
    }

    @Test fun aTapIsADot() {
        val s = stroke(0, 5f, 5f)
        assertEquals(1, s.size)
        assertTrue(s.dot)
    }

    @Test fun undoTakesTheLastStrokeAwayOneAtATime() {
        val a = stroke(0, 0f, 0f, 50f, 50f)
        val b = stroke(1, 10f, 10f, 80f, 10f)
        var board = DrawBoard().add(a).add(b)
        assertEquals(listOf(a, b), board.strokes)
        board = board.undo()
        assertEquals(listOf(a), board.strokes)
        board = board.undo()
        assertTrue(board.strokes.isEmpty())
        assertFalse(board.canUndo)
        assertSame("nothing to undo changes nothing", board, board.undo())
    }

    @Test fun clearIsUndoneInOneStepSoATappedBinNeverLosesAPicture() {
        val a = stroke(0, 0f, 0f, 50f, 50f)
        val b = stroke(3, 10f, 10f, 80f, 10f)
        val board = DrawBoard().add(a).add(b)
        val cleared = board.clear()
        assertTrue(cleared.strokes.isEmpty())
        assertTrue(cleared.canUndo)
        assertEquals(listOf(a, b), cleared.undo().strokes)
        // Drawing again after a clear starts a new picture: the old one is gone.
        val fresh = cleared.add(a)
        assertEquals(listOf(a), fresh.strokes)
        assertTrue(fresh.undo().strokes.isEmpty())
        assertFalse(fresh.undo().canUndo)
        val empty = DrawBoard()
        assertSame("clearing an empty page changes nothing", empty, empty.clear())
    }

    @Test fun theBoardKeepsAtMostItsLimitDroppingTheOldestStroke() {
        var board = DrawBoard()
        repeat(DrawBoard.MAX_STROKES + 5) { board = board.add(stroke(it % 8, it.toFloat(), 0f)) }
        assertEquals(DrawBoard.MAX_STROKES, board.strokes.size)
        assertEquals(5f, board.strokes.first().points.first())
    }

    @Test fun aLongStrokeStopsGrowingAtItsLimit() {
        val b = StrokeBuilder(0, 0f, 0f)
        for (i in 1..StrokeBuilder.MAX_POINTS + 50) b.add(i * 10f, 0f)
        assertEquals(StrokeBuilder.MAX_POINTS, b.build().size)
    }
}
