package `fun`.openbob.box.audio

import android.content.Context
import android.util.Log
import org.tensorflow.lite.Interpreter
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * The wake word: frontend slices into a streaming microWakeWord model, its probabilities into
 * [WakeDetector]. Uses "Hey Bob" when the build carries it (a git-ignored private model, see
 * docs/cardputer/hey-bob-model-inspection.md), else the Apache-2.0 "Alexa" model, with each model's
 * cutoff and window from its JSON as the firmware has them.
 */
class WakeWord private constructor(
    private val interpreter: Interpreter,
    val phrase: String,
    /** The model's own cutoff (or the debug override); over Bob's voice the detector takes a stricter one ([WakeDetector.push]). */
    val cutoff: Int,
    window: Int,
) : AutoCloseable {
    private val frontend = WakeFrontend()
    private val stride: Int
    private val input: ByteBuffer
    private val output = ByteBuffer.allocateDirect(1).order(ByteOrder.nativeOrder())
    private val detector: WakeDetector
    private var slice = 0

    init {
        val shape = interpreter.getInputTensor(0).shape() // [1, stride, 40]
        stride = shape[1]
        input = ByteBuffer.allocateDirect(stride * WakeFrontend.FEATURES).order(ByteOrder.nativeOrder())
        detector = WakeDetector(cutoff, window, stride)
    }

    val ready: Boolean get() = frontend.ready

    /** Feeds 16 kHz PCM16; true when the wake word was heard in it, past the stricter cutoff while Bob speaks ([strict]). */
    fun push(pcm: ShortArray, count: Int, strict: Boolean = false): Boolean {
        var heard = false
        frontend.process(pcm, count) { features, offset ->
            input.position(slice * WakeFrontend.FEATURES)
            input.put(features, offset, WakeFrontend.FEATURES)
            if (++slice >= stride) {
                slice = 0
                input.rewind()
                output.rewind()
                interpreter.run(input, output)
                if (detector.push(output.get(0).toInt() and 0xff, strict)) heard = true
            }
        }
        return heard
    }

    /** How surely the last wake was heard: its window's mean probability, rounded up ([WakeDetector.score]). */
    val score: Int get() = detector.score

    fun takePeak(): Int = detector.takePeak()

    /** Forgets what it heard (the mic closed): the model's stream state, the half-filled slice and the detector's window. */
    fun reset() {
        slice = 0
        runCatching { interpreter.resetVariableTensors() }
        detector.reset()
    }

    override fun close() {
        frontend.close()
        interpreter.close()
    }

    companion object {
        private const val TAG = "BobBox"

        private data class Spec(val asset: String, val phrase: String, val cutoff: Int, val window: Int)

        // probability_cutoff x 255, floored; sliding_window_size (wake_models.h).
        private val MODELS = listOf(
            Spec("wake/hey_bob.tflite", "Hey Bob", 247, 5),
            Spec("wake/alexa.tflite", "Alexa", 229, 5),
        )

        /** [cutoffOverride] (debug builds: --ei wake_cutoff N) replaces the model's cutoff for tuning. */
        fun load(context: Context, cutoffOverride: Int? = null): WakeWord? {
            for (spec in MODELS) {
                val bytes = try {
                    context.assets.open(spec.asset).use { it.readBytes() }
                } catch (_: Exception) {
                    continue
                }
                return try {
                    val model = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder()).put(bytes).also { it.rewind() }
                    val cutoff = cutoffOverride ?: spec.cutoff
                    WakeWord(Interpreter(model, Interpreter.Options().setNumThreads(1)), spec.phrase, cutoff, spec.window)
                        .also { Log.i(TAG, "wake word ${spec.phrase} cutoff=$cutoff ready=${it.ready}") }
                } catch (e: Exception) {
                    Log.w(TAG, "wake model ${spec.phrase} failed: ${e.javaClass.simpleName}")
                    null
                }
            }
            Log.i(TAG, "no wake model in this build")
            return null
        }
    }
}
