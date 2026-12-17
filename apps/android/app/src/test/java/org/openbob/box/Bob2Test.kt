package org.openbob.box

import org.openbob.box.wire.Bob2
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class Bob2Test {
    @Test
    fun encodesTheTwentyByteBigEndianHeader() {
        val frame = Bob2.encodeUp(turnHandle = 7, sequence = 258, pcm = byteArrayOf(1, 2, 3, 4))
        val expectedHeader = byteArrayOf(
            'B'.code.toByte(), 'O'.code.toByte(), 'B'.code.toByte(), '2'.code.toByte(),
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
        val up = Bob2.encodeUp(0xfffffffeL, 3, ByteArray(10) { it.toByte() })
        up[5] = Bob2.KIND_DOWN.toByte(); up[6] = Bob2.FORMAT_MP3.toByte()
        val frame = Bob2.decode(up)!!
        assertEquals(Bob2.KIND_DOWN, frame.kind)
        assertEquals(Bob2.FORMAT_MP3, frame.format)
        assertEquals(0xfffffffeL, frame.turnHandle)
        assertEquals(3L, frame.sequence)
        assertEquals(10, frame.payload.size)
    }

    @Test
    fun refusesBadMagicAndWrongLength() {
        val good = Bob2.encodeUp(1, 0, ByteArray(8))
        assertNull(Bob2.decode(good.copyOf(19)))
        assertNull(Bob2.decode(good.copyOf(good.size + 1)))
        assertNull(Bob2.decode(good.clone().also { it[0] = 'X'.code.toByte() }))
    }

    @Test(expected = IllegalArgumentException::class)
    fun refusesAnOversizedPayload() {
        Bob2.encodeUp(1, 0, ByteArray(Bob2.MAX_PAYLOAD_BYTES + 1))
    }
}
