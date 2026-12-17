package `fun`.openbob.box.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.util.Log
import `fun`.openbob.box.wire.Olx2

/**
 * The one microphone stream: 16 kHz mono PCM16 in 10 ms chunks, always on while the box runs, so the
 * wake word can listen and a turn can start from audio already heard. Nothing leaves the device
 * unless a turn is capturing.
 */
class AudioIn(private val source: Int, private val onChunk: (ShortArray, Int) -> Unit) {
    @Volatile private var running = false
    private var thread: Thread? = null

    /**
     * The platform's echo canceller on this stream, which takes Bob's own voice out of what the wake word hears while he
     * speaks (row 30): "attached" when it runs on it, "available" when the platform has one that did not attach, "none"
     * without one. Set by [start].
     */
    var aec = "none"
        private set

    @SuppressLint("MissingPermission") // MainActivity holds RECORD_AUDIO before the controller starts.
    fun start(): Boolean {
        val minBuf = AudioRecord.getMinBufferSize(Olx2.SAMPLE_RATE_HZ, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val record = try {
            AudioRecord(source, Olx2.SAMPLE_RATE_HZ, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minBuf, 16_000))
        } catch (e: Exception) {
            Log.w(TAG, "mic open failed: ${e.javaClass.simpleName}")
            return false
        }
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return false
        }
        val effects = ArrayList<AudioEffect>()
        aec = echoCanceller(record.audioSessionId, effects)
        if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(record.audioSessionId)?.also { it.enabled = true; effects += it }
        if (AutomaticGainControl.isAvailable()) AutomaticGainControl.create(record.audioSessionId)?.also { it.enabled = true; effects += it }
        running = true
        record.startRecording()
        thread = Thread({
            val chunk = ShortArray(CHUNK_SAMPLES)
            try {
                while (running) {
                    val n = record.read(chunk, 0, chunk.size)
                    if (n > 0) onChunk(chunk, n)
                }
            } finally {
                try { record.stop() } catch (_: IllegalStateException) {}
                record.release()
                effects.forEach { it.release() }
            }
        }, "bob-audio-in").also { it.start() }
        Log.i(TAG, "mic on source=$source effects=${effects.size} aec=$aec")
        return true
    }

    fun stop() {
        running = false
        thread?.join(500)
        thread = null
    }

    /** The platform's echo canceller on [session], enabled and kept in [effects] when it attaches: [aec]'s value. */
    private fun echoCanceller(session: Int, effects: MutableList<AudioEffect>): String {
        if (!AcousticEchoCanceler.isAvailable()) return "none"
        val canceller = AcousticEchoCanceler.create(session) ?: return "available"
        if (canceller.setEnabled(true) != AudioEffect.SUCCESS) return "available".also { canceller.release() }
        effects += canceller
        return "attached"
    }

    companion object {
        private const val TAG = "BobBox"
        const val CHUNK_SAMPLES = 160 // 10 ms

        /**
         * The plain mic. Measured on a Portal Go 2026-11-25 (Mac speaker, same phrase): MIC and UNPROCESSED were
         * heard every time and the server's end_of_turn closed the turn at ~3.5 s; VOICE_COMMUNICATION heard nothing
         * on the first turns after launch while its echo canceller and gain control settled.
         */
        const val DEFAULT_SOURCE = MediaRecorder.AudioSource.MIC
    }
}
