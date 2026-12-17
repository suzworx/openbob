package `fun`.openbob.box.ui.os.apps

import kotlin.math.hypot

/*
 * Draw's pure part (row 39.5): the strokes on the page, undo and clear. The screen draws the stroke under the finger
 * straight into a Path and hands the finished stroke here once the finger lifts, so nothing recomposes per point.
 */

/** One stroke: the paint's index in the palette and its points as x, y pairs (px); a single point is a dot (a tap). */
internal data class Stroke(val color: Int, val points: List<Float>) {
    val size: Int get() = points.size / 2
    val dot: Boolean get() = size == 1
}

/** The stroke under the finger, growing as it moves: a point only once the finger really moved, [MAX_POINTS] at most. */
internal class StrokeBuilder(private val color: Int, x: Float, y: Float) {
    private val points = ArrayList<Float>(64).apply { add(x); add(y) }

    /** True when ([x], [y]) is a new point (the screen then extends its Path to it). */
    fun add(x: Float, y: Float): Boolean {
        if (points.size / 2 >= MAX_POINTS) return false
        if (hypot(x - points[points.size - 2], y - points[points.size - 1]) < DrawBoard.MIN_STEP) return false
        points.add(x)
        points.add(y)
        return true
    }

    fun build(): Stroke = Stroke(color, points.toList())

    companion object {
        /** A very long scribble stops growing here (memory stays bounded on the box). */
        const val MAX_POINTS = 2_000
    }
}

/**
 * The page: its strokes, oldest first. Undo takes the last one away; clear empties the page but one undo brings the whole
 * picture back (a 4-year-old taps the bin by accident), until the next stroke starts a new picture.
 */
internal data class DrawBoard(val strokes: List<Stroke> = emptyList(), private val beforeClear: List<Stroke>? = null) {
    val canUndo: Boolean get() = strokes.isNotEmpty() || beforeClear != null

    fun add(s: Stroke): DrawBoard = DrawBoard((strokes + s).takeLast(MAX_STROKES))

    fun undo(): DrawBoard = when {
        strokes.isNotEmpty() -> copy(strokes = strokes.dropLast(1))
        beforeClear != null -> DrawBoard(beforeClear)
        else -> this
    }

    fun clear(): DrawBoard = if (strokes.isEmpty()) this else DrawBoard(emptyList(), strokes)

    companion object {
        /** How far (px) a finger moves before the stroke takes a new point: smooth lines, few points. */
        const val MIN_STEP = 3f
        /** The page keeps this many strokes; past it the oldest goes (it stays on the page only as long as it is kept). */
        const val MAX_STROKES = 400
    }
}
