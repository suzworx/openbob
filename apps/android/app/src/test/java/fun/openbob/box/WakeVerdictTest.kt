package `fun`.openbob.box

import `fun`.openbob.box.audio.Endpointer
import `fun`.openbob.box.audio.WakeVerdict
import `fun`.openbob.box.audio.WakeVerdict.Reason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale
import kotlin.math.roundToInt

/**
 * The second stage's verdict. On a Portal Go (2026-11-27, volume 22) four genuine "Hey Bob" were logged as a bare
 * `verified=false`, so nothing said what the recogniser heard or how loud the window was. Each check now says why, as a
 * code and numbers only (never a word: Bob logs hold no transcript). In a quiet room the decision is the one it
 * always was; in a noisy room a "bob" whose "hey" the noise took passes too (`masked`, measured in WakeNoiseEvalTest).
 */
class WakeVerdictTest {
    /** One word of Vosk's final result with words on: confidence, then its start and end in seconds. */
    private data class W(val word: String, val conf: Double = 1.0, val start: Double = 0.0, val end: Double = 0.0)

    /** Vosk's final result as the recogniser prints it (setWords(true)). */
    private fun vosk(vararg words: W): String {
        if (words.isEmpty()) return "{\n  \"text\" : \"\"\n}"
        val result = words.joinToString(", ") {
            String.format(Locale.ROOT, "{\n      \"conf\" : %.6f,\n      \"end\" : %.6f,\n      \"start\" : %.6f,\n      \"word\" : \"%s\"\n    }",
                it.conf, it.end, it.start, it.word)
        }
        return "{\n  \"result\" : [$result],\n  \"text\" : \"${words.joinToString(" ") { it.word }}\"\n}"
    }

    private fun reason(text: String): Reason = Reason.of(text.split(' ').filter { it.isNotEmpty() })

    /** 1.6 s, the verifier's window, silent but for [loud] (a +-8192 square wave: RMS exactly 0.25) in frame 10. */
    private fun window(loud: Boolean = false): ShortArray = ShortArray(25_600).also { pcm ->
        if (loud) for (i in 0 until Endpointer.FRAME_SAMPLES) pcm[10 * Endpointer.FRAME_SAMPLES + i] = if (i % 2 == 0) 8192 else -8192
    }

    /**
     * A window like the Portal's: a square wave of RMS exactly [floor] everywhere and of [peak] in frame 10. The defaults
     * are the Portal's noisy room (2026-11-27, pink noise: floor 0.0101 under a peak of 0.1814, 25 dB).
     */
    private fun room(peak: Float = 0.1814f, floor: Float = 0.0101f): ShortArray {
        val quiet = (floor * 32_768).roundToInt()
        val loud = (peak * 32_768).roundToInt()
        return ShortArray(25_600) { i ->
            val a = if (i / Endpointer.FRAME_SAMPLES == 10) loud else quiet
            (if (i % 2 == 0) a else -a).toShort()
        }
    }

    /** The Portal's quiet room: the same peak over its 0.0011 floor (44 dB). */
    private fun quietRoom(): ShortArray = room(floor = 0.0011f)

    /** "hey" right before "bob" or "bobby", the rule from the start. */
    private fun oldRule(text: String): Boolean {
        val words = text.trim().lowercase().split(Regex("\\s+"))
        return words.windowed(2).any { it == listOf("hey", "bob") || it == listOf("hey", "bobby") }
    }

    /** Every decode of up to four words from the grammar: 7381 of them. */
    private fun allDecodes(): List<List<String>> {
        val vocabulary = listOf("hey", "bob", "rob", "bobby", "bowl", "bought", "a", "new", "[unk]")
        var decodes = listOf(emptyList<String>())
        var all = decodes
        repeat(4) {
            decodes = decodes.flatMap { d -> vocabulary.map { d + it } }
            all = all + decodes
        }
        return all
    }

