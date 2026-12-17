package `fun`.openbob.box.audio

/**
 * The room meter with Bob's own voice marked out (E-9.2-b5): [speech] says his voice — or a sound of his — is playing, so
 * [feed] drops those readings and the room's last level holds; [speech] false reads the room again.
 *
 * The state lives here, not in the audio thread, so the one transition that matters is testable: a stop while he speaks
 * ([speech] false) must free the meter, or every later reading would be his own and the kitchen signal would never see a
 * busy room again.
 *
 * Threads: [feed] and [reset] belong to the one audio thread; [speech] is called from the main thread (@Volatile);
 * [level] is safe from any thread.
 */
class RoomMeter(private val room: RoomLevel = RoomLevel()) {
    @Volatile
    private var own = false

    /** Bob's own voice is playing ([on]) or has ended. Call it on playback's start, drain or stop, and on a box stop. */
    fun speech(on: Boolean) {
        own = on
    }

    /** One mic reading; while his voice plays it is dropped and the room's last level holds. */
    fun feed(rms: Float, dtMs: Float): Float = room.feed(rms, dtMs, own = own)

    /** Back to silence at once (the mic opened or closed). */
    fun reset() = room.reset()

    /** The room's loudness now, 0..1. */
    val level: Float get() = room.level
}
