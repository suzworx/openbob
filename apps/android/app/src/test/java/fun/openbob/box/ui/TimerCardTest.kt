package `fun`.openbob.box.ui

import `fun`.openbob.box.SceneCard
import `fun`.openbob.box.TimerChip
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The answer card counts down the timer its scene names, never just the soonest one (pre-deploy review, 2026-11-26). */
class TimerCardTest {
    private val now = 1_000_000L
    private val tea = TimerChip("t1", "timer", "Tea", now + 120_000)
    private val pasta = TimerChip("t2", "timer", "Pasta", now + 598_000)
    private val wake = TimerChip("a1", "alarm", "", now + 3_600_000)

    private fun card(scene: String, label: String?, value: Long) = SceneCard(scene, label, value, now + 8_000)

    @Test fun theCardShowsTheTimerItsSceneNames() {
        assertEquals(pasta, timerFor(card("timer_set", "Pasta", 600), listOf(tea, pasta), now))
        assertEquals(pasta, timerFor(card("timer_set", "Pasta", 600), listOf(pasta, tea), now))
    }

    @Test fun namesMatchWithoutCaseOrSpaces() {
        assertEquals(pasta, timerFor(card("timer_set", " pasta ", 600), listOf(tea, pasta), now))
    }

    @Test fun anAlarmCardShowsAnAlarmNotATimer() {
        assertEquals(wake, timerFor(card("alarm", null, 3_600), listOf(tea, pasta, wake), now))
    }

    @Test fun twoTimersWithTheSameNameTakeTheOneJustSet() {
        // A second "Pasta" timer set for 10 minutes: the card is about the one with about 10 minutes left.
        val older = TimerChip("t3", "timer", "Pasta", now + 30_000)
        assertEquals(pasta, timerFor(card("timer_set", "Pasta", 600), listOf(older, pasta), now))
    }

    @Test fun aNamedTimerThatIsGoneShowsNoOtherTimer() {
        assertNull(timerFor(card("timer_set", "Pasta", 600), listOf(tea), now))
    }

    @Test fun anUnnamedCardTakesTheUnnamedTimerClosestToItsLength() {
        val plain = TimerChip("t4", "timer", "", now + 295_000)
        assertEquals(plain, timerFor(card("timer_set", null, 300), listOf(tea, plain), now))
    }

    @Test fun otherScenesHaveNoTimer() {
        assertNull(timerFor(card("weather_sun", "Sunny", 21), listOf(tea, pasta), now))
    }
}
