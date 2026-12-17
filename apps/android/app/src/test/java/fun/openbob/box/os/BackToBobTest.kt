package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * D-40.1-a (row 40.1, D41): the floating "Back to Bob" button shows only while Bob is stopped after a launch of his own;
 * Bob resuming, a call, guest mode and a reboot (Bob's launch is forgotten) each hide it. Privacy and the gate are not
 * inputs: the last two rows document that they never hide it.
 */
class BackToBobTest {
    private data class Case(
        val name: String,
        val launched: String?,
        val bobStopped: Boolean,
        val inCall: Boolean,
        val guest: Boolean,
        val shows: Boolean,
    )

    private val nanit = "com.nanit.baby"

    private val table = listOf(
        Case("Bob launched Nanit and is stopped", nanit, bobStopped = true, inCall = false, guest = false, shows = true),
        Case("Bob resumes", nanit, bobStopped = false, inCall = false, guest = false, shows = false),
        Case("a call comes up", nanit, bobStopped = true, inCall = true, guest = false, shows = false),
        Case("guest mode starts", nanit, bobStopped = true, inCall = false, guest = true, shows = false),
        Case("after a reboot (or a resume) Bob's launch is forgotten", null, bobStopped = true, inCall = false, guest = false, shows = false),
        Case("privacy on still shows (privacy is not an input: always a way back)", nanit, bobStopped = true, inCall = false, guest = false, shows = true),
        Case("a locked gate still shows (the gate is not an input: never gated)", nanit, bobStopped = true, inCall = false, guest = false, shows = true),
    )

    @Test fun theTable() {
        for (c in table) {
            assertEquals(c.name, c.shows, BackToBob.shows(c.launched, c.bobStopped, c.inCall, c.guest))
        }
    }

    // Plan 40.1: guest mode starting over an app Bob launched brings him to the front; nothing else does.
    @Test fun guestModeStartingOverALaunchBringsBobFront() {
        assertEquals(true, BackToBob.bringsFront(guestStarted = true, bobStopped = true, launched = nanit))
        assertEquals("guest mode ending", false, BackToBob.bringsFront(guestStarted = false, bobStopped = true, launched = nanit))
        assertEquals("Bob already in front", false, BackToBob.bringsFront(guestStarted = true, bobStopped = false, launched = nanit))
        assertEquals("no launch of his (a Meta panel)", false, BackToBob.bringsFront(guestStarted = true, bobStopped = true, launched = null))
    }
}
