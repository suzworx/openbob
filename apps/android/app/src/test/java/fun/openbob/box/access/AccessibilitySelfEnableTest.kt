package `fun`.openbob.box.access

import android.provider.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * D24's self-enable on the device's own secure settings: Bob appends his component and turns accessibility on, leaving
 * Meta's TouchEventAccessibilityService exactly where it was. portal:restore's removal is the pure rule tested beside it.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class AccessibilitySelfEnableTest {
    private val context = RuntimeEnvironment.getApplication()
    private val meta = "com.facebook.alohaservices.presence/com.facebook.alohaservices.presence.TouchEventAccessibilityService"
    private val bob = BobAccessibility.component(context.packageName)

    @Test
    fun enableAppendsBobAndKeepsMetasServiceAndTurnsAccessibilityOn() {
        Settings.Secure.putString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, meta)
        Settings.Secure.putInt(context.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0)

        assertTrue(BobAccessibilityService.enable(context))

        assertEquals("$meta:$bob", Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
        assertEquals(1, Settings.Secure.getInt(context.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0))
        // A second start (or the :control process) adds nothing and keeps every entry.
        assertTrue(BobAccessibilityService.enable(context))
        assertEquals("$meta:$bob", Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES))
    }
}
