package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The Camera app (row 39.2, decision D39) follows the selfie's rules exactly: off under the Camera switch, privacy and
 * guest mode, each with its own kind line, and never a camera for a guest.
 */
class CameraRulesTest {
    private val household = OsModel(enabledApps = Catalog.working)

    @Test
    fun theCameraIsOpenForTheHouseholdWithTheSwitchOnAndNoPrivacy() {
        assertNull(cameraBlock(household))
    }

    @Test
    fun theCameraSwitchOffBlocksItWithTheSelfiesOwnLine() {
        val off = cameraBlock(household.copy(camera = false))
        assertEquals(CameraBlock.SWITCH, off)
        assertEquals(BoxMachine.SELFIE_CAMERA_OFF, off!!.line)
    }

    @Test
    fun privacyBlocksItEvenWithTheSwitchOn() {
        assertEquals(CameraBlock.PRIVACY, cameraBlock(household.copy(privacy = true)))
        assertEquals(CameraBlock.PRIVACY, cameraBlock(household.copy(privacy = true, camera = false)))
    }

    @Test
    fun aGuestNeverGetsTheCameraWhateverTheSwitchesSay() {
        val guest = household.copy(guest = "Sam")
        assertEquals(CameraBlock.GUEST, cameraBlock(guest))
        assertEquals(BoxMachine.SELFIE_GUEST, CameraBlock.GUEST.line)
        // Nor its tile or its target: the Camera is the household's (not in the guest set).
        assertFalse(guest.allowed(CAMERA))
        assertFalse(CAMERA in Catalog.guestTargets)
    }

    @Test
    fun theCameraIsAWorkingCatalogAppAndTheSelfieIsItsAlias() {
        assertEquals("Camera", Catalog.find(CAMERA)?.label)
        assertEquals(true, CAMERA in Catalog.working)
        // The selfie folded into the Camera (docs/naming.md): its old id is the Camera's alias.
        assertEquals(CAMERA, Catalog.find("app:selfie")?.id)
    }

    @Test
    fun theTimerCountsThreeTwoOneAndWithoutItTheShotComesAsSoonAsTheCameraIsUp() {
        assertEquals(3, countdownFor(timer = true))
        assertEquals(1, countdownFor(timer = false))
    }
}
