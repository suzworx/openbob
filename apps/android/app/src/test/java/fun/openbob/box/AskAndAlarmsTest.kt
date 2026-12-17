package `fun`.openbob.box

import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Bob OS rows 39.3 and 39.4 on the box's machine: an app's tap speaks for the person (a typed turn: the Games app's tiles,
 * the Timers app's buttons), and alarms ring by the timers' rules and come back after a restart.
 */
class AskAndAlarmsTest {
    private var ids = 0
    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef", newId = { "${it}_${"%016d".format(++ids)}" })
    private var model = BoxModel()
    private var now = 1_000_000L
    private lateinit var fx: List<Effect>

    private fun on(e: BoxEvent): BoxModel {
        val step = machine.step(model, e, now)
        model = step.model
        fx = step.effects
        return model
    }

    private fun msg(m: Server) = on(BoxEvent.Message(m))
    private fun sends(): List<String> = fx.filterIsInstance<Effect.Send>().map { it.json }

    private fun ready(typedTurn: Boolean = true, mode: DeviceMode = DeviceMode.WAKE) {
        model = model.copy(hasToken = true, settings = model.settings.copy(mode = mode))
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob", typedTurn = typedTurn))
    }

    @Test fun welcomesTypedTurnOnlyWhenTheServerSaysSo() {
        assertTrue("typed_turn" in Messages.CAPS)
        assertEquals(true, (Messages.parse("""{"v":1,"type":"welcome","id":"wlc_0123456789abcdef","payload":{"typed_turn":true}}""") as Server.Welcome).typedTurn)
        assertEquals(false, (Messages.parse("""{"v":1,"type":"welcome","id":"wlc_0123456789abcdef","payload":{}}""") as Server.Welcome).typedTurn)
    }

    @Test fun aTapThatSpeaksStartsAWholeTurnAtOnce() {
        ready()
        on(BoxEvent.Ask("Let's play Animal Riddles", converse = true))
        val (start, end) = sends()
        assertTrue(start, start.contains("\"type\":\"turn_start\"") && start.contains("\"text\":\"Let's play Animal Riddles\""))
        assertTrue(end, end.contains("\"type\":\"turn_end\"") && end.contains("\"seq\":0"))
        assertTrue(fx.none { it is Effect.StartCapture })
        assertEquals(Screen.Thinking, model.screen)
        assertEquals("Let's play Animal Riddles", model.heard)
        // A game goes on by voice: his answer opens the follow-up window, as a spoken "let's play" would.
        assertTrue(model.byVoice)
        msg(Server.PlaybackStart(model.turnRef!!))
        msg(Server.PlaybackEnd(model.turnRef!!))
        on(BoxEvent.PlaybackDrained)
        assertTrue(model.screen.toString(), model.screen is Screen.Reply)
    }

    /** Live, prod model (2026-11-30): the words alone ran no tool. A tile sends its game's id, so the server forces start_game. */
    @Test fun aGameTileSendsItsGameIdBesideTheWords() {
        ready()
        on(BoxEvent.Ask("Let's play Animal Riddles!", converse = true, game = "animal_riddles"))
        assertTrue(sends().first(), sends().first().contains("\"game\":\"animal_riddles\""))
        on(BoxEvent.Ask("Set a 5 minute timer"))
        val timer = sends().first { it.contains("turn_start") }
        assertFalse(timer, timer.contains("game"))
    }

    @Test fun aTimerButtonsTurnEndsAtReadyWithNoWindow() {
        ready()
        on(BoxEvent.Ask("Set a 2 minute timer called Teeth"))
        assertFalse(model.byVoice)
        msg(Server.PlaybackStart(model.turnRef!!))
        msg(Server.PlaybackEnd(model.turnRef!!))
        on(BoxEvent.PlaybackDrained)
        assertEquals(Screen.Ready, model.screen)
    }

    @Test fun overBobItStopsHimFirst() {
        ready()
        on(BoxEvent.Ask("Set a 5 minute timer"))
        val first = model.turnRef
        msg(Server.PlaybackStart(first!!))
        on(BoxEvent.Ask("Let's play Simon Says", converse = true))
        assertTrue(fx.contains(Effect.StopPlayback))
        assertTrue(sends().first().contains("\"type\":\"cancel\"") && sends().first().contains(first))
        assertTrue(sends()[1].contains("Simon Says"))
        assertEquals(Screen.Thinking, model.screen)
    }

    @Test fun withTheMicOffATapStillSpeaks() {
        ready()
        on(BoxEvent.MicAllowed(false))
        on(BoxEvent.Ask("Let's play Animal Riddles", converse = true))
        assertEquals(Screen.Thinking, model.screen)
    }

    @Test fun aServerBeforeTypedTurnsGetsNothingAndBobSaysSoKindly() {
        ready(typedTurn = false)
        on(BoxEvent.Ask("Let's play Animal Riddles", converse = true))
        assertTrue(sends().isEmpty())
        assertEquals(Screen.Ready, model.screen)
        assertEquals(BoxMachine.ASK_NOT_YET, model.lastNotice)
    }

    @Test fun neverOverARing() {
        ready()
        msg(Server.Announce("tm_00000000000000aa", "alarm", "Wake up", ring = true))
        on(BoxEvent.Ask("Let's play Animal Riddles", converse = true))
        assertTrue(sends().isEmpty())
        assertTrue(model.ringing != null)
    }

    /** D30: Silent, do not disturb and night still ring an alarm the person set, its own way (the alarm's notes). */
    @Test fun anAlarmRingsThroughSilentDoNotDisturbAndNight() {
        ready()
        on(BoxEvent.Silent(true))
        on(BoxEvent.Night(true))
        on(BoxEvent.Message(Server.DeviceControl(dnd = true), own = true))
        assertTrue(model.settings.dnd)
        msg(Server.Announce("tm_00000000000000aa", "alarm", "Wake up", ring = true))
        assertEquals(listOf(Effect.StartRing(alarm = true)), fx.filterIsInstance<Effect.StartRing>())
        assertEquals("Wake up", model.ringing?.title)
        // A tap stops it, and the server hears it was dismissed.
        now += 2_000
        on(BoxEvent.Tap)
        assertEquals(null, model.ringing)
        assertTrue(sends().single().contains("\"action\":\"dismissed\""))
    }

    /**
     * Alarms live on the server (bob.reminders, kind 'alarm'), so a restart loses none: the welcome's timers_state brings
     * the alarm back to its card, and one that went off while Bob was away is replayed and still rings.
     */
    @Test fun anAlarmComesBackAfterARestart() {
        ready()
        msg(Server.Timers(listOf(Server.Timer("tmr_alarm000001", "alarm", "Wake up", 8 * 3_600_000L))))
        assertEquals("alarm", model.timers.single().kind)
        on(BoxEvent.Stopped)
        model = BoxModel(hasToken = true)
        ready()
        assertTrue(model.timers.isEmpty())
        msg(Server.Timers(listOf(Server.Timer("tmr_alarm000001", "alarm", "Wake up", 8 * 3_600_000L - 60_000))))
        assertEquals(now + 8 * 3_600_000L - 60_000, model.timers.single().firesAtMs)
        msg(Server.Announce("tm_00000000000000aa", "alarm", "Wake up", ring = true))
        assertEquals(listOf(Effect.StartRing(alarm = true)), fx.filterIsInstance<Effect.StartRing>())
    }
}
