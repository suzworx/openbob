package `fun`.openbob.box.ui.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** sound.md's rules: Silent, do not disturb, night (half level, three sounds), the tap setting and the 80 ms window. */
class SoundPolicyTest {
    private fun play(s: UiSound, rules: SoundRules = SoundRules(), now: Long = 1_000, last: Played? = null) = SoundPolicy.decide(s, rules, now, last)

    @Test fun byDayEverySoundPlaysAtFullLevel() {
        for (s in UiSound.entries) assertEquals(Play(s, 1f, replaces = false), play(s))
    }

    @Test fun silentPlaysNothing() {
        for (s in UiSound.entries) assertNull(play(s, SoundRules(silent = true)))
        assertNull(play(UiSound.WAKE, SoundRules(silent = true, dnd = true, night = true)))
    }

    @Test fun doNotDisturbPlaysOnlyWake() {
        val dnd = SoundRules(dnd = true)
        assertEquals(listOf(UiSound.WAKE), UiSound.entries.filter { play(it, dnd) != null })
    }

    @Test fun nightPlaysWakeConfirmAndDenyAtHalfLevel() {
        val night = SoundRules(night = true)
        assertEquals(setOf(UiSound.WAKE, UiSound.CONFIRM, UiSound.DENY), UiSound.entries.filter { play(it, night) != null }.toSet())
        assertEquals(0.5f, play(UiSound.WAKE, night)!!.gain)
        // Night and do not disturb together: wake only, still half.
        assertEquals(Play(UiSound.WAKE, 0.5f, false), play(UiSound.WAKE, SoundRules(dnd = true, night = true)))
        assertNull(play(UiSound.CONFIRM, SoundRules(dnd = true, night = true)))
    }

    @Test fun theTapSettingTurnsOffOnlyTheTap() {
        val off = SoundRules(tapOn = false)
        assertNull(play(UiSound.TAP, off))
        assertTrue(UiSound.entries.filter { it != UiSound.TAP }.all { play(it, off) != null })
    }

    @Test fun oneSoundEveryEightyMsANewerOneReplacesTheOlder() {
        val tap = Played(UiSound.TAP, 1_000)
        // The same sound again inside the window is dropped (a burst of taps is one tap).
        assertNull(play(UiSound.TAP, now = 1_050, last = tap))
        // A different one inside the window replaces the one still sounding.
        assertEquals(Play(UiSound.OPEN, 1f, replaces = true), play(UiSound.OPEN, now = 1_079, last = tap))
        // From 80 ms on, each plays on its own.
        assertEquals(Play(UiSound.TAP, 1f, replaces = false), play(UiSound.TAP, now = 1_080, last = tap))
    }

    @Test fun everySoundHasItsRawFile() {
        assertEquals(listOf("bob_tap", "bob_open", "bob_close", "bob_confirm", "bob_deny", "bob_wake", "bob_done"), UiSound.entries.map { it.file })
    }
}
