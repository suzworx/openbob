package `fun`.openbob.box.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * A timer or alarm ringing: the other Bob boxes' cabin chime (apps/cardputer/include/ring_policy.h, "classic"), soft
 * sines with a bell's tail, looped until [stop] on Bob's own voice stream, so the person's volume and mute are its volume
 * and mute. Each note falls on RingDance's beat and the cycle ends quiet, so the wake word is heard between rings.
 */
class RingTone {
    private var track: AudioTrack? = null
    private val timer by lazy { pcm(alarm = false) }
    private val alarm by lazy { pcm(alarm = true) }

    /** Rings at once, an [alarm]'s notes going up, until [stop]; one already ringing is replaced. */
    fun start(alarm: Boolean) {
        stop()
        val pcm = if (alarm) this.alarm else timer
        track = try {
            AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                .setBufferSizeInBytes(pcm.size * 2)
                .setTransferMode(AudioTrack.MODE_STATIC)
                .build()
                .also {
                    it.write(pcm, 0, pcm.size)
                    // Refused, it would ring one cycle and fall quiet while the card and the dance go on.
                    if (it.setLoopPoints(0, pcm.size, -1) != AudioTrack.SUCCESS) Log.w(TAG, "ring loop refused")
                    it.play()
                }
        } catch (e: Exception) {
            // The card and the dance still ring.
            Log.w(TAG, "ring sound failed: ${e.javaClass.simpleName}")
            null
        }
    }

    fun stop() {
        val t = track ?: return
        track = null
        try { t.pause() } catch (_: Exception) {}
        t.release()
    }

    companion object {
        private const val TAG = "BobBox"
        const val RATE = 24_000
        /** One note every three of RingDance's 400 ms beats (BobDirector.BEAT_MS): the ring and his dance agree. */
        const val NOTE_MS = 1_200
        /** Three notes, then quiet to the end of the cycle (the other boxes' 5.2 s, on the beat). */
        const val PERIOD_MS = 6_000
        /** The timer's cabin pair going down (D5 B4 D5); the alarm's going up. */
        private val TIMER_HZ = intArrayOf(587, 494, 587)
        private val ALARM_HZ = intArrayOf(494, 587, 494)
        /** One note and its envelope: the cabin recipe of apps/cardputer/scripts/earcons_wave.py. */
        private const val NOTE_LEN_S = 1.05
        private const val ATTACK_S = 0.008
        private const val TAIL_S = 0.27
        private const val RELEASE_S = 0.08
        /** As loud as the wake chime ([Chime]); the person's volume does the rest. */
        private const val LEVEL = 0.35

        /** One cycle of the ring, [PERIOD_MS] long, at [RATE]: it loops without a click (it starts and ends at 0). */
        fun pcm(alarm: Boolean): ShortArray {
            val out = ShortArray(PERIOD_MS * RATE / 1000)
            val n = (NOTE_LEN_S * RATE).toInt()
            for ((k, hz) in (if (alarm) ALARM_HZ else TIMER_HZ).withIndex()) {
                val at = k * NOTE_MS * RATE / 1000
                for (i in 0 until n) {
                    val t = i.toDouble() / RATE
                    val attack = sin(min(1.0, t / ATTACK_S) * PI / 2).pow(2)
                    val release = min(1.0, (n - 1 - i) / (RATE * RELEASE_S))
                    out[at + i] = (LEVEL * Short.MAX_VALUE * attack * exp(-t / TAIL_S) * release * sin(2 * PI * hz * t)).roundToInt().toShort()
                }
            }
            return out
        }
    }
}
