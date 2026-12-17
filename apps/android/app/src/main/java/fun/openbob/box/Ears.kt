package `fun`.openbob.box

/**
 * Bob's ears: the one microphone stream, open only while the box is started and the mic is allowed (Bob OS's switch, the
 * Mic off mode, privacy). Off really [close]s the stream and on [open]s it again (false when it could not be opened);
 * every change is told through [sensed], the seam the privacy dot reads ([Live.sensed]), so the dot shows the stream and
 * never a setting. On the main thread, but [heard], on the audio thread.
 *
 * [feed] is a debug build's test audio ([MicFeed]); a release build has none.
 */
class Ears(
    private val open: () -> Boolean,
    private val close: () -> Unit,
    private val sensed: (Sensing) -> Unit,
    private val feed: () -> MicFeed? = { null },
) {
    private var started = false
    private var allowed = true
    /** The stream is open now. */
    @Volatile var isOpen = false
        private set

    /** The box's screen started. */
    fun start() {
        started = true
        sync()
    }

    /** The box's screen stopped. */
    fun stop() {
        started = false
        sync()
    }

    /** The mic is allowed or not; it opens only once the box is started. */
    fun allow(on: Boolean) {
        allowed = on
        sync()
    }

    /**
     * Each chunk the open stream read, before anything hears it: the [feed], if any, puts its audio in the room's place,
     * so the wake word, the verifier, the follow-up window and a turn hear it exactly as if spoken in the room.
     */
    fun heard(pcm: ShortArray, count: Int) {
        if (isOpen) feed()?.fill(pcm, count)
    }

    private fun sync() {
        val want = started && allowed
        if (want && !isOpen) {
            // Nothing fed while the mic was off is heard once it is on again.
            feed()?.drop()
            isOpen = open()
            sensed(if (isOpen) Sensing.MIC_OPENED else Sensing.MIC_UNAVAILABLE)
        } else if (!want && isOpen) {
            close()
            isOpen = false
            feed()?.drop()
            sensed(Sensing.MIC_CLOSED)
        }
    }
}

/**
 * Audio played into Bob's mic stream in the room's place ([Ears.heard]), for spoken checks with no speaker in the room. Only
 * a debug build fills this seam ([DebugBus.mic]); a release build declares it and nothing more.
 */
interface MicFeed {
    /** Puts the feed's next samples into [pcm]'s first [count] in place of the room's; false when it has none. Audio thread. */
    fun fill(pcm: ShortArray, count: Int): Boolean

    /** Forgets whatever is left: the mic went off, or came back on after being off. */
    fun drop()
}
