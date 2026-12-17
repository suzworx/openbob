package `fun`.openbob.box

import `fun`.openbob.box.audio.HeardWord
import `fun`.openbob.box.audio.LocalCommand
import `fun`.openbob.box.audio.PartialWords
import `fun`.openbob.box.audio.PictureAsk
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.CommandGrammar
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 42.1 B1: the local picture-ask detector on the shared 7.4 ear. Pure words in, the subject out: every spoken frame,
 * the same 0.80 bar the local commands clear, and a bounded subject list so nothing else heard in the room can ask.
 */
class PictureAskTest {
    private fun heard(vararg text: String, conf: Float = 0.99f): List<HeardWord> = text.map { HeardWord(it, conf) }

    private fun query(said: String, conf: Float = 0.99f): String? =
        (PictureAsk.hear(said.split(' ').map { HeardWord(it, conf) }) as? PictureAsk.Heard.Said)?.query

    @Test
    fun eachFrameNamesItsSubject() {
        assertEquals("red panda", query("show me a red panda"))
        assertEquals("moon", query("show me the moon"))
        assertEquals("moon", query("show me moon"))
        assertEquals("cat", query("what does a cat look like"))
        assertEquals("cat", query("what does the cat look like"))
        assertEquals("red panda", query("what does a red panda look like"))
        assertEquals("moon", query("a picture of the moon"))
        assertEquals("train", query("picture of a train"))
        assertEquals("robot", query("draw a robot"))
        assertEquals("elephant", query("draw an elephant"))
        // A capitalised, punctuated sentence is the same ask: Vosk writes lowercase, but the detector never guesses case.
        assertEquals("cat", query("Show me a cat!"))
    }

    @Test
    fun anythingElseIsNoAskAtAll() {
        assertEquals(PictureAsk.Heard.None, PictureAsk.hear(heard("what", "is", "the", "weather")))
        assertEquals(PictureAsk.Heard.None, PictureAsk.hear(heard("open", "camera")))
        assertEquals(PictureAsk.Heard.None, PictureAsk.hear(heard("go", "home")))
        assertEquals(PictureAsk.Heard.NoSubject, PictureAsk.hear(heard("show", "me", "around")))
        assertEquals(PictureAsk.Heard.None, PictureAsk.hear(emptyList()))
        assertEquals(PictureAsk.Heard.None, PictureAsk.hear(heard("draw")))
    }

    /** A frame with a subject the bounded list does not name is no ask: the list is the safety bound. */
    @Test
    fun anUnlistedSubjectAsksNothing() {
        assertEquals(PictureAsk.Heard.NoSubject, PictureAsk.hear(heard("show", "me", "a", "spaceship")))
        assertEquals(PictureAsk.Heard.NoSubject, PictureAsk.hear(heard("show", "me", "something")))
        assertEquals(PictureAsk.Heard.NoSubject, PictureAsk.hear(heard("picture", "of", "the", "bank", "statement")))
        assertEquals(PictureAsk.Heard.NoSubject, PictureAsk.hear(heard("show", "me", "the")))
        // "what does ... look at" is not the frame: no ask at all (the "look like" is what makes it one).
        assertEquals(PictureAsk.Heard.None, PictureAsk.hear(heard("what", "does", "a", "cat", "look", "at")))
    }

    /** The measured 7.4 bar, each word: one unsure word leaves the ask to the server (which hears the same turn). */
    @Test
    fun oneUnsureWordIsNoAsk() {
        assertEquals(PictureAsk.Heard.Unsure, PictureAsk.hear(listOf(
            HeardWord("show", 0.99f), HeardWord("me", 0.99f), HeardWord("a", 0.99f), HeardWord("cat", 0.79f))))
        assertEquals(PictureAsk.Heard.Unsure, PictureAsk.hear(listOf(
            HeardWord("show", 0.5f), HeardWord("me", 0.99f), HeardWord("a", 0.99f), HeardWord("cat", 0.99f))))
        // The bar is inclusive: 0.80 is sure enough (LocalCommand's own boundary).
        assertEquals("cat", query("show me a cat", conf = LocalCommand.CONFIDENCE))
        assertNull(query("show me a cat", conf = 0.799f))
    }

