package `fun`.openbob.box.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalInspectionMode
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.Snapshot
import app.cash.paparazzi.SnapshotHandler
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Live
import `fun`.openbob.box.PictureImage
import `fun`.openbob.box.PictureShow
import `fun`.openbob.box.PictureWait
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.ui.os.BobOs
import `fun`.openbob.box.wire.Server
import com.android.resources.Density
import com.android.resources.Keyboard
import com.android.resources.KeyboardState
import com.android.resources.Navigation
import com.android.resources.ScreenOrientation
import com.android.resources.ScreenRatio
import com.android.resources.ScreenSize
import com.android.resources.TouchScreen
import java.io.File
import java.lang.reflect.Proxy
import org.junit.Rule
import org.junit.Test

/** The picture surface (row 42.1) at 1280 x 800 / 160 dpi into build/bob-screens: FULL (caption and source), CLUE (source
 * only) and FULL while Bob speaks (his line above the caption).
 */
class PictureShots {
    @get:Rule
    val paparazzi = Paparazzi(deviceConfig = PORTAL_GO, theme = "android:Theme.Material.NoActionBar.Fullscreen", snapshotHandler = Shots,
        useDeviceResolution = true)

    @Test
    fun pictures() {
        shot("os-90-picture-full", Server.Picture.Layout.FULL)
        shot("os-91-picture-clue", Server.Picture.Layout.CLUE)
        // I-42.1-e: Bob speaking over the picture: his line stands above the caption's pill, never under it.
        shot("os-92-picture-reply", Server.Picture.Layout.FULL,
            READY.copy(screen = Screen.Speaking, reply = "I couldn't find that, here's a saved picture of the Moon"))
        // Row 42.1 B3: the loading state after a local picture ask (no white flash, Bob in the corner, no words).
        waitShot("os-89-picture-wait", reduced = false)
        // The same surface under the system's reduced motion: ground and corner Bob stay, the sweep never starts, and
        // Bob's reply pill is over it.
        waitShot("os-88-picture-wait-reduced", reduced = true, reply = "Here's a red panda")
    }

    private fun waitShot(name: String, reduced: Boolean, reply: String? = null) {
        val model = READY.copy(screen = if (reply == null) Screen.Thinking else Screen.Speaking, turnRef = TURN,
            pictureWait = PictureWait(TURN, T0 + 4_000), reply = reply.orEmpty())
        paparazzi.snapshot(name) {
            CompositionLocalProvider(LocalInspectionMode provides true, LocalReducedMotion provides reduced,
                LocalBobTime provides PinnedTime(T0), LocalWallTime provides CLOCK_AT) {
                BobOs(OsModel(), null, model, LIVE, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {},
                    onTap = {}, onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {},
                    onGesture = {})
            }
        }
    }

    private fun shot(name: String, layout: Server.Picture.Layout, model: BoxModel = READY) {
        val picture = PictureShow(ID, "A sea otter holding its favourite rock", "Wikimedia Commons", layout, 0, 12_000, shown = true, seconds = 12)
        val live = LIVE.copy(picture = PictureImage(ID, sample()))
        paparazzi.snapshot(name) {
            CompositionLocalProvider(LocalInspectionMode provides true, LocalBobTime provides PinnedTime(T0), LocalWallTime provides CLOCK_AT) {
                BobOs(OsModel(), null, model.copy(picture = picture), live, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {},
                    onCloseRecent = {}, onTap = {}, onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {},
                    onLaterUpdate = {}, onGesture = {})
            }
        }
    }

    /** A landscape sample in Bob's palette: sky over grass with a sun, so the fit and the letterbox read. */
    private fun sample(): Bitmap = Bitmap.createBitmap(1200, 800, Bitmap.Config.ARGB_8888).also { b ->
        Canvas(b).apply {
            drawColor(Bob.sky.toArgb())
            drawRect(0f, 560f, 1200f, 800f, Paint().apply { color = Bob.grass.toArgb() })
            drawCircle(900f, 220f, 110f, Paint().apply { color = Bob.yellow.toArgb() })
        }
    }

    companion object {
        private const val ID = "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab"
        private const val TURN = "turn_0123456789abcdef0123"
        private val READY = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
        private val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        private const val T0 = 1_000_000_000L
        private val PORTAL_GO = DeviceConfig(screenHeight = 800, screenWidth = 1280, xdpi = 160, ydpi = 160, orientation = ScreenOrientation.LANDSCAPE,
            density = Density.MEDIUM, ratio = ScreenRatio.NOTLONG, size = ScreenSize.XLARGE, keyboard = Keyboard.NOKEY,
            touchScreen = TouchScreen.FINGER, keyboardState = KeyboardState.SOFT, softButtons = false, navigation = Navigation.NONAV,
            released = "September 2021")
        private val OUT = File("build/bob-screens")
    }

    /** Writes each render as build/bob-screens/<name>.png (as AppsShots does: ImageIO by reflection). */
    private object Shots : SnapshotHandler {
        private val write = Class.forName("javax.imageio.ImageIO")
            .getMethod("write", Class.forName("java.awt.image.RenderedImage"), String::class.java, File::class.java)

        override fun newFrameHandler(snapshot: Snapshot, frameCount: Int, fps: Int): SnapshotHandler.FrameHandler =
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SnapshotHandler.FrameHandler::class.java)) { proxy, method, args ->
                when (method.name) {
                    "handle" -> {
                        OUT.mkdirs()
                        write.invoke(null, args[0], "png", File(OUT, "${snapshot.name ?: "shot"}.png"))
                        null
                    }
                    "hashCode" -> System.identityHashCode(proxy)
                    "equals" -> proxy === args?.get(0)
                    "toString" -> "PictureShots.FrameHandler"
                    else -> null
                }
            } as SnapshotHandler.FrameHandler

        override fun close() = Unit
    }
}
