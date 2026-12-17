package `fun`.openbob.box.audio

/**
 * Splits an MP3 byte stream, arriving in arbitrary chunks (the server's audio_down frames are 1 KB
 * cuts of the stream), into whole MPEG audio frames for MediaCodec. Skips a leading ID3v2 tag and
 * any bytes that do not start a valid frame header. Pure: no Android types.
 */
class Mp3Frames {
    data class Header(val sampleRate: Int, val channels: Int, val frameBytes: Int, val samplesPerFrame: Int)

    private var buf = ByteArray(16 * 1024)
    private var len = 0
    private var id3Skip = -1 // -1: not decided yet; 0: none left to skip

    /** The first header seen, which configures the decoder. */
    var format: Header? = null
        private set

    /** Adds bytes and returns every whole frame now complete. */
    fun push(bytes: ByteArray): List<ByteArray> {
        append(bytes)
        val out = ArrayList<ByteArray>()
        var pos = 0
        if (id3Skip < 0) {
            if (len < 10) return out
            id3Skip = if (buf[0] == 'I'.code.toByte() && buf[1] == 'D'.code.toByte() && buf[2] == '3'.code.toByte()) {
                val size = ((buf[6].toInt() and 0x7f) shl 21) or ((buf[7].toInt() and 0x7f) shl 14) or
                    ((buf[8].toInt() and 0x7f) shl 7) or (buf[9].toInt() and 0x7f)
                10 + size
            } else 0
        }
        if (id3Skip > 0) {
            val skip = minOf(id3Skip, len)
            id3Skip -= skip
            pos = skip
        }
        while (len - pos >= 4) {
            val header = parseHeader(buf, pos)
            if (header == null) {
                pos += 1
                continue
            }
            if (len - pos < header.frameBytes) break
            if (format == null) format = header
            out += buf.copyOfRange(pos, pos + header.frameBytes)
            pos += header.frameBytes
        }
        compact(pos)
        return out
    }

    fun reset() {
        len = 0
        id3Skip = -1
        format = null
    }

    private fun append(bytes: ByteArray) {
        if (len + bytes.size > buf.size) buf = buf.copyOf(maxOf(buf.size * 2, len + bytes.size))
        System.arraycopy(bytes, 0, buf, len, bytes.size)
        len += bytes.size
    }

    private fun compact(pos: Int) {
        if (pos == 0) return
        System.arraycopy(buf, pos, buf, 0, len - pos)
        len -= pos
    }

    companion object {
        private val BITRATE_V1_L3 = intArrayOf(0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0)
        private val BITRATE_V2_L3 = intArrayOf(0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)
        private val RATE_V1 = intArrayOf(44100, 48000, 32000, 0)

        /** A Layer III frame header at [at], or null. MPEG 1, 2 and 2.5. */
        fun parseHeader(b: ByteArray, at: Int): Header? {
            val b0 = b[at].toInt() and 0xff
            val b1 = b[at + 1].toInt() and 0xff
            val b2 = b[at + 2].toInt() and 0xff
            val b3 = b[at + 3].toInt() and 0xff
            if (b0 != 0xff || (b1 and 0xe0) != 0xe0) return null
            val version = (b1 shr 3) and 0x3 // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5, 1 reserved
            val layer = (b1 shr 1) and 0x3 // 1 = Layer III
            if (version == 1 || layer != 1) return null
            val bitrateIndex = (b2 shr 4) and 0xf
            val rateIndex = (b2 shr 2) and 0x3
            if (bitrateIndex == 0 || bitrateIndex == 15 || rateIndex == 3) return null
            val padding = (b2 shr 1) and 0x1
            val mpeg1 = version == 3
            val kbps = (if (mpeg1) BITRATE_V1_L3 else BITRATE_V2_L3)[bitrateIndex]
            val rate = RATE_V1[rateIndex] / when (version) { 3 -> 1; 2 -> 2; else -> 4 }
            val samples = if (mpeg1) 1152 else 576
            val bytes = samples / 8 * kbps * 1000 / rate + padding
            val channels = if ((b3 shr 6) and 0x3 == 3) 1 else 2
            return Header(rate, channels, bytes, samples)
        }
    }
}
