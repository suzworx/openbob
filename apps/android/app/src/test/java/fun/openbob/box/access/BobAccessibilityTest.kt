package `fun`.openbob.box.access

import android.accessibilityservice.AccessibilityService
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D24: the service acts only on Bob's own explicit requests. The catalog's Home, Back and Recents map to the framework's
 * global actions; without the bound service nothing runs, and the foreground package stays a memory-only fact.
 */
class BobAccessibilityTest {
    @After
    fun clean() = BobAccessibility.reset()

    @Test
    fun theNavTargetsMapToTheFrameworksGlobalActions() {
        assertEquals(AccessibilityService.GLOBAL_ACTION_HOME, BobAccessibility.globalFor("home"))
        assertEquals(AccessibilityService.GLOBAL_ACTION_BACK, BobAccessibility.globalFor("back"))
        assertEquals(AccessibilityService.GLOBAL_ACTION_RECENTS, BobAccessibility.globalFor("recents"))
        assertNull(BobAccessibility.globalFor("app:music"))
        assertNull(BobAccessibility.globalFor("qs"))
        assertNull(BobAccessibility.globalFor(""))
    }

    @Test
    fun actionsRunOnlyThroughTheBoundService() {
        assertFalse(BobAccessibility.connected())
        assertFalse(BobAccessibility.home())
        val seen = ArrayList<Int>()
        val service = BobAccessibility.Actions { action ->
            seen += action
            action == AccessibilityService.GLOBAL_ACTION_HOME
        }
        BobAccessibility.attach(service)
        assertTrue(BobAccessibility.connected())
        assertTrue(BobAccessibility.home())
        assertFalse(BobAccessibility.perform(AccessibilityService.GLOBAL_ACTION_BACK))
        assertEquals(
            listOf(AccessibilityService.GLOBAL_ACTION_HOME, AccessibilityService.GLOBAL_ACTION_BACK),
            seen,
        )
        BobAccessibility.detach(service)
        assertFalse(BobAccessibility.connected())
        assertFalse(BobAccessibility.home())
        assertNull(BobAccessibility.signal.value)
    }

    @Test
    fun anotherAppIsKnownOnlyFromTheServicesLastWindow() {
        val service = BobAccessibility.Actions { true }
        BobAccessibility.attach(service)
        assertFalse(BobAccessibility.overAnotherApp("fun.openbob.box"))
        BobAccessibility.front("com.example.nanit")
        assertTrue(BobAccessibility.overAnotherApp("fun.openbob.box"))
        BobAccessibility.front("fun.openbob.box")
        assertFalse(BobAccessibility.overAnotherApp("fun.openbob.box"))
        BobAccessibility.front(null)
        assertFalse(BobAccessibility.overAnotherApp("fun.openbob.box"))
        BobAccessibility.front("com.example.nanit")
        BobAccessibility.detach(service)
        assertFalse("the package is forgotten with the service", BobAccessibility.overAnotherApp("fun.openbob.box"))
    }

    @Test
    fun theSignalIsUnknownUntilTheServiceConnects() {
        // A fresh process has no signal yet: forwarding a guess would end a saved Call scene on a force-stop/restart.
        assertNull(BobAccessibility.signal.value)
        val service = BobAccessibility.Actions { true }
        BobAccessibility.attach(service)
        assertNull("attaching alone does not guess", BobAccessibility.signal.value)
        BobAccessibility.update(CoarseSignal.NONE)
        assertEquals(CoarseSignal.NONE, BobAccessibility.signal.value)
        BobAccessibility.update(CoarseSignal.CALL)
        assertEquals(CoarseSignal.CALL, BobAccessibility.signal.value)
        BobAccessibility.detach(service)
        assertNull("unbinding forgets the last call state", BobAccessibility.signal.value)
    }
}
