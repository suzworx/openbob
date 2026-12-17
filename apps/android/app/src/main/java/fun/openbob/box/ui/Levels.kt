package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.BobDirector.Companion.NEVER

/**
 * The live levels Bob follows, each frame: the voice he hears ([mic]) and his own ([voice], and [voiceSlow] for its
 * stressed beats) on attack-release envelopes, and what he reads in them: the speaker's pauses ([pauseNodAt], a small
 * nod at each) and the stressed beats of his own voice ([onsetAt], counted in [onsets]).
 */
internal class Levels {
    var mic = 0f
        private set
    var voice = 0f
        private set
    private var voiceSlow = 0f
    private var loudSince = NEVER
    private var quietSince = NEVER
    var pauseNodAt = NEVER
        private set
    var onsetAt = NEVER
        private set
    var onsets = 0
        private set

    /** The levels [micLevel] and [speakLevel] (0..1) at [t], [dt] ms after the last frame (below 0 for the first), in [act]. */
    fun follow(t: Long, dt: Long, micLevel: Float, speakLevel: Float, act: Act) {
        val m = micLevel.coerceIn(0f, 1f)
        val s = speakLevel.coerceIn(0f, 1f)
        if (dt < 0) {
            mic = m; voice = s; voiceSlow = s
        } else {
            mic = envelope(mic, m, dt, 30f, 200f)
            voice = envelope(voice, s, dt, 30f, 120f)
            voiceSlow = envelope(voiceSlow, s, dt, 250f, 250f)
        }
        // He follows the speaker: a small nod at each of the person's pauses, once the level he is given has stayed under
        // the floor for [PAUSE_MS] after at least [SPOKEN_MS] of speech, at most one every [PAUSE_NOD_EVERY_MS].
        if (act == Act.LISTENING) {
            if (m > 0.25f) {
                if (loudSince == NEVER) loudSince = t
                quietSince = NEVER
            } else if (m < PAUSE_FLOOR && loudSince != NEVER) {
                if (quietSince == NEVER) quietSince = t
                if (t - quietSince >= PAUSE_MS && quietSince - loudSince >= SPOKEN_MS) {
                    // A pause after a sentence: a small nod now, or none if one came too lately (never a late one).
                    if (t - pauseNodAt >= PAUSE_NOD_EVERY_MS) pauseNodAt = t
                    loudSince = NEVER
                }
            }
        } else {
            loudSince = NEVER
            quietSince = NEVER
        }
        // A stressed beat in his own voice: a quick rise over the slower envelope (at most every 280 ms).
        if (act == Act.SPEAKING && voice - voiceSlow > 0.18f && t - onsetAt >= 280) {
            onsetAt = t
            onsets++
        }
    }

    companion object {
        /**
         * Following the speaker: a small nod once the mic level has stayed under [PAUSE_FLOOR] for [PAUSE_MS] after at
         * least [SPOKEN_MS] of speech, at most one every [PAUSE_NOD_EVERY_MS].
         */
        const val PAUSE_FLOOR = 0.12f
        const val PAUSE_MS = 350L
        const val SPOKEN_MS = 600L
        const val PAUSE_NOD_EVERY_MS = 2_500L
    }
}
