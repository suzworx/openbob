package `fun`.openbob.box.access

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D24: the one secure setting Bob writes. Bob appends himself and never overwrites, so Meta's own
 * TouchEventAccessibilityService stays exactly as it was; portal:restore removes only Bob's component.
 */
class AccessibilitySettingsTest {
    private val meta = "com.facebook.alohaservices.presence/com.facebook.alohaservices.presence.TouchEventAccessibilityService"
    private val bob = BobAccessibility.component("fun.openbob.box")

    @Test
    fun theComponentIsTheServiceClassInBobsPackage() {
        assertEquals("fun.openbob.box/fun.openbob.box.access.BobAccessibilityService", bob)
        assertEquals("fun.openbob.box.access.BobAccessibilityService", BobAccessibilityService::class.java.name)
    }

    @Test
    fun bobIsAppendedAndEveryExistingEntryStays() {
        assertEquals("$meta:$bob", AccessibilitySettings.withService(meta, bob))
        assertEquals("$meta:$bob", AccessibilitySettings.withService("$meta:$bob", bob))
        assertEquals(bob, AccessibilitySettings.withService(null, bob))
        assertEquals(bob, AccessibilitySettings.withService("", bob))
        val other = "com.example.other/com.example.other.Service"
        assertEquals("$meta:$other:$bob", AccessibilitySettings.withService("$meta:$other", bob))
    }

    @Test
    fun removingBobKeepsMetasServiceAndEveryOtherEntry() {
        val other = "com.example.other/com.example.other.Service"
        assertEquals("$meta:$other", AccessibilitySettings.withoutService("$meta:$bob:$other", bob))
        assertEquals(meta, AccessibilitySettings.withoutService(meta, bob))
        assertEquals("", AccessibilitySettings.withoutService(bob, bob))
        assertEquals("", AccessibilitySettings.withoutService(null, bob))
    }

    /** Fail-closed: without WRITE_SECURE_SETTINGS a denied write changes nothing and never crashes a start. */
    @Test
    fun aDeniedSelfEnableChangesNothing() {
        var services: String? = meta
        var enabled = 0
        val ok = BobAccessibilityService.enable(
            component = bob,
            readServices = { services },
            writeServices = { throw SecurityException("denied") },
            readEnabled = { enabled },
            writeEnabled = { enabled = it },
        )
        assertFalse(ok)
        assertEquals("no entry was added", meta, services)
        assertEquals("the master toggle is untouched", 0, enabled)
    }

    @Test
    fun theShortAndFullClassFormsAreTheSameComponent() {
        val short = "fun.openbob.box/.access.BobAccessibilityService"
        assertEquals(bob, AccessibilitySettings.canonical(short))
        assertTrue(AccessibilitySettings.same(short, bob))
        assertEquals(meta, AccessibilitySettings.withoutService("$meta:$short", bob))
        // Anything that is not a component is left exactly alone.
        assertEquals("not a component", AccessibilitySettings.withoutService("not a component", bob))
        assertEquals("", AccessibilitySettings.withoutService("", bob))
    }
}
