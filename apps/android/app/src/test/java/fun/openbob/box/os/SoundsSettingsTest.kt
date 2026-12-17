package `fun`.openbob.box.os

import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.ui.os.SOUNDS
import `fun`.openbob.box.ui.os.SoundPolicy
import `fun`.openbob.box.ui.os.SoundRules
import `fun`.openbob.box.ui.os.UiSound
import `fun`.openbob.box.ui.os.settingsPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** E-35-e: Settings, Sounds: touch sounds on or off (kept across a restart, gating the tap) and "hear it" per nudge. */
class SoundsSettingsTest {
    private var model = LOCKED
    private var fx: List<OsEffect> = emptyList()

    private fun step(e: OsEvent) {
        val s = OsMachine.step(model, e, NOW)
        model = s.model
        fx = s.effects
    }

    private fun go(target: String, value: String? = null) = step(OsEvent.Go(target, value, Source.TOUCH))

    /** Answers the grown-up sum the gate asks; [fx] keeps the waiting move's effects. */
    private fun answer() = "%02d".format(model.gate!!.sum.answer).forEach { step(OsEvent.GateDigit(it.digitToInt())) }

    @Test
    fun theSoundsPageIsBehindTheGateLikeSettingsItself() {
        go("app:settings", SOUNDS)
        assertNotNull(model.gate)
        assertNull(settingsPage(model))
        answer()
        assertEquals(Surface.App("app:settings", listOf(SOUNDS)), model.top)
        assertEquals(SOUNDS, settingsPage(model))
        go("back")
        assertEquals(Surface.App("app:settings"), model.top)
        assertNull(settingsPage(model))
    }

    @Test
    fun touchSoundsOffIsKeptAcrossAReloadAndSilencesTheTap() {
        assertTrue(model.touchSounds)
        go(Catalog.TOUCH_SOUNDS, "off")
        assertTrue("a child's tap asks first", model.touchSounds)
        answer()
        assertFalse(model.touchSounds)

        val saved = OsStore.encode(model.settings)
        val reloaded = OsMachine.step(LOCKED, OsEvent.SettingsLoaded(OsStore.decode(saved)), NOW).model
        assertFalse(reloaded.touchSounds)
        // An older line without the field keeps the default: on.
        assertTrue(OsStore.decode("""{"pins":[]}""").touchSounds)

        val tap = { on: Boolean -> SoundPolicy.decide(UiSound.TAP, SoundRules(tapOn = on), NOW, null) }
        assertNull(tap(reloaded.touchSounds))
        assertNotNull(tap(true))
        // Only the tap: the other interface sounds still play with touch sounds off.
        assertNotNull(SoundPolicy.decide(UiSound.OPEN, SoundRules(tapOn = false), NOW, null))

        go(Catalog.TOUCH_SOUNDS, "on")
        assertTrue(model.touchSounds)
    }

    @Test
    fun hearItRequestsThatClipOnce() {
        go(Catalog.HEAR, "done")
        answer()
        assertEquals(listOf(OsEffect.HearNudge(Nudge.DONE)), fx.filterIsInstance<OsEffect.HearNudge>())
        for (n in Nudge.entries) {
            go(Catalog.HEAR, n.name.lowercase())
            assertEquals(n.name, listOf(OsEffect.HearNudge(n)), fx)
        }
        go(Catalog.HEAR, "kazoo")
        assertEquals(emptyList<OsEffect>(), fx)
        assertFalse("tap only: never on the wire", Catalog.wire(Catalog.targets(Catalog.appIds)).contains("setting:sounds"))
    }

    private companion object {
        const val NOW = 1_000_000L
        val LOCKED = OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false), guestServer = true)
    }
}
