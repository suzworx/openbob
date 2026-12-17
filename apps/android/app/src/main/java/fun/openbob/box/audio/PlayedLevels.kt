package `fun`.openbob.box.audio

import kotlin.math.sqrt

/**
 * Bob's voice level at the frame being heard, for one AudioTrack at [rate] Hz. The speaker writes PCM up to the track's
 * buffer (about 0.5 s) ahead of the ear, so a level taken as PCM is written runs that far ahead of the voice. Instead
 * [write] records each [WINDOW_MS] window's [Loudness] by its frames as they go to the track, and [at] answers for the
 * frame heard now ([audibleFrame]). The newest [capacity] windows are kept (5 s by default, far past the buffer).
 * Thread-safe: the speaker thread writes, the level thread reads.
 */
class PlayedLevels(val rate: Int, private val capacity: Int = 256) {
    private val windowFrames = maxOf(1, rate * WINDOW_MS / 1000)
    private val levels = FloatArray(capacity)
    /** Complete windows so far: window k holds frames k * windowFrames until (k + 1) * windowFrames. */
    private var windows = 0L
    private var frames = 0L
    private var sum = 0.0
    private var samples = 0

    /** Frames written so far. */
    val written: Long @Synchronized get() = frames

    /** [size] bytes of interleaved PCM16 little-endian, [channels] samples per frame, as written to the track. */
    @Synchronized
    fun write(pcm: ByteArray, size: Int, channels: Int) {
        var i = 0
        while (i + 1 < size) {
            val s = ((pcm[i].toInt() and 0xff) or (pcm[i + 1].toInt() shl 8)) / 32768.0
            sum += s * s
            samples += 1
            i += 2
            if (samples % channels != 0) continue
            frames += 1
            if (frames % windowFrames != 0L) continue
            levels[(windows % capacity).toInt()] = Loudness.of(sqrt(sum / samples).toFloat())
            windows += 1
            sum = 0.0
            samples = 0
        }
    }

    /** The level of the window holding [frame]; 0 before the first, past the last complete one, or once it is dropped. */
    @Synchronized
    fun at(frame: Long): Float {
        if (frame < 0) return 0f
        val k = frame / windowFrames
        return if (k < windows && k >= windows - capacity) levels[(k % capacity).toInt()] else 0f
    }

    companion object {
        const val WINDOW_MS = 20

        /**
         * The frame heard at [nowNanos]: an AudioTrack timestamp ([tsFrame] presented at [tsNanos], System.nanoTime)
         * moved on at [rate], never before the start or past the [written] frames (a starved track stops there).
         */
        fun audibleFrame(tsFrame: Long, tsNanos: Long, nowNanos: Long, rate: Int, written: Long): Long =
            (tsFrame + (nowNanos - tsNanos) * rate / 1_000_000_000L).coerceIn(0L, maxOf(0L, written))
    }
}
