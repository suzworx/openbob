package `fun`.openbob.box.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import kotlin.math.PI
import kotlin.math.sin

/**
 * A short cue made once from [notes] (Hz to seconds), played on [usage]'s stream: by default the "I'm listening" cue after
 * the wake word, two soft rising notes, ~0.2 s; [TICK] is quick settings' volume tick.
 */
class Chime(notes: List<Pair<Double, Double>> = WAKE, private val usage: Int = AudioAttributes.USAGE_ASSISTANCE_SONIFICATION) {
    private val pcm: ShortArray = run {
        val out = ArrayList<Short>()
        for ((freq, seconds) in notes) {
            val n = (RATE * seconds).toInt()
            for (i in 0 until n) {
                val env = minOf(1.0, i / (RATE * 0.008)) * minOf(1.0, (n - i) / (RATE * 0.04))
                out += (sin(2 * PI * freq * i / RATE) * env * 0.35 * Short.MAX_VALUE).toInt().toShort()
            }
        }
        out.toShortArray()
    }

    fun play() = play(pcm, usage)

    companion object {
        /** Plays [pcm] (24 kHz, 16-bit mono) once on [usage]'s stream, then lets the track go: every short cue's one path. */
        fun play(pcm: ShortArray, usage: Int) {
            val track = AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(usage)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(pcm.size * 2)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
            // A cue must never crash the shell: play() throws unless the track took its data. A MODE_STATIC track is
            // STATE_NO_STATIC_DATA until write() succeeds (Robolectric's sandbox never runs the native write), so the
            // check belongs after the write, not before it.
            val wrote = track.write(pcm, 0, pcm.size)
            if (wrote != pcm.size || track.state != AudioTrack.STATE_INITIALIZED) {
                track.release()
                return
            }
            track.setNotificationMarkerPosition(pcm.size)
            track.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
                override fun onMarkerReached(t: AudioTrack) = t.release()
                override fun onPeriodicNotification(t: AudioTrack) = Unit
            })
            track.play()
        }

        private const val RATE = 24_000
        /** E5 then B5. */
        val WAKE = listOf(659.25 to 0.09, 987.77 to 0.12)
        /** One soft, short E6: the volume tick (plan section 5), under 50 ms. */
        val TICK = listOf(1318.51 to 0.04)
    }
}
