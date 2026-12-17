package `fun`.openbob.box.access

import android.media.AudioManager

/**
 * What the box tells the controller about the app in front of it (D24): only which app is in front and whether a call is
 * up. The package is never logged, stored or sent anywhere; the call state is coarse on purpose.
 */
enum class CoarseSignal {
    /** Bob's own screen, or no window state has arrived yet. */
    NONE,

    /** Another app is in front. */
    APP,

    /** A call is up, whatever is in front. */
    CALL,
}

/** The one rule from the foreground package and the audio mode to [CoarseSignal]. Pure, so no Android is needed. */
object CoarseSignals {
    /**
     * [CoarseSignal.NONE] while Bob owns the screen (or no window state has arrived), [CoarseSignal.APP] while another app
     * is in front, and [CoarseSignal.CALL] while the audio mode is a call. A call wins over whatever is in front, so a
     * call's own screen is never mistaken for an ordinary app.
     */
    fun of(foreground: String?, own: String, audioMode: Int): CoarseSignal = when {
        isCallMode(audioMode) -> CoarseSignal.CALL
        foreground != null && foreground != own -> CoarseSignal.APP
        else -> CoarseSignal.NONE
    }

    /**
     * Whether [audioMode] is a call (Meta's calls are VoIP: [AudioManager.MODE_IN_COMMUNICATION]; a carrier call is
     * [AudioManager.MODE_IN_CALL]). Used both by the service and by Bob's own process at startup, so the seed and the
     * signal can never disagree.
     */
    fun isCallMode(audioMode: Int): Boolean =
        audioMode == AudioManager.MODE_IN_CALL || audioMode == AudioManager.MODE_IN_COMMUNICATION
}

/**
 * The controller's rule for a signal: what it means, or null while the service has not connected at least once. A null
 * is never forwarded, so a saved Call scene and its do not disturb survive a restart until a real signal says otherwise.
 */
object CallSignals {
    fun active(signal: CoarseSignal?): Boolean? = signal?.let { it == CoarseSignal.CALL }
}
