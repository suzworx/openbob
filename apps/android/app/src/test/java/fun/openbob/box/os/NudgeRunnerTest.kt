package `fun`.openbob.box.os

import `fun`.openbob.box.audio.Nudge
import org.junit.Assert.assertEquals
import org.junit.Test

/** E-35-b: the nudge runner on a virtual clock (no sleeps). */
class NudgeRunnerTest {
    private val played = mutableListOf<Nudge>()
    private val runner = NudgeRunner { played += it }
    private val showing = mutableSetOf<AlertKind>()

    private fun step(now: Long, speaking: Boolean = false) = runner.step(now, speaking) { it in showing }

    @Test
    fun waitsForBobToFinishSpeaking() {
        runner.due(AlertKind.INFO)
        step(0, speaking = true)
        step(5_000, speaking = true)
        assertEquals(emptyList<Nudge>(), played)
        step(6_000)
        assertEquals(listOf(Nudge.INFO), played)
    }

    @Test
    fun twoAtOnceSoundOnlyTheStronger() {
        runner.due(AlertKind.INFO)
        runner.due(AlertKind.BABY)
        runner.due(AlertKind.INFO)
        step(0)
        step(1_000)
        assertEquals(listOf(Nudge.BABY), played)
    }

    /** E-35-d: done and oops rank below every alert: one pending alert keeps the speaker, and an ack waits for speech too. */
    @Test
    fun anAckNeverPreemptsAPendingAlert() {
        runner.due(AlertKind.INFO)
        runner.ack(Nudge.DONE)
        step(0)
        step(1_000)
        assertEquals(listOf(Nudge.INFO), played)
        played.clear()
        runner.ack(Nudge.OOPS)
        step(2_000, speaking = true)
        step(3_000)
        assertEquals(listOf(Nudge.OOPS), played)
    }

    @Test
    fun infoNeverRepeats() {
        showing += AlertKind.INFO
        runner.due(AlertKind.INFO)
        for (t in 0..300_000L step 1_000) step(t)
        assertEquals(listOf(Nudge.INFO), played)
    }

    @Test
    fun urgentAndBabyRepeatUntilDismissed() {
        for (kind in listOf(AlertKind.URGENT, AlertKind.BABY)) {
            played.clear()
            showing += kind
            runner.due(kind)
            step(0)
            step(NudgeRunner.REPEAT_MS - 1)
            step(NudgeRunner.REPEAT_MS)
            step(2 * NudgeRunner.REPEAT_MS)
            showing -= kind
            step(3 * NudgeRunner.REPEAT_MS)
            step(10 * NudgeRunner.REPEAT_MS)
            assertEquals(kind.name, 3, played.size)
        }
    }

    @Test
    fun aRepeatWaitsForSpeechToo() {
        showing += AlertKind.URGENT
        runner.due(AlertKind.URGENT)
        step(0)
        step(NudgeRunner.REPEAT_MS, speaking = true)
        assertEquals(1, played.size)
        step(NudgeRunner.REPEAT_MS + 4_000)
        assertEquals(listOf(Nudge.URGENT, Nudge.URGENT), played)
    }

    @Test
    fun aTimerHasNoNudge() {
        runner.due(AlertKind.TIMER)
        step(0)
        assertEquals(emptyList<Nudge>(), played)
    }
}
