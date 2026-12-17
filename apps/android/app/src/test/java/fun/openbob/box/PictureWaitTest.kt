package `fun`.openbob.box

import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 42.1 B1/B3 on the box's state machine: at most one picture_ask a turn, only to a server that answered the cap,
 * and the picture surface's loading state — shown on the ask, swapped by the vetted picture, dropped at 4 s or when the
 * turn ends, and never shown for a turn that did not ask.
 */
class PictureWaitTest {
    private var ids = 0
    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef", newId = { "${it}_${"%016d".format(++ids)}" })
    private var model = BoxModel()
    private var now = 1_000_000L
    private lateinit var fx: List<Effect>
    private val id = "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab"

    private fun on(e: BoxEvent): BoxModel {
        val step = machine.step(model, e, now, null)
        model = step.model
        fx = step.effects
        return model
    }

    private fun asks() = fx.filterIsInstance<Effect.PictureAsk>()

    private fun welcome(pictureAsk: Boolean) {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob", pictureAsk = pictureAsk)))
    }

    /** A turn at Listening, its own ref returned. */
    private fun listening(pictureAsk: Boolean = true): String {
        welcome(pictureAsk)
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
        return model.turnRef!!
    }

    private fun picture(seconds: Int = 12) =
        on(BoxEvent.Message(Server.Picture(id, "A sea otter holding a rock", "Wikimedia Commons", seconds, Server.Picture.Layout.FULL)))

    @Test
    fun theAskGoesUpOnceWithTheTurnsRefAndShowsTheWaitAtOnce() {
        val turn = listening()
        on(BoxEvent.PictureAsk("red panda"))
        val ask = asks().single()
        assertEquals("red panda", ask.query)
        assertEquals(turn, ask.turnRef)
        assertEquals("partial", ask.phase)
        assertTrue(fx.none { it is Effect.PictureAskSkipped })
        val wait = model.pictureWait!!
        assertEquals(turn, wait.turnRef)
        assertEquals(now + BoxMachine.PICTURE_WAIT_MS, wait.untilMs)
        assertEquals(turn, model.pictureAskedTurn)
        // A second ask in the same turn sends nothing more and does not restart the wait.
        on(BoxEvent.PictureAsk("cat"))
        assertTrue(asks().isEmpty())
        assertEquals(listOf(Effect.PictureAskSkipped("already")), fx.filterIsInstance<Effect.PictureAskSkipped>())
        assertEquals(wait, model.pictureWait)
    }

    @Test
    fun anotherTurnMayAskAgain() {
        var sent = 0
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        sent += asks().size
        on(BoxEvent.SpeechEnded)
        on(BoxEvent.Message(Server.Status(model.turnRef, "idle")))
        on(BoxEvent.Tap)
        on(BoxEvent.PictureAsk("moon"))
        sent += asks().size
        assertEquals(2, sent)
        assertTrue(model.pictureWait != null)
    }

    @Test
    fun withoutTheCapTheAskIsNeverSentAndNoWaitShows() {
        listening(pictureAsk = false)
        on(BoxEvent.PictureAsk("red panda"))
        assertTrue(asks().isEmpty())
        assertEquals(listOf(Effect.PictureAskSkipped("no_cap")), fx.filterIsInstance<Effect.PictureAskSkipped>())
        assertNull(model.pictureWait)
        assertNull(model.pictureAskedTurn)
    }

