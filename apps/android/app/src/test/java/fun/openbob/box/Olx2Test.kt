package `fun`.openbob.box

import `fun`.openbob.box.wire.Olx2
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class Olx2Test {
    @Test
    fun encodesTheTwentyByteBigEndianHeader() {
        val frame = Olx2.encodeUp(turnHandle = 7, sequence = 258, pcm = byteArrayOf(1, 2, 3, 4))
        val expectedHeader = byteArrayOf(
            'O'.code.toByte(), 'L'.code.toByte(), 'X'.code.toByte(), '2'.code.toByte(),
            1, 1, 1, 1, // version, kind audio_up, format PCM16 16 kHz, mono
            0, 0, 0, 7, // turn handle
            0, 0, 1, 2, // sequence 258
            0, 0, 0, 4, // payload bytes
        )
        assertArrayEquals(expectedHeader, frame.copyOfRange(0, 20))
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), frame.copyOfRange(20, 24))
    }

    @Test
    fun decodesAnAudioDownFrame() {
        val up = Olx2.encodeUp(0xfffffffeL, 3, ByteArray(10) { it.toByte() })
        up[5] = Olx2.KIND_DOWN.toByte(); up[6] = Olx2.FORMAT_MP3.toByte()
        val frame = Olx2.decode(up)!!
        assertEquals(Olx2.KIND_DOWN, frame.kind)
        assertEquals(Olx2.FORMAT_MP3, frame.format)
        assertEquals(0xfffffffeL, frame.turnHandle)
        assertEquals(3L, frame.sequence)
        assertEquals(10, frame.payload.size)
    }

    @Test
    fun refusesBadMagicAndWrongLength() {
        val good = Olx2.encodeUp(1, 0, ByteArray(8))
        assertNull(Olx2.decode(good.copyOf(19)))
        assertNull(Olx2.decode(good.copyOf(good.size + 1)))
        assertNull(Olx2.decode(good.clone().also { it[0] = 'X'.code.toByte() }))
    }

    @Test(expected = IllegalArgumentException::class)
    fun refusesAnOversizedPayload() {
        Olx2.encodeUp(1, 0, ByteArray(Olx2.MAX_PAYLOAD_BYTES + 1))
    }
}
