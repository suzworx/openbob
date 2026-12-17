package `fun`.openbob.box.ui

import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.DeviceSettings
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.wire.DeviceMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The one line under Bob ([lineFor]) and what a screen reader hears ([describe]). In the follow-up window Bob hears the
 * next words without the wake word, so no caption there asks for the wake word or a tap (PR #1468 review).
 */
class CaptionTest {
    private val live = Live(wakePhrase = "Hey Bob")
    private val window = BoxModel(screen = Screen.Reply(1_000_000L), reply = "Great choice! Want another?", byVoice = true)
    private val pasta = TimerChip("t1", "timer", "Pasta", 2_000_000L)

    private fun line(m: BoxModel, live: Live = this.live, hidden: Boolean = false): Line? =
        lineFor(m.screen, m, live, hidden, follow = m.screen is Screen.Reply, now = 0L)

    private fun asksForWakeOrTap(text: String): Boolean = Regex("hey bob|say|tap", RegexOption.IGNORE_CASE).containsMatchIn(text)

    @Test fun theFollowUpWindowKeepsHisAnswerOrSaysAnythingElseNeverTheWakeWordOrATap() {
        for (m in listOf(window, window.copy(lastNotice = "I didn't hear anything"), window.copy(timers = listOf(pasta)))) {
            for (l in listOf(live, live.copy(wakePhrase = null))) {
                // Row 8: his answer stays through the window; with none to keep he asks for more.
                assertEquals(Line.Speech(m.reply, said = true), line(m, l))
                assertEquals(Line.Say("Anything else?", soft = true), line(m.copy(reply = ""), l))
            }
        }
        // Over a card (or the night, a selfie) the window shows no line at all.
        assertNull(line(window, hidden = true))
        val said = describe(actFor(window.screen, calm = false, follow = true))
        assertFalse(said, asksForWakeOrTap(said))
    }

    /** E-17-b: offline, the running timer's chip stays under Bob as it does online; with none, the offline line. */
    @Test fun offlineKeepsTheRunningTimersChip() {
        val tea = TimerChip("t2", "timer", "Tea", 1_000_000L)
        val ready = BoxModel(screen = Screen.Ready, timers = listOf(pasta, tea))
        val offline = ready.copy(screen = Screen.Offline(5_000L))
        assertEquals(Line.Chip(tea), line(ready))
        assertEquals(line(ready), line(offline))
        assertEquals(Line.Say("I can't reach the internet. I'll keep trying.", soft = false), line(offline.copy(timers = emptyList())))
    }

    /** D-7.2-b: while Bob listens the words so far show as one muted line; with none yet, or once he thinks, nothing. */
    @Test fun listeningShowsThePartialMuted() {
        val listening = BoxModel(screen = Screen.Listening, turnRef = "turn_0000000000000001")
        assertNull(line(listening))
        assertEquals(Line.Partial("will it rain"), line(listening.copy(partial = "will it rain")))
        assertNull(line(listening.copy(partial = "   ")))
        assertNull(line(listening.copy(screen = Screen.Thinking, partial = "will it rain")))
        assertEquals(Bob.icon, Type.partial.color)
        assertFalse(Line.Partial("will it rain").toString().contains("rain"))
    }

    /**
     * D-7.3-a: the person's whole sentence (the final transcript) shows in white for about a second, through thinking,
     * and goes at a second or at playback_start, whichever is first; an empty final shows nothing; never printed.
     */
    @Test fun theFinalSentenceShowsInWhiteForASecond() {
        val turn = "turn_0000000000000001"
        val at = 5_000_000L
        val heard = BoxModel(screen = Screen.Listening, turnRef = turn, finalRef = turn, heard = "will it rain", heardAt = at)
        fun at(m: BoxModel, now: Long): Line? = lineFor(m.screen, m, live, hidden = false, follow = false, now = now)
        // Right after the final.
        assertEquals(Line.Heard("will it rain", turn), at(heard, at))
        // Still there once he thinks, under a second.
        assertEquals(Line.Heard("will it rain", turn), at(heard.copy(screen = Screen.Thinking), at + 900))
        // Gone after a second.
        assertNull(at(heard, at + HEARD_LINE_MS))
        assertNull(at(heard.copy(screen = Screen.Thinking), at + HEARD_LINE_MS + 1))
        // Gone at playback_start: he speaks his reply instead.
        assertEquals(Line.Speech("Yes, take a coat"), at(heard.copy(screen = Screen.Speaking, reply = "Yes, take a coat"), at + 200))
        assertNull(at(heard.copy(screen = Screen.Speaking), at + 200))
        // An empty final shows nothing.
        assertNull(at(heard.copy(heard = ""), at))
        // No final yet (heardAt 0) never shows, even at the epoch.
        assertNull(at(heard.copy(heardAt = 0), 0))
        assertNull(at(heard.copy(heard = "  ", screen = Screen.Thinking), at + 100))
        // A sentence from another turn is not this one's.
        assertNull(at(heard.copy(finalRef = "turn_0000000000000000"), at))
        assertEquals(Bob.paper, Type.caption.color)
        // Never printed: not the line, not the model.
        assertFalse(Line.Heard("will it rain", turn).toString().contains("rain"))
        assertFalse("$heard".contains("rain"))
    }

    @Test fun readyAsksForTheWakeWordOrATapAsBefore() {
        val ready = BoxModel(screen = Screen.Ready)
        assertEquals(Line.Say("Say “Hey Bob” or tap me", soft = true), line(ready))
        assertEquals(Line.Say("Tap to talk", soft = true), line(ready.copy(settings = DeviceSettings(mode = DeviceMode.PTT))))
    }

    /**
     * Row 3.2: the Hands-free home names the tap until the first tap on Bob of the day, then only the wake word; the next
     * day (or a fresh start of the box) the hint comes back once more. Push to talk and the mic off never change.
     */
    @Test fun theTapHintShowsUntilTheDaysFirstTap() {
        val ready = BoxModel(screen = Screen.Ready)
        val today = 20_423L
        fun say(tapped: Long?, m: BoxModel = ready) = lineFor(m.screen, m, live.copy(tappedDay = tapped), hidden = false, follow = false, now = 0L, today = today)
        assertEquals("no tap since the box started", Line.Say("Say “Hey Bob” or tap me", soft = true), say(null))
        assertEquals("tapped yesterday", Line.Say("Say “Hey Bob” or tap me", soft = true), say(today - 1))
        assertEquals("tapped today", Line.Say("Say “Hey Bob”", soft = true), say(today))
        assertEquals("on home too", Line.Say("Say “Hey Bob”", soft = true),
            lineFor(ready.screen, ready, live.copy(tappedDay = today), hidden = false, follow = false, now = 0L, rest = Spot.HOME, today = today))
        assertEquals(Line.Say("Tap to talk", soft = true), say(null, ready.copy(settings = DeviceSettings(mode = DeviceMode.PTT))))
        assertEquals(Line.Say(MIC_OFF_INVITE, soft = true), say(null, ready.copy(micOff = true)))
    }
}
