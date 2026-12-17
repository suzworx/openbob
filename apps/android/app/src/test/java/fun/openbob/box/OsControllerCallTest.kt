package `fun`.openbob.box

import `fun`.openbob.box.access.CallSignals
import `fun`.openbob.box.access.CoarseSignal
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.Source
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * E-9.2-d: a real call, as the accessibility service sees it (coarse only), puts the Call scene on through the system
 * scene path. The scene's own DND rule (E-9.1-f) does the rest; a person's pin is never moved. Fake clock only.
 */
class OsControllerCallTest {
    private var now = 1_000_000L

    private fun controller(load: () -> String? = { null }) =
        OsController(load = load, save = {}, setBox = { _, _, _ -> }, now = { now })

    private val noon = 12 * 60

    @Test
    fun aCallTakesTheCallSceneAndTurnsDoNotDisturbOnAndGivesItBack() {
        val os = controller()
        os.tick(noon)
        assertFalse(os.model.value.dnd)
        os.call(true)
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue(os.model.value.dnd)
        assertFalse("the call is not a person's pin", os.model.value.sceneManual)
        os.call(false)
        assertEquals(Catalog.SCENES.first(), os.model.value.scene)
        assertFalse(os.model.value.dnd)
    }

    @Test
    fun aCallEndReturnsTheSceneThatWasShowingBeforeIt() {
        val os = controller()
        os.tick(noon)
        os.go("scene", "kitchen", Source.SYSTEM)
        assertEquals("kitchen", os.model.value.scene)
        assertFalse(os.model.value.sceneManual)
        os.call(true)
        assertEquals(OsMachine.CALL, os.model.value.scene)
        os.call(false)
        assertEquals("kitchen", os.model.value.scene)
        assertFalse("the return is automatic too", os.model.value.sceneManual)
    }

    @Test
    fun aCallWhileAPersonPinnedASceneLeavesThePinAndDoNotDisturbAlone() {
        val os = controller()
        os.tick(noon)
        os.go("scene", "kitchen")
        assertTrue(os.model.value.sceneManual)
        os.call(true)
        assertEquals("kitchen", os.model.value.scene)
        assertTrue(os.model.value.sceneManual)
        assertFalse("nothing was taken from the call", os.model.value.dnd)
        os.call(false)
        assertEquals("kitchen", os.model.value.scene)
        assertTrue(os.model.value.sceneManual)
        assertFalse(os.model.value.dnd)
    }

    /** Review fix: a selfie started during a call must not take the Call scene and lift its do not disturb. */
    @Test
    fun aSelfieStartedDuringACallDoesNotLiftDoNotDisturb() {
        val os = controller()
        os.tick(noon)
        // The box has reported its own settings once; its later report must not look like a DND change.
        os.box(BoxModel(screen = Screen.Ready, welcomed = true))
        os.call(true)
        assertTrue(os.model.value.dnd)
        os.box(BoxModel(screen = Screen.Ready, welcomed = true, selfie = Selfie("selfie_2", 3, 4, stage = SelfieStage.REVIEW)))
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue("the call's do not disturb stays", os.model.value.dnd)
    }

    @Test
    fun aSelfieThatEndedDuringTheCallIsNotRestoredAsASceneWithNoSelfie() {
        val os = controller()
        os.tick(noon)
        os.box(BoxModel(screen = Screen.Ready, welcomed = true, selfie = Selfie("selfie_1", 3, 4, stage = SelfieStage.REVIEW)))
        assertEquals(OsMachine.SELFIE, os.model.value.scene)
        os.call(true)
        assertEquals(OsMachine.CALL, os.model.value.scene)
        // The selfie ends while the call holds the screen: its own scene never gets the end edge.
        os.box(BoxModel(screen = Screen.Ready, welcomed = true))
        os.call(false)
        assertEquals(Catalog.SCENES.first(), os.model.value.scene)
    }

    @Test
    fun aRestartInTheCallSceneIsLeftByTheFirstNonCallSignal() {
        // The box woke up in an automatic Call scene (a crash or an update during a call): no sceneBeforeCall survived,
        // so ending the call returns the default scene and gives DND back (the settings' call_dnd_before).
        val saved = OsSettings(scene = OsMachine.CALL, sceneManual = false, dndUntilMs = Long.MAX_VALUE, callDndBefore = 0)
        val os = controller(load = { OsStore.encode(saved) })
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue(os.model.value.dnd)
        assertNull("a startup has no signal yet", CallSignals.active(null))
        assertEquals("a null signal leaves the saved Call scene alone", OsMachine.CALL, os.model.value.scene)
        assertTrue(os.model.value.dnd)
        // Only a real connected signal may end it.
        os.call(CallSignals.active(CoarseSignal.NONE) == true)
        assertEquals(Catalog.SCENES.first(), os.model.value.scene)
        assertFalse(os.model.value.dnd)
    }

    @Test
    fun aRestartDuringACallSeedsInCallAndKeepsTheSavedScene() {
        // BobProcess seeds from this process's own AudioManager.mode when it starts during a call.
        val saved = OsSettings(scene = OsMachine.CALL, sceneManual = false, dndUntilMs = Long.MAX_VALUE, callDndBefore = 0)
        val os = controller(load = { OsStore.encode(saved) })
        os.call(true)
        assertEquals(OsMachine.CALL, os.model.value.scene)
        assertTrue(os.model.value.inCall)
        assertTrue(os.model.value.dnd)
    }
}
