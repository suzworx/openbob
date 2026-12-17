package `fun`.openbob.box.audio

import `fun`.openbob.box.wire.Olx2
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * One turn's uplink, fed from [AudioIn]: 100 ms audio_up frames (under the 4096-byte frame limit and the
 * 16 KB credit) while the endpointer watches every 32 ms. Thread-safe: chunks arrive on the audio
 * thread, [finish] comes from the main thread.
 */
class TurnCapture(
    private val turnHandle: Long,
    private val sendFrame: (ByteArray) -> Unit,
    private val onEndpoint: (Endpointer.Result) -> Unit,
) {
    private val chunk = ByteBuffer.allocate(CHUNK_BYTES).order(ByteOrder.LITTLE_ENDIAN)
    private val endpointer = Endpointer()
    private val frame = ShortArray(Endpointer.FRAME_SAMPLES)
    private var framePos = 0
    private var nextSeq = 0L
    private var reported = false
    private var open = true

    @Volatile var peakLevel = 0f
        private set

    /** The sequence of the last frame sent, 0 when none was (turn_end's `seq`). */
    val lastSeq: Long @Synchronized get() = if (nextSeq == 0L) 0 else nextSeq - 1

    @Synchronized
    fun push(pcm: ShortArray, count: Int) {
        if (!open) return
        for (i in 0 until count) {
            val s = pcm[i]
            chunk.putShort(s)
            if (!chunk.hasRemaining()) sendChunk(chunk.capacity())
            frame[framePos++] = s
            if (framePos == frame.size) {
                framePos = 0
                val result = endpointer.process(frame)
                if (endpointer.level > peakLevel) peakLevel = endpointer.level
                if (!reported && (result == Endpointer.Result.SPEECH_ENDED || result == Endpointer.Result.NO_SPEECH)) {
                    reported = true
                    onEndpoint(result)
                }
            }
        }
    }

    /** Sends the tail under 100 ms and closes; nothing is sent after this returns. */
    @Synchronized
    fun finish() {
        if (!open) return
        if (chunk.position() > 0) sendChunk(chunk.position())
        open = false
    }

    @Synchronized
    fun abort() {
        open = false
    }

    private fun sendChunk(bytes: Int) {
        sendFrame(Olx2.encodeUp(turnHandle, nextSeq, chunk.array().copyOf(bytes)))
        nextSeq += 1
        chunk.clear()
    }

    companion object {
        const val CHUNK_BYTES = 3200
    }
}
