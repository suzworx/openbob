package `fun`.openbob.box.audio

/**
 * ESPHome's microWakeWord decision, as the Waveshare firmware runs it (apps/cardputer/include/wake_models.h):
 * a sliding window of the model's uint8 probabilities fires when its sum passes cutoff x size, then
 * clears and waits out a cooldown of 102 frontend slices (rounded up to whole invokes). The same
 * cooldown runs at start so the frontend's noise and gain estimates settle first.
 */
class WakeDetector(private val cutoff: Int, size: Int, stride: Int) {
    private val window = IntArray(size)
    private var pos = 0
    private val cooldownInvokes = if (stride > 0) (102 + stride - 1) / stride else 0
    private var cooldown = cooldownInvokes

    /** The highest probability since the last [takePeak], for tuning logs. */
    private var peak = 0

    /** The last fire's window mean, rounded up (0..255): a window fires when this passes the cutoff. */
    var score = 0
        private set

    /**
     * One model output (0..255); true when the wake word is heard. While Bob speaks ([strict]) only a window past the
     * stricter [Barge.cutoff] fires, so one past only the cutoff at rest is neither taken nor cleared on its way there.
     */
    fun push(probability: Int, strict: Boolean = false): Boolean {
        window[pos] = probability
        pos = (pos + 1) % window.size
        if (probability > peak) peak = probability
        if (cooldown > 0) {
            cooldown -= 1
            return false
        }
        val sum = window.sum()
        if (sum > (if (strict) Barge.cutoff(cutoff) else cutoff) * window.size) {
            score = (sum + window.size - 1) / window.size
            window.fill(0)
            cooldown = cooldownInvokes
            return true
        }
        return false
    }

    fun takePeak(): Int = peak.also { peak = 0 }

    /** As at start: an empty window and the start's cooldown, so nothing heard before (the mic closed) can fire it. */
    fun reset() {
        window.fill(0)
        pos = 0
        cooldown = cooldownInvokes
        peak = 0
    }
}