    /** The subject is trimmed on a word boundary and capped at 60: what leaves the box is one clean listed subject. */
    @Test
    fun theSubjectIsTrimmedAndCapped() {
        assertEquals("cat", PictureAsk.clean("a cat please"))
        assertEquals("red panda", PictureAsk.clean("the red panda"))
        assertNull(PictureAsk.clean("a"))
        assertNull(PictureAsk.clean("please"))
        val long = "x".repeat(80)
        assertEquals(PictureAsk.CHARS_MAX, PictureAsk.clean(long)!!.length)
        assertEquals(60, PictureAsk.CHARS_MAX)
        // No subject is ever a sentence: only its listed words reach the wire.
        val cat = PictureAsk.hear(heard("show", "me", "a", "cat")) as PictureAsk.Heard.Said
        assertTrue(cat.query in PictureAsk.SUBJECTS)
    }

    /** The grammar is every frame over the bounded list, deduped, plain lowercase phrases, bounded as a whole. */
    @Test
    fun theGrammarIsBoundedDedupedAndHearsBackItsSubjects() {
        val asks = PictureAsk.asks()
        val entries = PictureAsk.entries()
        assertEquals(asks.map { it.phrase }, entries.map { it.phrase })
        assertEquals("no phrase twice", asks.size, asks.map { it.phrase }.toSet().size)
        assertTrue("${asks.size} phrases", asks.size in 400..1_200)
        assertTrue("${PictureAsk.SUBJECTS.size} subjects", PictureAsk.SUBJECTS.size <= 66)
        for (ask in asks) {
            assertTrue(ask.phrase, ask.phrase.lowercase() == ask.phrase)
            assertFalse(ask.phrase, ask.phrase.contains("[unk]"))
            assertTrue(ask.phrase, ask.phrase.length <= PictureAsk.CHARS_MAX)
            assertTrue(ask.phrase, ask.subject in PictureAsk.SUBJECTS)
            // Every phrase the recogniser can produce is heard back as exactly the subject it was built for.
            assertEquals(ask.phrase, PictureAsk.Heard.Said(ask.subject),
                PictureAsk.hear(ask.phrase.split(' ').map { HeardWord(it, 0.99f) }))
        }
        assertEquals("no catalog target", setOf(PictureAsk.TARGET), entries.map { it.target }.toSet())
        assertTrue(entries.all { it.value == null })
        // The one grammar holds the catalog's commands and these asks: it must stay under the ear's own bound (B5 measures
        // the real cost on the Portal).
        val commands = CommandGrammar.entries(Catalog.targets(Catalog.appIds))
        assertTrue("${commands.size} commands + ${entries.size} asks", commands.size + entries.size < CommandGrammar.MAX_PHRASES)
        println("picture ask grammar: ${asks.size} phrases over ${PictureAsk.SUBJECTS.size} subjects; ${commands.size} commands + ${entries.size} asks")
    }

    /** Row 42.1 B1: a streaming partial names only a complete listed subject, never a prefix, article or shorter suffix. */
    @Test
    fun aPartialNamesOnlyACompleteListedSubject() {
        assertEquals("sea otter", PictureAsk.partial("show me a sea otter"))
        assertEquals("sea otter", PictureAsk.partial("show me a sea otter please"))
        assertNull(PictureAsk.partial("show me a sea"))
        assertNull(PictureAsk.partial("show me a"))
        assertNull(PictureAsk.partial("show me"))
        assertNull(PictureAsk.partial("show me a spaceship"))
        assertEquals("polar bear", PictureAsk.partial("show me a polar bear")) // the longest complete, not "bear"
        assertEquals("bear", PictureAsk.partial("show me a bear"))
        assertEquals("red panda", PictureAsk.partial("a picture of a red panda"))
        assertEquals("moon", PictureAsk.partial("what does the moon look like"))
        assertNull(PictureAsk.partial("what does the moon look"))
        assertNull(PictureAsk.partial("open camera"))
    }

