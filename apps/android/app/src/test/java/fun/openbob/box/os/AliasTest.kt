package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Old box ids keep working (docs/naming.md, decision D40): the catalog names Photos app:media:gallery and the Camera
 * app:media:camera, and app:photos and app:selfie, as a saved pin, a Recents card or a server that learned the old catalog
 * says them, reach the same apps under their new ids.
 */
class AliasTest {
    @Test
    fun anOldIdResolvesToItsNewOne() {
        assertEquals("app:media:gallery", Catalog.find("app:photos")?.id)
        assertEquals("app:media:camera", Catalog.find("app:selfie")?.id)
        assertEquals("app:media:gallery", Catalog.canonical("app:photos"))
        assertEquals("app:time:timers", Catalog.canonical("app:timers"))
        // Never on the wire or in the catalog itself: one id per target.
        assertTrue(Catalog.all.none { it.id in Catalog.ALIASES.keys })
        assertTrue(Catalog.ALIASES.values.all { Catalog.find(it) != null })
    }

    @Test
    fun goingToAnOldIdOpensTheAppUnderItsNewId() {
        val m = OsMachine.step(OsModel(guestServer = true), OsEvent.Go("app:photos", null, Source.TOUCH), 0).model
        assertEquals(Surface.App("app:media:gallery"), m.top)
        assertEquals(listOf("app:media:gallery"), m.recents)
    }

    @Test
    fun aPinSavedUnderAnOldIdComesBackUnderItsNewOne() {
        val saved = OsSettings(pins = listOf("app:timers", "app:photos"), edits = CommandEdits(disabled = setOf("app:selfie")))
        val m = OsMachine.step(OsModel(), OsEvent.SettingsLoaded(saved), 0).model
        assertEquals(listOf("app:time:timers", "app:media:gallery"), m.pins)
        assertEquals(setOf("app:media:camera"), m.edits.disabled)
        // And a pin asked for by its old name.
        val pinned = OsMachine.step(OsModel(pins = listOf("app:time:timers"), unlockedUntilMs = OsMachine.UNLOCK_MS), OsEvent.Go("pin", "app:selfie", Source.TOUCH), 0).model
        assertEquals(listOf("app:time:timers", "app:media:camera"), pinned.pins)
    }
}