    /**
     * The Portal's three rejections in that noisy room: stage one heard "Hey Bob" every time, and Vosk kept "bob" but
     * lost the "hey" (`no_hey`; the third heard two words, its first where the "hey" was). Noise, and the mic's noise
     * suppressor, take a "hey"'s breathy h first; what is left decodes as "a" or "new" (the grammar has them for "a new
     * bowl"), or as nothing. Offline the two-word kind was mostly "a bob".
     */
    @Test
    fun inANoisyRoomABobWhoseHeyTheNoiseTookStillWakes() {
        for ((json, pcm) in listOf(
            vosk(W("bob", 0.60, 1.161, 1.5)) to room(0.1814f, 0.0101f),
            vosk(W("bob", 1.00, 1.157, 1.5)) to room(0.1396f, 0.0069f),
            vosk(W("a", 0.65, 1.05, 1.17), W("bob", 0.56, 1.17, 1.53)) to room(0.1292f, 0.0070f),
            vosk(W("new", 0.60, 1.02, 1.17), W("bob", 0.86, 1.17, 1.5)) to room(),
            vosk(W("a", 0.81, 0.9, 1.0), W("new", 0.81, 1.0, 1.17), W("bobby", 1.0, 1.17, 1.5)) to room(),
        )) {
            val verdict = WakeVerdict.of(json, pcm)
            assertTrue(verdict.fields, verdict.ok)
            assertEquals(verdict.fields, "masked", verdict.reason.code)
        }
        assertEquals("reason=masked words=1 conf=0.60 span_ms=1161-1500 peak=0.1814 floor=0.0101 clip=0",
            WakeVerdict.of(vosk(W("bob", 0.60, 1.161, 1.5)), room()).fields)
    }

    /**
     * A "bob" Vosk is less sure of than not carries no wake on its own: offline, "Hey Google" through a noise suppressor
     * once came out "a bob" with "bob" at 0.38 (WakeNoiseEvalTest).
     */
    @Test
    fun aMaskedHeyNeedsABobMoreLikelyThanNot() {
        val unsure = WakeVerdict.of(vosk(W("a", 0.78, 0.93, 1.1), W("bob", 0.38, 1.1, 1.38)), room())
        assertFalse(unsure.fields, unsure.ok)
        assertEquals(Reason.NO_HEY, unsure.reason)
        assertTrue(WakeVerdict.of(vosk(W("a", 0.78, 0.93, 1.1), W("bob", 0.50, 1.1, 1.38)), room()).ok)
        assertFalse(WakeVerdict.of(vosk(W("bob", 0.49, 1.1, 1.38)), room()).ok)
        assertTrue("the phrase itself needs no such confidence", WakeVerdict.of(vosk(W("hey", 0.4), W("bob", 0.3)), room()).ok)
    }

    /** In a quiet room a "bob" without its "hey" is still turned away: nobody said "hey". */
    @Test
    fun inAQuietRoomABobWithoutHeyIsStillRejected() {
        for (words in listOf(listOf("bob"), listOf("a", "bob"), listOf("new", "bob"), listOf("bobby"))) {
            val verdict = WakeVerdict.of(vosk(*words.map { W(it) }.toTypedArray()), quietRoom())
            assertFalse(verdict.fields, verdict.ok)
            assertEquals(verdict.fields, Reason.NO_HEY, verdict.reason)
        }
    }

    /**
     * Noisy is a window whose loudest frame is at most 32 dB over its quietest: the Portal's noisy room logged 25-26 dB,
     * and its quiet room's 0.0011 floor sits over 40 dB under such peaks.
     */
    @Test
    fun noisyMeansThePhraseIsWithin32DbOfTheNoise() {
        val bob = vosk(W("bob", 0.9, 1.2, 1.5))
        assertTrue(WakeVerdict.of(bob, room(peak = 0.1814f, floor = 0.1814f / 39.4f)).ok) // 31.9 dB
        assertFalse(WakeVerdict.of(bob, room(peak = 0.1814f, floor = 0.1814f / 40.3f)).ok) // 32.1 dB
        assertFalse("a silent floor is no noise", WakeVerdict.of(bob, window(loud = true)).ok)
        assertFalse("nor is a silent window", WakeVerdict.of(bob, window()).ok)
    }

    /**
     * In a noisy room, over every decode of up to four words from the grammar, a verdict lets the wake through exactly
     * when the old rule does or "bob"/"bobby" ends it with nothing before it but "a"/"new". So "hey rob", "a new bowl",
     * "bought", "[unk] bob" ("Thanks Bob"), "bob [unk]" ("Bob is here") and "a rob" stay out.
     */
    @Test
    fun inANoisyRoomTheDecisionIsTheOldRuleOrAMaskedHey() {
        fun masked(d: List<String>) = d.isNotEmpty() && d.last() in setOf("bob", "bobby") && d.dropLast(1).all { it == "a" || it == "new" }
        val pcm = room()
        val all = allDecodes()
        assertEquals(7381, all.size)
        for (d in all) {
            val text = d.joinToString(" ")
            assertEquals("\"$text\"", oldRule(text) || masked(d), WakeVerdict.of(vosk(*d.map { W(it) }.toTypedArray()), pcm).ok)
        }
        for (text in listOf("hey rob", "a new bowl", "bought a new bowl", "rob", "bowl", "bought", "hey", "[unk] bob", "bob [unk]",
            "a rob", "new bowl", "hey [unk] bob", "hey a bob", "bob hey", "[unk] a bob", "a bob [unk]", "[unk]", "")) {
            val words = text.split(' ').filter { it.isNotEmpty() }
            assertFalse("\"$text\"", WakeVerdict.of(vosk(*words.map { W(it) }.toTypedArray()), pcm).ok)
        }
    }

