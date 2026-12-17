package `fun`.openbob.box

import android.content.Context
import android.media.AudioManager

/**
 * Whether a call is up: the audio mode is not normal (Meta's calls are VoIP on API 29, so the mode is the only signal a
 * HOME app gets). [Reclaim] and the Back to Bob button ([BackToBobOverlay]) both stay off a call.
 */
object CallState {
    fun inCall(context: Context): Boolean =
        context.getSystemService(AudioManager::class.java)?.mode?.let { it != AudioManager.MODE_NORMAL } == true
}
