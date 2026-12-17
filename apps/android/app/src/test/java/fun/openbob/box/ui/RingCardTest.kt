package `fun`.openbob.box.ui

import `fun`.openbob.box.Ring
import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.Screen
import `fun`.openbob.box.UpdatePrompt
import `fun`.openbob.box.ringLabel
import `fun`.openbob.box.ui.ringLabel
import `fun`.openbob.box.audio.RingTone
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.privateLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/**
 * A timer or alarm ringing in its AnswerCard (data/bob-ds-v2 TimerRing, "Ringing"): "… done", the full ring at 0:00
 * swelling in time with the sound, and Stop.
 */
class RingCardTest {
    private fun ring(kind: String, title: String) = Ring("tm_0123456789abcdef", kind, title, startedAtMs = 1_000)

    @Test fun aTimerSaysItIsDoneAndAnAlarmSaysItsName() {
        assertEquals("Pasta timer done", ringLabel(ring("timer", "Pasta")))
        assertEquals("Pasta timer done", ringLabel(ring("timer", " pasta ")))
        // The server titles an unnamed timer or alarm "Timer" (workflow-timer-ring.ts).
        assertEquals("Timer done", ringLabel(ring("timer", "Timer")))
        assertEquals("Gym alarm", ringLabel(ring("alarm", "Gym")))
        assertEquals("Alarm", ringLabel(ring("alarm", "Timer")))
        assertEquals("Alarm", ringLabel(ring("alarm", "alarm")))
    }

    /** C-19-o: under PRIVATE and AUTO the card behind the banner says what the banner says, never the label. */
    @Test fun aPrivateRingCardSaysWhatThePrivateBannerSays() {
        val pasta = ring("timer", "Pasta")
        for (p in listOf(NotificationPrivacy.PRIVATE, NotificationPrivacy.AUTO)) {
            assertEquals("$p", privateLine(AlertKind.TIMER), ringLabel(pasta, p))
            assertFalse("$p", ringLabel(pasta, p).contains("Pasta", ignoreCase = true))
            assertEquals("$p", "Alarm", ringLabel(ring("alarm", "Gym"), p))
        }
        assertEquals("Pasta timer done", ringLabel(pasta, NotificationPrivacy.FULL))
        assertEquals("Gym alarm", ringLabel(ring("alarm", "Gym"), NotificationPrivacy.FULL))
    }

    @Test fun theRingSwellsToEachNoteOfTheSound() {
        assertEquals(1.03f, RING_SWELL, 0f)
        // At its fullest on every note (one every three of RingDance's beats), back to 1 halfway to the next.
        for (k in 0..4) assertEquals("note $k", RING_SWELL, ringSwell(k * RingTone.NOTE_MS.toLong(), reduced = false), 1e-4f)
        assertEquals(1f, ringSwell(RingTone.NOTE_MS / 2L, reduced = false), 1e-4f)
        for (ms in 0L..6_000L step 25) assertTrue("$ms", ringSwell(ms, reduced = false) in 1f..RING_SWELL + 1e-4f)
        // Gentle: never more than a sliver from one frame to the next.
        for (ms in 0L..6_000L step 16) assertTrue("$ms", abs(ringSwell(ms + 16, false) - ringSwell(ms, false)) < 0.003f)
        // Reduced motion: no swell (the ring and the digits are the information).
        for (ms in listOf(0L, 300L, 1_200L)) assertEquals(1f, ringSwell(ms, reduced = true), 0f)
    }

    @Test fun aRingTakesTheCardOverAnySceneAndAnyScreen() {
        val r = ring("timer", "Pasta")
        assertEquals(Card.Ringing(r), cardFor(Screen.Ready, SceneCard("timer_set", "Pasta", 5, 9_000), r))
        assertEquals(Card.Ringing(r), cardFor(Screen.Offline(0), null, r))
        assertEquals(null, cardFor(Screen.Ready, null, null))
    }

    @Test fun anUpdateWaitsOutTheRing() {
        val prompt = UpdatePrompt("0.2.0")
        assertEquals(null, updateFor(prompt, Screen.Ready, selfie = false, blank = false, calm = false, ringing = true))
        assertEquals(prompt, updateFor(prompt, Screen.Ready, selfie = false, blank = false, calm = false, ringing = false))
    }
}