    @Test
    fun aRejectionSaysWhichPartOfThePhraseWasMissing() {
        assertEquals(Reason.MATCH, reason("hey bob"))
        assertEquals(Reason.MATCH, reason("hey bobby"))
        assertEquals(Reason.MATCH, reason("[unk] hey bob [unk]"))
        assertEquals(Reason.EMPTY, reason(""))
        assertEquals(Reason.FILLER, reason("[unk]"))
        assertEquals(Reason.FILLER, reason("[unk] [unk]"))
        assertEquals(Reason.NO_HEY, reason("bob"))
        assertEquals(Reason.NO_HEY, reason("[unk] bob"))
        assertEquals(Reason.NO_HEY, reason("a bob"))
        assertEquals(Reason.NO_BOB, reason("hey"))
        assertEquals(Reason.NO_BOB, reason("hey rob"))
        assertEquals(Reason.NO_BOB, reason("hey [unk]"))
        assertEquals(Reason.APART, reason("hey [unk] bob"))
        assertEquals(Reason.APART, reason("bob hey"))
        assertEquals(Reason.DECOY, reason("a new bowl"))
        assertEquals(Reason.DECOY, reason("bought"))
        assertEquals(Reason.DECOY, reason("rob"))
        assertEquals(Reason.DECOY, reason("[unk] bowl"))
    }

    /**
     * Quiet rooms keep their false accepts where they were: over every decode of up to four words from the grammar (7381
     * of them), a verdict on a quiet window lets the wake through exactly when the old rule did ("hey" right before
     * "bob" or "bobby").
     */
    @Test
    fun theDecisionIsTheOldRuleForEveryDecodeOfTheGrammar() {
        val all = allDecodes()
        assertEquals(7381, all.size)
        for (pcm in listOf(ShortArray(Endpointer.FRAME_SAMPLES), quietRoom())) for (d in all) {
            val text = d.joinToString(" ")
            val verdict = WakeVerdict.of(vosk(*d.map { W(it) }.toTypedArray()), pcm)
            assertEquals("\"$text\"", oldRule(text), verdict.ok)
            assertEquals("\"$text\"", oldRule(text), Reason.of(d) == Reason.MATCH)
        }
    }

    @Test
    fun theGrammarsDecoysAndOtherSpeechAreStillRejected() {
        // The near-misses measured on the Portal, Vosk's catch-all (TV speech, "Alexa") and parts of the phrase.
        for (text in listOf("hey rob", "a new bowl", "bought a new bowl", "rob", "bowl", "bought", "hey", "bob", "[unk]",
            "[unk] [unk] [unk]", "a [unk]", "[unk] bob", "hey [unk] bob", "bob hey", "")) {
            val words = text.split(' ').filter { it.isNotEmpty() }
            assertFalse("\"$text\"", WakeVerdict.of(vosk(*words.map { W(it) }.toTypedArray()), window()).ok)
        }
    }

    @Test
    fun aRejectionLogsItsReasonConfidencesSpanAndLevels() {
        val json = vosk(W("[unk]", 0.55, 0.48, 0.87), W("bob", 0.98, 0.87, 1.35))
        val verdict = WakeVerdict.of(json, window(loud = true))
        assertFalse(verdict.ok)
        assertEquals(Reason.NO_HEY, verdict.reason)
        assertEquals("reason=no_hey words=2 conf=0.55/0.98 span_ms=480-1350 peak=0.2500 floor=0.0000 clip=0", verdict.fields)
    }

    @Test
    fun aRejectionAlsoLogsWhatTheBestPathSaid() {
        val verdict = WakeVerdict.of(vosk(W("bob", 0.97, 0.9, 1.3)), window(), best = Reason.MATCH)
        assertEquals("reason=no_hey words=1 conf=0.97 span_ms=900-1300 peak=0.0000 floor=0.0000 clip=0 best=match", verdict.fields)
    }

