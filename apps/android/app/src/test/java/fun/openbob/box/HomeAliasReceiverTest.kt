package `fun`.openbob.box

import android.content.Intent
import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeAliasReceiverTest {
    @Test
    fun enabledTrueTurnsTheAliasOnAndFalseTurnsItOff() {
        assertEquals(PackageManager.COMPONENT_ENABLED_STATE_ENABLED, HomeAliasReceiver.stateFor(true))
        assertEquals(PackageManager.COMPONENT_ENABLED_STATE_DISABLED, HomeAliasReceiver.stateFor(false))
    }

    @Test
    fun aBroadcastWithoutTheExtraChangesNothing() {
        assertNull(HomeAliasReceiver.stateFor(null))
    }

    @Test
    fun theAliasCountsAsHomeOnlyWhenExplicitlyEnabled() {
        // DEFAULT is the manifest's android:enabled="false": a fresh install is never HOME.
        assertTrue(HomeAliasReceiver.isOn(PackageManager.COMPONENT_ENABLED_STATE_ENABLED))
        assertFalse(HomeAliasReceiver.isOn(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT))
        assertFalse(HomeAliasReceiver.isOn(PackageManager.COMPONENT_ENABLED_STATE_DISABLED))
    }

    @Test
    fun onceBobIsHomeEveryOtherLaunchIsForwardedToTheHomeTask() {
        val on = PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        val home = setOf(Intent.CATEGORY_HOME)
        // The app icon, `am start -n .../.MainActivity` and an old autostart would each start a second, standard task.
        assertTrue(HomeAliasReceiver.forwardToHome(on, setOf(Intent.CATEGORY_LAUNCHER)))
        assertTrue(HomeAliasReceiver.forwardToHome(on, null))
        // The HOME launch itself (through .HomeAlias) is the one Bob.
        assertFalse(HomeAliasReceiver.forwardToHome(on, home))
        // Not provisioned: Bob is an ordinary app and nothing is forwarded.
        assertFalse(HomeAliasReceiver.forwardToHome(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT, null))
        assertFalse(HomeAliasReceiver.forwardToHome(PackageManager.COMPONENT_ENABLED_STATE_DISABLED, setOf(Intent.CATEGORY_LAUNCHER)))
    }

    @Test
    fun theWireNamesMatchWhatPortalMjsSends() {
        assertEquals("fun.openbob.box.action.SET_HOME", HomeAliasReceiver.ACTION)
        assertEquals("enabled", HomeAliasReceiver.EXTRA_ENABLED)
    }
}
