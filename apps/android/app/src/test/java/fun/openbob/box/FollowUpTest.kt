package `fun`.openbob.box

import `fun`.openbob.box.FollowUp.Decision
import `fun`.openbob.box.audio.FollowUpListener
import `fun`.openbob.box.wire.DeviceMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

/**
 * The follow-up window: the Cardputer's policy (apps/cardputer/include/follow_up.h, test_follow_up.cpp) with the
 * Portal's 8 s, and the listener that hears it on the audio thread.
 */
class FollowUpTest {
    @Test
    fun theWindowIsEightSecondsAfterAQuarterSecondGuard() {
        assertEquals(8_000L, FollowUp.WINDOW_MS) // duration-followup, data/bob-ds-v2/SPEC.md (the Cardputer's is 6 s)
        assertEquals(250L, FollowUp.GUARD_MS) // kFollowUpGuardMs
        assertEquals(300, FollowUp.PREROLL_MS) // kFollowUpPreRollMs
        assertEquals(300L, FollowUp.ONSET_GRACE_MS) // kFollowUpOnsetGraceMs
        assertEquals(2, FollowUp.MAX_PER_WAKE) // kMaxFollowUpsPerWake
    }

    @Test
    fun onlyWakeModeWithoutDoNotDisturbListensOn() {
        assertTrue(FollowUp.allowed(DeviceSettings(mode = DeviceMode.WAKE)))
        assertFalse(FollowUp.allowed(DeviceSettings(mode = DeviceMode.PTT)))
        assertFalse(FollowUp.allowed(DeviceSettings(mode = DeviceMode.ANNOUNCE_ONLY)))
        assertFalse(FollowUp.allowed(DeviceSettings(mode = DeviceMode.WAKE, dnd = true)))
    }

    @Test
    fun silenceKeepsTheWindowOpenUntilItsDeadline() {
        assertEquals(Decision.NONE, FollowUp.decide(untilMs = 9_000, nowMs = 1_000, speech = false, voicedRun = false))
        assertEquals(Decision.NONE, FollowUp.decide(9_000, 8_999, speech = false, voicedRun = false))
        assertEquals(Decision.SILENCE, FollowUp.decide(9_000, 9_000, speech = false, voicedRun = false))
        assertEquals(Decision.SILENCE, FollowUp.decide(9_000, 20_000, speech = false, voicedRun = false))
    }

    @Test
    fun speechInTheWindowOpensATurnEvenOnTheDeadline() {
        assertEquals(Decision.SPEECH, FollowUp.decide(9_000, 2_500, speech = true, voicedRun = false))
        assertEquals(Decision.SPEECH, FollowUp.decide(9_000, 9_000, speech = true, voicedRun = false))
    }

    @Test
    fun speechUnderWayAtTheDeadlineGetsUpTo300MsMoreForItsOnset() {
        assertEquals(Decision.NONE, FollowUp.decide(9_000, 9_000, speech = false, voicedRun = true))
        assertEquals(Decision.NONE, FollowUp.decide(9_000, 9_299, speech = false, voicedRun = true))
        assertEquals(Decision.SILENCE, FollowUp.decide(9_000, 9_300, speech = false, voicedRun = true))
        assertEquals(Decision.SPEECH, FollowUp.decide(9_000, 9_150, speech = true, voicedRun = true))
    }

    // The listener, fed 10 ms chunks the way AudioIn hands them over, each stamped with its arrival time.
    private val chunk = 160
    private val voice = ShortArray(chunk) { i -> (sin(2 * PI * 300 * i / 16_000) * 0.1 * Short.MAX_VALUE).toInt().toShort() }
    private val quiet = ShortArray(chunk)

    /** [ms] of [pcm] arriving from [from]: the first outcome and when it came, or null. */
    private fun FollowUpListener.feed(from: Long, ms: Long, pcm: ShortArray): Pair<Decision, Long>? {
        var t = from
        while (t < from + ms) {
            t += 10
            val d = push(pcm, chunk, t)
            if (d != Decision.NONE) return d to t
        }
        return null
    }

    @Test
    fun speechAfterTheGuardOpensATurnWithItsOnsetAndPreroll() {
        val ear = FollowUpListener(listenAtMs = 250, untilMs = 8_250)
        assertNull(ear.feed(0, 1_000, quiet))
        val (d, at) = ear.feed(1_000, 1_000, voice)!!
        assertEquals(Decision.SPEECH, d)
        assertTrue("the endpointer's 250 ms start, at=$at", at in 1_250..1_350)
        // The onset run (8 frames of 32 ms) and 300 ms before it.
        assertEquals(256 + FollowUp.PREROLL_MS, ear.prerollMs)
    }

    @Test
    fun theRepliesTailInTheGuardIsNeverHeard() {
        val ear = FollowUpListener(listenAtMs = 250, untilMs = 8_250)
        assertNull("Bob's last word and its echo", ear.feed(0, 250, voice))
        assertEquals(Decision.SILENCE to 8_250L, ear.feed(250, 9_000, quiet))
    }

    @Test
    fun aSilentWindowEndsAtItsDeadlineAndDecidesOnce() {
        val ear = FollowUpListener(listenAtMs = 250, untilMs = 8_250)
        assertEquals(Decision.SILENCE to 8_250L, ear.feed(0, 10_000, quiet))
        assertNull(ear.feed(8_250, 2_000, voice))
    }

    @Test
    fun speechUnderWayAtTheDeadlineIsWaitedFor() {
        val ear = FollowUpListener(listenAtMs = 250, untilMs = 8_250)
        assertNull(ear.feed(0, 8_100, quiet))
        val (d, at) = ear.feed(8_100, 1_000, voice)!!
        assertEquals(Decision.SPEECH, d)
        assertTrue("past the deadline, inside the grace: at=$at", at in 8_251..8_549)
    }

    @Test
    fun aVoicedRunThatStopsShortClosesTheWindowWithinTheGrace() {
        val ear = FollowUpListener(listenAtMs = 250, untilMs = 8_250)
        assertNull(ear.feed(0, 8_200, quiet))
        assertNull(ear.feed(8_200, 100, voice)) // a cough: three frames
        val (d, at) = ear.feed(8_300, 1_000, quiet)!!
        assertEquals(Decision.SILENCE, d)
        assertTrue("at=$at", at in 8_300..8_550)
    }

    @Test
    fun thePrerollNeverReachesBackIntoTheGuard() {
        val ear = FollowUpListener(listenAtMs = 250, untilMs = 8_250)
        val (d, at) = ear.feed(250, 1_000, voice)!! // speech the moment the guard ends
        assertEquals(Decision.SPEECH, d)
        assertTrue("preroll=${ear.prerollMs} heard for ${at - 250}", ear.prerollMs in 256..(at - 250).toInt())
    }
}
