package `fun`.openbob.box.audio

/**
 * The micro_speech audio frontend (native, src/main/cpp): 16 kHz PCM16 in, one 40-bin int8 feature
 * slice per 10 ms out, quantised exactly as the Waveshare firmware feeds microWakeWord.
 */
class WakeFrontend : AutoCloseable {
    private var handle = nativeCreate()
    private val out = ByteArray(FEATURES * 64)

    val ready: Boolean get() = handle != 0L

    /** Feeds [count] samples and calls [onSlice] with each completed 40-byte slice (reused buffer). */
    fun process(pcm: ShortArray, count: Int, onSlice: (ByteArray, Int) -> Unit) {
        if (handle == 0L) return
        val slices = nativeProcess(handle, pcm, count, out)
        for (i in 0 until slices) onSlice(out, i * FEATURES)
    }

    override fun close() {
        if (handle != 0L) nativeDestroy(handle)
        handle = 0
    }

    companion object {
        const val FEATURES = 40

        init {
            System.loadLibrary("bobwake")
        }

        @JvmStatic private external fun nativeCreate(): Long
        @JvmStatic private external fun nativeDestroy(handle: Long)
        @JvmStatic private external fun nativeProcess(handle: Long, pcm: ShortArray, count: Int, out: ByteArray): Int
    }
}
