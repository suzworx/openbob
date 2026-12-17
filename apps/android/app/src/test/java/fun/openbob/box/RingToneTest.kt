package `fun`.openbob.box

import `fun`.openbob.box.audio.RingTone
import `fun`.openbob.box.ui.BobDirector
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/**
 * The ring: the other Bob boxes' cabin chime (apps/cardputer/include/ring_policy.h, "classic"; the recipe in
 * apps/cardputer/scripts/earcons_wave.py), each note on RingDance's beat, quiet between cycles for the wake word.
 */
class RingToneTest {
    private val rate = RingTone.RATE

    /** The pitch of the note at [onsetMs] (Hz), from its zero crossings over 400 ms of its body. */
    private fun pitch(pcm: ShortArray, onsetMs: Int): Double {
        val from = (onsetMs + 50) * rate / 1000
        val to = (onsetMs + 450) * rate / 1000
        var crossings = 0
        for (i in from + 1 until to) if ((pcm[i - 1] < 0) != (pcm[i] < 0)) crossings++
        return crossings / 2.0 / 0.4
    }

    /** The loudest sample between [fromMs] and [toMs]. */
    private fun loudest(pcm: ShortArray, fromMs: Int, toMs: Int): Int =
        (fromMs * rate / 1000 until toMs * rate / 1000).maxOf { abs(pcm[it].toInt()) }

    @Test fun aTimerRingsTheCabinPairDownAndAnAlarmRingsItUp() {
        val notes = listOf(0, RingTone.NOTE_MS, 2 * RingTone.NOTE_MS)
        for ((alarm, hz) in listOf(false to listOf(587.0, 494.0, 587.0), true to listOf(494.0, 587.0, 494.0))) {
            val pcm = RingTone.pcm(alarm)
            for ((at, want) in notes.zip(hz)) assertEquals("alarm=$alarm at $at ms", want, pitch(pcm, at), 3.0)
        }
    }

    @Test fun itsNotesFallOnRingDancesBeatThenItIsQuietForTheWakeWord() {
        assertEquals("one note every three 400 ms beats", 3 * BobDirector.BEAT_MS, RingTone.NOTE_MS.toLong())
        val pcm = RingTone.pcm(alarm = false)
        assertEquals(RingTone.PERIOD_MS * rate / 1000, pcm.size)
        for (k in 0..2) assertTrue("note $k", loudest(pcm, k * RingTone.NOTE_MS, k * RingTone.NOTE_MS + 100) > 8_000)
        assertEquals("a breath between notes", 0, loudest(pcm, 1_050, RingTone.NOTE_MS))
        // After the third note's 1.05 s, quiet to the cycle's end: over 2.5 s where "Hey Bob" is heard clean.
        val quietFrom = 2 * RingTone.NOTE_MS + 1_050
        assertEquals(0, loudest(pcm, quietFrom, RingTone.PERIOD_MS))
        assertTrue(RingTone.PERIOD_MS - quietFrom >= 2_500)
    }

    @Test fun itIsGentleAndLoopsWithoutAClick() {
        for (alarm in listOf(false, true)) {
            val pcm = RingTone.pcm(alarm)
            assertTrue("alarm=$alarm", pcm.maxOf { abs(it.toInt()) } <= (0.35 * Short.MAX_VALUE).toInt() + 1)
            assertEquals(0, pcm.first().toInt())
            assertEquals(0, pcm.last().toInt())
        }
    }
}
