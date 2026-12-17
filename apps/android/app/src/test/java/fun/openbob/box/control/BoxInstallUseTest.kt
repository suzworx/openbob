package `fun`.openbob.box.control

import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.Ring
import `fun`.openbob.box.Screen
import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import `fun`.openbob.box.installUse
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Row 27.1: the control service's overnight install must never open over anything Bob's screen is doing. This is the one
 * mapping from the box's model to that answer; a call is the control service's own (it reads the audio mode).
 */
class BoxInstallUseTest {
    @Test
    fun aRestingBoxIsIdle() {
        for (screen in listOf<Screen>(Screen.Ready, Screen.Offline(1), Screen.Connecting, Screen.Error("x", 1),
            Screen.UpdateRequired)) {
            assertEquals(screen.toString(), BoxUse(), BoxModel(screen = screen).installUse())
        }
    }

    @Test
    fun aTurnAFollowUpOrAPairingCodeIsBusy() {
        for (screen in listOf<Screen>(Screen.Listening, Screen.Thinking, Screen.Speaking, Screen.Reply(1),
            Screen.Pairing("ABCD-EFGH", "https://example.test", 1))) {
            assertEquals(screen.toString(), true, BoxModel(screen = screen).installUse().turn)
        }
    }

    @Test
    fun aGuestARingOrASelfieIsBusy() {
        assertEquals(true, BoxModel(guest = true).installUse().guest)
        assertEquals(true, BoxModel(rings = listOf(Ring("announce-id", "timer", "Tea", 1, 2))).installUse().ringing)
        val selfie = Selfie("selfie_" + "a".repeat(20), Server.Selfie.COUNTDOWN_S, Server.Selfie.PREVIEW_S)
        assertEquals(true, BoxModel(selfie = selfie).installUse().selfie)
        // A selfie still waiting for Bob is busy too: its shot comes next.
        assertEquals(true, BoxModel(selfie = selfie.copy(stage = SelfieStage.PENDING)).installUse().selfie)
    }

    @Test
    fun theControlProcessAddsACallItself() {
        assertEquals(false, BoxModel().installUse().inCall)
        assertEquals(false, BoxModel().installUse().copy(inCall = true).idle)
    }
}
