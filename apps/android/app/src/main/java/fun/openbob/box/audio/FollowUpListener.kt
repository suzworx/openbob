package `fun`.openbob.box.audio

import `fun`.openbob.box.FollowUp
import `fun`.openbob.box.wire.Olx2

/**
 * The follow-up window's ear, on the audio thread. Audio that began before [listenAtMs] (the guard after Bob's last
 * word) is never heard; after it every 32 ms frame goes to an [Endpointer], and [FollowUp.decide] turns its speech
 * start, or the deadline [untilMs], into the window's one outcome. Nothing leaves the device from here.
 */
class FollowUpListener(private val listenAtMs: Long, private val untilMs: Long) {
    private val endpointer = Endpointer()
    private val frame = ShortArray(Endpointer.FRAME_SAMPLES)
    private var framePos = 0
    private var speech = false
    private var decided = false

    /**
     * Once speech opened the turn: the audio it takes from before now, its onset run and [FollowUp.PREROLL_MS] before
     * that, never reaching back past [listenAtMs].
     */
    var prerollMs = 0
        private set

    /** Past the guard: what the mic hears now is the person, not Bob's last word. */
    @Volatile var hearing = false
        private set

    /** [count] samples that arrived at [nowMs]: the window's outcome, once; NONE before and after it. */
    fun push(pcm: ShortArray, count: Int, nowMs: Long): FollowUp.Decision {
        if (decided) return FollowUp.Decision.NONE
        if (nowMs - count * 1000L / Olx2.SAMPLE_RATE_HZ >= listenAtMs) {
            hearing = true
            for (i in 0 until count) {
                frame[framePos++] = pcm[i]
                if (framePos < frame.size) continue
                framePos = 0
                if (endpointer.process(frame) == Endpointer.Result.SPEECH_STARTED) {
                    speech = true
                    prerollMs = minOf(endpointer.speechMs + FollowUp.PREROLL_MS, (nowMs - listenAtMs).toInt())
                    break
                }
            }
        }
        val decision = FollowUp.decide(untilMs, nowMs, speech, endpointer.voicedRun)
        if (decision != FollowUp.Decision.NONE) decided = true
        return decision
    }
}
