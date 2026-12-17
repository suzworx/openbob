package `fun`.openbob.box.control

import kotlin.math.roundToLong

/**
 * The control socket's reconnect waits: 1, 2, 4 ... s up to 60 s, each with +-20 % jitter (never past 60 s), so a
 * houseful of boxes never knocks on the server in step. A connection that held 30 s starts the count over, so does
 * the network coming back ([reset]). Pure: [random] is in [0, 1].
 */
class Backoff(private val random: () -> Double = Math::random) {
    private var attempt = 0
    private var openedAtMs = -1L

    /** The wait before the next attempt; each call is one more attempt. */
    fun next(): Long {
        val base = minOf(CAP_MS, BASE_MS shl minOf(attempt, MAX_SHIFT))
        attempt++
        val jitter = 1 + JITTER * (2 * random().coerceIn(0.0, 1.0) - 1)
        return minOf(CAP_MS, (base * jitter).roundToLong())
    }

    fun opened(nowMs: Long) {
        openedAtMs = nowMs
    }

    /** A socket ended (or an upgrade failed): one that held [STABLE_MS] starts the waits over. */
    fun closed(nowMs: Long) {
        if (openedAtMs >= 0 && nowMs - openedAtMs >= STABLE_MS) attempt = 0
        openedAtMs = -1
    }

    fun reset() {
        attempt = 0
    }

    companion object {
        const val BASE_MS = 1_000L
        const val CAP_MS = 60_000L
        const val JITTER = 0.2
        const val STABLE_MS = 30_000L
        /** No device token yet (or a 401): the box is unpaired, so it only looks again this often. */
        const val SLOW_MS = CAP_MS
        /** 2^6 s already passes the cap. */
        private const val MAX_SHIFT = 6
    }
}
