package `fun`.openbob.box

import `fun`.openbob.box.audio.Endpointer
import `fun`.openbob.box.audio.Endpointer.Result
import org.junit.Assert.assertEquals
import org.junit.Test

class EndpointerTest {
    private fun run(e: Endpointer, level: Float, frames: Int): List<Result> = List(frames) { e.processLevel(level) }.filter { it != Result.NONE }

    @Test
    fun speechThenSilenceEndsTheUtterance() {
        val e = Endpointer()
        assertEquals(emptyList<Result>(), run(e, 0.003f, 30)) // a quiet room
        assertEquals(listOf(Result.SPEECH_STARTED), run(e, 0.1f, 40)) // ~1.3 s of talking
        assertEquals(listOf(Result.SPEECH_ENDED), run(e, 0.003f, 29)) // 900 ms of quiet = 29 frames
    }

    @Test
    fun aShortClickIsNotSpeech() {
        val e = Endpointer()
        run(e, 0.003f, 10)
        assertEquals(emptyList<Result>(), run(e, 0.2f, 3)) // 96 ms
        assertEquals(emptyList<Result>(), run(e, 0.003f, 20))
    }

    @Test
    fun aSteadyHumRaisesTheFloorInsteadOfStartingSpeech() {
        val e = Endpointer(noSpeechMs = 600_000)
        // A fan that ramps up slowly is learned as the room.
        var level = 0.003f
        repeat(200) { level += 0.0002f; e.processLevel(level) }
        assertEquals(emptyList<Result>(), run(e, level, 100))
    }

    @Test
    fun nothingSaidForEightSecondsGivesUp() {
        val e = Endpointer()
        val results = run(e, 0.003f, 260)
        assertEquals(Result.NO_SPEECH, results.first())
    }

    @Test
    fun aLongMonologueIsCutAtThirtySeconds() {
        val e = Endpointer()
        run(e, 0.003f, 5)
        assertEquals(listOf(Result.SPEECH_STARTED, Result.SPEECH_ENDED), run(e, 0.1f, 942))
    }
}
