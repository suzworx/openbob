package `fun`.openbob.box.audio

import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Where speech starts and stops, from each 32 ms frame's loudness: a port of the iPhone app's
 * VoiceEndpointer (apps/ios/BobKit/Sources/BobKit/VoiceEndpointing.swift), with the web's
 * conversation-mode timings. A floor that learns the room keeps a fan or hum from counting as speech.
 * The server's end_of_turn usually closes the turn first; this is the fallback and the no-speech guard.
 */
class Endpointer(
    minSpeechMs: Int = 250,
    silenceMs: Int = 900,
    maxUtteranceMs: Int = 30_000,
    noSpeechMs: Int = 8_000,
) {
    enum class Result { NONE, SPEECH_STARTED, SPEECH_ENDED, NO_SPEECH }

    private val minSpeechFrames = frames(minSpeechMs)
    private val silenceFrames = frames(silenceMs)
    private val maxFrames = frames(maxUtteranceMs)
    private val noSpeechFrames = frames(noSpeechMs)

    private var floor = 0.002f
    private var candidateFrames = 0
    private var candidateGap = 0
    private var speaking = false
    private var heardSpeech = false
    private var speechFrames = 0
    private var quietFrames = 0
    private var totalFrames = 0

    /** The latest frame's loudness, 0..1, for the speaking edge light. */
    var level = 0f
        private set

    /** Voiced frames are running but are not speech yet (the follow-up window waits for them at its deadline). */
    val voicedRun: Boolean get() = !speaking && candidateFrames > 0

    /** How long the speech has run, from its first voiced frame; at [Result.SPEECH_STARTED], the run that started it. */
    val speechMs: Int get() = speechFrames * FRAME_MS

    private val startLevel: Float get() = max(MINIMUM_LEVEL, floor * ABOVE_FLOOR)

    /** One frame of [FRAME_SAMPLES] samples. */
    fun process(frame: ShortArray): Result = processLevel(rms(frame))

    fun processLevel(level: Float): Result {
        this.level = level
        totalFrames += 1
        if (speaking) return continueSpeech(level)
        if (level >= startLevel || (candidateFrames > 0 && level >= startLevel * KEEP_GOING)) {
            candidateFrames += 1
            candidateGap = 0
            if (candidateFrames >= minSpeechFrames) {
                speaking = true
                heardSpeech = true
                speechFrames = candidateFrames
                quietFrames = 0
                candidateFrames = 0
                return Result.SPEECH_STARTED
            }
            return Result.NONE
        }
        if (candidateFrames > 0) {
            candidateGap += 1
            if (candidateGap <= CANDIDATE_GAP_FRAMES) {
                candidateFrames += 1
                return Result.NONE
            }
            candidateFrames = 0
            candidateGap = 0
        }
        floor += (level - floor) * (if (level > floor) FLOOR_RISE else FLOOR_FALL)
        if (!heardSpeech && totalFrames >= noSpeechFrames) return Result.NO_SPEECH
        return Result.NONE
    }

    private fun continueSpeech(level: Float): Result {
        speechFrames += 1
        quietFrames = if (level >= startLevel * KEEP_GOING) 0 else quietFrames + 1
        if (quietFrames < silenceFrames && speechFrames < maxFrames) return Result.NONE
        speaking = false
        speechFrames = 0
        quietFrames = 0
        return Result.SPEECH_ENDED
    }

    companion object {
        const val FRAME_SAMPLES = 512
        const val FRAME_MS = 32
        private const val MINIMUM_LEVEL = 0.012f
        private const val ABOVE_FLOOR = 3f
        private const val KEEP_GOING = 0.8f
        private const val CANDIDATE_GAP_FRAMES = 2
        private const val FLOOR_RISE = 0.05f
        private const val FLOOR_FALL = 0.3f

        private fun frames(ms: Int): Int = ceil(ms.toDouble() / FRAME_MS).toInt()

        /** The RMS of the first [count] samples, 0..1 of full scale. */
        fun rms(frame: ShortArray, count: Int = frame.size): Float {
            if (count <= 0) return 0f
            var sum = 0.0
            for (i in 0 until count) {
                val v = frame[i] / 32768.0
                sum += v * v
            }
            return sqrt(sum / count).toFloat()
        }
    }
}