    /** An older server never says picture_ask at all: the same no_cap path. */
    @Test
    fun anOlderServerNeverSeesAnAsk() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob")))
        on(BoxEvent.Tap)
        on(BoxEvent.PictureAsk("red panda"))
        assertTrue(asks().isEmpty())
        assertNull(model.pictureWait)
    }

    @Test
    fun noTurnAsksNothing() {
        model = BoxModel(hasToken = true, welcomed = true, pictureAskCap = true, screen = Screen.Ready)
        on(BoxEvent.PictureAsk("red panda"))
        assertTrue(asks().isEmpty())
        assertEquals(listOf(Effect.PictureAskSkipped("no_turn")), fx.filterIsInstance<Effect.PictureAskSkipped>())
        assertNull(model.pictureWait)
        // A follow-up window still holds the last turn's ref: it is no turn to ask in either.
        model = model.copy(screen = Screen.Reply(now + 5_000), turnRef = "turn_0123456789abcdef0123")
        on(BoxEvent.PictureAsk("moon"))
        assertTrue(asks().isEmpty())
        assertNull(model.pictureWait)
        // Bob speaking is the end of capture: never an ask, even with the turn's ref still held.
        model = model.copy(screen = Screen.Speaking, turnRef = "turn_0123456789abcdef0123")
        on(BoxEvent.PictureAsk("moon"))
        assertTrue(asks().isEmpty())
        assertNull(model.pictureWait)
    }

    /** B1: the final fallback (a segment Vosk closed) goes up only while the capture is open, never after the EOT. */
    @Test
    fun aFinalPhaseAskOnlyGoesUpWhileCapturing() {
        listening()
        on(BoxEvent.PictureAsk("cat", phase = "final"))
        assertEquals("final", asks().single().phase)
        on(BoxEvent.SpeechEnded)
        assertEquals(Screen.Thinking, model.screen)
        on(BoxEvent.PictureAsk("dog", phase = "final"))
        assertTrue(asks().isEmpty())
        assertEquals(listOf(Effect.PictureAskSkipped("no_turn")), fx.filterIsInstance<Effect.PictureAskSkipped>())
    }

    @Test
    fun anEmptySubjectSendsNothing() {
        listening()
        on(BoxEvent.PictureAsk("   "))
        assertTrue(asks().isEmpty())
        assertEquals(listOf(Effect.PictureAskSkipped("no_subject")), fx.filterIsInstance<Effect.PictureAskSkipped>())
        assertNull(model.pictureWait)
    }

    @Test
    fun theWaitEndsAfterFourSecondsAndTheTurnUiContinues() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        on(BoxEvent.SpeechEnded)
        assertEquals(Screen.Thinking, model.screen)
        now += BoxMachine.PICTURE_WAIT_MS - 1
        on(BoxEvent.Tick)
        assertNotNull(model.pictureWait)
        now += 1
        on(BoxEvent.Tick)
        assertNull(model.pictureWait)
        assertEquals(Screen.Thinking, model.screen)
    }

    @Test
    fun theTurnEndDropsTheWaitFirst() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        on(BoxEvent.SpeechEnded)
        assertNotNull(model.pictureWait)
        on(BoxEvent.Message(Server.Status(model.turnRef, "idle")))
        assertEquals(Screen.Ready, model.screen)
        assertNull(model.turnRef)
        assertNull(model.pictureWait)
    }

    /** The reply is never blocked: the wait may stand while he thinks, and goes when his reply is ready to show. */
    @Test
    fun theReplyEndsTheWait() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        on(BoxEvent.SpeechEnded)
        on(BoxEvent.Message(Server.ReplyText(model.turnRef, "show me a red panda", "Here is a red panda")))
        on(BoxEvent.Message(Server.PlaybackStart(model.turnRef)))
        assertEquals(Screen.Speaking, model.screen)
        assertNotNull(model.pictureWait)
        on(BoxEvent.PlaybackDrained)
        assertEquals(Screen.Ready, model.screen)
        assertNull(model.pictureWait)
    }

    @Test
    fun theVettedPictureSwapsTheWaitOnItsFirstFrame() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        picture()
        // The message is in, but its bytes are not: the loading surface still holds the screen (no gap, no flash).
        assertEquals(id, model.picture!!.id)
        assertNotNull(model.pictureWait)
        on(BoxEvent.PictureShown(id))
        assertTrue(model.picture!!.shown)
        assertNull(model.pictureWait)
    }

    @Test
    fun aFailedPictureDropsTheWait() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        picture()
        on(BoxEvent.PictureFailed(id))
        assertNull(model.picture)
        assertNull(model.pictureWait)
        assertEquals(listOf(Effect.EndPicture(failed = true)), fx.filterIsInstance<Effect.EndPicture>())
    }

    @Test
    fun aPictureWithoutAnAskNeverShowsTheWait() {
        listening()
        on(BoxEvent.SpeechEnded)
        picture()
        assertNotNull(model.picture)
        assertNull(model.pictureWait)
    }

    /** The wait is a hint, not a gate: a picture that lands after it timed out still shows, as row 42.1 always did. */
    @Test
    fun aLatePictureStillShowsAfterTheWaitIsGone() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        now += BoxMachine.PICTURE_WAIT_MS
        on(BoxEvent.Tick)
        assertNull(model.pictureWait)
        picture()
        assertNotNull(model.picture)
        assertFalse(fx.any { it is Effect.PictureAskSkipped })
    }

    /** Its words print as lengths only, and the wait holds no query at all. */
    @Test
    fun nothingOfTheSubjectReachesAString() {
        listening()
        on(BoxEvent.PictureAsk("red panda"))
        assertFalse(model.toString().contains("red panda"))
        assertFalse(model.pictureWait.toString().contains("panda"))
        assertFalse(Effect.PictureAsk("red panda", "turn_0123456789abcdef0123").toString().contains("panda"))
    }
}
