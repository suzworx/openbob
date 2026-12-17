package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Review fix (D24): the deterministic rule behind the control channel's Home/Back/Recents, extracted from
 * [ControlService] and BoxController so the choices are pinned without a device:
 * another app in front -> the global action is TAKEN; Bob not started -> NOBODY; screen off or keyguard -> open Bob first.
 */
class NavGoTest {
    @Test
    fun anotherAppInFrontIsTheGlobalActionAndTaken() {
        var acted = false
        val answer = NavGo.control(nav = true, overAnotherApp = true, bobStarted = false, keyguardLocked = false) {
            acted = true
            true
        }
        assertEquals(ControlBridge.TAKEN, answer)
        assertTrue("the accessibility service performed the action", acted)
    }

    @Test
    fun aGlobalActionThatDidNotRunFallsBackToOpeningBob() {
        assertEquals(ControlBridge.NOBODY, NavGo.control(nav = true, overAnotherApp = true, bobStarted = true, keyguardLocked = false) { false })
    }

    @Test
    fun aNavGoWithBobNotStartedIsNobody() {
        assertEquals(ControlBridge.NOBODY, NavGo.control(nav = true, overAnotherApp = false, bobStarted = false, keyguardLocked = false) {
            error("no global action without another app in front")
        })
    }

    @Test
    fun bobsOwnMoveIsLeftToBobOs() {
        assertNull(NavGo.control(nav = true, overAnotherApp = false, bobStarted = true, keyguardLocked = false) {
            error("Bob OS takes its own nav move")
        })
        assertNull(NavGo.control(nav = false, overAnotherApp = true, bobStarted = false, keyguardLocked = false) {
            error("a non-nav target is never a global action")
        })
    }

    @Test
    fun aNavGoOnTheLockScreenIsNeverActedOn() {
        assertEquals(ControlBridge.NOBODY, NavGo.control(nav = true, overAnotherApp = true, bobStarted = true, keyguardLocked = true) {
            error("no global action on the lock screen")
        })
        assertEquals(ControlBridge.NOBODY, NavGo.control(nav = true, overAnotherApp = false, bobStarted = true, keyguardLocked = true) {
            error("no Bob OS move behind the keyguard")
        })
    }

    @Test
    fun onlyAnAwakeUnlockedScreenGetsTheFirstHand() {
        assertTrue(NavGo.handFirst(nav = true, screenOn = true, keyguardLocked = false))
        assertFalse("a screen that was off opens Bob first", NavGo.handFirst(nav = true, screenOn = false, keyguardLocked = false))
        assertFalse("never act on the lock screen", NavGo.handFirst(nav = true, screenOn = true, keyguardLocked = true))
        assertFalse("a non-nav target is never handed first", NavGo.handFirst(nav = false, screenOn = true, keyguardLocked = false))
    }
}
