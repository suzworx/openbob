package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * A debug build's test audio: a WAV played into Bob's one mic stream (converse.mjs --inject), so a spoken check needs no
 * speaker in the room. Only 16 kHz mono PCM16, the stream's own format, is taken.
 */
class TestAudioTest {
    private fun wav(samples: ShortArray, rate: Int = 16_000, channels: Int = 1, bits: Int = 16): ByteArray {
        val data = samples.size * 2
        return ByteBuffer.allocate(44 + data).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(36 + data); put("WAVE".toByteArray())
            put("fmt ".toByteArray()); putInt(16); putShort(1); putShort(channels.toShort()); putInt(rate)
            putInt(rate * channels * bits / 8); putShort((channels * bits / 8).toShort()); putShort(bits.toShort())
            put("data".toByteArray()); putInt(data)
            samples.forEach { putShort(it) }
        }.array()
    }

    @Test
    fun readsTheSamplesOfASixteenKiloHertzMonoWav() {
        assertEquals(listOf<Short>(1, -2, 300), TestAudio.pcm(wav(shortArrayOf(1, -2, 300)))!!.toList())
    }

    @Test
    fun refusesAnyOtherFormatOrNoWavAtAll() {
        assertNull("22 kHz", TestAudio.pcm(wav(shortArrayOf(1), rate = 22_050)))
        assertNull("stereo", TestAudio.pcm(wav(shortArrayOf(1, 1), channels = 2)))
        assertNull("8 bit", TestAudio.pcm(wav(shortArrayOf(1), bits = 8)))
        assertNull("not a WAV", TestAudio.pcm("hello".toByteArray()))
    }

    /** The clip goes into the stream's chunks in order, at the stream's own pace, then the room is heard again. */
    @Test
    fun aPlayedClipFillsTheChunksInOrderThenTheRoomComesBack() {
        val feed = TestAudio()
        feed.play(shortArrayOf(5, 6, 7))
        val chunk = shortArrayOf(0, 0)
        assertTrue(feed.fill(chunk, 2))
        assertEquals(listOf<Short>(5, 6), chunk.toList())
        val last = shortArrayOf(1, 1)
        assertTrue(feed.fill(last, 2))
        assertEquals("the room after the clip's end", listOf<Short>(7, 1), last.toList())
        val room = shortArrayOf(1, 1)
        assertFalse(feed.fill(room, 2))
        assertEquals(listOf<Short>(1, 1), room.toList())
    }

    @Test
    fun dropForgetsTheRestOfTheClip() {
        val feed = TestAudio()
        feed.play(shortArrayOf(5, 6, 7))
        feed.drop()
        val room = shortArrayOf(1)
        assertFalse(feed.fill(room, 1))
        assertEquals(1.toShort(), room[0])
    }
}
