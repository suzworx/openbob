package `fun`.openbob.box

import `fun`.openbob.box.audio.Follower
import `fun`.openbob.box.audio.Loudness
import `fun`.openbob.box.audio.PlayedLevels
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin

/** The levels Bob's body follows: loudness, the follower, and the speaker's level at the frame being heard. */
class LevelsTest {
    private fun dbfs(db: Double): Float = 10.0.pow(db / 20).toFloat()

    @Test
    fun loudnessMapsMinus45ToMinus10DbfsOntoZeroToOneWithASoftKnee() {
        assertEquals(0f, Loudness.of(0f), 0f)
        assertEquals(0f, Loudness.of(dbfs(-60.0)), 0f)
        assertEquals(0f, Loudness.of(dbfs(-45.0)), 1e-4f)
        assertEquals(0.5f, Loudness.of(dbfs(-27.5)), 1e-3f)
        assertEquals(1f, Loudness.of(dbfs(-10.0)), 1e-4f)
        assertEquals(1f, Loudness.of(1f), 0f)
        // Soft at both ends: the first and last steps are gentler than the middle ones.
        val step = 3.5
        val low = Loudness.of(dbfs(-45.0 + step)) - Loudness.of(dbfs(-45.0))
        val mid = Loudness.of(dbfs(-27.5 + step / 2)) - Loudness.of(dbfs(-27.5 - step / 2))
        assertTrue("low=$low mid=$mid", low < mid / 2)
        var last = -1f
        for (db in -60..0) {
            val l = Loudness.of(dbfs(db.toDouble()))
            assertTrue("monotonic at $db dBFS", l >= last)
            last = l
        }
    }

    @Test
    fun theFollowerRisesFastAndFallsSlower() {
        val f = Follower(attackMs = 30f, releaseMs = 120f)
        assertEquals(1 - exp(-1f), f.next(1f, 30f), 1e-4f)
        assertEquals((1 - exp(-1f)) * exp(-1f), f.next(0f, 120f), 1e-4f)
        f.reset()
        assertEquals(0f, f.value, 0f)
        // Small steps add up to the same curve: 100 ms up covers 96 % of the way, 100 ms down only 57 %.
        repeat(10) { f.next(1f, 10f) }
        val up = f.value
        assertEquals(1 - exp(-100f / 30f), up, 1e-3f)
        repeat(10) { f.next(0f, 10f) }
        assertEquals(up * exp(-100f / 120f), f.value, 1e-3f)
        // Silence settles to exactly 0, so the level stops changing.
        repeat(200) { f.next(0f, 10f) }
        assertEquals(0f, f.value, 0f)
    }

    /** [ms] of a 440 Hz tone at [amplitude] (0..1), or silence, as the decoder hands it over: PCM16 little-endian. */
    private fun pcm(ms: Int, amplitude: Double, rate: Int = 16_000, channels: Int = 1): ByteArray {
        val frames = rate * ms / 1000
        val out = ByteBuffer.allocate(frames * channels * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (i in 0 until frames) {
            val s = (sin(2 * PI * 440 * i / rate) * amplitude * Short.MAX_VALUE).toInt().toShort()
            repeat(channels) { out.putShort(s) }
        }
        return out.array()
    }

    private fun PlayedLevels.feed(bytes: ByteArray, channels: Int = 1) = write(bytes, bytes.size, channels)

    @Test
    fun theLevelIsTheWindowBeingHeardNotTheOneJustWritten() {
        val levels = PlayedLevels(rate = 16_000)
        // The track holds ~0.5 s: Bob's "Hi!" is being heard while the silence after it is already written.
        levels.feed(pcm(500, 0.5))
        levels.feed(pcm(500, 0.0))
        assertEquals(16_000L, levels.written)
        val heard = 4_000L // 0.25 s in
        assertEquals("audible: the tone", 1f, levels.at(heard), 0.01f)
        assertEquals("written last: silence, not what is heard", 0f, levels.at(levels.written - 1), 0f)
        assertEquals(0f, levels.at(12_000), 0f)
        // Nothing is known before the start or past what was written.
        assertEquals(0f, levels.at(-1), 0f)
        assertEquals(0f, levels.at(levels.written), 0f)
        assertEquals(0f, levels.at(1_000_000), 0f)
    }

    @Test
    fun windowsAreTwentyMillisecondsInFramesOfEveryChannel() {
        val stereo = PlayedLevels(rate = 24_000)
        stereo.feed(pcm(20, 0.0, 24_000, 2), channels = 2)
        stereo.feed(pcm(20, 0.5, 24_000, 2), channels = 2)
        assertEquals(960L, stereo.written)
        assertEquals(0f, stereo.at(479), 0f)
        assertEquals(1f, stereo.at(480), 0.01f)
        assertEquals(1f, stereo.at(959), 0.01f)
        // A write that splits a window still lands on the right frames.
        val split = PlayedLevels(rate = 16_000)
        val tone = pcm(40, 0.5)
        split.write(tone, 100, 1)
        split.write(tone.copyOfRange(100, tone.size), tone.size - 100, 1)
        assertEquals(640L, split.written)
        assertEquals(1f, split.at(0), 0.01f)
        assertEquals(1f, split.at(639), 0.01f)
    }

    @Test
    fun onlyTheNewestWindowsAreKept() {
        val levels = PlayedLevels(rate = 16_000, capacity = 4)
        levels.feed(pcm(200, 0.5)) // ten windows; four kept
        assertEquals(0f, levels.at(0), 0f)
        assertEquals(1f, levels.at(levels.written - 1), 0.01f)
        assertEquals(1f, levels.at(levels.written - 4 * 320), 0.01f)
        assertEquals(0f, levels.at(levels.written - 4 * 320 - 1), 0f)
    }

    @Test
    fun theAudibleFrameMovesOnFromTheTimestampButNeverPastWhatWasWritten() {
        val second = 1_000_000_000L
        assertEquals(9_000L, PlayedLevels.audibleFrame(tsFrame = 1_000, tsNanos = 5 * second, nowNanos = 5 * second + second / 2, rate = 16_000, written = 20_000))
        assertEquals(1_000L, PlayedLevels.audibleFrame(1_000, 5 * second, 5 * second, 16_000, 20_000))
        assertEquals("a starved track never runs ahead of its data", 5_000L,
            PlayedLevels.audibleFrame(1_000, 5 * second, 6 * second, 16_000, written = 5_000))
        assertEquals(0L, PlayedLevels.audibleFrame(100, 5 * second, 4 * second, 16_000, 20_000))
    }
}
