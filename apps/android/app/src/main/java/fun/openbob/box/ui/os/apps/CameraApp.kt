package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.ui.os.EmptyState
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.ui.os.components.OneLine
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle

/**
 * Camera (row 39.2): one big shutter and a 3-2-1 timer. The shot is the selfie's own (BoxController.cameraShot): the live
 * mirrored preview over the screen, the countdown, the photo, and its upload into the Gallery. Off, with one kind line,
 * whenever the selfie would be ([cameraBlock]: the Camera switch, privacy, a guest).
 */
@Composable
internal fun CameraApp(os: OsModel) {
    val block = cameraBlock(os)
    if (block != null) {
        EmptyState(block.line, block.hint)
        return
    }
    val apps = LocalBobApps.current
    var timer by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OsSpace.s24, Alignment.CenterVertically)) {
        RoundAction(OsIcons.camera, SHUTTER, { apps.takePhoto(countdownFor(timer)) }, style = OsButtonStyle.PRIMARY, size = OsLayout.SHUTTER)
        OsButton(if (timer) "Timer 3-2-1: on" else "Timer 3-2-1: off", { timer = !timer }, style = OsButtonStyle.QUIET)
        OneLine("Smile! Your photo goes to Photos", OsType.tileLine)
    }
}

private const val SHUTTER = "Take a photo"
