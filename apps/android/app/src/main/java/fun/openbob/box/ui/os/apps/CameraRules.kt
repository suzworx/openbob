package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.BoxMachine
import `fun`.openbob.box.os.OsModel

/** The Camera app's catalog id (row 39.2). */
internal const val CAMERA = "app:media:camera"

/**
 * Why the Camera is off, with the kind line Bob shows: exactly the selfie's rules and its own words (decision D39). A guest
 * never gets the camera (the household's); privacy holds it off whatever its switch says; then the Camera switch.
 */
internal enum class CameraBlock(val line: String, val hint: String) {
    GUEST(BoxMachine.SELFIE_GUEST, "Let's look at Photos instead!"),
    PRIVACY("Privacy is on, so my camera is resting", "A grown-up can end privacy"),
    SWITCH(BoxMachine.SELFIE_CAMERA_OFF, "A grown-up can turn it on in quick settings"),
}

/** What keeps the Camera off now, or null when it may run. */
internal fun cameraBlock(os: OsModel): CameraBlock? = when {
    os.guest != null -> CameraBlock.GUEST
    os.privacy -> CameraBlock.PRIVACY
    !os.camera -> CameraBlock.SWITCH
    else -> null
}

/** The selfie's countdown for a shot: 3-2-1 with the timer; without it, one second, enough for the camera to come up. */
internal fun countdownFor(timer: Boolean): Int = if (timer) 3 else 1
