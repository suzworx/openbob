package `fun`.openbob.box

import `fun`.openbob.box.ScreensaverGuard.UNSET
import `fun`.openbob.box.ScreensaverGuard.shouldApply
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreensaverGuardTest {
    @Test
    fun aHomeBobWithTheGrantSwitchesMetasScreensaverOffAgain() {
        assertTrue(shouldApply(home = true, granted = true, current = 1))
        // Never written: the Portal's default is on.
        assertTrue(shouldApply(home = true, granted = true, current = UNSET))
    }

    @Test
    fun anAlreadyOffScreensaverIsLeftAlone() {
        assertFalse(shouldApply(home = true, granted = true, current = 0))
    }

    @Test
    fun anOrdinaryInstallOrAMissingGrantNeverTouchesIt() {
        assertFalse(shouldApply(home = false, granted = true, current = 1))
        assertFalse(shouldApply(home = true, granted = false, current = 1))
        assertFalse(shouldApply(home = false, granted = false, current = UNSET))
    }

    @Test
    fun itIsTheSecureSettingPortalMjsRecordsAndRestores() {
        assertEquals("screensaver_enabled", ScreensaverGuard.KEY)
    }
}