    /** The partial stream: a complete ask must hold still 250 ms; one send a turn. */
    @Test
    fun thePartialStreamWaitsForStabilityAndSendsOnce() {
        val stream = PictureAsk.Partials()
        assertNull("incomplete", stream.heard("show me a sea", now = 0))
        assertNull("complete, not yet stable", stream.heard("show me a sea otter", now = 100))
        assertNull("still inside 250 ms", stream.heard("show me a sea otter", now = 349))
        assertEquals("sea otter", stream.heard("show me a sea otter", now = 350))
        assertNull("one a turn", stream.heard("show me a sea otter", now = 500))
        assertTrue(stream.sent)
        // A withdrawn partial restarts the window instead of aging a candidate that is no longer heard.
        val withdrawn = PictureAsk.Partials()
        assertNull(withdrawn.heard("show me a dog", now = 0))
        assertNull(withdrawn.heard("", now = 100))
        assertNull(withdrawn.heard("show me a dog", now = 200))
        assertEquals("dog", withdrawn.heard("show me a dog", now = 450))
    }

    /** A revision resets the window, so "bear" that becomes "polar bear" never sends the shorter subject. */
    @Test
    fun aRevisionResetsTheWindowSoTheShorterSubjectIsNeverSent() {
        val stream = PictureAsk.Partials()
        assertNull(stream.heard("show me a bear", now = 0))
        assertNull("polar bear revises it", stream.heard("show me a polar bear", now = 200))
        assertNull(stream.heard("show me a polar bear", now = 400))
        assertEquals("polar bear", stream.heard("show me a polar bear", now = 450))
        // A modifier outside the list asks nothing, even while a shorter subject was a candidate.
        val modifier = PictureAsk.Partials()
        assertNull(modifier.heard("show me a bicycle", now = 0))
        assertNull("the red revision resets it", modifier.heard("show me a red bicycle", now = 100))
        assertNull("not a listed subject", modifier.heard("show me a red bicycle", now = 500))
        assertFalse(modifier.sent)
    }

    /** The segment-final fallback keeps the measured per-word bar; partials carry no confidence field at all. */
    @Test
    fun theSegmentFinalFallbackKeepsTheMeasuredBar() {
        assertEquals("cat", PictureAsk.Partials().finalWords(heard("show", "me", "a", "cat")))
        assertNull(PictureAsk.Partials().finalWords(listOf(HeardWord("show", 0.5f), HeardWord("me", 0.99f))))
        assertNull(PictureAsk.partial(""))
        // Vosk's partial JSON is the text alone: no word objects, no confidences for the 0.80 bar to read.
        assertEquals("show me a sea otter", PartialWords.of("""{"partial":"show me a sea otter"}"""))
        assertEquals("", PartialWords.of("""{"partial":""}"""))
        assertEquals("", PartialWords.of("not json"))
    }

    /** The measured head start (Vosk 0.3.45 desktop, the real model and grammar, "show me a sea otter"). */
    @Test
    fun theHeadStartIsMeasuredFromTheRealPartialTimeline() {
        // The probe's timeline: the complete partial first at 1200 ms, the final words at 2025 ms, then the endpointer's
        // silence. The stream's 250 ms stability puts the send at 1450 ms, while the person still speaks.
        val stream = PictureAsk.Partials()
        var sentAt: Long? = null
        for ((ms, text) in listOf(700L to "show me", 900L to "show me a", 1200L to "show me a sea otter",
            1450L to "show me a sea otter", 1500L to "show me a sea otter", 2025L to "show me a sea otter")) {
            if (sentAt == null) sentAt = stream.heard(text, now = ms)?.let { ms }
        }
        assertEquals(1450L, sentAt)
        assertTrue("sent ${sentAt}ms, final 2025ms", sentAt!! < 2025)
        println("picture ask head start: send at ${sentAt}ms; final words at 2025ms; ${2025 - sentAt!!}ms earlier, and the capture ends later still")
    }
}
