package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * E-9.2-c: the machine side of the two scene chips — a suggested scene (the signal's chip), and "Back to normal" after an
 * automatic switch, for eight seconds of the box's own clock, taken down by the chip, a person's own pick, or the window.
 */
class SceneChipsTest {
    private var now = 1_000_000L

    private fun step(m: OsModel, e: OsEvent, at: Long = now): OsModel = OsMachine.step(m, e, at).model
    private fun go(m: OsModel, scene: String, source: Source, at: Long = now): OsModel =
        step(m, OsEvent.Go("scene", scene, source), at)

    @Test
    fun anAutomaticSwitchLeavesTheWayBackUpForEightSeconds() {
        val auto = go(OsModel(), "kitchen", Source.SYSTEM)
        assertEquals("kitchen", auto.scene)
        assertEquals("the automatic scene is remembered", "kitchen", auto.sceneAuto)
        assertEquals(now, auto.sceneAutoAt)
        assertFalse("an automatic switch never pins", auto.sceneManual)
        val justBefore = step(auto, OsEvent.Tick(600), now + OsMachine.SCENE_AUTO_MS - 1)
        assertEquals("still offered a millisecond before", "kitchen", justBefore.sceneAuto)
        val after = step(auto, OsEvent.Tick(600), now + OsMachine.SCENE_AUTO_MS)
        assertNull("the window ends on the box's own Tick", after.sceneAuto)
        assertEquals(0, after.sceneAutoAt)
        assertEquals("the scene itself stays", "kitchen", after.scene)
    }

    @Test
    fun aClockSetBackEndsTheWindowRatherThanStretchingIt() {
        val auto = go(OsModel(), "kitchen", Source.SYSTEM)
        val back = step(auto, OsEvent.Tick(600), now - 5_000)
        assertNull("a time before the switch is no window", back.sceneAuto)
    }

    @Test
    fun aPersonsOwnPickTakesTheChipDown() {
        val auto = go(OsModel(), "kitchen", Source.SYSTEM)
        val picked = go(auto, "game", Source.TOUCH)
        assertNull(picked.sceneAuto)
        assertEquals(0, picked.sceneAutoAt)
        assertEquals("game", picked.scene)
        assertTrue("a tap pins the scene", picked.sceneManual)
    }

    @Test
    fun backToNormalTakesTheChipDownAndHoldsThatSceneForAnHour() {
        val auto = go(OsModel(), "kitchen", Source.SYSTEM)
        val back = go(auto, Catalog.NORMAL, Source.TOUCH)
        assertEquals(Catalog.SCENES.first(), back.scene)
        assertNull(back.sceneAuto)
        assertEquals(0, back.sceneAutoAt)
        assertFalse(back.sceneManual)
        assertEquals("the automatic scene is held an hour (Scenes.backToNormal)",
            now + Scenes.HOLD_MS, back.sceneMemory.heldUntil.getValue("kitchen"))
    }

    @Test
    fun aPinnedSceneIsNeverAutoSwitchedAndGetsNoChip() {
        val pinned = go(OsModel(), "game", Source.TOUCH)
        val auto = go(pinned, "kitchen", Source.SYSTEM)
        assertEquals("game", auto.scene)
        assertNull(auto.sceneAuto)
        assertTrue(auto.sceneManual)
    }

    @Test
    fun switchingToTheSceneAlreadyOnLeavesNoNewChip() {
        val auto = go(OsModel(), "kitchen", Source.SYSTEM)
        val later = step(auto, OsEvent.Tick(600), now + 2_000)
        assertEquals("the window is not restarted", now, later.sceneAutoAt)
        val again = go(later, "kitchen", Source.SYSTEM, now + 2_000)
        assertEquals("no switch, no new window", now, again.sceneAutoAt)
    }

    @Test
    fun aSuggestionIsNotAnAutomaticSwitch() {
        val suggested = step(OsModel(), OsEvent.SceneSuggest("kitchen"))
        assertEquals("kitchen", suggested.sceneSuggest)
        assertNull("only a Source.SYSTEM switch leaves the way back", suggested.sceneAuto)
        // Not now takes the chip and quiets the scene (the controller's SceneSnooze path).
        val snoozed = step(suggested, OsEvent.SceneSnooze("kitchen", java.time.ZoneId.of("UTC")))
        assertNull(snoozed.sceneSuggest)
        assertTrue(snoozed.sceneMemory.snoozedUntil.getValue("kitchen") > now)
    }
}
