package `fun`.openbob.box

import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** D-7.4-c/f: the local command on the box's state machine: one act, one cancel online, and the offline window. */
class BoxMachineLocalCommandTest {
    private var ids = 0
    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef", newId = { "${it}_${"%016d".format(++ids)}" })
    private var model = BoxModel()
    private var now = 1_000_000L
    private lateinit var fx: List<Effect>

    private fun on(e: BoxEvent): BoxModel {
        val step = machine.step(model, e, now, null)
        model = step.model
        fx = step.effects
        return model
    }

    private fun sent(type: String) = fx.filterIsInstance<Effect.Send>().filter { it.json.contains("\"type\":\"$type\"") }

    private fun pairedAndListening(): String {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob")))
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        on(BoxEvent.SpeechEnded)
        assertEquals(Screen.Thinking, model.screen)
        return turn
    }

    /** The final result comes with the turn's end, so the machine shows Thinking when the command is acted. */
    @Test
    fun theEarsSureCommandActsOnceAndCancelsTheServersTurnOnce() {
        val turn = pairedAndListening()
        on(BoxEvent.LocalCommand("home"))
        assertEquals(listOf(Effect.OsVoice("home", null)), fx.filterIsInstance<Effect.OsVoice>())
        val cancel = sent("cancel").single()
        assertTrue(cancel.json, cancel.json.contains(turn))
        assertEquals(1, sent("cancel").size)
        assertEquals(Screen.Ready, model.screen)
        assertNull(model.turnRef)
        // The second final result of the same ear (or a late one) acts nothing and cancels nothing.
        on(BoxEvent.LocalCommand("home"))
        assertTrue(fx.isEmpty())
        assertEquals(Screen.Ready, model.screen)
    }

    /** The value travels with the act: "volume four" is one move on the box, not two. */
    @Test
    fun theCommandsValueIsPartOfTheOneAct() {
        pairedAndListening()
        on(BoxEvent.LocalCommand("qs:volume", "4"))
        assertEquals(listOf(Effect.OsVoice("qs:volume", "4")), fx.filterIsInstance<Effect.OsVoice>())
        assertEquals(1, sent("cancel").size)
    }

    /** If a command ever lands while the capture still runs, it is stopped without a turn_end; the cancel is the word. */
    @Test
    fun aCommandWhileStillListeningAbortsTheCaptureAndCancelsOnce() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob")))
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
        val turn = model.turnRef!!
        on(BoxEvent.LocalCommand("home"))
        assertTrue(Effect.AbortCapture in fx)
        assertTrue(fx.none { it is Effect.FinishCapture })
        assertEquals(1, sent("cancel").size)
        assertTrue(sent("cancel").single().json.contains(turn))
        assertEquals(Screen.Ready, model.screen)
    }

    /** D-7.4-f: offline there is no server turn, so the move acts and nothing is cancelled. */
    @Test
    fun offlineTheCommandActsWithoutACancel() {
        val offline = Screen.Offline(now + 5_000)
        model = model.copy(hasToken = true, screen = offline)
        on(BoxEvent.LocalCommand("home"))
        assertEquals(listOf(Effect.OsVoice("home", null)), fx.filterIsInstance<Effect.OsVoice>())
        assertTrue("no server turn to cancel", sent("cancel").isEmpty())
        assertEquals(offline, model.screen)
        // The window acts once on its own: the machine has no turn state to spend, so each move handed to it acts (the
        // controller closes the window after its first final result).
        on(BoxEvent.LocalCommand("home"))
        assertEquals(1, fx.filterIsInstance<Effect.OsVoice>().size)
    }

    @Test
    fun aCommandWithNoTurnOrOfflineIsIgnored() {
        model = model.copy(hasToken = true, screen = Screen.Ready)
        on(BoxEvent.LocalCommand("home"))
        assertTrue(fx.isEmpty())
        model = model.copy(screen = Screen.Speaking)
        on(BoxEvent.LocalCommand("qs:volume", "4"))
        assertTrue(fx.isEmpty())
        model = model.copy(screen = Screen.Pairing("ABCD-EFGH", null))
        on(BoxEvent.LocalCommand("home"))
        assertTrue(fx.isEmpty())
    }

    /** The wake word is armed offline (the controller reads this), and nowhere it should not be. */
    @Test
    fun theWakeWordIsArmedOfflineAndOnlyThere() {
        val wake = DeviceSettings(mode = DeviceMode.WAKE)
        assertTrue(BoxMachine.wakeArmed(BoxModel(screen = Screen.Offline(now), settings = wake)))
        assertTrue(BoxMachine.wakeArmed(BoxModel(screen = Screen.Ready, settings = wake)))
        assertFalse(BoxMachine.wakeArmed(BoxModel(screen = Screen.Connecting, settings = wake)))
        assertFalse(BoxMachine.wakeArmed(BoxModel(screen = Screen.Pairing("ABCD-EFGH", null), settings = wake)))
        assertFalse(BoxMachine.wakeArmed(BoxModel(screen = Screen.Ready, settings = DeviceSettings(mode = DeviceMode.PTT))))
        assertFalse(BoxMachine.wakeArmed(BoxModel(screen = Screen.Ready, settings = wake,
            selfie = Selfie("selfie_0123456789abcdef0123", 3, 3, stage = SelfieStage.REVIEW))))
    }

    /** Offline a wake starts no server turn (there is no socket): the controller's own window is what hears it. */
    @Test
    fun aWakeOfflineStartsNoTurn() {
        model = model.copy(hasToken = true, screen = Screen.Offline(now + 3_000), welcomed = false)
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        assertEquals(Screen.Offline(now + 3_000), model.screen)
        assertNull(model.turnRef)
    }
}