    @Test
    fun aMatchLogsItsScoresToo() {
        val verdict = WakeVerdict.of(vosk(W("hey", 1.0, 0.63, 0.9), W("bob", 0.93, 0.9, 1.26)), window(loud = true))
        assertTrue(verdict.ok)
        assertEquals("reason=match words=2 conf=1.00/0.93 span_ms=630-1260 peak=0.2500 floor=0.0000 clip=0", verdict.fields)
    }

    @Test
    fun nothingHeardHasNoConfidencesOrSpan() {
        val verdict = WakeVerdict.of(vosk(), window())
        assertFalse(verdict.ok)
        assertEquals("reason=empty words=0 peak=0.0000 floor=0.0000 clip=0", verdict.fields)
    }

    @Test
    fun aFailedRecogniserLetsTheWakeThroughAndSaysSo() {
        val verdict = WakeVerdict.failed(window(loud = true))
        assertTrue(verdict.ok)
        assertEquals("reason=error words=0 peak=0.2500 floor=0.0000 clip=0", verdict.fields)
    }

    @Test
    fun theBestPathIsReadFromVosksAlternatives() {
        assertEquals(Reason.MATCH, WakeVerdict.reasonOf("{\"alternatives\" : [{\"confidence\" : 214.5, \"text\" : \"hey bob\"}]}"))
        assertEquals(Reason.NO_BOB, WakeVerdict.reasonOf("{\"alternatives\" : [{\"confidence\" : 190.1, \"text\" : \"hey rob\"}]}"))
        assertEquals(Reason.EMPTY, WakeVerdict.reasonOf("{\"alternatives\" : []}"))
        assertEquals(Reason.NO_HEY, WakeVerdict.reasonOf(vosk(W("bob"))))
    }

    @Test
    fun theLevelsAreTheTurnCapturesScale() {
        // The turn capture logs peak= as its loudest 32 ms frame's RMS (0..1); the wake window uses the same measure.
        val pcm = ShortArray(25_600) { if (it % 2 == 0) 16 else -16 }
        for (i in 0 until Endpointer.FRAME_SAMPLES) pcm[20 * Endpointer.FRAME_SAMPLES + i] = if (i % 2 == 0) 4096 else -4096
        val frame = pcm.copyOfRange(20 * Endpointer.FRAME_SAMPLES, 21 * Endpointer.FRAME_SAMPLES)
        val levels = WakeVerdict.Levels.of(pcm)
        assertEquals(Endpointer.rms(frame), levels.peak, 0f)
        assertEquals(16f / 32768f, levels.floor, 1e-7f)
        assertEquals(0, levels.clipped)
    }

    @Test
    fun fullScaleSamplesCountAsClipped() {
        val pcm = ShortArray(25_600)
        pcm[100] = Short.MAX_VALUE; pcm[101] = Short.MAX_VALUE; pcm[102] = Short.MAX_VALUE
        pcm[200] = Short.MIN_VALUE; pcm[201] = (-32767).toShort()
        pcm[300] = 32766
        assertEquals(5, WakeVerdict.Levels.of(pcm).clipped)
        assertEquals(0, WakeVerdict.Levels.of(ShortArray(0)).clipped)
    }

    /** The log's privacy rule: every value is a reason code or a number, so no word of any decode can reach it. */
    @Test
    fun theFieldsNeverHoldAWord() {
        val vocabulary = setOf("hey", "bob", "rob", "bobby", "bowl", "bought", "a", "new", "[unk]")
        val keys = setOf("reason", "words", "conf", "span_ms", "peak", "floor", "clip", "best")
        val codes = Reason.entries.map { it.code }.toSet()
        val number = Regex("""\d+(\.\d+)?(/\d+(\.\d+)?)*|\d+-\d+""")
        val decodes = listOf("hey bob", "hey rob", "a new bowl", "bought", "[unk] bob", "hey bobby [unk]", "bob", "")
        for (text in decodes) for (best in listOf(null) + Reason.entries) {
            val words = text.split(' ').filter { it.isNotEmpty() }
            val fields = WakeVerdict.of(vosk(*words.mapIndexed { i, w -> W(w, 0.5, i * 0.3, i * 0.3 + 0.3) }.toTypedArray()), window(), best).fields
            for (pair in fields.split(' ')) {
                val (key, value) = pair.split('=')
                assertTrue(pair, key in keys)
                assertTrue(pair, value in codes || number.matches(value))
            }
            assertTrue(fields, fields.split(' ', '=', '/', '-').none { it in vocabulary })
        }
    }
}
