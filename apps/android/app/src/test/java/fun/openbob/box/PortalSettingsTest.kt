package `fun`.openbob.box

import `fun`.openbob.box.PortalSettings.Route
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PortalSettingsTest {
    private val tried = ArrayList<Route>()

    /** A device on which only [opens] start an activity; every attempt is recorded. */
    private fun device(vararg opens: Route): (Route) -> Boolean = { route -> tried += route; route in opens }

    private val metaByAction = Route("android.settings.SETTINGS", "com.facebook.alohaapps.settings")
    private val metaByIcon = Route(null, "com.facebook.alohaapps.settings")
    private val anySettings = Route("android.settings.SETTINGS", null)

    @Test
    fun aPortalOpensMetasSettingsFirstWhereDebugAdbLives() {
        assertEquals(metaByAction, PortalSettings.open(device(metaByAction, metaByIcon, anySettings)))
        assertEquals(listOf(metaByAction), tried)
    }

    @Test
    fun metasSettingsWithoutTheStandardActionOpensByItsIcon() {
        assertEquals(metaByIcon, PortalSettings.open(device(metaByIcon, anySettings)))
        assertEquals(listOf(metaByAction, metaByIcon), tried)
    }

    @Test
    fun anotherTabletGetsItsSystemSettings() {
        assertEquals(anySettings, PortalSettings.open(device(anySettings)))
    }

    @Test
    fun nothingToOpenIsNullNotACrash() {
        assertNull(PortalSettings.open(device()))
        assertEquals(PortalSettings.ROUTES, tried)
    }
}
