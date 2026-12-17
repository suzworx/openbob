package `fun`.openbob.box

import android.graphics.Bitmap

/**
 * What the screen reads besides the model: the battery, the wake phrase, night calm and the blank screen. Never Bob's
 * levels: they change every few ms and go to [BoxController.visuals] only, read in his draw, so nothing recomposes.
 */
data class Live(
    val batteryPct: Int? = null,
    val charging: Boolean = false,
    val wakePhrase: String? = null,
    /** The local epoch day of the last tap on Bob that talked, or null: the Hands-free hint names the tap until then (ui.wakeInvite). */
    val tappedDay: Long? = null,
    /** The room, from the light sensor; null when there is none (Bob OS's night then goes by its schedule alone). */
    val dark: Boolean? = null,
    /** The light sensor's last reading, in lux; null with no sensor (the walk-up's light jump, row 3.3). A number only. */
    val lux: Float? = null,
    /** Bob OS's night ([fun.openbob.box.os.OsModel.nightNow]: the schedule or a dark room): the calm comes only then. */
    val night: Boolean = false,
    /** [NightCalm.calm]: the backlight is down to a glow. */
    val calm: Boolean = false,
    /** [NightCalm.idle]: at Ready and untouched for a minute, so do not disturb may dim the home. */
    val idle: Boolean = false,
    /** The screen's brightness a person set in quick settings, 0..100; null is the system's own. */
    val brightness: Int? = null,
    /** The selfie just taken, for its preview. */
    val selfiePhoto: Bitmap? = null,
    /** The picture on screen ([BoxModel.picture]), by its id, once its bytes are decoded. */
    val picture: PictureImage? = null,
    /**
     * Black now ([BoxModel.dark]): screen off from the companion app (the control channel), the backlight at its lowest,
     * still listening; a voice turn lights it until the turn and its follow-up window end.
     */
    val blank: Boolean = false,
    /** A verified Bob update waits for a tap (the control service's Updater), or null. */
    val update: UpdatePrompt? = null,
    /** Bob's microphone stream is open (the one always-on stream runs): what the privacy dot shows ([sensed]), never a guess. */
    val micOn: Boolean = false,
    /** Bob's camera session is open (the selfie's, from the moment it is asked to open until it is released). */
    val cameraOn: Boolean = false,
    /** The box has a network with a way to the internet (the strip's Wi-Fi glyph). */
    val online: Boolean = true,
    /** Settings' Night calm switch: off, Bob never dims to the night's glow. */
    val nightCalm: Boolean = true,
    /**
     * When a loud chunk last came in while the mic stream was open (the walk-up's voice signal, row 3.3): 0 once it
     * closes. A number only, like [lux]: never audio and never a word.
     */
    val speechAt: Long = 0L,
    /**
     * When the ambient feed or its photo cache last changed (row 2.1), 0 before the first read: the shell builds the
     * slideshow's slides on it. A number only; the feed's own copy and the cache hold the content.
     */
    val ambientAt: Long = 0L,
)

/**
 * What opens and closes Bob's microphone stream and his camera session. The privacy dot shows exactly these ([sensed]):
 * whether Bob's own stream and camera session are open, not the Portal's hardware switch (which he cannot read).
 */
enum class Sensing {
    /** The always-on stream started. */
    MIC_OPENED,
    /** It failed to open: no mic. */
    MIC_UNAVAILABLE,
    /** The screen stopped: the stream is closed. */
    MIC_CLOSED,
    /** The selfie asked the camera to open: on from here, never later than the camera itself. */
    CAMERA_OPENING,
    /** It never opened. */
    CAMERA_FAILED,
    /** The shot releases it. */
    CAMERA_SHOT,
    /** The selfie ended, however it ended. */
    CAMERA_RELEASED,
}

fun Live.sensed(s: Sensing): Live = when (s) {
    Sensing.MIC_OPENED -> copy(micOn = true)
    Sensing.MIC_UNAVAILABLE, Sensing.MIC_CLOSED -> copy(micOn = false)
    Sensing.CAMERA_OPENING -> copy(cameraOn = true)
    Sensing.CAMERA_FAILED, Sensing.CAMERA_SHOT, Sensing.CAMERA_RELEASED -> copy(cameraOn = false)
}
