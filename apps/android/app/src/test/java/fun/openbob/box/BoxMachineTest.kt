package `fun`.openbob.box

import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.OsReport
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BoxMachineTest {
    private var ids = 0
    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef", newId = { "${it}_${"%016d".format(++ids)}" })
    private var model = BoxModel()
    private var now = 1_000_000L
    private lateinit var fx: List<Effect>

    private fun on(e: BoxEvent, pairing: StoredPairing? = null): BoxModel {
        val step = machine.step(model, e, now, pairing)
        model = step.model
        fx = step.effects
        return model
    }

    private fun msg(m: Server) = on(BoxEvent.Message(m))
    private fun sent(type: String) = fx.filterIsInstance<Effect.Send>().any { it.json.contains("\"type\":\"$type\"") }

    private fun pairedAndReady() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
    }

    /** Row 32.1: the final sentence understood marks heardAt (Bob looks up); a partial, or a stale turn's, does nothing. */
    @Test
    fun onlyTheTurnsFinalTranscriptMarksHeard() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        now += 900
        msg(Server.Transcript(turn, final = false))
        assertEquals(0L, model.heardAt)
        assertTrue(fx.isEmpty())
        msg(Server.Transcript("turn_stale0000000000", final = true))
        assertEquals(0L, model.heardAt)
        now += 300
        msg(Server.Transcript(turn, final = true))
        assertEquals(now, model.heardAt)
        assertTrue(fx.isEmpty())
    }

    /** D-7.3-b: a tap on the final sentence while it shows cancels that turn, the existing cancel; never later, never another turn's. */
    @Test
    fun aTapOnTheHeardLineCancelsThatTurnOnly() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.Transcript(turn, final = true, text = "will it rain"))
        on(BoxEvent.SpeechEnded)
        assertEquals(Screen.Thinking, model.screen)
        // Another turn's line sends nothing.
        now += 200
        on(BoxEvent.HeardTap("turn_other0000000000"))
        assertTrue(fx.isEmpty())
        assertEquals(Screen.Thinking, model.screen)
        // While it shows: cancel for this turn, and Bob stops.
        val shown = model
        now += 500
        on(BoxEvent.HeardTap(turn))
        val cancel = fx.filterIsInstance<Effect.Send>().single { it.json.contains("\"type\":\"cancel\"") }
        assertTrue(cancel.json.contains(turn))
        assertTrue(Effect.StopPlayback in fx)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        // After the second the line is gone: a tap there cancels nothing.
        model = shown
        now += `fun`.openbob.box.ui.HEARD_LINE_MS
        on(BoxEvent.HeardTap(turn))
        assertTrue(fx.isEmpty())
        assertEquals(Screen.Thinking, model.screen)
    }

    /** D-7.3-b2: while he still listens, a tap on the heard sentence aborts the capture and cancels; nothing plays to stop. */
    @Test
    fun aTapOnTheHeardLineWhileListeningAbortsTheCapture() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.Transcript(turn, final = true, text = "will it rain"))
        assertEquals(Screen.Listening, model.screen)
        now += 300
        on(BoxEvent.HeardTap(turn))
        assertTrue(Effect.AbortCapture in fx)
        assertTrue(Effect.StopPlayback !in fx)
        assertTrue(fx.none { it is Effect.FinishCapture })
        val cancel = fx.filterIsInstance<Effect.Send>().single { it.json.contains("\"type\":\"cancel\"") }
        assertTrue(cancel.json.contains(turn))
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
    }

    /** D-7.3-b2: the sentence never swallows a ring's stop: a tap on it while ringing stops the ring as any tap does. */
    @Test
    fun aTapOnTheHeardLineWhileRingingStopsTheRing() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.Transcript(turn, final = true, text = "will it rain"))
        val ringing = model.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Tea", startedAtMs = now - 10_000)),
            ringChangedAtMs = now - 10_000)
        model = ringing
        val viaTap = machine.step(ringing, BoxEvent.Tap, now, null)
        on(BoxEvent.HeardTap(turn))
        assertTrue(model.ringing == null)
        assertEquals(viaTap.model, model)
        // The same effects as any tap (a message id differs), and no cancel.
        assertEquals(viaTap.effects.map { it::class }, fx.map { it::class })
        assertTrue(sent("announce_ack"))
        assertFalse(sent("cancel"))
    }

    /** D-7.2-a: the box holds the latest partial of the current turn only; a stale turn's is ignored, and a new turn, the end and a cancel drop it. */
    @Test
    fun theLatestPartialBelongsToTheCurrentTurnOnly() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob", typedTurn = true))
        on(BoxEvent.Tap)
        val first = model.turnRef!!
        msg(Server.Transcript(first, final = false, text = "will it"))
        assertEquals("will it", model.partial)
        msg(Server.Transcript(first, final = false, text = "will it rain"))
        assertEquals("will it rain", model.partial)
        msg(Server.Transcript("turn_stale0000000000", final = false, text = "other words"))
        assertEquals("will it rain", model.partial)
        assertTrue(fx.isEmpty())
        // A new turn_start (an app's tap over the one listening) drops it, and the old turn's late partial is stale.
        on(BoxEvent.Ask("tell me a joke"))
        val second = model.turnRef!!
        assertTrue(second != first)
        assertEquals("", model.partial)
        msg(Server.Transcript(first, final = false, text = "late words"))
        assertEquals("", model.partial)
        msg(Server.Transcript(second, final = false, text = "hello"))
        assertEquals("hello", model.partial)
        // The final sentence supersedes it.
        msg(Server.Transcript(second, final = true, text = "hello there"))
        assertEquals("", model.partial)
        // The turn's end (nothing to play) drops it.
        msg(Server.Transcript(second, final = false, text = "hello again"))
        msg(Server.Status(second, "idle"))
        assertEquals(Screen.Ready, model.screen)
        assertEquals("", model.partial)
        // A cancel (a tap over Bob thinking) drops it.
        on(BoxEvent.Tap)
        val third = model.turnRef!!
        on(BoxEvent.Tap)
        assertEquals(Screen.Thinking, model.screen)
        msg(Server.Transcript(third, final = false, text = "never mind"))
        assertEquals("never mind", model.partial)
        on(BoxEvent.Tap)
        assertEquals(Screen.Ready, model.screen)
        assertEquals("", model.partial)
    }

    /** D-7.2-b/b2: the model's words (the partial, what was heard, Bob's reply, a notice, a person's timer and alarm names) never print: a logged model carries only their lengths. */
    @Test
    fun theModelNeverPrintsTheWords() {
        val m = BoxModel(screen = Screen.Listening, turnRef = "turn_0000000000000001", partial = "will it rain",
            heard = "will it rain tomorrow", reply = "Likely after three pm.", lastNotice = "Grandma called",
            rings = listOf(Ring("a1", "timer", "Pasta")), missed = listOf(Ring("a2", "alarm", "Gym")),
            timers = listOf(TimerChip("t1", "timer", "Cookies", 1_000)), scene = SceneCard("countdown", "Birthday", 3, 9),
            selfie = Selfie("s1", 3, 5, caption = "Beach day"), catalog = """[{"id":"app.photos","aliases":["Nana pics"]}]""",
            deviceName = "Kitchen")
        val printed = "$m"
        for (word in listOf("rain", "tomorrow", "Likely", "three", "Grandma", "Pasta", "Gym", "Cookies", "Birthday",
            "Beach", "Nana", "Kitchen")) {
            assertFalse(printed, printed.contains(word))
        }
        assertTrue(printed, printed.contains("partial=<12 chars>"))
        assertTrue(printed, printed.contains("turnRef=turn_0000000000000001"))
    }

    /** D-7.2-b: guest mode coming on drops the partial at once (a visitor never sees the household's words). */
    @Test
    fun guestModeDropsThePartialAtOnce() {
        pairedAndReady()
        on(BoxEvent.Tap)
        msg(Server.Transcript(model.turnRef!!, final = false, text = "will it"))
        assertEquals("will it", model.partial)
        on(BoxEvent.OsState(guest = true, dndUntilMs = null))
        assertEquals("", model.partial)
    }

    /** D-7.2-b: the mic turned off while Bob thinks drops the partial at once (his answer is still his to give). */
    @Test
    fun micOffWhileThinkingDropsThePartialAtOnce() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        on(BoxEvent.Tap)
        assertEquals(Screen.Thinking, model.screen)
        msg(Server.Transcript(turn, final = false, text = "will it"))
        assertEquals("will it", model.partial)
        on(BoxEvent.MicAllowed(false))
        assertEquals(Screen.Thinking, model.screen)
        assertEquals("", model.partial)
    }

    /** D-7.2-b: a partial arriving after the turn's final sentence is late and never brings the words back. */
    @Test
    fun aPartialAfterTheFinalIsIgnored() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.Transcript(turn, final = false, text = "will it"))
        msg(Server.Transcript(turn, final = true, text = "will it rain"))
        assertEquals("", model.partial)
        // D-7.3-a: the final sentence is what Bob heard (shown in white for a second).
        assertEquals("will it rain", model.heard)
        assertEquals(turn, model.finalRef)
        msg(Server.Transcript(turn, final = false, text = "will it rai"))
        assertEquals(Screen.Listening, model.screen)
        assertEquals("", model.partial)
        // The next turn's partials show again.
        on(BoxEvent.Tap)
        msg(Server.Status(turn, "idle"))
        assertEquals(Screen.Ready, model.screen)
        on(BoxEvent.Tap)
        assertTrue(model.turnRef != turn)
        msg(Server.Transcript(model.turnRef!!, final = false, text = "and tomorrow"))
        assertEquals("and tomorrow", model.partial)
    }

    /** D-7.2-b: Bob starting to speak (playback_start) drops the partial. */
    @Test
    fun playbackStartDropsThePartial() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        on(BoxEvent.Tap)
        msg(Server.Transcript(turn, final = false, text = "will it"))
        assertEquals("will it", model.partial)
        msg(Server.PlaybackStart(turn))
        assertEquals(Screen.Speaking, model.screen)
        assertEquals("", model.partial)
    }

    @Test
    fun anUnpairedBoxAsksForACodeThenReconnectsWithItsToken() {
        on(BoxEvent.SocketOpened)
        assertTrue(sent("hello"))
        msg(Server.PairingRequired("none"))
        assertTrue(sent("pair_request"))
        msg(Server.PairCode("3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f", "KRTV-MBQZ", "https://app.heybob.xyz/pair", 600))
        assertEquals(Screen.Pairing("KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 600_000), model.screen)
        assertTrue(fx.contains(Effect.StorePairing(StoredPairing("3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f", "KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 600_000))))
        msg(Server.Paired("olxd_" + "a".repeat(43), "Kitchen Bob"))
        assertTrue(fx.contains(Effect.StoreToken("olxd_" + "a".repeat(43))))
        assertTrue(fx.contains(Effect.Reconnect(0)))
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        assertEquals(Screen.Ready, model.screen)
    }

    /**
     * The server delivers `paired` on a resume only when the code was approved while the box was away;
     * a still-pending code is replaced by a fresh one (workflow-device-pairing.ts handlePairRequest).
     */
    @Test
    fun aReconnectDuringPairingSendsTheStoredPairingIdAsResume() {
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")), pairing = StoredPairing("3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f", null, null, 0))
        val json = fx.filterIsInstance<Effect.Send>().single().json
        assertTrue(json, json.contains("\"resume\":\"3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f\""))
    }

    private val pid = "3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f"

    /** The box was stopped mid-pairing; on start the server keeps the pending code (pair_resumed) and the box shows it again. */
    @Test
    fun aResumedPairingShowsTheSameStoredCode() {
        val stored = StoredPairing(pid, "KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 300_000)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")), stored)
        assertTrue(fx.filterIsInstance<Effect.Send>().single().json.contains("\"resume\":\"$pid\""))
        on(BoxEvent.Message(Server.PairResumed(pid)), stored)
        assertEquals(Screen.Pairing("KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 300_000), model.screen)
        assertTrue(fx.isEmpty())
        // The onTick refresh still replaces it when it runs out.
        now += 300_000
        on(BoxEvent.Tick, stored)
        assertTrue(fx.contains(Effect.StorePairing(null)) && sent("pair_request"))
    }

    /** The code runs out at the earlier of the stored expiry and the server's pair_resumed expires_at. */
    @Test
    fun aResumedPairingUsesTheEarlierOfTheStoredAndServerExpiry() {
        val stored = StoredPairing(pid, "KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 300_000)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")), stored)
        // The server's is earlier: it wins.
        on(BoxEvent.Message(Server.PairResumed(pid, now + 120_000)), stored)
        assertEquals(Screen.Pairing("KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 120_000), model.screen)
        // The stored one is earlier: it wins.
        on(BoxEvent.Message(Server.PairResumed(pid, now + 900_000)), stored)
        assertEquals(Screen.Pairing("KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 300_000), model.screen)
        // The server's has already passed: ask for a fresh code.
        on(BoxEvent.Message(Server.PairResumed(pid, now - 1)), stored)
        assertTrue(fx.contains(Effect.StorePairing(null)) && sent("pair_request"))
    }

    @Test
    fun aResumedPairingWithAnExpiredStoredCodeAsksForAFreshOne() {
        val stored = StoredPairing(pid, "KRTV-MBQZ", "https://app.heybob.xyz/pair", now - 1)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")), stored)
        on(BoxEvent.Message(Server.PairResumed(pid)), stored)
        assertEquals(Screen.Pairing(null, null), model.screen)
        assertTrue(fx.contains(Effect.StorePairing(null)))
        val json = fx.filterIsInstance<Effect.Send>().single().json
        assertTrue(json.contains("\"type\":\"pair_request\"") && !json.contains("resume"))
    }

    @Test
    fun aResumedPairingWithNoStoredCodeAsksForAFreshOne() {
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairResumed(pid)), StoredPairing(pid, null, null, 0))
        assertTrue(fx.contains(Effect.StorePairing(null)) && sent("pair_request"))
    }

    /** The race: paired arrives, then a late pair_resumed. Bob stays paired and the store stays clear. */
    @Test
    fun aLatePairResumedAfterPairedIsIgnored() {
        val stored = StoredPairing(pid, "KRTV-MBQZ", "https://app.heybob.xyz/pair", now + 300_000)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")), stored)
        on(BoxEvent.Message(Server.Paired("olxd_" + "a".repeat(43), "Kitchen Bob")), stored)
        assertTrue(fx.contains(Effect.StorePairing(null)))
        val paired = model
        on(BoxEvent.Message(Server.PairResumed(pid)), null)
        assertEquals(paired, model)
        assertTrue(fx.isEmpty())
        // Even if the store had not been cleared yet, the token wins.
        on(BoxEvent.Message(Server.PairResumed(pid)), stored)
        assertEquals(paired, model)
        assertTrue(fx.isEmpty())
    }

    /** The race: paired arrives, then a late pair_code. Bob stays paired, stores nothing and shows no code. */
    @Test
    fun aLatePairCodeAfterPairedIsIgnored() {
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")))
        on(BoxEvent.Message(Server.Paired("olxd_" + "a".repeat(43), "Kitchen Bob")))
        val paired = model
        assertTrue(paired.hasToken)
        on(BoxEvent.Message(Server.PairCode(pid, "KRTV-MBQZ", "https://app.heybob.xyz/pair", 600)))
        assertEquals(paired, model)
        assertTrue(fx.none { it is Effect.StorePairing })
        assertTrue(fx.isEmpty())
        assertTrue(model.screen !is Screen.Pairing)
    }

    @Test
    fun aPairResumedForAnotherPairingIsIgnored() {
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.PairingRequired("none")))
        val before = model
        on(BoxEvent.Message(Server.PairResumed(pid)), StoredPairing("00000000-7d4a-4c1b-9e2f-5a6b7c8d9e0f", "KRTV-MBQZ", null, now + 1_000))
        assertEquals(before, model)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun anExpiredCodeIsReplacedWithoutWaitingForTheServer() {
        on(BoxEvent.SocketOpened)
        msg(Server.PairingRequired("none"))
        msg(Server.PairCode("3f2b8c1e-7d4a-4c1b-9e2f-5a6b7c8d9e0f", "KRTV-MBQZ", "https://app.heybob.xyz/pair", 600))
        now += 599_000
        on(BoxEvent.Tick)
        assertTrue(fx.isEmpty())
        now += 1_000
        on(BoxEvent.Tick)
        assertEquals(Screen.Pairing(null, null), model.screen)
        assertTrue(fx.contains(Effect.StorePairing(null)))
        val json = fx.filterIsInstance<Effect.Send>().single().json
        assertTrue(json.contains("\"type\":\"pair_request\"") && !json.contains("resume"))
    }

    @Test
    fun aRevokedTokenIsForgotten() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        msg(Server.PairingRequired("revoked"))
        assertTrue(fx.contains(Effect.ForgetToken))
        assertEquals(false, model.hasToken)
    }

    @Test
    fun aFullTurn() {
        pairedAndReady()
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
        val turn = model.turnRef!!
        assertTrue(fx.filterIsInstance<Effect.Send>().single().json.contains("\"assistant_name\":\"bob\""))
        assertTrue(fx.contains(Effect.StartCapture(turn, 1)))

        msg(Server.EndOfTurn(turn))
        assertEquals(Screen.Thinking, model.screen)
        assertTrue(fx.contains(Effect.FinishCapture(turn)))

        msg(Server.Status(turn, "thinking"))
        msg(Server.ReplyText(turn, "will it rain", "Likely after 3 pm."))
        msg(Server.PlaybackStart(turn))
        assertEquals(Screen.Speaking, model.screen)
        assertTrue(fx.contains(Effect.StartPlayback))

        msg(Server.PlaybackEnd(turn))
        assertTrue(fx.contains(Effect.EndPlayback))
        assertEquals(Screen.Speaking, model.screen) // still playing what is queued
        on(BoxEvent.PlaybackDrained)
        // A tapped turn ends when Bob does: no follow-up window (that is a voice turn's), his answer held at Ready (row 8).
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        assertTrue(fx.isEmpty())
        assertEquals("Likely after 3 pm.", model.reply)
        assertEquals(HeldReply(now, now + BoxMachine.REPLY_HOLD_MS, read = false), model.held)
    }

    @Test
    fun theLocalEndpointerClosesTheTurnWhenTheServerDoesNot() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.SpeechEnded)
        assertEquals(Screen.Thinking, model.screen)
        assertTrue(fx.single() is Effect.FinishCapture)
    }

    @Test
    fun nothingSaidCancelsTheTurn() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.NoSpeech)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.contains(Effect.AbortCapture))
        assertTrue(sent("cancel"))
    }

    /** As every other notice: it used to stay until the next turn, which on Bob OS would keep Bob in front of the home. */
    @Test
    fun theNothingHeardLineGoesAfterAWhile() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.NoSpeech)
        assertEquals("I didn't hear anything", model.lastNotice)
        now += BoxMachine.NOTICE_HOLD_MS - 1
        on(BoxEvent.Tick)
        assertEquals("I didn't hear anything", model.lastNotice)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.lastNotice)
    }

    /** Row 30: a tap only stops Bob (no new turn, no "I didn't hear anything"); a second tap talks. */
    @Test
    fun aTapWhileBobSpeaksOnlyStopsHimAndTheNextTapTalks() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val first = model.turnRef!!
        msg(Server.EndOfTurn(first))
        msg(Server.PlaybackStart(first))
        on(BoxEvent.Tap)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        assertTrue(fx.contains(Effect.StopPlayback))
        assertTrue(sent("cancel"))
        assertTrue(!sent("turn_start"))
        assertTrue(fx.none { it is Effect.StartCapture })
        assertEquals(null, model.lastNotice)
        // The old turn's late messages are ignored.
        msg(Server.PlaybackEnd(first))
        msg(Server.Status(first, "idle"))
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        // The second tap talks.
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
        assertTrue(sent("turn_start"))
        assertTrue(model.turnRef != first)
    }

    @Test
    fun aTapWhileBobThinksOnlyStopsHim() {
        pairedAndReady()
        on(BoxEvent.Tap)
        msg(Server.EndOfTurn(model.turnRef!!))
        assertEquals(Screen.Thinking, model.screen)
        on(BoxEvent.Tap)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(sent("cancel") && !sent("turn_start"))
    }

    @Test
    fun aTurnErrorShowsTheErrorThenReturnsToReady() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        msg(Server.Error(turn, "INTERNAL"))
        assertTrue(model.screen is Screen.Error)
        now += BoxMachine.ERROR_HOLD_MS
        on(BoxEvent.Tick)
        assertEquals(Screen.Ready, model.screen)
    }

    @Test
    fun aDroppedSocketGoesOfflineAndBacksOff() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.SocketClosed())
        assertTrue(model.screen is Screen.Offline)
        assertTrue(fx.contains(Effect.AbortCapture))
        assertTrue(fx.contains(Effect.Reconnect(1000)))
        on(BoxEvent.SocketClosed())
        assertTrue(fx.contains(Effect.Reconnect(2000)))
        assertEquals(30_000L, BoxMachine.backoffMs(9))
    }

    @Test
    fun timersCountDownFromReceipt() {
        pairedAndReady()
        msg(Server.Timers(listOf(Server.Timer("tmr_0123456789", "timer", "Pasta", 60_000))))
        assertEquals(now + 60_000, model.timers.single().firesAtMs)
        now += 60_000 + BoxMachine.TIMER_LINGER_MS
        on(BoxEvent.Tick)
        assertTrue(model.timers.isEmpty())
    }

    /** E-9.1-e3: the box holds the last game state for E-9.1-g's layout: newest wins whole, and `ended` stays put. */
    @Test
    fun theLastGameStateIsHeldUntilANewerOneArrives() {
        pairedAndReady()
        assertEquals(null, model.game)
        val playing = Server.Game(Server.Game.Status.PLAYING, listOf(2, 1, 0), 2, "animal_riddles")
        msg(playing)
        assertEquals(playing, model.game)
        // Held across a turn and a reply: nothing else clears it.
        on(BoxEvent.Tap)
        msg(Server.Transcript(model.turnRef!!, final = true))
        assertEquals(playing, model.game)
        // A newer message replaces the older one whole, even one that only changes a score.
        val paused = Server.Game(Server.Game.Status.PAUSED, listOf(4, 6), 0, "animal_riddles")
        msg(paused)
        assertEquals(paused, model.game)
        // The ended scoreboard stays until a new game's message replaces it.
        val ended = Server.Game(Server.Game.Status.ENDED, listOf(7, 5), null, "pictionary")
        msg(ended)
        assertEquals(ended, model.game)
        on(BoxEvent.SocketClosed())
        assertEquals(ended, model.game)
        on(BoxEvent.SocketOpened)
        assertEquals(ended, model.game)
        msg(playing)
        assertEquals(playing, model.game)
        // In memory only: holding it sends nothing.
        assertTrue(fx.isEmpty())
    }

    @Test
    fun theWakeWordChimesAndStartsATurnWithPreroll() {
        pairedAndReady()
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertEquals(Effect.Chime, fx.first())
        assertTrue(fx.contains(Effect.StartCapture(model.turnRef!!, 1, BoxMachine.WAKE_PREROLL_MS)))
    }

    /** While Bob listens or thinks the wake word changes nothing: only over his voice does it stop him (row 30, below). */
    @Test
    fun theWakeWordIsIgnoredWhileBobListensOrThinks() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        msg(Server.EndOfTurn(model.turnRef!!))
        on(BoxEvent.Wake())
        assertEquals(Screen.Thinking, model.screen)
        assertTrue(fx.isEmpty())
    }

    /**
     * Row 30, barge-in: "Hey Bob" said over Bob stops him at once, as a tap over him does (silence and a cancel), then
     * listens, as a wake at rest does (the chime and a new turn with the wake's preroll), so a conversation begins. The
     * old turn's late messages are ignored.
     */
    @Test
    fun theWakeWordOverBobStopsHimAndListens() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val first = model.turnRef!!
        msg(Server.EndOfTurn(first))
        msg(Server.PlaybackStart(first))
        on(BoxEvent.Wake(prerollMs = 440))
        assertEquals(Screen.Listening, model.screen)
        val second = model.turnRef!!
        assertTrue(second != first)
        assertEquals(listOf(Effect.StopPlayback), fx.take(1))
        val sends = fx.filterIsInstance<Effect.Send>().map { it.json }
        assertEquals(2, sends.size)
        assertTrue(sends[0], sends[0].contains("\"type\":\"cancel\"") && sends[0].contains("\"turn_ref\":\"$first\""))
        assertTrue(sends[1], sends[1].contains("\"type\":\"turn_start\"") && sends[1].contains("\"turn_ref\":\"$second\""))
        assertTrue(fx.contains(Effect.Chime))
        assertEquals(Effect.StartCapture(second, 2, 440), fx.last())
        assertTrue(model.byVoice)
        assertEquals(FollowUp.MAX_PER_WAKE, model.followUpsLeft)
        assertEquals(now, model.wakeAckAt)
        msg(Server.PlaybackEnd(first))
        msg(Server.Status(first, "idle"))
        assertEquals(Screen.Listening, model.screen)
        assertTrue(fx.isEmpty())
    }

    /**
     * Row 30: over Bob's voice a wake must pass the stricter cutoff (Hey Bob's 247 rises to 251, as on the Waveshare): one
     * that passes only the cutoff at rest may be his own voice, and a false barge cuts him off mid-sentence.
     */
    @Test
    fun overBobAWakeBelowTheStricterCutoffIsIgnored() {
        pairedAndReady()
        on(BoxEvent.Tap)
        msg(Server.EndOfTurn(model.turnRef!!))
        msg(Server.PlaybackStart(model.turnRef!!))
        on(BoxEvent.Wake(score = 251, cutoff = 247))
        assertEquals(Screen.Speaking, model.screen)
        assertTrue(fx.isEmpty())
        assertEquals(0L, model.wakeAckAt)
        on(BoxEvent.Wake(score = 252, cutoff = 247))
        assertEquals(Screen.Listening, model.screen)
        assertTrue(fx.contains(Effect.StopPlayback))
    }

    /**
     * The wake word listens over Bob (the controller arms it by [BoxMachine.bargeable]) only while he speaks in Always
     * awake with his mic on and no selfie waiting: push to talk never cuts him off by voice.
     */
    @Test
    fun theWakeWordListensOverBobOnlyInAlwaysAwakeWithTheMicOn() {
        val speaking = BoxModel(screen = Screen.Speaking)
        assertTrue(BoxMachine.bargeable(speaking))
        assertFalse(BoxMachine.bargeable(speaking.copy(screen = Screen.Thinking)))
        assertFalse(BoxMachine.bargeable(speaking.copy(settings = DeviceSettings(mode = DeviceMode.PTT))))
        assertFalse(BoxMachine.bargeable(speaking.copy(micOff = true)))
        assertFalse(BoxMachine.bargeable(speaking.copy(selfie = Selfie("sel_0123456789", 3, 5))))
        pairedAndReady()
        control(mode = DeviceMode.PTT)
        on(BoxEvent.Tap)
        msg(Server.EndOfTurn(model.turnRef!!))
        msg(Server.PlaybackStart(model.turnRef!!))
        on(BoxEvent.Wake())
        assertEquals(Screen.Speaking, model.screen)
        assertTrue(fx.isEmpty())
    }

    private fun control(volume: Int? = null, muted: Boolean? = null, mode: DeviceMode? = null, dnd: Boolean? = null) =
        msg(Server.DeviceControl(volume, muted, mode, dnd))

    /** A change made on the box itself (Bob OS's Settings, BoxController.set). */
    private fun own(mode: DeviceMode? = null, dnd: Boolean? = null) = on(BoxEvent.Message(Server.DeviceControl(mode = mode, dnd = dnd), own = true))

    @Test
    fun aWebChangeAtReadyAppliesAtOnceAndIsReported() {
        pairedAndReady()
        control(volume = 3, muted = true, mode = DeviceMode.PTT, dnd = true)
        val s = DeviceSettings(3, true, DeviceMode.PTT, true)
        assertEquals(s, model.settings)
        assertEquals(listOf(Effect.ApplyAudio(3, true), Effect.StoreSettings(s), Effect.ReportState(s)), fx)
    }

    /**
     * A mode the server sets while Bob is in a turn at this box was asked for by voice (the grown-up gate, D28): it is
     * neither applied nor held here but handed to Bob OS, and this answer's device_state reports the mode unchanged. The
     * volume still applies at once and do not disturb still waits for the turn's end.
     */
    @Test
    fun aModeTheServerSetsInsideATurnIsHandedToBobOsAndReportedUnchanged() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        control(volume = 2, mode = DeviceMode.PTT, dnd = true)
        val during = DeviceSettings(volume = 2)
        assertEquals(during, model.settings)
        assertEquals(null, model.heldMode)
        assertEquals(listOf(Effect.ApplyAudio(2, false), Effect.ModeByVoice(DeviceMode.PTT), Effect.StoreSettings(during), Effect.ReportState(during)), fx)
        // The mode the box is already in asks nothing.
        control(mode = DeviceMode.WAKE)
        assertEquals(listOf<Effect>(Effect.ReportState(during)), fx)
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        // Nobody unlocked it: the turn ends in the mode it began in, with do not disturb on.
        assertEquals(DeviceSettings(2, false, DeviceMode.WAKE, true), model.settings)
        // Bob OS asks for it back once it may (unlocked, or the sum answered): the box's own change, applied as ever.
        own(mode = DeviceMode.PTT)
        assertEquals(DeviceMode.PTT, model.settings.mode)
    }

    /** Outside a turn a mode from the server applies at once, as it always has: the phone and the web are signed in. */
    @Test
    fun aModeTheServerSetsOutsideATurnAppliesAtOnce() {
        pairedAndReady()
        control(mode = DeviceMode.PTT)
        assertEquals(DeviceMode.PTT, model.settings.mode)
        assertTrue(fx.toString(), fx.none { it is Effect.ModeByVoice })
        control(mode = DeviceMode.WAKE)
        assertEquals(DeviceMode.WAKE, model.settings.mode)
    }

    /** Like the Cardputer (state_volume.cpp): volume and mute at once, even mid-reply; mode and DND when Bob is free. */
    @Test
    fun midTurnVolumeAppliesWhileTheBoxsOwnModeAndDndWaitForTheTurnToEnd() {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        control(volume = 2)
        own(mode = DeviceMode.ANNOUNCE_ONLY, dnd = true)
        val during = DeviceSettings(volume = 2)
        assertEquals(during, model.settings)
        assertTrue(fx.none { it is Effect.ModeByVoice })
        assertTrue(fx.contains(Effect.ReportState(during)))
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        assertEquals(during, model.settings)
        on(BoxEvent.PlaybackDrained)
        // Announcements only lands as push-to-talk: the Portal cannot play announcements yet.
        val after = DeviceSettings(2, false, DeviceMode.PTT, true)
        assertEquals(after, model.settings)
        assertTrue(fx.contains(Effect.StoreSettings(after)) && fx.contains(Effect.ReportState(after)))
        assertEquals(null, model.heldMode)
        assertEquals(null, model.heldDnd)
    }

    @Test
    fun theNewestHeldValueOfEachFieldWins() {
        pairedAndReady()
        on(BoxEvent.Tap)
        own(mode = DeviceMode.WAKE, dnd = true)
        own(mode = DeviceMode.PTT)
        control(dnd = false)
        on(BoxEvent.NoSpeech)
        assertEquals(DeviceSettings(mode = DeviceMode.PTT, dnd = false), model.settings)
    }

    @Test
    fun everyWelcomeReportsTheSettings() {
        val stored = DeviceSettings(4, true, DeviceMode.PTT, false)
        model = model.copy(hasToken = true, settings = stored)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        assertEquals(listOf(Effect.ReportState(stored)), fx)
    }

    /** An older server (no os_settings in its welcome) gets today's report exactly, whatever Bob OS holds. */
    @Test
    fun anOlderServerGetsTodaysReportWithNoBobOsKeys() {
        model = model.copy(hasToken = true, micOff = true, silent = true, guest = true, dndUntilMs = 5_000_000)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        assertEquals(listOf(Effect.ReportState(DeviceSettings())), fx)
        // A change of guest mode or of the mic then says nothing: those keys are not this server's.
        on(BoxEvent.OsState(guest = false, dndUntilMs = null))
        assertEquals(emptyList<Effect>(), fx)
        on(BoxEvent.MicAllowed(true))
        assertFalse(fx.any { it is Effect.ReportState })
    }

    /**
     * A server that answered os_settings gets Bob OS's keys in the report right after its welcome, before anything else
     * can go up (it holds a turn as a guest's until then), and in every report after it.
     */
    @Test
    fun aBobOsServerGetsTheBobOsKeysRightAfterItsWelcome() {
        model = model.copy(hasToken = true, micOff = true, guest = true)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob", osSettings = true))
        val first = OsReport(micOff = true, silent = false, dndUntilMs = null, guest = true)
        assertEquals(listOf(Effect.ReportState(DeviceSettings(), first)), fx)
        control(volume = 3)
        assertEquals(first, fx.filterIsInstance<Effect.ReportState>().single().os)
    }

    /** Each Bob OS key that changes after the welcome is reported at once; one that stays the same sends nothing. */
    @Test
    fun everyBobOsChangeIsReported() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = null, osSettings = true))
        on(BoxEvent.OsState(guest = true, dndUntilMs = null))
        assertEquals(listOf(Effect.ReportState(DeviceSettings(), OsReport(false, false, null, guest = true))), fx)
        on(BoxEvent.OsState(guest = true, dndUntilMs = null))
        assertEquals(emptyList<Effect>(), fx)
        on(BoxEvent.OsState(guest = false, dndUntilMs = 9_000_000))
        assertEquals(listOf(Effect.ReportState(DeviceSettings(), OsReport(false, false, 9_000_000, guest = false))), fx)
        on(BoxEvent.Silent(true))
        assertEquals(OsReport(false, silent = true, 9_000_000, guest = false), fx.filterIsInstance<Effect.ReportState>().single().os)
        on(BoxEvent.MicAllowed(false))
        assertEquals(OsReport(micOff = true, true, 9_000_000, false), fx.filterIsInstance<Effect.ReportState>().single().os)
        // The Camera switch (or privacy) goes up too: the server then offers no selfie.
        on(BoxEvent.CameraAllowed(false))
        assertEquals(OsReport(true, true, 9_000_000, false, cameraOff = true), fx.filterIsInstance<Effect.ReportState>().single().os)
        // The personality Bob OS keeps (row 16) goes up with the rest.
        on(BoxEvent.OsState(guest = false, dndUntilMs = 9_000_000, personality = Personality.PLAYFUL))
        assertEquals(OsReport(true, true, 9_000_000, false, cameraOff = true, personality = Personality.PLAYFUL),
            fx.filterIsInstance<Effect.ReportState>().single().os)
    }

    /** Nothing goes up before the welcome: Bob OS's state is kept and said by the welcome's report. */
    @Test
    fun bobOsStateBeforeTheWelcomeWaitsForIt() {
        model = model.copy(hasToken = true)
        on(BoxEvent.OsState(guest = true, dndUntilMs = null))
        assertEquals(emptyList<Effect>(), fx)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Tap)
        assertFalse(sent("turn_start"))
        msg(Server.Welcome(assistantName = true, deviceName = null, osSettings = true))
        assertEquals(listOf(Effect.ReportState(DeviceSettings(), OsReport(false, false, null, guest = true))), fx)
        on(BoxEvent.Tap)
        assertTrue(sent("turn_start"))
    }

    /** A reconnect to an older server drops the keys again: each welcome decides for its own socket. */
    @Test
    fun eachWelcomeDecidesForItsOwnSocket() {
        model = model.copy(hasToken = true, guest = true)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = null, osSettings = true))
        assertEquals(OsReport(false, false, null, true), fx.filterIsInstance<Effect.ReportState>().single().os)
        on(BoxEvent.SocketClosed())
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = null))
        assertEquals(listOf(Effect.ReportState(DeviceSettings())), fx)
    }

    /**
     * Bob OS's voice catalog goes up as ui_catalog right after a welcome that answered ui (so device_ui is offered), again
     * whenever it changes (guest mode, an app or phrase switched off), never twice the same and never before a welcome.
     */
    @Test
    fun theVoiceCatalogGoesUpAfterAUiWelcomeAndOnEveryChange() {
        val all = """[{"id":"home","label":"Home","phrases":["go home"]}]"""
        val guest = """[{"id":"back","label":"Back","phrases":["go back"]}]"""
        model = model.copy(hasToken = true)
        on(BoxEvent.VoiceCatalog(all))
        assertFalse(sent("ui_catalog"))
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = null, osSettings = true, ui = true))
        val first = fx.filterIsInstance<Effect.Send>().single { it.json.contains("\"ui_catalog\"") }.json
        assertTrue(first.contains(all))
        on(BoxEvent.VoiceCatalog(all))
        assertFalse(sent("ui_catalog"))
        on(BoxEvent.VoiceCatalog(guest))
        assertTrue(fx.filterIsInstance<Effect.Send>().single().json.contains(guest))
        // A server that did not answer ui gets none.
        on(BoxEvent.SocketClosed())
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = null))
        assertFalse(sent("ui_catalog"))
        on(BoxEvent.VoiceCatalog(all))
        assertFalse(sent("ui_catalog"))
    }

    /** The server's ui command (device_ui) goes to Bob OS, which applies it as a voice move. */
    @Test
    fun theServersUiCommandGoesToBobOs() {
        pairedAndReady()
        msg(Server.Ui("setting:family:note", "Dad: Dinner is ready!", confirm = false))
        assertEquals(listOf(Effect.OsUi("setting:family:note", "Dad: Dinner is ready!", confirm = false)), fx)
    }

    /** In guest mode the camera is the household's: a selfie is refused kindly, and one waiting ends as guest mode starts. */
    @Test
    fun noSelfieWhileAGuestIsHere() {
        pairedAndReady()
        on(BoxEvent.OsState(guest = true, dndUntilMs = null))
        msg(Server.Selfie("selfie_0123456789abcdef0123", countdownS = 3, previewS = 4))
        assertEquals(null, model.selfie)
        assertEquals(BoxMachine.SELFIE_GUEST, model.lastNotice)
        assertFalse(fx.any { it is Effect.RequestCamera || it is Effect.StartSelfieCamera })
        on(BoxEvent.OsState(guest = false, dndUntilMs = null))
        msg(Server.Selfie("selfie_0123456789abcdef0124", countdownS = 3, previewS = 4))
        assertEquals("selfie_0123456789abcdef0124", model.selfie?.id)
        on(BoxEvent.OsState(guest = true, dndUntilMs = null))
        assertEquals(null, model.selfie)
        assertTrue(fx.any { it is Effect.EndSelfie })
    }

    /** The web's Bob OS keys go to Bob OS (never the box's own changes); the answer's report carries what it did. */
    @Test
    fun aWebControlOfBobOsKeysGoesToBobOs() {
        pairedAndReady()
        val c = Server.DeviceControl(micOff = true, silent = false, dndUntilMs = 9_000_000)
        msg(c)
        assertEquals(listOf(Effect.OsControl(c), Effect.ReportState(DeviceSettings())), fx)
        on(BoxEvent.Message(c, own = true))
        assertFalse(fx.any { it is Effect.OsControl })
        msg(Server.DeviceControl(volume = 4))
        assertFalse(fx.any { it is Effect.OsControl })
    }

    @Test
    fun aControlWithNothingForThePortalChangesNothingButIsAnswered() {
        pairedAndReady()
        control()
        assertEquals(DeviceSettings(), model.settings)
        assertEquals(listOf(Effect.ReportState(DeviceSettings())), fx)
    }

    @Test
    fun pushToTalkIgnoresTheWakeWord() {
        pairedAndReady()
        control(mode = DeviceMode.PTT)
        on(BoxEvent.Wake())
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
    }

    /**
     * The Portal has no announcement playback yet, so announcements only (no tap, no wake) would leave Bob deaf and
     * silent. It takes push-to-talk instead and reports that, so the server records the mode the box really has.
     */
    @Test
    fun announcementsOnlyBecomesPushToTalk() {
        pairedAndReady()
        control(mode = DeviceMode.ANNOUNCE_ONLY)
        val ptt = DeviceSettings(mode = DeviceMode.PTT)
        assertEquals(ptt, model.settings)
        assertEquals(listOf(Effect.StoreSettings(ptt), Effect.ReportState(ptt)), fx)
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
    }

    @Test
    fun thePortalHonoursEveryModeButAnnouncementsOnly() {
        assertEquals(DeviceMode.PTT, DeviceSettings.honouredMode(DeviceMode.ANNOUNCE_ONLY))
        assertEquals(DeviceMode.PTT, DeviceSettings.honouredMode(DeviceMode.PTT))
        assertEquals(DeviceMode.WAKE, DeviceSettings.honouredMode(DeviceMode.WAKE))
    }

    /** The chime plays on the sonification stream, which web volume 0 does not reach. */
    @Test
    fun aWakeAtVolumeZeroDoesNotChime() {
        pairedAndReady()
        control(volume = 0, muted = false)
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertFalse(fx.contains(Effect.Chime))
        on(BoxEvent.NoSpeech)
        control(volume = 1)
        on(BoxEvent.Wake())
        assertTrue(fx.contains(Effect.Chime))
    }

    @Test
    fun doNotDisturbStillTalksButNeverChimes() {
        pairedAndReady()
        control(dnd = true)
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertFalse(fx.contains(Effect.Chime))
        on(BoxEvent.NoSpeech)
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
    }

    @Test
    fun aMutedBoxNeverChimes() {
        pairedAndReady()
        control(muted = true)
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertFalse(fx.contains(Effect.Chime))
    }

    /** E-35-c: the night's quiet and Silent drop only the chime; the wake looks the same (Listening, the edge light's ack). */
    @Test
    fun theWakeChimeIsSilentAtNightAndInSilentButTheWakeLooksTheSame() {
        fun wake(): Pair<Boolean, Screen> {
            on(BoxEvent.Wake())
            val heard = fx.contains(Effect.Chime) to model.screen
            assertEquals(now, model.wakeAckAt)
            assertTrue(fx.any { it is Effect.StartCapture })
            on(BoxEvent.NoSpeech)
            now += 10_000
            return heard
        }
        pairedAndReady()
        assertEquals(true to Screen.Listening, wake())
        on(BoxEvent.Night(true))
        assertEquals(false to Screen.Listening, wake())
        on(BoxEvent.Night(false))
        assertEquals(true to Screen.Listening, wake())
        on(BoxEvent.Silent(true))
        assertEquals(false to Screen.Listening, wake())
        on(BoxEvent.Silent(false))
        assertEquals(true to Screen.Listening, wake())
    }

    @Test
    fun lastActiveFollowsTapsWakesAndEveryStateButReady() {
        pairedAndReady()
        val readyAt = now
        now += 30_000
        on(BoxEvent.Tick)
        assertEquals(readyAt, model.lastActiveAtMs) // resting at Ready
        on(BoxEvent.Tap)
        assertEquals(now, model.lastActiveAtMs)
        now += 5_000
        on(BoxEvent.NoSpeech)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(now, model.lastActiveAtMs) // the turn ran until now
        now += 1_000
        on(BoxEvent.Brighten) // no turn, but it still wakes the screen
        assertEquals(now, model.lastActiveAtMs)
        now += 1_000
        on(BoxEvent.Wake())
        assertEquals(now, model.lastActiveAtMs)
    }

    /** The Portal's volume keys: the stream is the truth; Bob adopts and reports it (protocol.ts: "on every local change"). */
    @Test
    fun aVolumeKeyChangeIsAdoptedAndReported() {
        pairedAndReady()
        on(BoxEvent.SpeakerChanged(index = 12, muted = false, max = 18))
        val s = DeviceSettings(volume = 7)
        assertEquals(s, model.settings)
        assertEquals(listOf(Effect.StoreSettings(s), Effect.ReportState(s)), fx)
        on(BoxEvent.SpeakerChanged(index = 0, muted = true, max = 18)) // muted with the key: the level is hidden
        assertEquals(DeviceSettings(volume = 7, muted = true), model.settings)
        on(BoxEvent.SpeakerChanged(index = 13, muted = false, max = 18)) // a key up unmutes
        assertEquals(listOf(Effect.StoreSettings(s), Effect.ReportState(s)), fx)
        on(BoxEvent.SpeakerChanged(index = 12, muted = false, max = 18)) // a step inside the same 0..10 level
        assertTrue(fx.isEmpty())
    }

    @Test
    fun theStreamAsBobSetItIsNoChange() {
        pairedAndReady()
        control(volume = 0, muted = false)
        on(BoxEvent.SpeakerChanged(index = 0, muted = true, max = 18)) // a stream at 0 reads muted
        assertEquals(DeviceSettings(volume = 0), model.settings)
        assertTrue(fx.isEmpty())
        control(volume = 5, muted = true)
        on(BoxEvent.SpeakerChanged(index = 0, muted = true, max = 18)) // a muted stream reads 0
        assertEquals(DeviceSettings(volume = 5, muted = true), model.settings)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun theSpeakerAtStartIsStoredButNotReportedBeforeWelcome() {
        on(BoxEvent.SpeakerChanged(index = 18, muted = false, max = 18))
        assertEquals(listOf(Effect.StoreSettings(DeviceSettings(volume = 10))), fx)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        assertEquals(listOf(Effect.ReportState(DeviceSettings(volume = 10))), fx)
    }

    /** Like the Cardputer (state_core.cpp: `welcomed && deviceStateDue`): no device_state on a socket not yet welcomed. */
    @Test
    fun heldSettingsWaitThroughADropAndLandOnceAfterTheNextWelcome() {
        pairedAndReady()
        on(BoxEvent.Tap)
        own(mode = DeviceMode.PTT, dnd = true)
        on(BoxEvent.SocketClosed())
        assertEquals(DeviceSettings(), model.settings)
        assertFalse(fx.any { it is Effect.ReportState || it is Effect.StoreSettings })
        on(BoxEvent.SocketOpened)
        assertFalse(fx.any { it is Effect.ReportState })
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        val landed = DeviceSettings(mode = DeviceMode.PTT, dnd = true)
        assertEquals(landed, model.settings)
        assertEquals(listOf(Effect.StoreSettings(landed), Effect.ReportState(landed)), fx)
    }

    @Test
    fun aBuildWithoutAWakeWordReportsWakeAsPushToTalkAndNothingElseChanges() {
        assertEquals(DeviceMode.PTT, DeviceSettings.reportedMode(DeviceMode.WAKE, hasWakeWord = false))
        assertEquals(DeviceMode.ANNOUNCE_ONLY, DeviceSettings.reportedMode(DeviceMode.ANNOUNCE_ONLY, hasWakeWord = false))
        assertEquals(DeviceMode.PTT, DeviceSettings.reportedMode(DeviceMode.PTT, hasWakeWord = false))
        assertEquals(DeviceMode.WAKE, DeviceSettings.reportedMode(DeviceMode.WAKE, hasWakeWord = true))
    }

    /**
     * stop() closes the socket without a SocketClosed. Until the next welcome nothing goes up: OkHttp would queue a
     * device_state or turn_start ahead of hello, and the server answers that with STATE_VIOLATION.
     */
    @Test
    fun aStoppedBoxSendsNothingUntilTheNextWelcome() {
        pairedAndReady()
        on(BoxEvent.Stopped)
        assertTrue(fx.isEmpty())
        assertEquals(Screen.Connecting, model.screen)
        on(BoxEvent.BatteryMoved)
        assertTrue(fx.isEmpty())
        on(BoxEvent.SpeakerChanged(index = 12, muted = false, max = 18))
        assertEquals(listOf(Effect.StoreSettings(DeviceSettings(volume = 7))), fx)
        on(BoxEvent.Tap)
        assertTrue(fx.isEmpty())
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        assertEquals(listOf(Effect.ReportState(DeviceSettings(volume = 7))), fx)
        on(BoxEvent.BatteryMoved)
        assertEquals(listOf(Effect.ReportState(DeviceSettings(volume = 7))), fx)
    }

    /** At night, the tap that ends the glow only brightens the screen; the next tap talks. */
    @Test
    fun aTapOnTheNightGlowOnlyBrightens() {
        pairedAndReady()
        now += 120_000
        on(BoxEvent.Brighten)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        assertEquals(now, model.lastActiveAtMs)
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
    }

    /** Measured on a Portal Go: STREAM_MUSIC max 18. */
    @Test
    fun theWireVolumeMapsToTheStreamAndBack() {
        for (max in listOf(15, 18, 25)) {
            for (v in 0..10) {
                val index = DeviceSettings.streamIndex(v, max)
                assertTrue("max=$max v=$v", index in 0..max)
                assertEquals("max=$max v=$v", v, DeviceSettings.volumeOf(index, max))
            }
            for (index in 0..max) assertTrue("max=$max index=$index", DeviceSettings.volumeOf(index, max) in 0..10)
            assertEquals(0, DeviceSettings.streamIndex(0, max))
            assertEquals(max, DeviceSettings.streamIndex(10, max))
        }
        assertEquals(9, DeviceSettings.streamIndex(5, 18))
        assertEquals(4, DeviceSettings.volumeOf(7, 18))
    }

    @Test
    fun aTurnIsInProgressOnlyWhileBobListensThinksOrSpeaks() {
        // Mid-turn (an announcement goes straight to Speaking) an update's sheet waits...
        for (s in listOf(Screen.Listening, Screen.Thinking, Screen.Speaking)) assertTrue(s.turnInProgress)
        // ...and no other state is a turn: an offline or unpaired Bob still offers it, and held settings apply.
        for (s in listOf(Screen.Ready, Screen.Offline(0), Screen.Pairing(null, null), Screen.Connecting,
            Screen.Reply(0), Screen.Error("x", 0), Screen.UpdateRequired)) assertFalse(s.turnInProgress)
    }

    private val selfieId = "selfie_0123456789abcdef0123"
    private fun selfie() = msg(Server.Selfie(selfieId, countdownS = 3, previewS = 4))
    private val stage get() = model.selfie?.stage

    /** "Bob, take a selfie": the tool's selfie message lands mid-turn, before Bob says "Smile!". */
    private fun turnWithSelfie(): String {
        pairedAndReady()
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        selfie()
        return turn
    }

    /** From Ready through the countdown to the shot. */
    private fun selfieShot() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        on(BoxEvent.SelfiePreview)
        now += 3_000
        on(BoxEvent.Tick)
    }

    @Test
    fun aSelfieWaitsForBobToFinishSpeakingThenAsksForTheCamera() {
        val turn = turnWithSelfie()
        assertEquals(SelfieStage.PENDING, stage)
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        assertEquals(Screen.Speaking, model.screen)
        assertEquals(SelfieStage.PENDING, stage)
        assertFalse(fx.contains(Effect.RequestCamera))
        on(BoxEvent.PlaybackDrained)
        assertEquals(SelfieStage.ASKING, stage)
        assertEquals(listOf(Effect.RequestCamera), fx)
        // The selfie takes over from the reply: when it is done, Bob is at Ready.
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
    }

    @Test
    fun aSelfieAtReadyStartsAtOnce() {
        pairedAndReady()
        selfie()
        assertEquals(SelfieStage.ASKING, stage)
        assertEquals(listOf(Effect.RequestCamera), fx)
    }

    @Test
    fun aTurnThatEndsWithNothingToPlayStartsTheSelfie() {
        val turn = turnWithSelfie()
        msg(Server.Status(turn, "idle"))
        assertEquals(SelfieStage.ASKING, stage)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.contains(Effect.RequestCamera))
    }

    @Test
    fun noCameraPermissionDropsTheSelfieWithAKindWord() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = false))
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("permission")), fx)
        assertEquals(BoxMachine.SELFIE_NO_CAMERA, model.lastNotice)
        now += BoxMachine.NOTICE_HOLD_MS - 1
        on(BoxEvent.Tick)
        assertEquals(BoxMachine.SELFIE_NO_CAMERA, model.lastNotice)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.lastNotice)
    }

    @Test
    fun theCountdownShowsOneDigitASecondThenTakesThePhotoOnce() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        assertEquals(listOf(Effect.StartSelfieCamera), fx)
        val s = model.selfie!!
        assertEquals(SelfieStage.COUNTDOWN, s.stage)
        assertEquals(listOf(3, 3, 2, 2, 1, 1, 0), listOf(0, 999, 1_000, 1_999, 2_000, 2_999, 3_000).map { s.digit(now + it) })
        on(BoxEvent.SelfiePreview)
        now += 2_999
        on(BoxEvent.Tick)
        assertTrue(fx.isEmpty())
        now += 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.CAPTURING, stage)
        assertEquals(listOf(Effect.CapturePhoto), fx)
        on(BoxEvent.Tick)
        assertTrue(fx.isEmpty())
    }

    /**
     * Portal, 2026-11-30: the preview's first frame came 1.8 s into a 3 s count, so the 3 and the 2 played over the
     * overlay's ground and the person saw themselves for under a second. The count now starts at that first frame.
     */
    @Test
    fun theCountdownStartsFromThePreviewsFirstFrame() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        now += 1_836
        on(BoxEvent.Tick)
        assertEquals(false, model.selfie!!.seen)
        on(BoxEvent.SelfiePreview)
        val s = model.selfie!!
        assertTrue(s.seen)
        assertEquals(now, s.countdownAtMs)
        assertEquals(3, s.digit(now))
        on(BoxEvent.SelfiePreview) // once: a second frame never restarts the count
        assertEquals(s, model.selfie)
        now += 2_999
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.COUNTDOWN, stage)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(listOf(Effect.CapturePhoto), fx)
    }

    /** D-37-g: "cancel" said while the selfie waits, asks, counts or reviews ends it, answered ok, never passed on to Bob OS. */
    @Test
    fun aVoiceCancelEndsAWaitingSelfie() {
        val setups = listOf<() -> Unit>(
            { turnWithSelfie() },
            { pairedAndReady(); selfie() },
            { pairedAndReady(); selfie(); on(BoxEvent.CameraPermission(granted = true)) },
            // E-10-a: the review's photo is still the person's to refuse, so "cancel" drops it unsent.
            { selfieShot(); on(BoxEvent.SelfieCaptured(ok = true)) },
        )
        for ((i, setup) in setups.withIndex()) {
            model = BoxModel()
            setup()
            assertEquals(listOf(SelfieStage.PENDING, SelfieStage.ASKING, SelfieStage.COUNTDOWN, SelfieStage.REVIEW)[i], stage)
            msg(Server.Ui("cancel", null, false))
            assertEquals(null, model.selfie)
            assertTrue(fx.contains(Effect.EndSelfie("cancel")))
            assertTrue(fx.filterIsInstance<Effect.Send>().any { it.json.contains("\"type\":\"ui_result\"") && it.json.contains("\"ok\":true") })
            assertTrue(fx.none { it is Effect.OsUi })
            assertTrue(fx.none { it is Effect.UploadPhoto })
        }
    }

    /** D-37-g: the countdown is the selfie's announcement; no Bob OS strip runs before it. */
    @Test
    fun theSelfieIsNotAnnouncedTwice() {
        pairedAndReady()
        selfie()
        assertEquals(listOf(Effect.RequestCamera), fx)
        on(BoxEvent.CameraPermission(granted = true))
        assertEquals(listOf(Effect.StartSelfieCamera), fx)
        assertEquals(SelfieStage.COUNTDOWN, stage)
    }

    @Test
    fun aPreviewThatNeverShowsStillGetsItsShotInTime() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        now += 3_000 + BoxMachine.PREVIEW_WAIT_MS - 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.COUNTDOWN, stage)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.CAPTURING, stage)
        assertEquals(listOf(Effect.CapturePhoto), fx)
    }

    @Test
    fun thePhotoIsSentAndShownForThePreviewThenBobIsReady() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        // E-10-a: the shot waits for its decision, and capture alone sends nothing.
        assertEquals(SelfieStage.REVIEW, stage)
        assertTrue(fx.isEmpty())
        on(BoxEvent.SelfieKeep)
        assertEquals(SelfieStage.PREVIEW, stage)
        assertEquals(listOf(Effect.UploadPhoto(selfieId)), fx)
        assertEquals(BoxMachine.SELFIE_SENDING, model.selfie!!.caption)
        on(BoxEvent.SelfieUploaded(selfieId, 201))
        assertEquals(BoxMachine.SELFIE_SENT, model.selfie!!.caption)
        now += 4_000 - 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.PREVIEW, stage)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie(null)), fx)
        assertEquals(Screen.Ready, model.screen)
    }

    // --- E-10-a (plan 10): the shot waits in REVIEW for Keep or Retake; a timeout keeps, and nothing leaks. ---

    /** Capture alone sends nothing: the photo waits for its decision, and no decision means no upload. */
    @Test
    fun theShotWaitsInReviewAndSendsNothingUntilItIsKept() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        assertEquals(SelfieStage.REVIEW, stage)
        assertEquals(now + BoxMachine.REVIEW_KEEP_MS, model.selfie!!.reviewUntilMs)
        assertTrue("capture sends nothing", fx.isEmpty())
        now += BoxMachine.REVIEW_KEEP_MS - 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.REVIEW, stage)
        assertTrue("no send without a decision", fx.none { it is Effect.UploadPhoto })
    }

    /** Keep sends the photo once and the review ends; a second Keep sends nothing. */
    @Test
    fun keepSendsThePhotoOnceAndASecondKeepSendsNothing() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        var sends = fx.count { it is Effect.UploadPhoto }
        on(BoxEvent.SelfieKeep)
        sends += fx.count { it is Effect.UploadPhoto }
        assertEquals(SelfieStage.PREVIEW, stage)
        assertEquals(1, sends)
        on(BoxEvent.SelfieKeep)
        sends += fx.count { it is Effect.UploadPhoto }
        assertEquals("a second Keep sends nothing", 1, sends)
        assertEquals(SelfieStage.PREVIEW, stage)
    }

    /** Retake drops the shot unsent and counts down for a new one; only the new shot is ever sent. */
    @Test
    fun retakeCountsDownAgainAndOnlyTheNewShotIsSent() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieRetake)
        assertEquals(SelfieStage.COUNTDOWN, stage)
        assertTrue("the camera opens again for the new shot", fx.contains(Effect.StartSelfieCamera))
        assertTrue("the discarded shot is never sent", fx.none { it is Effect.UploadPhoto })
        assertFalse("the new count waits for the new preview's first frame", model.selfie!!.seen)
        on(BoxEvent.SelfiePreview)
        now += 3_000
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.CAPTURING, stage)
        assertEquals(listOf(Effect.CapturePhoto), fx)
        on(BoxEvent.SelfieCaptured(ok = true))
        assertEquals(SelfieStage.REVIEW, stage)
        assertEquals("the same selfie id rules as today", selfieId, model.selfie!!.id)
        on(BoxEvent.SelfieKeep)
        assertEquals(listOf(Effect.UploadPhoto(selfieId)), fx)
    }

    /** Nobody answers: the photo is kept exactly once, as if Keep had been pressed, and never sent again after. */
    @Test
    fun theReviewsTimeoutKeepsThePhotoExactlyOnce() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        now += BoxMachine.REVIEW_KEEP_MS - 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.REVIEW, stage)
        assertTrue(fx.none { it is Effect.UploadPhoto })
        now += 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.PREVIEW, stage)
        assertEquals(listOf(Effect.UploadPhoto(selfieId)), fx)
        now += 4_000
        on(BoxEvent.Tick) // the preview ends; the timeout never sends a second time
        assertEquals(null, model.selfie)
        assertTrue(fx.none { it is Effect.UploadPhoto })
        on(BoxEvent.SelfieKeep) // late: there is no review left to keep
        assertTrue(fx.isEmpty())
    }

    /** A stray tap decides nothing in the review: it neither sends nor drops the photo, and the timeout still keeps it. */
    @Test
    fun aStrayTapDuringTheReviewDecidesNothing() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.Tap)
        assertEquals(SelfieStage.REVIEW, stage)
        assertTrue(fx.isEmpty())
        now += BoxMachine.REVIEW_KEEP_MS
        on(BoxEvent.Tick)
        assertEquals(listOf(Effect.UploadPhoto(selfieId)), fx)
    }

    @Test
    fun aFailedUploadSaysSoGently() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.SelfieUploaded("selfie_ffffffffffffffffffff", 201)) // not this selfie's
        assertEquals(BoxMachine.SELFIE_SENDING, model.selfie!!.caption)
        on(BoxEvent.SelfieUploaded(selfieId, 404))
        assertEquals(BoxMachine.SELFIE_NOT_SENT, model.selfie!!.caption)
    }

    @Test
    fun anUploadThatFailsAfterThePreviewStillGetsAKindWord() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        now += 4_000
        on(BoxEvent.Tick)
        on(BoxEvent.SelfieUploaded(selfieId, 0))
        assertEquals(BoxMachine.SELFIE_NOT_SENT, model.lastNotice)
        now += BoxMachine.NOTICE_HOLD_MS
        on(BoxEvent.Tick)
        assertEquals(null, model.lastNotice)
    }

    // --- E-10-c (plan 10): "Try again?" retries the upload, and a photo with no network is kept for the link ---

    /** A failed send keeps the photo up, says so, and offers the retry for a while instead of dropping it. */
    @Test
    fun aFailedSendKeepsThePhotoAndOffersTheRetry() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.SelfieUploaded(selfieId, 404))
        assertEquals(SelfieStage.PREVIEW, stage)
        assertEquals(BoxMachine.SELFIE_NOT_SENT, model.selfie!!.caption)
        assertEquals(now + BoxMachine.SELFIE_RETRY_MS, model.selfie!!.previewUntilMs)
        now += BoxMachine.SELFIE_RETRY_MS - 1
        on(BoxEvent.Tick)
        assertEquals("the offer is still up", SelfieStage.PREVIEW, stage)
        assertEquals(BoxMachine.SELFIE_NOT_SENT, model.selfie!!.caption)
    }

    /** "Try again?" sends the same photo under the same id once, and then the flow ends as Keep's would have. */
    @Test
    fun theRetrySendsTheSamePhotoOnceAndEndsAsKeepDid() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.SelfieUploaded(selfieId, 500))
        on(BoxEvent.Tap)
        assertEquals(listOf(Effect.UploadPhoto(selfieId)), fx)
        assertEquals(BoxMachine.SELFIE_SENDING, model.selfie!!.caption)
        on(BoxEvent.SelfieUploaded(selfieId, 201))
        assertEquals(BoxMachine.SELFIE_SENT, model.selfie!!.caption)
        now += 4_000
        on(BoxEvent.Tick)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie(null)), fx)
        assertEquals(Screen.Ready, model.screen)
    }

    /** Two taps on the offer in a row send one photo, not two. */
    @Test
    fun aDoubleTapOnAFailedSendUploadsThePhotoOnce() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.SelfieUploaded(selfieId, 404))
        var sends = fx.count { it is Effect.UploadPhoto }
        on(BoxEvent.Tap)
        sends += fx.count { it is Effect.UploadPhoto }
        on(BoxEvent.Tap)
        sends += fx.count { it is Effect.UploadPhoto }
        assertEquals("one photo, one upload", 1, sends)
    }

    /** Once the photo is in, neither a Keep nor a tap on the print sends anything again. */
    @Test
    fun aRetryAfterThePhotoIsAlreadyInSendsNothing() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.SelfieUploaded(selfieId, 404))
        on(BoxEvent.Tap)
        on(BoxEvent.SelfieUploaded(selfieId, 201))
        assertEquals(BoxMachine.SELFIE_SENT, model.selfie!!.caption)
        on(BoxEvent.SelfieKeep)
        assertTrue("a late Keep sends nothing", fx.none { it is Effect.UploadPhoto })
        on(BoxEvent.Tap)
        assertTrue("a tap on the finished print sends nothing", fx.none { it is Effect.UploadPhoto })
    }

    /** No answer came: the photo is held for the connection, named as waiting, and goes up once when it returns. */
    @Test
    fun aSendThatGetsNoAnswerIsHeldAndGoesUpOnceTheLinkReturns() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.SelfieUploaded(selfieId, 0))
        assertEquals(BoxMachine.SELFIE_WAITING, model.selfie!!.caption)
        assertEquals(SelfieStage.PREVIEW, stage)
        assertEquals("held until its id runs out", model.selfie!!.receivedAtMs + BoxMachine.SELFIE_TTL_MS,
            model.selfie!!.previewUntilMs)
        msg(Server.Welcome(assistantName = true, deviceName = null))
        assertEquals("one upload for the held photo", 1, fx.count { it is Effect.UploadPhoto })
        assertEquals(BoxMachine.SELFIE_SENDING, model.selfie!!.caption)
        on(BoxEvent.SelfieUploaded(selfieId, 201))
        assertEquals(BoxMachine.SELFIE_SENT, model.selfie!!.caption)
    }

    /** Plan 10: no network — the photo is kept on the box and sent when the link comes back, once. */
    @Test
    fun aSelfieKeptWhileOfflineGoesUpOnceTheLinkComesBack() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SocketClosed())
        assertTrue("the box is offline", model.screen is Screen.Offline)
        on(BoxEvent.SelfieKeep)
        assertTrue("nothing goes up offline", fx.none { it is Effect.UploadPhoto })
        assertEquals(BoxMachine.SELFIE_WAITING, model.selfie!!.caption)
        assertEquals(SelfieStage.PREVIEW, stage)
        now += 5_000
        on(BoxEvent.Tick)
        assertEquals("still held while offline", SelfieStage.PREVIEW, stage)
        msg(Server.Welcome(assistantName = true, deviceName = null))
        assertEquals("one upload for the held photo", 1, fx.count { it is Effect.UploadPhoto })
        on(BoxEvent.SelfieUploaded(selfieId, 201))
        assertEquals(BoxMachine.SELFIE_SENT, model.selfie!!.caption)
        now += 4_000
        on(BoxEvent.Tick)
        assertEquals(null, model.selfie)
        assertEquals(Screen.Ready, model.screen)
    }

    /** A photo held longer than its server id can live is let go, and Bob says so kindly. */
    @Test
    fun aHeldPhotoGivesUpKindlyWhenItsIdRunsOut() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SocketClosed())
        on(BoxEvent.SelfieKeep)
        assertEquals(BoxMachine.SELFIE_WAITING, model.selfie!!.caption)
        now = model.selfie!!.previewUntilMs
        on(BoxEvent.Tick)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie(null)), fx)
        assertEquals(BoxMachine.SELFIE_GAVE_UP, model.lastNotice)
    }

    @Test
    fun aCameraThatFailsDropsTheSelfieKindly() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = false))
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("camera")), fx)
        assertEquals(BoxMachine.SELFIE_CAMERA_FAILED, model.lastNotice)
    }

    @Test
    fun aCameraThatDoesNotOpenEndsTheCountdownAtOnce() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        on(BoxEvent.SelfieCaptured(ok = false))
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("camera")), fx)
    }

    /** Taps wait out the shot, so a shot that never comes back must not leave the overlay up. */
    @Test
    fun aShotThatNeverComesBackEndsTheSelfie() {
        selfieShot()
        now += 8_000L - 1 // the shot, its decode, turn and re-encode get 8 s on the Portal
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.CAPTURING, stage)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("camera")), fx)
        assertEquals(BoxMachine.SELFIE_CAMERA_FAILED, model.lastNotice)
    }

    @Test
    fun aTapDuringTheCountdownCancelsWithNoPhotoAndNoTurn() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        now += 1_500
        on(BoxEvent.Tap)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("tap")), fx)
        assertEquals(Screen.Ready, model.screen)
        now += 2_000
        on(BoxEvent.Tick)
        assertFalse(fx.any { it == Effect.CapturePhoto || it is Effect.UploadPhoto })
    }

    @Test
    fun aTapOnThePreviewEndsItWithoutStartingATurn() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep) // E-10-a: the preview only follows the review's Keep
        on(BoxEvent.Tap)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie(null)), fx)
        assertEquals(Screen.Ready, model.screen)
    }

    @Test
    fun theWakeWordNeverInterruptsTheSelfie() {
        pairedAndReady()
        selfie()
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        on(BoxEvent.CameraPermission(granted = true))
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        on(BoxEvent.SelfiePreview)
        now += 3_000
        on(BoxEvent.Tick)
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        assertEquals(SelfieStage.REVIEW, stage)
        on(BoxEvent.SelfieKeep)
        on(BoxEvent.Wake())
        assertTrue(fx.isEmpty())
        assertEquals(SelfieStage.PREVIEW, stage)
        assertEquals(Screen.Ready, model.screen)
    }

    @Test
    fun stoppingBobCancelsAPendingSelfie() {
        val turn = turnWithSelfie()
        msg(Server.PlaybackStart(turn))
        on(BoxEvent.Tap) // stops Bob, and the selfie waiting on his turn
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.selfie)
        assertTrue(fx.contains(Effect.EndSelfie("tap")))
    }

    @Test
    fun aSelfieThatNeverStartsExpiresWithTheServersId() {
        turnWithSelfie() // Bob stays thinking
        now += BoxMachine.SELFIE_TTL_MS - 1
        on(BoxEvent.Tick)
        assertEquals(SelfieStage.PENDING, stage)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("expired")), fx)
    }

    @Test
    fun aStoppedBoxReleasesTheCamera() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        on(BoxEvent.Stopped)
        assertEquals(null, model.selfie)
        assertEquals(listOf(Effect.EndSelfie("stopped")), fx)
    }

    @Test
    fun aSecondSelfieDuringOneOnScreenIsIgnored() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        val before = model.selfie
        msg(Server.Selfie("selfie_ffffffffffffffffffff", 3, 4))
        assertEquals(before, model.selfie)
        assertTrue(fx.isEmpty())
    }

    // --- The follow-up window: after a voice turn Bob listens on without the wake word (FollowUp.kt). ---

    /** A turn from [start] (the wake word or speech in the window) until Bob's reply has played out. */
    private fun turnPlayedOut(start: BoxEvent = BoxEvent.Wake(), heard: String = "tell me a joke"): String {
        on(start)
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        msg(Server.ReplyText(turn, heard, "Why did the cookie go to the doctor? Want another?"))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        assertFalse("never while Bob speaks", fx.any { it is Effect.OpenFollowUp })
        on(BoxEvent.PlaybackDrained)
        return turn
    }

    private val window get() = model.screen as Screen.Reply

    @Test
    fun aVoiceTurnListensOnForEightSecondsOnceBobHasFinished() {
        pairedAndReady()
        turnPlayedOut()
        val until = now + FollowUp.GUARD_MS + FollowUp.WINDOW_MS
        assertEquals(Screen.Reply(until), model.screen)
        assertEquals(listOf(Effect.OpenFollowUp(listenAtMs = now + FollowUp.GUARD_MS, untilMs = until)), fx)
    }

    @Test
    fun speechInTheWindowStartsATurnWithoutTheWakeWordOrTheChime() {
        pairedAndReady()
        turnPlayedOut()
        now += 2_000
        on(BoxEvent.FollowUpSpeech(prerollMs = 556))
        assertEquals(Screen.Listening, model.screen)
        val turn = model.turnRef!!
        assertTrue(fx.contains(Effect.StartCapture(turn, 2, 556)))
        assertFalse(fx.contains(Effect.Chime))
        assertTrue(fx.contains(Effect.CloseFollowUp("new_turn")))
        // The Cardputer's turn_start, as for every turn: the server needs no follow-up flag (a cancel for the reply's turn
        // goes first: aTurnFromTheWindowQueuesBehindTheReplysSave).
        val start = kotlinx.serialization.json.Json.parseToJsonElement(fx.filterIsInstance<Effect.Send>().last().json)
            as kotlinx.serialization.json.JsonObject
        assertEquals("\"turn_start\"", start["type"].toString())
        assertEquals("\"$turn\"", start["turn_ref"].toString())
        assertEquals("{\"assistant_name\":\"bob\"}", start["payload"].toString())
    }

    /**
     * The server saves a reply after its playback_end and status idle, and takes no turn_start until that save is done
     * (handleTurnStart wants `ready`; runTurn resets only after persistTurn), and says nothing when it is. Its cancel
     * waits for the turn to unwind and its chain keeps arrival order: so a turn from the window (speech, a tap or the
     * wake word) sends cancel for the reply's turn first, and its turn_start and audio are taken the moment it is ready.
     */
    @Test
    fun aTurnFromTheWindowQueuesBehindTheReplysSave() {
        for (start in listOf(BoxEvent.FollowUpSpeech(prerollMs = 556), BoxEvent.Tap, BoxEvent.Wake())) {
            model = BoxModel()
            pairedAndReady()
            val reply = turnPlayedOut()
            on(start)
            val sends = fx.filterIsInstance<Effect.Send>().map { it.json }
            assertEquals("$start", 2, sends.size)
            assertTrue(sends[0], sends[0].contains("\"type\":\"cancel\"") && sends[0].contains("\"turn_ref\":\"$reply\""))
            assertTrue(sends[1], sends[1].contains("\"type\":\"turn_start\"") && sends[1].contains("\"turn_ref\":\"${model.turnRef}\""))
            // The audio goes after its turn_start, its pre-roll first.
            assertTrue("$start", fx.indexOfFirst { it is Effect.StartCapture } > fx.indexOfLast { it is Effect.Send })
            assertEquals(Screen.Listening, model.screen)
        }
    }

    @Test
    fun aTurnFromReadyCancelsNothing() {
        pairedAndReady()
        on(BoxEvent.Wake())
        assertEquals(listOf("turn_start"), fx.filterIsInstance<Effect.Send>().map { Regex("\"type\":\"(\\w+)\"").find(it.json)!!.groupValues[1] })
    }

    @Test
    fun aSilentWindowSettlesToReady() {
        pairedAndReady()
        turnPlayedOut()
        on(BoxEvent.FollowUpSilence)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        assertEquals(listOf(Effect.CloseFollowUp("silence")), fx)
    }

    @Test
    fun aWindowWhoseMicFellQuietStillCloses() {
        pairedAndReady()
        turnPlayedOut()
        now = window.untilMs + FollowUp.LATEST_MS - 1
        on(BoxEvent.Tick)
        assertTrue(model.screen is Screen.Reply)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(listOf(Effect.CloseFollowUp("silence")), fx)
    }

    @Test
    fun aTapInTheWindowStartsATurnAsTodayAndItsReplyHasNoWindow() {
        pairedAndReady()
        turnPlayedOut()
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
        assertTrue(fx.contains(Effect.CloseFollowUp("tap")))
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        assertEquals(Screen.Ready, model.screen)
        assertFalse(fx.any { it is Effect.OpenFollowUp })
    }

    @Test
    fun theWakeWordInTheWindowStartsANewConversation() {
        pairedAndReady()
        turnPlayedOut()
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(prerollMs = 500)) // a follow-up: one more may follow
        assertEquals(1, model.followUpsLeft)
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertEquals(Effect.Chime, fx.first())
        assertTrue(fx.contains(Effect.CloseFollowUp("wake")))
        assertTrue(fx.contains(Effect.StartCapture(model.turnRef!!, model.turnHandle, BoxMachine.WAKE_PREROLL_MS)))
        assertEquals(FollowUp.MAX_PER_WAKE, model.followUpsLeft)
    }

    /**
     * "Hey Bob, ..." said in the window: the window's ear hears the speech first (at its onset) and starts a follow-up
     * turn; the wake word verified a moment later inside that turn is still a new wake, so the count starts over and two
     * more replies are heard (Portal 2026-11-30: a wake word in the window used up a follow-up and the third line was lost).
     */
    @Test
    fun theWakeWordHeardInAFollowUpTurnStartsTheCountOver() {
        pairedAndReady()
        turnPlayedOut()
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(prerollMs = 556)) // follow-up 1
        on(BoxEvent.FollowUpSpeech(prerollMs = 556)) // follow-up 2: "Hey Bob, what time is it?"
        assertEquals(0, model.followUpsLeft)
        assertTrue("the wake word is heard in a follow-up turn", BoxMachine.wakeRenews(model))
        val turn = model.turnRef
        on(BoxEvent.Wake())
        assertEquals("the same turn goes on", turn, model.turnRef)
        assertEquals(Screen.Listening, model.screen)
        assertTrue("no second capture, no chime", fx.isEmpty())
        assertEquals(FollowUp.MAX_PER_WAKE, model.followUpsLeft)
        // So its reply opens the window, and so do the next two.
        msg(Server.EndOfTurn(turn!!))
        msg(Server.ReplyText(turn, "hey bob what time is it", "It's nine."))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        assertTrue(model.screen is Screen.Reply)
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(500))
        assertTrue(model.screen is Screen.Reply)
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(500))
        assertEquals(Screen.Ready, model.screen)
    }

    /** A wake word heard during the wake turn's own capture, or a tapped turn's, changes nothing. */
    @Test
    fun theWakeWordOnlyRenewsAFollowUpTurn() {
        pairedAndReady()
        on(BoxEvent.Wake())
        assertFalse(BoxMachine.wakeRenews(model))
        val before = model
        on(BoxEvent.Wake())
        assertEquals(before, model)
        on(BoxEvent.NoSpeech)
        on(BoxEvent.Tap)
        assertFalse(BoxMachine.wakeRenews(model))
    }

    /** Silent: Bob answers in words only, so there is no reply to his voice to listen for (plan 38). */
    @Test
    fun silentOpensNoWindow() {
        pairedAndReady()
        on(BoxEvent.Silent(true))
        turnPlayedOut()
        assertEquals(Screen.Ready, model.screen)
        assertFalse(fx.any { it is Effect.OpenFollowUp })
        // Silent switched on while the window is open closes it.
        on(BoxEvent.Silent(false))
        turnPlayedOut()
        assertTrue(model.screen is Screen.Reply)
        on(BoxEvent.Silent(true))
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.toString(), fx.any { it is Effect.CloseFollowUp })
    }

    /** The Cardputer's cap (kMaxFollowUpsPerWake): a TV or a radio cannot keep answering Bob's questions forever. */
    @Test
    fun atMostTwoFollowUpsFollowOneWake() {
        pairedAndReady()
        turnPlayedOut()
        assertTrue(model.screen is Screen.Reply)
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(500)) // follow-up 1
        assertTrue(model.screen is Screen.Reply)
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(500)) // follow-up 2
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        // The next wake starts over.
        turnPlayedOut()
        assertTrue(model.screen is Screen.Reply)
    }

    /** A reply the server heard as nothing (a TTS-stage 402 too, #1041) or a failed turn opens no window. */
    @Test
    fun aReplyHeardAsNothingOrAFailedTurnOpensNoWindow() {
        pairedAndReady()
        turnPlayedOut(heard = "")
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        // A failed follow-up ends the conversation too.
        turnPlayedOut()
        on(BoxEvent.FollowUpSpeech(500))
        msg(Server.Error(model.turnRef, "INTERNAL"))
        assertTrue(model.screen is Screen.Error)
        now += BoxMachine.ERROR_HOLD_MS
        on(BoxEvent.Tick)
        assertEquals(Screen.Ready, model.screen)
        assertFalse(fx.any { it is Effect.OpenFollowUp })
    }

    @Test
    fun aTurnThatEndsWithNothingToPlayButAReplyListensOnToo() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        msg(Server.ReplyText(turn, "hello", "Hi there!"))
        msg(Server.Status(turn, "idle"))
        assertTrue(model.screen is Screen.Reply)
        assertTrue(fx.any { it is Effect.OpenFollowUp })
    }

    @Test
    fun doNotDisturbOrPushToTalkKeepsTheWindowShut() {
        pairedAndReady()
        control(dnd = true)
        turnPlayedOut()
        assertEquals(Screen.Ready, model.screen)
        assertFalse(fx.any { it is Effect.OpenFollowUp })
        // Do not disturb or push-to-talk from the web closes an open window.
        control(dnd = false)
        turnPlayedOut()
        control(dnd = true)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.contains(Effect.CloseFollowUp("mode")))
        control(dnd = false)
        turnPlayedOut()
        control(mode = DeviceMode.PTT)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.contains(Effect.CloseFollowUp("mode")))
    }

    /** Do not disturb sent mid-turn waits for the turn (as on the Cardputer), then keeps its window shut. */
    @Test
    fun doNotDisturbHeldThroughATurnKeepsItsWindowShut() {
        pairedAndReady()
        on(BoxEvent.Wake())
        control(dnd = true)
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(model.settings.dnd)
        assertFalse(fx.any { it is Effect.OpenFollowUp || it is Effect.CloseFollowUp })
    }

    @Test
    fun aDropClosesTheWindow() {
        pairedAndReady()
        turnPlayedOut()
        on(BoxEvent.SocketClosed())
        assertTrue(model.screen is Screen.Offline)
        assertTrue(fx.contains(Effect.CloseFollowUp("disconnect")))
    }

    @Test
    fun aSelfieAfterAVoiceTurnTakesOverWithNoWindow() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        selfie()
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        assertEquals(SelfieStage.ASKING, stage)
        assertEquals(listOf(Effect.RequestCamera), fx)
    }

    @Test
    fun followUpWordsOutsideTheWindowChangeNothing() {
        pairedAndReady()
        on(BoxEvent.FollowUpSpeech(500))
        on(BoxEvent.FollowUpSilence)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        on(BoxEvent.Wake())
        msg(Server.EndOfTurn(model.turnRef!!))
        msg(Server.PlaybackStart(model.turnRef!!))
        on(BoxEvent.FollowUpSpeech(500)) // Bob is speaking: never his own voice
        on(BoxEvent.FollowUpSilence)
        assertEquals(Screen.Speaking, model.screen)
        assertTrue(fx.isEmpty())
    }

    // --- The wake acknowledgement: the ear prick on stage one, the perk on the check (BoxVisuals). ---

    @Test
    fun aWakeIsPrickedOnItsCandidateAndAcknowledgedTheMomentItIsVerified() {
        pairedAndReady()
        on(BoxEvent.WakeCandidate)
        val heard = now
        assertEquals(heard, model.wakeCandidateAt)
        assertEquals(0L, model.wakeAckAt)
        assertEquals(Screen.Ready, model.screen) // only the screen reacts; the turn waits for the check
        assertTrue(fx.isEmpty())
        now += 130 // the verifier's check
        on(BoxEvent.Wake())
        assertEquals(now, model.wakeAckAt)
        assertEquals(heard, model.wakeCandidateAt)
        assertEquals(Screen.Listening, model.screen)
    }

    @Test
    fun aCandidateTheCheckRejectsIsNeverAcknowledgedAndWakesNothing() {
        pairedAndReady()
        val restingSince = model.lastActiveAtMs
        now += 60_000
        on(BoxEvent.WakeCandidate) // "Hey Rob" from the TV
        assertEquals(now, model.wakeCandidateAt)
        assertEquals(restingSince, model.lastActiveAtMs) // night calm keeps counting
        now += 1_000
        on(BoxEvent.Tick)
        assertEquals(0L, model.wakeAckAt)
    }

    @Test
    fun aWakeBobCannotTakeGetsNeitherAPrickNorAPerk() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.WakeCandidate)
        on(BoxEvent.Wake())
        assertEquals(0L, model.wakeCandidateAt)
        assertEquals(0L, model.wakeAckAt)
        on(BoxEvent.NoSpeech)
        control(mode = DeviceMode.PTT)
        on(BoxEvent.WakeCandidate)
        on(BoxEvent.Wake())
        assertEquals(0L, model.wakeCandidateAt)
        assertEquals(0L, model.wakeAckAt)
        // The wake word in the follow-up window is a new wake: both again.
        control(mode = DeviceMode.WAKE)
        turnPlayedOut()
        val first = model.wakeAckAt
        now += 2_000
        on(BoxEvent.WakeCandidate)
        on(BoxEvent.Wake())
        assertEquals(now, model.wakeCandidateAt)
        assertEquals(now, model.wakeAckAt)
        assertTrue(model.wakeAckAt > first)
    }

    // --- Screen off from the companion app: black, but a voice turn lights it for the turn (SPEC: "Screen off"). ---

    @Test
    fun aVoiceTurnLightsABlankedScreenUntilItsWindowCloses() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        assertTrue(model.dark)
        assertTrue(fx.isEmpty())
        turnPlayedOut()
        assertTrue(model.screen is Screen.Reply)
        assertFalse("lit through the turn and its window", model.dark)
        turnPlayedOut(start = BoxEvent.FollowUpSpeech(500))
        assertFalse("and through a follow-up", model.dark)
        on(BoxEvent.FollowUpSilence)
        assertEquals(Screen.Ready, model.screen)
        assertTrue("black again once the window closes", model.dark)
        assertTrue("the app's setting never moved", model.screenOff)
    }

    @Test
    fun aBlankedScreenGoesBlackAgainRightAfterAVoiceTurnWithNoWindow() {
        pairedAndReady()
        control(dnd = true) // no window in Do not disturb
        on(BoxEvent.ScreenOff(off = true))
        turnPlayedOut()
        assertEquals(Screen.Ready, model.screen)
        assertTrue(model.dark)
    }

    @Test
    fun aFailedVoiceTurnStaysLitForItsKindWordThenGoesBlack() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        on(BoxEvent.Wake())
        msg(Server.Error(model.turnRef, "INTERNAL"))
        assertTrue(model.screen is Screen.Error)
        assertFalse(model.dark)
        now += BoxMachine.ERROR_HOLD_MS
        on(BoxEvent.Tick)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(model.dark)
    }

    @Test
    fun aTapOnTheBlackScreenOnlyLightsIt() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        now += 60_000
        on(BoxEvent.Tap)
        assertFalse(model.screenOff)
        assertFalse(model.dark)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        assertEquals(now, model.lastActiveAtMs) // night calm counts its idle minute from here
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
    }

    @Test
    fun aTouchWhileAVoiceTurnHasTheScreenLitKeepsItOn() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        on(BoxEvent.Wake())
        on(BoxEvent.Tap) // the person is done talking
        assertEquals(Screen.Thinking, model.screen)
        assertFalse(model.screenOff)
        assertFalse(model.dark)
    }

    @Test
    fun theAppTurnsTheScreenBackOnAndNightCalmRestarts() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        now += 60_000
        on(BoxEvent.ScreenOff(off = false))
        assertFalse(model.screenOff)
        assertFalse(model.dark)
        assertEquals(now, model.lastActiveAtMs)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun aSelfieOverABlankedScreenTakesItsOwnTaps() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        on(BoxEvent.Tap)
        assertEquals(listOf(Effect.EndSelfie("tap")), fx)
        assertTrue("the selfie's tap leaves the screen off", model.screenOff)
        assertTrue(model.dark)
    }

    // --- A timer or alarm that went off (announce, ring: true) rings until a tap, the wake word or its 30 s. ---

    private val pasta = Server.Announce("tm_0123456789abcdef", "timer", "Pasta", ring = true)
    private fun acks() = fx.filterIsInstance<Effect.Send>().map { it.json }.filter { it.contains("\"type\":\"announce_ack\"") }
    private fun acked(id: String, action: String) = acks().singleOrNull()?.contains("\"payload\":{\"announce_id\":\"$id\",\"action\":\"$action\"}") == true

    @Test
    fun aTimerThatGoesOffRingsAtReadyUntilATapStopsIt() {
        pairedAndReady()
        msg(pasta)
        assertEquals(Ring(pasta.announceId, "timer", "Pasta", startedAtMs = now), model.ringing)
        assertEquals(listOf(Effect.StartRing(alarm = false)), fx)
        assertEquals("Bob dances at Ready", Screen.Ready, model.screen)
        now += 4_000
        on(BoxEvent.Tick)
        assertTrue("it rings on", model.ringing != null && acks().isEmpty())
        on(BoxEvent.Tap)
        assertEquals(null, model.ringing)
        assertEquals(emptyList<Ring>(), model.rings)
        assertEquals(Effect.StopRing("tap", rangMs = 4_000), fx.first())
        assertTrue(acked(pasta.announceId, "dismissed"))
        // The tap is the stop, never a turn.
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        assertFalse(sent("turn_start"))
    }

    // --- Row 17: offline, a timer still rings on time; the server's replay of it is acked, never rung twice. ---

    private fun pastaTimerThenOffline(firesInMs: Long) {
        pairedAndReady()
        msg(Server.Timers(listOf(Server.Timer("0123456789abcdef", "timer", "Pasta", firesInMs))))
        on(BoxEvent.SocketClosed())
        assertTrue(model.screen is Screen.Offline)
    }

    @Test
    fun aTimerDueWhileOfflineRingsOnTime() {
        pastaTimerThenOffline(firesInMs = 60_000)
        val firesAt = now + 60_000
        now = firesAt - 1
        on(BoxEvent.Tick)
        assertEquals("not a moment early", null, model.ringing)
        assertTrue(fx.none { it is Effect.StartRing })
        now = firesAt
        on(BoxEvent.Tick)
        assertEquals(Ring(pasta.announceId, "timer", "Pasta", startedAtMs = firesAt), model.ringing)
        assertEquals(listOf(Effect.StartRing(alarm = false)), fx)
        assertTrue("Bob stays offline while it rings", model.screen is Screen.Offline)
        now += 1_000
        on(BoxEvent.Tick)
        assertEquals("it rings once", 1, model.rings.size)
        assertTrue(fx.none { it is Effect.StartRing })
        on(BoxEvent.Tap)
        assertEquals(Effect.StopRing("tap", rangMs = 1_000), fx.first())
        assertTrue(acked(pasta.announceId, "dismissed"))
        now += 1_000
        on(BoxEvent.Tick)
        assertEquals("a stopped one never rings again", null, model.ringing)
        assertTrue(fx.none { it is Effect.StartRing })
    }

    @Test
    fun theServersReplayAfterAnOfflineRingIsAckedNotRung() {
        pastaTimerThenOffline(firesInMs = 5_000)
        now += 5_000
        on(BoxEvent.Tick)
        assertTrue(model.ringing != null)
        // Back online while it still rings: the replay joins nothing, rings nothing and is acked once the ring stops.
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        msg(pasta)
        assertEquals(1, model.rings.size)
        assertTrue(fx.none { it is Effect.StartRing })
        assertTrue(acks().isEmpty())
        now += 2_000
        on(BoxEvent.Tap)
        assertTrue(acked(pasta.announceId, "dismissed"))
        // The connection drops again before the ack lands, and the server replays it: acked again, never rung.
        on(BoxEvent.SocketClosed())
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        now += 1_000
        msg(pasta)
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertEquals(null, model.ringing)
        assertEquals(emptyList<Ring>(), model.rings)
        assertTrue(fx.none { it is Effect.StartRing })
    }

    @Test
    fun aTimerDueWhileOfflineInDoNotDisturbWaitsForTheServersReplay() {
        pastaTimerThenOffline(firesInMs = 5_000)
        model = model.copy(settings = model.settings.copy(dnd = true))
        now += 5_000
        on(BoxEvent.Tick)
        assertEquals("DND holds it offline, as the server does", null, model.ringing)
        assertTrue(fx.none { it is Effect.StartRing })
        // A timed DND (Bob OS's) holds it too.
        pastaTimerThenOffline(firesInMs = 5_000)
        model = model.copy(settings = model.settings.copy(dnd = false), dndUntilMs = now + 60 * 60_000L)
        now += 5_000
        on(BoxEvent.Tick)
        assertEquals(null, model.ringing)
        // DND lifts and the server replays it: it rings once.
        model = model.copy(dndUntilMs = null)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        msg(pasta)
        assertEquals(listOf(Effect.StartRing(alarm = false)), fx)
        assertEquals(pasta.announceId, model.ringing?.announceId)
    }

    @Test
    fun aTimerDueWhileConnectingBeforeTheWelcomeRingsOnTime() {
        pastaTimerThenOffline(firesInMs = 5_000)
        on(BoxEvent.SocketOpened)
        assertEquals(Screen.Connecting, model.screen)
        now += 5_000
        on(BoxEvent.Tick)
        assertEquals(Ring(pasta.announceId, "timer", "Pasta", startedAtMs = now), model.ringing)
        assertEquals(listOf(Effect.StartRing(alarm = false)), fx)
        assertEquals(Screen.Connecting, model.screen)
    }

    @Test
    fun anHoursOldTimerChipNeverRingsOffline() {
        pastaTimerThenOffline(firesInMs = 60_000)
        now += 2 * 60 * 60_000L
        on(BoxEvent.Tick)
        assertEquals(null, model.ringing)
        assertTrue(fx.none { it is Effect.StartRing })
        assertEquals(emptyList<TimerChip>(), model.timers)
    }

    @Test
    fun theWakeWordStopsAnOfflineRingAndStartsNoTurn() {
        pastaTimerThenOffline(firesInMs = 5_000)
        now += 5_000
        on(BoxEvent.Tick)
        now += 2_000
        on(BoxEvent.Wake())
        assertEquals(Effect.StopRing("wake", rangMs = 2_000), fx.first())
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertEquals(null, model.ringing)
        assertFalse(sent("turn_start"))
        assertTrue(model.screen is Screen.Offline)
    }

    @Test
    fun anAlarmRingsItsOwnWay() {
        pairedAndReady()
        msg(Server.Announce("tm_00000000000000aa", "alarm", "Timer", ring = true))
        assertEquals(listOf(Effect.StartRing(alarm = true)), fx)
    }

    @Test
    fun aRingNobodyStopsIsMissedAfterThirtySecondsAndSaysSoKindly() {
        assertEquals("protocol.ts ring_seconds' default, the other boxes' too", 30_000L, BoxMachine.RING_MS)
        pairedAndReady()
        msg(pasta)
        now += BoxMachine.RING_MS - 1
        on(BoxEvent.Tick)
        assertTrue(model.ringing != null)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.ringing)
        assertEquals(Effect.StopRing("missed", rangMs = BoxMachine.RING_MS), fx.first())
        assertTrue(acked(pasta.announceId, "missed"))
        assertEquals("Your Pasta timer went off", model.lastNotice)
        assertEquals(now + BoxMachine.MISSED_HOLD_MS, model.noticeUntilMs)
        assertEquals("Your timer went off", BoxMachine.missedLine(listOf(Ring("tm_0123456789abcdef", "timer", "Timer"))))
        assertEquals("Your alarm went off", BoxMachine.missedLine(listOf(Ring("tm_0123456789abcdef", "alarm", "Timer"))))
    }

    /** Rings missed in a row: the line under Bob keeps the first by its name and counts the rest; a later miss starts anew. */
    @Test
    fun ringsMissedInARowKeepTheFirstByNameAndCountTheRest() {
        pairedAndReady()
        msg(pasta)
        msg(Server.Announce("tm_00000000000000te", "timer", "Tea", ring = true))
        msg(Server.Announce("tm_00000000000000eg", "alarm", "Timer", ring = true))
        now += 30_000
        on(BoxEvent.Tick)
        assertEquals("Your Pasta timer went off", model.lastNotice)
        now += 30_000
        on(BoxEvent.Tick)
        assertTrue(acked("tm_00000000000000te", "missed"))
        assertEquals("Your Pasta timer and 1 more went off", model.lastNotice)
        now += 30_000
        on(BoxEvent.Tick)
        assertEquals("Your Pasta timer and 2 more went off", model.lastNotice)
        assertEquals(now + 300_000, model.noticeUntilMs)
        // Once that line has gone, the next miss has a line of its own.
        now += 300_000
        on(BoxEvent.Tick)
        assertEquals(null, model.lastNotice)
        msg(Server.Announce("tm_00000000000000ab", "alarm", "Gym", ring = true))
        now += 30_000
        on(BoxEvent.Tick)
        assertEquals("Your Gym alarm went off", model.lastNotice)
    }

    /** A timer's announce as the server sends it, with its expires_at (epoch ms). */
    private fun announced(id: String, title: String, expiresAt: Long): Server = Messages.parse("""{"v":1,"type":"announce",""" +
        """"id":"annc_0123456789abcdef0123","payload":{"announce_id":"$id","kind":"timer","title":"$title","body":"","ring":true,""" +
        """"expires_at":$expiresAt}}""")!!

    /**
     * The server replays a ring until its expires_at (a timer's 15 minutes): one whose time runs out while it waits on the
     * box, behind a long turn or the rings before it, never rings. It is acked missed and said so under Bob, and a replay
     * of it is only acked again.
     */
    @Test
    fun aRingWhoseExpiryPassesWhileItWaitsIsMissedWithoutRinging() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(announced(pasta.announceId, "Pasta", expiresAt = now + 60_000))
        msg(announced("tm_00000000000000te", "Tea", expiresAt = now + 120_000))
        now += 60_000
        msg(Server.EndOfTurn(turn))
        msg(Server.Status(turn, "idle"))
        assertEquals(Screen.Ready, model.screen)
        assertTrue(acked(pasta.announceId, "missed"))
        assertEquals("Pasta never rang: only Tea did", listOf(Effect.StartRing(alarm = false)), fx.filterIsInstance<Effect.StartRing>())
        assertEquals("Tea's time is not up", "tm_00000000000000te", model.ringing?.announceId)
        assertEquals("Your Pasta timer went off", model.lastNotice)
        msg(announced(pasta.announceId, "Pasta", expiresAt = now + 60_000))
        assertTrue(acked(pasta.announceId, "missed"))
        assertEquals(1, model.rings.size)
        now += 30_000
        on(BoxEvent.Tick)
        assertEquals("Tea missed too joins Pasta's line", "Your Pasta timer and 1 more went off", model.lastNotice)
    }

    /**
     * The server sends only a ring still live by its own clock, so one that reads as expired on arrival is this box's
     * clock running ahead (it has no server clock offset): it rings, as a timer the person set should.
     */
    @Test
    fun aRingThatArrivesPastItsExpiryByTheBoxsClockStillRings() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(announced(pasta.announceId, "Pasta", expiresAt = now - 60_000))
        now += 1_000
        msg(Server.EndOfTurn(turn))
        msg(Server.Status(turn, "idle"))
        assertEquals(pasta.announceId, model.ringing?.announceId)
        assertTrue(acks().isEmpty())
    }

    /** The Waveshare's barge-in on a ring (state_turn.cpp bargeIn): "Hey Bob" stops it, then Bob listens. */
    @Test
    fun theWakeWordStopsTheRingThenListens() {
        pairedAndReady()
        msg(pasta)
        now += 2_000
        on(BoxEvent.Wake())
        assertEquals(null, model.ringing)
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertEquals(Screen.Listening, model.screen)
        assertTrue(sent("turn_start"))
        // Quiet before the chime and the mic.
        val stop = fx.indexOf(Effect.StopRing("wake", rangMs = 2_000))
        assertTrue("$fx", stop >= 0 && stop < fx.indexOf(Effect.Chime) && stop < fx.indexOfFirst { it is Effect.StartCapture })
    }

    /**
     * The ring is Bob's own sound and can mask the "hey" of a real "Hey Bob" (the Portal, 2026-11-27: the check heard only
     * "bob"), so a wake word the check rejects still stops a ring: a false one can only stop a ring. It never starts a
     * turn (a verified one stops the ring, then listens: above), and away from a ring it changes nothing, as ever.
     */
    @Test
    fun aWakeTheCheckRejectsStillStopsARingButNeverStartsATurn() {
        pairedAndReady()
        msg(pasta)
        now += 2_000
        on(BoxEvent.WakeCandidate)
        now += 225 // the check
        on(BoxEvent.WakeRejected)
        assertEquals(null, model.ringing)
        assertEquals(Effect.StopRing("wake", rangMs = 2_225), fx.first())
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertEquals("the stop and its ack: no chime, no turn", 2, fx.size)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        assertEquals("no perk: Bob took no turn", 0L, model.wakeAckAt)
        now += 60_000
        val resting = model
        on(BoxEvent.WakeRejected)
        assertEquals("at Ready nothing, night calm's minute included", resting, model)
        assertTrue(fx.isEmpty())
        turnPlayedOut()
        val inWindow = model
        on(BoxEvent.WakeRejected)
        assertEquals("the follow-up window stays open", inWindow, model)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun aRingThatLandsMidTurnWaitsForBobToFinishThenTakesTheWindowsPlace() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(pasta)
        assertEquals(null, model.ringing)
        assertEquals(1, model.rings.size)
        assertFalse(fx.any { it is Effect.StartRing })
        msg(Server.EndOfTurn(turn))
        msg(Server.ReplyText(turn, "set a timer for five seconds", "Done!"))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        assertEquals(null, model.ringing)
        on(BoxEvent.PlaybackDrained)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(model.ringing != null)
        assertEquals(listOf(Effect.StartRing(alarm = false)), fx)
    }

    @Test
    fun aRingClosesTheFollowUpWindowAndTheSceneCardMakesWay() {
        pairedAndReady()
        turnPlayedOut()
        assertTrue(model.screen is Screen.Reply)
        model = model.copy(scene = SceneCard("timer_set", "Pasta", 5, now + 8_000))
        msg(pasta)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(model.ringing != null)
        assertTrue(fx.contains(Effect.CloseFollowUp("announce")))
        assertEquals(null, model.scene)
    }

    @Test
    fun twoTimersRingOneAfterTheOther() {
        pairedAndReady()
        val tea = Server.Announce("tm_00000000000000te", "timer", "Tea", ring = true)
        msg(pasta)
        msg(tea)
        assertEquals(pasta.announceId, model.ringing?.announceId)
        assertTrue(fx.isEmpty())
        now += 1_000
        on(BoxEvent.Tap)
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertEquals(tea.announceId, model.ringing?.announceId)
        assertTrue(fx.contains(Effect.StartRing(alarm = false)))
        now += 1_000
        on(BoxEvent.Tap)
        assertTrue(acked(tea.announceId, "dismissed"))
        assertEquals(null, model.ringing)
    }

    /**
     * A tap within 400 ms of a ring starting or stopping is the touch already taken: a double tap on Stop stops the ring
     * on screen and nothing more (not the next one, not a turn after the last), and a ring never goes unseen to a tap
     * that lands as it starts.
     */
    @Test
    fun aTapRightAsARingStartsOrStopsIsTheSameTouch() {
        pairedAndReady()
        val tea = Server.Announce("tm_00000000000000te", "timer", "Tea", ring = true)
        msg(pasta)
        msg(tea)
        now += 399
        on(BoxEvent.Tap)
        assertTrue("Pasta rings on", model.ringing?.announceId == pasta.announceId && acks().isEmpty())
        now += 1
        on(BoxEvent.Tap)
        assertTrue(acked(pasta.announceId, "dismissed"))
        now += 399
        on(BoxEvent.Tap) // the double tap's second
        assertTrue("Tea rings on", model.ringing?.announceId == tea.announceId && acks().isEmpty())
        now += 1
        on(BoxEvent.Tap)
        assertTrue(acked(tea.announceId, "dismissed"))
        now += 399
        on(BoxEvent.Tap)
        assertEquals(Screen.Ready, model.screen)
        assertFalse("no turn after the last one", sent("turn_start"))
        now += 1
        on(BoxEvent.Tap)
        assertEquals("then a tap talks", Screen.Listening, model.screen)
    }

    /**
     * A timer the person set is wanted: one waiting when Do not disturb, mute or volume 0 comes on still rings, by the
     * box's own rules. DND, as on the Cardputer, quiets only the wake chime (and has the server hold new announcements,
     * never one already here); the ring plays on Bob's voice stream, so mute and volume 0 quiet its sound while the card,
     * the dance and the 30 s to missed stay.
     */
    @Test
    fun aTimerWaitingWhenDoNotDisturbOrMuteComesOnStillRingsWithItsSoundAtTheBoxsVolumeAndMute() {
        pairedAndReady()
        val tea = Server.Announce("tm_00000000000000te", "timer", "Tea", ring = true)
        msg(pasta)
        msg(tea)
        control(volume = 0, muted = true, dnd = true)
        val quiet = DeviceSettings(volume = 0, muted = true, dnd = true)
        assertEquals(quiet, model.settings)
        assertTrue("Pasta rings on", model.ringing?.announceId == pasta.announceId && fx.none { it is Effect.StopRing })
        now += 1_000
        on(BoxEvent.Tap)
        assertEquals("Tea rings next, DND or not", tea.announceId, model.ringing?.announceId)
        assertTrue(fx.contains(Effect.StartRing(alarm = false)))
        assertFalse("no sound of its own: the stream's volume and mute are the ring's", fx.any { it is Effect.ApplyAudio })
        now += 30_000
        on(BoxEvent.Tick)
        assertTrue("missed after its 30 s, as ever", acked(tea.announceId, "missed"))
        assertEquals("Your Tea timer went off", model.lastNotice)
        assertEquals(quiet, model.settings)
    }

    /**
     * D30 (1): Silent still rings a timer or alarm the person set. A missed oven timer or wake-up is worse than a sound;
     * only Bob's own chime and voice are silent in it.
     */
    @Test
    fun silentStillRingsATimerAndAnAlarmButNeverChimes() {
        pairedAndReady()
        on(BoxEvent.Silent(true))
        msg(pasta)
        assertEquals("the timer rings in Silent", listOf(Effect.StartRing(alarm = false)), fx)
        on(BoxEvent.Tap)
        model = BoxModel()
        pairedAndReady()
        on(BoxEvent.Silent(true))
        msg(Server.Announce("tm_00000000000000aa", "alarm", "Wake up", ring = true))
        assertEquals("and so does an alarm", listOf(Effect.StartRing(alarm = true)), fx)
        on(BoxEvent.Tap)
        now += 10_000
        on(BoxEvent.Wake())
        assertFalse("the wake word still starts a turn, with no chime", fx.contains(Effect.Chime))
        assertTrue(model.screen.turnInProgress)
    }

    /**
     * Plan sections 18 and 35: at night the wake chime is silent and the light answers (the screen reads wakeAckAt); a
     * timer still rings; morning brings the chime back.
     */
    @Test
    fun atNightTheWakeChimeIsSilentAndTheLightAnswers() {
        pairedAndReady()
        on(BoxEvent.Night(true))
        on(BoxEvent.Wake())
        assertFalse("no chime at night", fx.contains(Effect.Chime))
        assertTrue(model.screen.turnInProgress)
        assertEquals("the light answers the wake", now, model.wakeAckAt)
        model = BoxModel()
        pairedAndReady()
        on(BoxEvent.Night(true))
        msg(pasta)
        assertEquals("a timer still rings at night", listOf(Effect.StartRing(alarm = false)), fx)
        on(BoxEvent.Tap)
        on(BoxEvent.Night(false))
        now += 10_000
        on(BoxEvent.Wake())
        assertTrue("morning: the chime again", fx.contains(Effect.Chime))
    }

    /**
     * E-35-c2: Bob OS's do not disturb hushes the wake chime by day (it arrives as the nudges' hush, BoxEvent.Night) while
     * the wake looks the same; hush off by day brings the chime back; the server's do not disturb still silences it.
     */
    @Test
    fun bobOsDoNotDisturbSilencesTheWakeChimeAndTheWakeLooksTheSame() {
        pairedAndReady()
        on(BoxEvent.Wake())
        assertTrue("by day: the chime", fx.contains(Effect.Chime))
        val day = model
        model = BoxModel()
        pairedAndReady()
        on(BoxEvent.Night(true))
        on(BoxEvent.Wake())
        assertFalse("hushed: no chime", fx.contains(Effect.Chime))
        assertEquals("the wake looks the same", day.screen, model.screen)
        assertEquals("the light answers as by day", day.wakeAckAt, model.wakeAckAt)
        model = BoxModel()
        pairedAndReady()
        on(BoxEvent.Night(true))
        on(BoxEvent.Night(false))
        on(BoxEvent.Wake())
        assertTrue("hush off by day: the chime again", fx.contains(Effect.Chime))
        model = BoxModel()
        pairedAndReady()
        control(dnd = true)
        on(BoxEvent.Wake())
        assertFalse("the server's do not disturb still silences it", fx.contains(Effect.Chime))
    }

    /** The server marks each sent; one the box dropped would never ring on this connection. */
    @Test
    fun fiveTimersAtOnceAllRing() {
        pairedAndReady()
        val ids = (1..5).map { "tm_0000000000000${it}0" }
        ids.forEach { msg(Server.Announce(it, "timer", "T$it", ring = true)) }
        for (id in ids) {
            assertEquals(id, model.ringing?.announceId)
            now += 1_000
            on(BoxEvent.Tap)
            assertTrue(acked(id, "dismissed"))
        }
        assertEquals(null, model.ringing)
    }

    /** The server replays every unacked announcement on a reconnect (device-sessions.ts). */
    @Test
    fun aRingKeepsRingingThroughADropAndIsNeverRungTwice() {
        pairedAndReady()
        msg(pasta)
        msg(pasta)
        assertEquals(1, model.rings.size)
        assertTrue(fx.isEmpty())
        on(BoxEvent.SocketClosed())
        assertTrue("the timer did go off", model.ringing != null)
        assertFalse(fx.any { it is Effect.StopRing })
        now += 1_000
        on(BoxEvent.Tap) // its ack goes nowhere...
        assertEquals(null, model.ringing)
        on(BoxEvent.SocketOpened)
        msg(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob"))
        msg(pasta) // ...so the server replays it: acked again, never rung again
        assertEquals(null, model.ringing)
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertFalse(fx.any { it is Effect.StartRing })
    }

    @Test
    fun onlyATimerOrAnAlarmRingsOnThePortal() {
        pairedAndReady()
        for (a in listOf(Server.Announce("rm_0123456789abcdef", "reminder", "Bins", ring = false),
            Server.Announce("an_0123456789abcdef", "notice", "Speaker test", ring = true))) {
            msg(a)
            // It shows as an alert instead (row 11.1): never a ring.
            assertEquals("$a", emptyList<Ring>(), model.rings)
            assertFalse("$a", fx.any { it is Effect.StartRing })
        }
    }

    /** Row 11.1: a reminder, notice, urgent or baby announce is one alert and one played ack, whatever its ring flag. */
    @Test
    fun aReminderNoticeUrgentOrBabyAnnounceIsOneAlertAndOneAck() {
        pairedAndReady()
        for ((i, kind) in listOf("reminder", "notice", "urgent", "baby").withIndex()) {
            for (ring in listOf(false, true)) {
                val a = Server.Announce("an_${kind}_$ring$i".padEnd(12, '0'), kind, "Bins", ring = ring)
                msg(a)
                assertEquals("$a", listOf(Effect.Alert(a.announceId, kind, "Bins")), fx.filterIsInstance<Effect.Alert>())
                assertTrue("$a", acked(a.announceId, "played"))
                assertEquals("$a", 2, fx.size)
                assertEquals("$a", emptyList<Ring>(), model.rings)
                assertEquals("$a", Screen.Ready, model.screen)
                // The server replays one whose ack went with the socket: acked again, never shown twice.
                msg(a)
                assertTrue("$a", acked(a.announceId, "played"))
                assertFalse("$a", fx.any { it is Effect.Alert })
            }
        }
    }

    /** A burst of alerts never pushes a stopped timer out of what the box remembers, so its replay never rings again. */
    @Test
    fun aBurstOfAlertsNeverMakesAStoppedTimerRingAgain() {
        pairedAndReady()
        msg(pasta)
        now += 1_000
        on(BoxEvent.Tap)
        assertEquals(null, model.ringing)
        repeat(BoxMachine.RANG_KEPT + 2) { msg(Server.Announce("rm_burst%012d".format(it), "reminder", "Bins", ring = false)) }
        msg(pasta)
        assertTrue(acked(pasta.announceId, "dismissed"))
        assertEquals(null, model.ringing)
        assertEquals(emptyList<Ring>(), model.rings)
        assertFalse(fx.any { it is Effect.StartRing })
    }

    @Test
    fun anAnnounceOfAnUnknownKindOrATimerWithoutItsRingIsDropped() {
        pairedAndReady()
        for (a in listOf(Server.Announce("an_0123456789abcdef", "doorbell", "Door", ring = true),
            Server.Announce("tm_0123456789abcdef", "timer", "Tea", ring = false))) {
            msg(a)
            assertTrue("$a", fx.isEmpty())
            assertEquals("$a", emptyList<Ring>(), model.rings)
        }
    }

    @Test
    fun anAlertNeverLogsItsTitle() {
        assertFalse(Effect.Alert("an_0123456789abcdef", "baby", "Mia is crying").toString().contains("Mia"))
    }

    @Test
    fun aRingLightsTheBlankedScreenAndKeepsNightCalmAway() {
        pairedAndReady()
        on(BoxEvent.ScreenOff(off = true))
        now += 120_000
        msg(pasta)
        assertFalse("lit while it rings", model.dark)
        assertEquals(now, model.lastActiveAtMs)
        now += 20_000
        on(BoxEvent.Tick)
        assertEquals("a ring is never idle", now, model.lastActiveAtMs)
        now += 10_000
        on(BoxEvent.Tick) // missed
        assertEquals(null, model.ringing)
        assertTrue("black again once it is over", model.dark)
        assertEquals("night calm's idle minute starts at its end", now, model.lastActiveAtMs)
        // A tap that stops a ring is a touch: the screen stays on, as after a voice turn.
        msg(Server.Announce("tm_00000000000000te", "timer", "Tea", ring = true))
        now += 1_000
        on(BoxEvent.Tap)
        assertEquals(null, model.ringing)
        assertFalse(model.screenOff)
    }

    @Test
    fun aStoppedBoxStopsTheRingAndLeavesItForTheServerToReplay() {
        pairedAndReady()
        msg(pasta)
        now += 1_000
        on(BoxEvent.Stopped)
        assertEquals(listOf(Effect.StopRing("stopped", rangMs = 1_000)), fx)
        assertEquals(emptyList<Ring>(), model.rings)
    }

    @Test
    fun aRingAndASelfieTakeTurns() {
        pairedAndReady()
        selfie()
        on(BoxEvent.CameraPermission(granted = true))
        msg(pasta)
        assertEquals("a selfie on screen finishes first", null, model.ringing)
        on(BoxEvent.Tap) // the countdown's cancel
        assertTrue(model.ringing != null)
        assertTrue(fx.contains(Effect.StartRing(alarm = false)))
        selfie()
        assertEquals("a selfie asked for while it rings waits", SelfieStage.PENDING, stage)
        assertFalse(fx.contains(Effect.RequestCamera))
        now += 1_000
        on(BoxEvent.Tap)
        assertEquals(SelfieStage.ASKING, stage)
        assertTrue(fx.contains(Effect.RequestCamera))
    }

    @Test
    fun emotionsMapToBobsPoses() {
        assertEquals(Pose.PLAYFUL, BoxMachine.poseFor("laughing"))
        assertEquals(Pose.CURIOUS, BoxMachine.poseFor("surprised"))
        assertEquals(Pose.THOUGHTFUL, BoxMachine.poseFor("thinking"))
        assertEquals(Pose.HELPER, BoxMachine.poseFor("idle"))
    }

    // Bob OS's switches (quick settings: the mic, the camera, Silent) and his kind lines

    /**
     * Mic off (the switch, the Mic off mode, privacy): the stream closes ([Effect.Ears]), the wake word starts nothing, and
     * a tap on Bob says kindly that the mic is off instead of listening to nobody. Mic on brings it all back.
     */
    @Test
    fun micOffClosesTheEarsAndATapSaysSoKindlyInsteadOfListening() {
        pairedAndReady()
        on(BoxEvent.MicAllowed(false))
        assertTrue(model.micOff)
        assertEquals(listOf<Effect>(Effect.Ears(open = false)), fx)
        on(BoxEvent.MicAllowed(false))
        assertTrue("already off: nothing more", fx.isEmpty())
        on(BoxEvent.Tap)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(BoxMachine.MIC_OFF, model.lastNotice)
        assertTrue("no turn, nothing sent", fx.none { it is Effect.Send || it is Effect.StartCapture })
        on(BoxEvent.Wake())
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.isEmpty())
        on(BoxEvent.MicAllowed(true))
        assertFalse(model.micOff)
        assertEquals(listOf<Effect>(Effect.Ears(open = true)), fx)
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
    }

    /** Turned off while he listens, the turn ends as one that heard nothing (and without a line: the switch says why). */
    @Test
    fun micOffWhileListeningEndsTheTurnAndWhileHeAnswersLetsHimFinish() {
        pairedAndReady()
        on(BoxEvent.Tap)
        on(BoxEvent.MicAllowed(false))
        assertEquals(Screen.Ready, model.screen)
        assertEquals(null, model.turnRef)
        assertTrue(fx.toString(), fx.contains(Effect.AbortCapture) && fx.contains(Effect.Ears(open = false)) && sent("cancel"))
        // While he answers what he already heard, he finishes; a tap then stops him, and starts no new turn.
        on(BoxEvent.MicAllowed(true))
        on(BoxEvent.Tap)
        val turn = model.turnRef!!
        on(BoxEvent.SpeechEnded)
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        on(BoxEvent.MicAllowed(false))
        assertEquals(Screen.Speaking, model.screen)
        on(BoxEvent.Tap)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.toString(), fx.contains(Effect.StopPlayback) && sent("cancel") && fx.none { it is Effect.StartCapture })
    }

    /** The follow-up window listens too: mic off closes it. */
    @Test
    fun micOffClosesTheFollowUpWindow() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        on(BoxEvent.SpeechEnded)
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        assertTrue(model.screen is Screen.Reply)
        on(BoxEvent.MicAllowed(false))
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.toString(), fx.any { it is Effect.CloseFollowUp })
    }

    /** Mic off while he answers: he finishes, and no follow-up window opens after (his ears are shut: no listening face). */
    @Test
    fun micOffWhileHeAnswersOpensNoFollowUpWindowAfter() {
        pairedAndReady()
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        on(BoxEvent.SpeechEnded)
        msg(Server.EndOfTurn(turn))
        msg(Server.PlaybackStart(turn))
        on(BoxEvent.MicAllowed(false))
        msg(Server.PlaybackEnd(turn))
        on(BoxEvent.PlaybackDrained)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.toString(), fx.none { it is Effect.OpenFollowUp })
    }

    /** Camera off: a selfie is refused with a kind line, before the camera is ever asked for; one under way ends. */
    @Test
    fun cameraOffRefusesTheSelfieKindly() {
        pairedAndReady()
        on(BoxEvent.CameraAllowed(false))
        assertTrue(model.cameraOff)
        selfie()
        assertEquals(null, model.selfie)
        assertEquals(BoxMachine.SELFIE_CAMERA_OFF, model.lastNotice)
        assertTrue(fx.toString(), fx.none { it == Effect.RequestCamera || it == Effect.StartSelfieCamera })
        // On again, the selfie runs; switched off in the countdown, it ends and the camera is released.
        on(BoxEvent.CameraAllowed(true))
        selfie()
        assertTrue(fx.contains(Effect.RequestCamera))
        on(BoxEvent.CameraPermission(granted = true))
        on(BoxEvent.CameraAllowed(false))
        assertEquals(null, model.selfie)
        assertTrue(fx.toString(), fx.any { it is Effect.EndSelfie })
        assertEquals(BoxMachine.SELFIE_CAMERA_OFF, model.lastNotice)
    }

    /** Camera off once the photo is on its way (its preview): the camera is already released, so no "no photo now". */
    @Test
    fun cameraOffDuringThePreviewSaysNoPhotoNowNever() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        on(BoxEvent.SelfieKeep) // E-10-a: the preview only follows the review's Keep
        assertEquals(SelfieStage.PREVIEW, stage)
        on(BoxEvent.CameraAllowed(false))
        assertTrue(model.cameraOff)
        assertTrue("${model.lastNotice}", model.lastNotice != BoxMachine.SELFIE_CAMERA_OFF)
    }

    /** Camera off during the review: the photo has not gone yet, so the switch ends it with the kind word, unsent. */
    @Test
    fun cameraOffDuringTheReviewEndsItWithAKindWordAndNoUpload() {
        selfieShot()
        on(BoxEvent.SelfieCaptured(ok = true))
        assertEquals(SelfieStage.REVIEW, stage)
        on(BoxEvent.CameraAllowed(false))
        assertEquals(null, model.selfie)
        assertEquals(BoxMachine.SELFIE_CAMERA_OFF, model.lastNotice)
        assertTrue(fx.toString(), fx.any { it is Effect.EndSelfie })
        assertTrue("the photo is dropped, never sent", fx.none { it is Effect.UploadPhoto })
    }

    /** Silent: Bob makes no sound of his own, so the wake word starts its turn without the chime. */
    @Test
    fun silentWakesWithoutTheChime() {
        pairedAndReady()
        on(BoxEvent.Silent(true))
        assertTrue(model.silent)
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertFalse(fx.contains(Effect.Chime))
        on(BoxEvent.NoSpeech)
        on(BoxEvent.Silent(false))
        on(BoxEvent.Wake())
        assertTrue(fx.contains(Effect.Chime))
    }

    /**
     * Row 6.1, on the Portal against prod (2026-12-01): in Silent the server skips TTS and sends `reply_text` then `idle`,
     * never `playback_start`. Bob shows the reply as his caption for as long as it takes to read (no listening window),
     * then rests; before this he went from Thinking straight to the home screen and the answer never showed.
     */
    @Test
    fun silentShowsTheReplyToReadWithNoWindowThenRests() {
        pairedAndReady()
        on(BoxEvent.Silent(true))
        on(BoxEvent.Wake())
        val turn = model.turnRef!!
        msg(Server.EndOfTurn(turn))
        val reply = "Two plus two is four. Want to try a harder one together?"
        msg(Server.ReplyText(turn, "what is two plus two", reply))
        msg(Server.Status(turn, "idle"))
        assertFalse(fx.any { it is Effect.OpenFollowUp })
        assertEquals(Screen.Ready, model.screen)
        assertEquals(now, model.held?.atMs)
        assertEquals("turn:${model.turnHandle}", model.moment()?.key)
        assertEquals(`fun`.openbob.box.ui.Line.Speech(reply, readAtMs = now),
            `fun`.openbob.box.ui.lineFor(model.screen, model, Live(wakePhrase = "Hey Bob"), hidden = false, follow = false, now = 0L))
        val read = `fun`.openbob.box.ui.Speech.readMs(reply)
        assertTrue("$read", read in `fun`.openbob.box.ui.Speech.READ_MIN_MS..`fun`.openbob.box.ui.Speech.READ_MAX_MS)
        now += read - 1
        on(BoxEvent.Tick)
        assertEquals("turn:${model.turnHandle}", model.moment()?.key)
        now += 1
        on(BoxEvent.Tick)
        assertEquals(null, model.held)
        assertEquals(null, model.moment())
        // A wake while he shows it starts the next turn at once.
        on(BoxEvent.Silent(true))
        on(BoxEvent.Wake())
        val next = model.turnRef!!
        msg(Server.ReplyText(next, "and three plus three", "Six!"))
        msg(Server.Status(next, "thinking"))
        msg(Server.Status(next, "idle"))
        assertEquals(now, model.held?.atMs)
        on(BoxEvent.Wake())
        assertEquals(Screen.Listening, model.screen)
        assertEquals(null, model.held)
    }

    /** A kind line of Bob OS's (why something was refused): shown under Bob for a moment, never over a turn. */
    @Test
    fun aKindLineShowsAtRestAndNeverOverATurn() {
        pairedAndReady()
        on(BoxEvent.Notice("Privacy is on. Turn it off first"))
        assertEquals("Privacy is on. Turn it off first", model.lastNotice)
        now += BoxMachine.NOTICE_HOLD_MS
        on(BoxEvent.Tick)
        assertEquals(null, model.lastNotice)
        on(BoxEvent.Tap)
        on(BoxEvent.Notice("A grown-up can unlock that on my screen"))
        assertEquals(Screen.Listening, model.screen)
        assertEquals(null, model.lastNotice)
    }
}
