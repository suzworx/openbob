package `fun`.openbob.box

import `fun`.openbob.box.ui.Line
import `fun`.openbob.box.ui.lineFor
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Bob OS row 8: after Bob answers, his answer stays a few seconds. On the Portal (2026-11-29) he stayed attentive 8 s
 * after a spoken answer but its words left at once, and a tapped question (an app tile's typed turn) kept nothing. Each
 * test replays the server's real order: reply_text, status thinking, playback_start, playback_end, then the speaker drains.
 */
class AnswerStaysTest {
    private var ids = 0
    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef", newId = { "${it}_${"%016d".format(++ids)}" })
    private var model = BoxModel()
    private var now = 1_000_000L
    private lateinit var fx: List<Effect>
    private val live = Live(wakePhrase = "Hey Bob")
    private val reply = "Ten minutes, then it's pasta time! Anything else for dinner?"

    private fun on(e: BoxEvent): BoxModel {
        val step = machine.step(model, e, now)
        model = step.model
        fx = step.effects
        return model
    }

    private fun msg(m: Server) = on(BoxEvent.Message(m))
    private fun line(): Line? = lineFor(model.screen, model, live, hidden = false, follow = model.screen is Screen.Reply, now = 0L)

    private fun ready(mode: DeviceMode = DeviceMode.WAKE) {
        model = model.copy(hasToken = true, settings = model.settings.copy(mode = mode))
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob", typedTurn = true))
    }

    /** The server's order for one answer, from the end of the question to the speaker running dry. */
    private fun answered(turn: String, heard: String) {
        msg(Server.ReplyText(turn, heard, reply))
        msg(Server.Status(turn, "thinking"))
        msg(Server.PlaybackStart(turn))
        assertEquals(Line.Speech(reply), line())
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
    }

    @Test fun aSpokenAnswerStaysUpThroughTheFollowUpWindowThenLeavesWhenItCloses() {
        ready()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        answered(turn, "set a pasta timer")
        assertTrue(model.screen.toString(), model.screen is Screen.Reply)
        // His words stay (the last line), not swapped for a prompt; his pose and halo say he listens.
        assertEquals(Line.Speech(reply, said = true), line())
        assertEquals("turn:${model.turnHandle}", model.moment()?.key)
        on(BoxEvent.FollowUpSilence)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(Line.Say("Say “Hey Bob” or tap me", soft = true), line()) // no tap on Bob yet today (row 3.2)
        assertNull(model.moment())
    }

    @Test fun aSpokenAnswerLeavesWhenTheNextTurnStarts() {
        ready()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        answered(turn, "set a pasta timer")
        on(BoxEvent.FollowUpSpeech(prerollMs = 500))
        assertEquals(Screen.Listening, model.screen)
        assertNull(line())
    }

    /** A Timers button asks with converse=false: no window (that is a voice turn's, or a game's), but the answer stays. */
    @Test fun aTappedAnswerStaysAFewSecondsWithNoWindowThenBobRests() {
        ready()
        on(BoxEvent.Ask("Set a 10 minute timer called Pasta"))
        val turn = model.turnRef!!
        answered(turn, "Set a 10 minute timer called Pasta")
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.none { it is Effect.OpenFollowUp })
        assertEquals(Line.Speech(reply, said = true), line())
        assertEquals("turn:${model.turnHandle}", model.moment()?.key)
        now += BoxMachine.REPLY_HOLD_MS - 1
        on(BoxEvent.Tick)
        assertEquals(Line.Speech(reply, said = true), line())
        now += 1
        on(BoxEvent.Tick)
        assertEquals(Line.Say("Say “Hey Bob” or tap me", soft = true), line()) // no tap on Bob yet today (row 3.2)
        assertNull(model.moment())
    }

    @Test fun aWakeWhileATappedAnswerStaysStartsTheNextTurnAtOnce() {
        ready()
        on(BoxEvent.Ask("Set a 10 minute timer called Pasta"))
        answered(model.turnRef!!, "Set a 10 minute timer called Pasta")
        now += 1_000
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertNull(line())
        assertNull(model.held)
    }

    /** A Games tile asks with converse=true: its answer opens the window, as a spoken one does, and stays through it. */
    @Test fun aGameTilesAnswerStaysThroughItsWindow() {
        ready()
        on(BoxEvent.Ask("Let's play Animal Riddles!", converse = true, game = "animal_riddles"))
        answered(model.turnRef!!, "Let's play Animal Riddles!")
        assertTrue(model.screen.toString(), model.screen is Screen.Reply)
        assertEquals(Line.Speech(reply, said = true), line())
    }

    /** Push to talk has no window: the spoken answer is held like a tapped one. */
    @Test fun aSpokenAnswerWithNoWindowIsHeldLikeATappedOne() {
        ready(DeviceMode.PTT)
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        answered(turn, "set a pasta timer")
        assertEquals(Screen.Ready, model.screen)
        assertEquals(Line.Speech(reply, said = true), line())
        now += BoxMachine.REPLY_HOLD_MS
        on(BoxEvent.Tick)
        assertEquals(Line.Say("Tap to talk", soft = true), line())
    }
}
