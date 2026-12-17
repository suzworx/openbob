package `fun`.openbob.box.ui

import java.util.Locale

/**
 * One minute of frame times, for the `ui frame` log line: the 95th percentile and the jank count, with no allocation
 * per frame. Jank is a frame over twice the refresh period (JankStats' default heuristic). Fed by [FrameLog].
 */
class FrameStats(private val refreshNs: Long = 16_666_667L, private val windowNs: Long = 60_000_000_000L) {
    /** Half-millisecond buckets up to 100 ms; the last also holds everything slower. */
    private val buckets = IntArray(BUCKETS)
    private var frames = 0
    private var jank = 0
    private var windowStartNs = Long.MIN_VALUE

    /** Counts a frame of [durationNs] drawn at [atNs]; returns the line for the minute it closes, then starts the next. */
    fun add(durationNs: Long, atNs: Long): String? {
        if (windowStartNs == Long.MIN_VALUE) windowStartNs = atNs
        var line: String? = null
        if (atNs - windowStartNs >= windowNs && frames > 0) {
            line = line()
            reset(atNs)
        }
        buckets[(durationNs / BUCKET_NS).toInt().coerceIn(0, BUCKETS - 1)]++
        frames++
        if (durationNs > 2 * refreshNs) jank++
        return line
    }

    private fun line(): String {
        val want = (frames * 95 + 99) / 100
        var seen = 0
        var bucket = BUCKETS - 1
        for (i in buckets.indices) {
            seen += buckets[i]
            if (seen >= want) { bucket = i; break }
        }
        val p95 = if (bucket == BUCKETS - 1) 100f else (bucket + 1) * BUCKET_NS / 1e6f
        return String.format(Locale.ROOT, "ui frame p95=%.1f jank=%d frames=%d", p95, jank, frames)
    }

    private fun reset(atNs: Long) {
        buckets.fill(0)
        frames = 0
        jank = 0
        windowStartNs = atNs
    }

    private companion object {
        const val BUCKET_NS = 500_000L
        const val BUCKETS = 201
    }
}
