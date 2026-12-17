package `fun`.openbob.box.audio

/**
 * Barge-in (row 30), pure: the Waveshare's apps/cardputer/include/barge_policy.h value for value. While Bob speaks
 * (fun.openbob.box.BoxMachine.bargeable) the wake word listens on over his voice, which the mic's echo canceller takes out
 * only partly if at all, and a false barge cuts him off mid-sentence, so its cutoff rises by half the headroom left below
 * the model's max.
 */
object Barge {
    /** The model's probability is a uint8, so no window can pass a higher cutoff. */
    const val PROBABILITY_MAX = 255

    /** The cutoff over Bob's voice for a model whose own is [readyCutoff]: Hey Bob 247 -> 251, Alexa 229 -> 242. */
    fun cutoff(readyCutoff: Int): Int =
        if (readyCutoff >= PROBABILITY_MAX) PROBABILITY_MAX else readyCutoff + (PROBABILITY_MAX - readyCutoff) / 2
}
