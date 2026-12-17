package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.ui.CLOCK_AT
import `fun`.openbob.box.ui.LocalWallTime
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
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.LocalBobTime
import `fun`.openbob.box.ui.PinnedTime
import `fun`.openbob.box.ui.os.BobOs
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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.junit.Rule
import org.junit.Test

/**
 * Photos and Camera (rows 39.1, 39.2) as Bob OS shows them, at 1280 x 800 / 160 dpi into build/bob-screens: the grid, one
 * photo, the empty Gallery, the Camera, and the Camera off under its switch and privacy.
 */
class AppsShots {
    @get:Rule
    val paparazzi = Paparazzi(deviceConfig = PORTAL_GO, theme = "android:Theme.Material.NoActionBar.Fullscreen", snapshotHandler = Shots,
        useDeviceResolution = true)

    @Test
    fun apps() {
        shot("os-70-shell-photos", os(PHOTOS))
        shot("os-71-shell-photo", os(PHOTOS).let { OsMachine.step(it, OsEvent.Go(PHOTOS, Gallery.photoPage("p2"), Source.TOUCH), 0).model })
        shot("os-72-shell-photos-empty", os(PHOTOS), apps = NoBobApps)
        shot("os-73-shell-camera", os(CAMERA))
        shot("os-74-shell-camera-off", os(CAMERA).copy(camera = false))
        shot("os-75-shell-camera-privacy", os(CAMERA).copy(privacy = true))
        // The slideshow a minute in (the pinned clock's age): its controls have gone and the photo fills the screen.
        shot("os-76-shell-slideshow", os(PHOTOS).let { OsMachine.step(it, OsEvent.Go(PHOTOS, Gallery.SLIDESHOW, Source.TOUCH), 0).model })
        // Games (plan 42.9): the server's list as tiles. Seven share the home tile size and wrap, and the ids the box has
        // no line for (the presets, an unheard-of one) get the default gamepad and line; two are big tiles.
        shot("os-77-shell-games", os(GAMES_APP), apps = gamesApps(SEVEN_GAMES))
        shot("os-78-shell-games-two", os(GAMES_APP), apps = gamesApps(SEVEN_GAMES.take(2)))
        shot("os-79-shell-games-three", os(GAMES_APP), apps = gamesApps(SEVEN_GAMES.take(3)))
        // Settings, Sounds (E-35-e), opened past the gate as the owner's phone does.
        shot("os-80-shell-settings-sounds", OsMachine.step(OsModel(guestServer = true), OsEvent.Go("app:settings", "sounds", Source.REMOTE), 0).model)
        // -Pbob.shots: the slideshow and Sounds renders go to docs/plans/evidence/ for self-QA; routine runs write nothing.
        if (System.getProperty("bob.shots") != null) {
            File(OUT, "os-80-shell-settings-sounds.png").copyTo(File("../../../docs/plans/evidence/35/settings-sounds.png").apply { parentFile?.mkdirs() }, overwrite = true)
            File(OUT, "os-76-shell-slideshow.png").copyTo(File("../../../docs/plans/evidence/40.4/slideshow-controls-hidden.png").apply { parentFile?.mkdirs() }, overwrite = true)
        }
    }

    private fun os(app: String): OsModel = OsMachine.step(OsModel(guestServer = true), OsEvent.Go(app, null, Source.TOUCH), 0).model

    private fun shot(name: String, os: OsModel, apps: BobApps = SAMPLE) {
        paparazzi.snapshot(name) {
            CompositionLocalProvider(LocalInspectionMode provides true, LocalBobTime provides PinnedTime(T0), LocalWallTime provides CLOCK_AT, LocalBobApps provides apps) {
                BobOs(os, null, READY, LIVE, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onTap = {},
                    onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {}, onGesture = {})
            }
        }
    }

    /** Seven sample photos: flat squares in Bob's palette with a sun on each, so the grid and the viewer read as photos. */
    private object SamplePhotos : PhotoSource {
        private val colours = listOf(Bob.sky, Bob.yellow, Bob.coral, Bob.grass, Bob.paper, Bob.sky, Bob.coral)
        override val state: StateFlow<PhotoSource.State> =
            MutableStateFlow(PhotoSource.State(colours.indices.map { GalleryPhoto("p$it", 1_000L - it) }, loading = false))
        override val hidden: StateFlow<Set<String>> = MutableStateFlow(emptySet())
        override suspend fun refresh() = Unit
        override fun cached(id: String, maxPx: Int): Bitmap = draw(id)
        override suspend fun bitmap(id: String, maxPx: Int): Bitmap = draw(id)
        private fun draw(id: String): Bitmap {
            val i = id.removePrefix("p").toInt()
            return Bitmap.createBitmap(320, 240, Bitmap.Config.ARGB_8888).also { b ->
                Canvas(b).apply {
                    drawColor(colours[i].toArgb())
                    drawCircle(80f + 20 * i, 90f, 40f, Paint().apply { color = Bob.ink.toArgb() })
                }
            }
        }
    }

    /** [SAMPLE_APPS] with the Games app's list fixed at [list]. */
    private fun gamesApps(list: List<Game>): BobApps = object : BobApps by SAMPLE_APPS {
        override val games: GameSource = object : GameSource {
            override val state: StateFlow<List<Game>> = MutableStateFlow(list)
            override suspend fun refresh() = Unit
        }
    }

    private object SAMPLE_APPS : BobApps {
        override val gallery: PhotoSource = SamplePhotos
        override fun takePhoto(countdownS: Int) = Unit
        override fun cancelTimer(id: String) = Unit
        override fun saveDrawing(jpeg: ByteArray) = false
    }

    companion object {
        private val SAMPLE: BobApps = SAMPLE_APPS
        private const val GAMES_APP = "app:play:games"
        /** The server's list: the two known games, the slideshow, stories and pictionary presets, two more, one unheard-of. */
        private val SEVEN_GAMES = listOf(
            gameTile("animal_riddles", "Animal Riddles"), gameTile("simon_says", "Simon Says"), gameTile("slideshow", "Slideshow"),
            gameTile("stories", "Stories"), gameTile("pictionary", "Pictionary"), gameTile("word_chain", "Word Chain"),
            gameTile("treasure_hunt_party", "Treasure Hunt Party"),
        )
        private val READY = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
        private val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        private const val T0 = 1_000_000_000L
        private val PORTAL_GO = DeviceConfig(screenHeight = 800, screenWidth = 1280, xdpi = 160, ydpi = 160, orientation = ScreenOrientation.LANDSCAPE,
            density = Density.MEDIUM, ratio = ScreenRatio.NOTLONG, size = ScreenSize.XLARGE, keyboard = Keyboard.NOKEY,
            touchScreen = TouchScreen.FINGER, keyboardState = KeyboardState.SOFT, softButtons = false, navigation = Navigation.NONAV,
            released = "September 2021")
        private val OUT = File("build/bob-screens")
    }

    /** Writes each render as build/bob-screens/<name>.png (as OsGalleryShots does: ImageIO by reflection). */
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
                    "toString" -> "AppsShots.FrameHandler"
                    else -> null
                }
            } as SnapshotHandler.FrameHandler

        override fun close() = Unit
    }
}
