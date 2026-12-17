package `fun`.openbob.box.audio

/**
 * The room's loudness as one slow number (E-9.2-b2): "is the room busy enough to count as kitchen clatter?".
 *
 * The audio thread feeds meter readings with [feed]; the OS tick reads [level] from another thread and hands it to
 * `os.KitchenSignal.call` as its `roomLevel`. Nothing here reads a clock or opens a microphone, and nothing is kept
 * but the smoothed number itself: no audio, no samples, no words, no transcripts.
 *
 * Bob's own voice is never room noise (E-9.2-b5): the caller marks his speech and playback with `own = true`, and those
 * readings are dropped so the last room reading holds: his voice neither raises the meter nor drags it down by going
 * quiet. The kitchen signal wants the room, not Bob.
 *
 * A reading goes through [Loudness.of] (so a whisper and a shout both move it) and then through one [Follower] whose
 * time constants are in seconds, not milliseconds:
 *
 * - [ATTACK_MS] (4 s) rising, so a single door slam or one spoken word cannot make the room busy: a full-scale burst
 *   of 0.3 s peaks near 0.07 and a whole second of it near 0.22, both under `KitchenSignal.BUSY_ROOM` (0.3). A room
 *   that stays noisy does get there: about 3 s at a kitchen's level (-25 dBFS RMS) and about 1.5 s at full scale.
 * - [RELEASE_MS] (10 s) falling, slower still, so the pause between two clatters does not drop the room out of
 *   "busy" and then talk it back in.
 *
 * [Follower] is exact in its step, so the same steady sound fed in 10 ms steps, in 100 ms steps or in one 10 s step
 * lands on the same number. A *varying* sound is not identical, because the step decides where the caller cuts its
 * samples; the difference is that of the cut, not of the smoothing.
 *
 * Threads: [feed] and [reset] belong to the one audio thread ([Follower] is not thread-safe). [level] is a `@Volatile`
 * read and is safe from any thread.
 */
class RoomLevel {
    private val follower = Follower(ATTACK_MS, RELEASE_MS)

    @Volatile
    private var current = 0f

    /** The room's loudness now: 0..1 on the [Loudness] scale, exactly 0 in silence. Safe to read from any thread. */
    val level: Float get() = current

    /**
     * One meter reading: [rms] (0..1 of full scale) over the last [dtMs] milliseconds, returning the new [level].
     * The caller passes the step, because nothing here reads a clock. A step of 0 or less changes nothing. [own] marks
     * a reading that is Bob's own voice (he is speaking or a sound of his is playing): it is not room noise, so it is
     * not fed at all and the last room reading holds, neither raised by his voice nor dragged down by its silence.
     */
    fun feed(rms: Float, dtMs: Float, own: Boolean = false): Float {
        if (dtMs <= 0f || own) return current
        current = follower.next(Loudness.of(rms), dtMs)
        return current
    }

    /** Back to silence at once (the mic went off, a new turn, a test). Call it on the feeding thread. */
    fun reset() {
        follower.reset()
        current = 0f
    }

    companion object {
        /** Rising time constant: slow, so a slam or a single word stays under the busy bar. */
        const val ATTACK_MS = 4_000f

        /** Falling time constant: slower still, so a quiet gap between two clatters keeps the room busy. */
        const val RELEASE_MS = 10_000f
    }
}
