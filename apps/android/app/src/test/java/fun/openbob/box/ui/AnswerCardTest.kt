package `fun`.openbob.box.ui

import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.TimerChip
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What an AnswerCard holds (data/bob-ds-v2 AnswerCard): a label in sentence case, one big value (or a TimerRing for a
 * timer), one line, and the words a screen reader says for the whole card.
 */
class AnswerCardTest {
    private val now = 1_000_000L
    /** A wall time as the card writes it, made deterministic: seconds from [now]. */
    private val hm: (Long) -> String = { ms -> "+${(ms - now) / 1000}s" }

    private fun card(scene: String, label: String?, value: Long?) = SceneCard(scene, label, value, now + 8_000)

    @Test fun aTimerCardShowsItsNameInSentenceCaseTheRingAndWhenItIsDone() {
        val pasta = TimerChip("t1", "timer", "pasta", now + 462_000)
        val a = answerFor(card("timer_set", "pasta", 600), listOf(pasta), now, arrivedAtMs = now - 138_000, hm)
        assertEquals("Pasta timer", a.label)
        assertEquals(RingTime(left = 462, total = 600), a.ring)
        assertNull("the ring replaces the value", a.value)
        assertEquals("Done at +462s", a.line)
        assertEquals("Pasta timer: 7 minutes 42 seconds left, done at +462s", a.description)
    }

    @Test fun aTimerCardArrivesWithAFullRingBeforeItsTimerIsKnownAndCountsFromItsArrival() {
        val set = card("timer_set", null, 300)
        assertEquals(RingTime(300, 300), answerFor(set, emptyList(), now, arrivedAtMs = now, hm).ring)
        val later = answerFor(set, emptyList(), now + 20_000, arrivedAtMs = now, hm)
        assertEquals(RingTime(280, 300), later.ring)
        assertEquals("Timer", later.label)
        assertEquals("Done at +300s", later.line)
    }

    @Test fun anotherTimersCountdownIsNeverShown() {
        // The named timer is gone (cancelled): the card keeps its own length, never the tea timer's.
        val tea = TimerChip("t2", "timer", "Tea", now + 95_000)
        assertEquals(RingTime(600, 600), answerFor(card("timer_set", "Pasta", 600), listOf(tea), now, arrivedAtMs = now, hm).ring)
    }

    @Test fun aWeatherCardShowsTheTemperatureAndItsLine() {
        val a = answerFor(card("weather_sun", "Sunny all afternoon", 21), emptyList(), now, now, hm)
        assertEquals("Weather", a.label)
        assertEquals("21°", a.value)
        assertNull(a.ring)
        assertEquals("Sunny all afternoon", a.line)
        assertEquals("Weather: 21 degrees, Sunny all afternoon", a.description)
    }

    @Test fun aSceneWithoutAValueIsJustItsLabel() {
        val a = answerFor(card("task_added", null, null), emptyList(), now, now, hm)
        assertEquals(Answer(label = "Task added", description = "Task added"), a)
        assertEquals("Note saved", answerFor(card("note_added", null, null), emptyList(), now, now, hm).label)
        assertEquals("Alarm", answerFor(card("alarm", null, null), emptyList(), now, now, hm).label)
    }

    @Test fun everyLabelIsSentenceCaseAndShort() {
        for (scene in listOf("timer_set", "timer_done", "alarm", "task_added", "note_added", "reminder", "calendar", "search",
            "message_sent", "success", "failed", "music", "weather_rain")) {
            val label = answerFor(card(scene, null, null), emptyList(), now, now, hm).label
            assertTrue("$scene: '$label'", label.length <= 24 && label.first().isUpperCase() && label.drop(1) == label.drop(1).lowercase())
        }
    }

    @Test fun theCardStandsInTheCardZoneCentredOnBobsTorsoBesideIt() {
        assertEquals("the card zone starts at x 768", 768, 1280 - BobLayout.MARGIN - Portal.CARD_W)
        val bob = BobLayout.place(1280, 800, Spot.BESIDE)
        val torso = bob.feetY - 250 * bob.scale
        // A weather card, a timer card with its ring, and one ringing with its Stop (the tallest): centred on his torso,
        // inside the safe margin.
        for (height in listOf(300, 572, 620)) {
            val top = besideTop(1280, 800, height)
            assertEquals(torso, top + height / 2f, 1f)
            assertTrue("$height px card from $top", top >= BobLayout.MARGIN && top + height <= 800 - BobLayout.MARGIN)
        }
    }

    @Test fun aTimeLeftIsSaidInWords() {
        assertEquals("45 seconds", spokenTime(45))
        assertEquals("1 minute", spokenTime(60))
        assertEquals("7 minutes 42 seconds", spokenTime(462))
        assertEquals("1 hour 5 minutes", spokenTime(3_900))
        assertEquals("2 hours", spokenTime(7_200))
        assertEquals("0 seconds", spokenTime(0))
    }
}
