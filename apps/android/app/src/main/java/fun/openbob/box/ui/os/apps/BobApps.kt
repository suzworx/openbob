package `fun`.openbob.box.ui.os.apps

import androidx.compose.runtime.staticCompositionLocalOf

/**
 * What Bob's own apps reach beyond the shell's model: the Gallery's photos, the Weather, the Camera's shutter and Draw's save. The activity provides
 * the real ones ([LocalBobApps]); a screenshot or a test without it gets none, and the apps show their empty states.
 */
internal interface BobApps {
    val gallery: PhotoSource?
    /** The Weather's forecast (WeatherRepo). */
    val weather: WeatherSource? get() = null
    /** The Games app's tiles from the server (GamesRepo); null shows the built-in list. */
    val games: GameSource? get() = null
    /** The shutter: a selfie with this countdown (BoxController.cameraShot). */
    fun takePhoto(countdownS: Int)
    /** A Timers row's Stop: cancels that timer by its id on the server, no model turn (BoxController.cancelTimer). */
    fun cancelTimer(id: String)
    /** Blocking (call it off the main thread): Draw's page as a JPEG into Photos (BoxController.saveDrawing); true when saved. */
    fun saveDrawing(jpeg: ByteArray): Boolean
}

internal object NoBobApps : BobApps {
    override val gallery: PhotoSource? = null
    override fun takePhoto(countdownS: Int) {}
    override fun cancelTimer(id: String) {}
    override fun saveDrawing(jpeg: ByteArray): Boolean = false
}

internal val LocalBobApps = staticCompositionLocalOf<BobApps> { NoBobApps }
