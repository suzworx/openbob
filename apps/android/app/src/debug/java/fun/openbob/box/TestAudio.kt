package `fun`.openbob.box

import android.util.Log
import `fun`.openbob.box.wire.Olx2
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Debug builds only: a clip played into Bob's one mic stream in the room's place ([MicFeed], [Ears.heard]), so a spoken
 * check (converse.mjs --inject) needs no speaker in the room. The stream's own chunks pace it, so it is heard in real
 * time, and only while the mic is open: mic off drops it, as it drops the room. [play] from the main thread, [fill] from the
 * audio thread.
 */
class TestAudio : MicFeed {
    private var clip = ShortArray(0)
    private var at = 0

    /** Plays [samples] (16 kHz mono) from the stream's next chunk, in place of any clip still playing. */
    @Synchronized fun play(samples: ShortArray) {
        clip = samples
        at = 0
    }

    @Synchronized override fun fill(pcm: ShortArray, count: Int): Boolean {
        if (at >= clip.size) return false
        val n = minOf(count, clip.size - at)
        clip.copyInto(pcm, 0, at, at + n)
        at += n
        return true
    }

    @Synchronized override fun drop() {
        if (at < clip.size) Log.i(TAG, "debug hear dropped ms=${(clip.size - at) * 1000L / Olx2.SAMPLE_RATE_HZ} (mic off)")
        clip = ShortArray(0)
        at = 0
    }

    companion object {
        private const val TAG = "BobBox"

        /** The one feed DebugDriver plays into ([DebugBus.mic]). */
        val box = TestAudio()

        /** A WAV's samples when it is 16 kHz mono PCM16 (the stream's own format), else null. */
        fun pcm(wav: ByteArray): ShortArray? {
            val b = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
            fun id(at: Int) = String(wav, at, 4, Charsets.US_ASCII)
            if (wav.size < 12 || id(0) != "RIFF" || id(8) != "WAVE") return null
            var format = false
            var at = 12
            while (at + 8 <= wav.size) {
                val len = b.getInt(at + 4)
                val body = at + 8
                if (len < 0 || body + len > wav.size) return null
                when (id(at)) {
                    "fmt " -> format = len >= 16 && b.getShort(body).toInt() == 1 && b.getShort(body + 2).toInt() == 1 &&
                        b.getInt(body + 4) == Olx2.SAMPLE_RATE_HZ && b.getShort(body + 14).toInt() == 16
                    "data" -> {
                        if (!format) return null
                        return ShortArray(len / 2) { b.getShort(body + 2 * it) }
                    }
                }
                at = body + len + (len and 1)
            }
            return null
        }
    }
}
