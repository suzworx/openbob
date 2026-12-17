package `fun`.openbob.box.wire

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The OLX2 binary audio frame of the device socket (apps/api/src/voice/protocol.ts):
 * a 20-byte big-endian header (magic "OLX2", version, kind, format, channels,
 * turn handle, sequence, payload bytes) followed by the payload.
 */
object Olx2 {
    const val HEADER_BYTES = 20
    const val MAX_PAYLOAD_BYTES = 4096
    const val VERSION = 1
    const val KIND_UP = 1
    const val KIND_DOWN = 2
    const val FORMAT_PCM16_16K = 1
    const val FORMAT_MP3 = 2
    const val SAMPLE_RATE_HZ = 16_000

    data class Frame(val kind: Int, val format: Int, val turnHandle: Long, val sequence: Long, val payload: ByteArray)

    /** An audio_up frame of 16 kHz mono PCM16 (the only uplink format the server takes). */
    fun encodeUp(turnHandle: Long, sequence: Long, pcm: ByteArray): ByteArray {
        require(pcm.size <= MAX_PAYLOAD_BYTES) { "payload ${pcm.size} > $MAX_PAYLOAD_BYTES" }
        val out = ByteBuffer.allocate(HEADER_BYTES + pcm.size).order(ByteOrder.BIG_ENDIAN)
        out.put("OLX2".toByteArray(Charsets.US_ASCII))
        out.put(VERSION.toByte())
        out.put(KIND_UP.toByte())
        out.put(FORMAT_PCM16_16K.toByte())
        out.put(1)
        out.putInt(turnHandle.toInt())
        out.putInt(sequence.toInt())
        out.putInt(pcm.size)
        out.put(pcm)
        return out.array()
    }

    /** Decodes a frame, or null when it is not a well-formed OLX2 frame. */
    fun decode(bytes: ByteArray): Frame? {
        if (bytes.size < HEADER_BYTES) return null
        if (String(bytes, 0, 4, Charsets.US_ASCII) != "OLX2") return null
        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.BIG_ENDIAN)
        buf.position(4)
        if (buf.get().toInt() != VERSION) return null
        val kind = buf.get().toInt()
        val format = buf.get().toInt()
        buf.get() // channels
        val handle = buf.int.toLong() and 0xffffffffL
        val sequence = buf.int.toLong() and 0xffffffffL
        val length = buf.int
        if (length < 0 || length != bytes.size - HEADER_BYTES) return null
        return Frame(kind, format, handle, sequence, bytes.copyOfRange(HEADER_BYTES, bytes.size))
    }
}
