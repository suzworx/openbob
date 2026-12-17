package `fun`.openbob.box

import `fun`.openbob.box.audio.Mp3Frames
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Mp3FramesTest {
    /** An MPEG-2 Layer III, 32 kbps, 16 kHz mono frame: 72 * 32000 / 16000 = 144 bytes. */
    private fun frame(fill: Int): ByteArray = ByteArray(144) { fill.toByte() }.also {
        it[0] = 0xff.toByte(); it[1] = 0xf3.toByte(); it[2] = 0x48; it[3] = 0xc4.toByte()
    }

    @Test
    fun readsTheHeaderOfASixteenKilohertzMonoFrame() {
        val h = Mp3Frames.parseHeader(frame(0), 0)!!
        assertEquals(16000, h.sampleRate)
        assertEquals(1, h.channels)
        assertEquals(144, h.frameBytes)
        assertEquals(576, h.samplesPerFrame)
    }

    @Test
    fun reassemblesFramesCutAcrossChunks() {
        val stream = frame(1) + frame(2) + frame(3)
        val splitter = Mp3Frames()
        val out = ArrayList<ByteArray>()
        // 100-byte chunks cut every frame, and one cuts a header in half.
        for (i in stream.indices step 100) out += splitter.push(stream.copyOfRange(i, minOf(i + 100, stream.size)))
        assertEquals(listOf(1, 2, 3), out.map { it[10].toInt() })
    }

    @Test
    fun skipsGarbageBeforeTheFirstHeader() {
        val out = Mp3Frames().push(byteArrayOf(0, 0x11, 0xff.toByte(), 0x00, 0x22) + frame(7))
        assertEquals(1, out.size)
        assertEquals(7, out[0][10].toInt())
    }

    /**
     * The shape of a real TTS stream without committing audio (the repo never does): an ID3v2 tag, then
     * MPEG-2 Layer III frames at 16 kHz whose sizes vary with bitrate and the padding bit, as LAME's do.
     */
    private fun syntheticStream(): ByteArray {
        val id3 = byteArrayOf('I'.code.toByte(), 'D'.code.toByte(), '3'.code.toByte(), 4, 0, 0, 0, 0, 0, 34) + ByteArray(34)
        val frames = (0 until 60).map { i ->
            val bitrateIndex = listOf(4, 5, 6)[i % 3] // 32, 40, 48 kbps (MPEG-2 Layer III)
            val padding = i % 2
            val size = 72 * listOf(32, 40, 48)[i % 3] * 1000 / 16000 + padding
            ByteArray(size).also {
                it[0] = 0xff.toByte(); it[1] = 0xf3.toByte()
                it[2] = ((bitrateIndex shl 4) or (2 shl 2) or (padding shl 1)).toByte(); it[3] = 0xc4.toByte()
            }
        }
        return frames.fold(id3) { acc, f -> acc + f }
    }

    @Test
    fun splitsAnId3TaggedVariableFrameStreamIn1KbChunks() {
        val bytes = syntheticStream()
        val splitter = Mp3Frames()
        var total = 0
        var frames = 0
        for (i in bytes.indices step 1024) {
            val got = splitter.push(bytes.copyOfRange(i, minOf(i + 1024, bytes.size)))
            frames += got.size
            total += got.sumOf { it.size }
        }
        val format = assertNotNullAndGet(splitter.format)
        assertEquals(16000, format.sampleRate)
        assertEquals(1, format.channels)
        assertEquals(60, frames)
        // Everything but the 44-byte ID3 tag is frames.
        assertEquals(bytes.size - 44, total)
    }

    private fun <T> assertNotNullAndGet(v: T?): T { assertNotNull(v); return v!! }
}
