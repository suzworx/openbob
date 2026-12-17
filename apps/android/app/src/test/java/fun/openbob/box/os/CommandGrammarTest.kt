package `fun`.openbob.box.os

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CommandGrammarTest {
    private val everyApp = Catalog.appIds
    private val voice = Catalog.targets(everyApp)
    private val entries by lazy { CommandGrammar.entries(voice) }
    private val byPhrase by lazy { entries.associateBy { it.phrase } }

    /** D-7.4-b: every phrase voice may say is on the box, and the grammar says it back as the catalog does. */
    @Test
    fun everyPhraseIsOnTheBoxAndMatchesBack() {
        for (t in voice) for (p in t.phrases) {
            val m = Catalog.match(p, voice)
            // A setting's phrase alone need not be a command ("volume" without a number is none); when it is one, it
            // names its own target ("kitchen mode" is the scene).
            if (m != null) assertEquals("$p names ${t.id}", t.id, m.target.id)
            val entry = byPhrase[p]
            if (m != null && m.target.id == t.id) {
                assertEquals("$p is on the box", t.id, entry?.target)
                assertEquals("$p keeps its value", m.value, entry?.value)
            } else if (m == null) {
                assertEquals("$p is no command alone", null, entry)
            }
        }
    }

    /** D-7.4-b: every closed value form a person says is on the box, in the catalog's own words. */
    @Test
    fun everyValueAPersonSaysIsOnTheBox() {
        for (t in voice) {
            val spec = t.value ?: continue
            // A tap-only target (no phrase) never reaches the box's ear: the wire does not name it either.
            if (t.phrases.isEmpty()) continue
            val forms = CommandGrammar.forms(t, voice.filter { it.kind == TargetKind.APP })
            for (w in spec.words) assertTrue("${t.id} ${w}", forms.any { it.value == w })
            spec.range?.let { range ->
                for (n in range) assertTrue("${t.id} $n", forms.any { it.value == n.toString() })
            }
            if (spec.app) {
                for (a in voice.filter { it.kind == TargetKind.APP }) {
                    for (name in a.names) assertTrue("${t.id} $name", forms.any { it.value == a.id })
                }
            }
            // Every form can follow at least one of the target's phrases, and the whole sentence maps back exactly.
            for (form in forms) {
                val usable = t.phrases.any { p ->
                    byPhrase["$p ${form.suffix}"]?.let { e -> e.target == t.id && e.value == form.value } == true
                }
                assertTrue("${t.id} says ${form.suffix}", usable)
            }
        }
    }

    /** The examples the plan (and the catalog's own tests) name, in the exact words a person says them. */
    @Test
    fun thePlansOwnCommandsAreOnTheBox() {
        val said = listOf(
            "go home", "volume four", "do not disturb for thirty minutes", "kitchen mode", "open camera",
            "turn on the slideshow", "switch to silent", "brightness fifty percent", "do not disturb until morning",
            "pin lights", "guest mode off", "night mode auto",
        )
        for (phrase in said) {
            val normal = Catalog.normalise(phrase)
            assertTrue("$phrase is on the box", byPhrase.containsKey(normal))
            val entry = byPhrase.getValue(normal)
            val m = Catalog.match(phrase, voice)
            assertEquals(phrase, entry.target, m?.target?.id)
            assertEquals(phrase, entry.value, m?.value)
        }
        assertEquals("home", byPhrase.getValue("go home").target)
        assertEquals("4", byPhrase.getValue("volume four").value)
        assertEquals("30", byPhrase.getValue("do not disturb for thirty minutes").value)
        assertEquals("app:media:gallery", byPhrase.getValue("turn on slideshow").target)
        assertEquals("slideshow", byPhrase.getValue("turn on slideshow").value)
        // The catalog reads the digits too (the server's device_ui may get them); Vosk never writes them, so the box's
        // grammar holds the word form only.
        assertEquals("4", Catalog.match("volume 4", voice)?.value)
        assertFalse(byPhrase.containsKey("volume 4"))
    }

    /** Each phrase is one Vosk alternative, and [Catalog.match] maps every one back to exactly the id and value. */
    @Test
    fun everyEntryMatchesBackExactly() {
        for (e in entries) {
            val m = Catalog.match(e.phrase, voice)
            assertEquals(e.phrase, e.target, m?.target?.id)
            assertEquals(e.phrase, e.value, m?.value)
        }
    }

    @Test
    fun theGrammarIsBoundedDedupedAndPlainJson() {
        val started = System.nanoTime()
        val fresh = CommandGrammar.entries(voice)
        val builtMs = (System.nanoTime() - started) / 1_000_000
        val json = CommandGrammar.jsonOf(fresh)
        val phrases = Json.parseToJsonElement(json).jsonArray.map { it.jsonPrimitive.content }
        assertEquals(entries.map { it.phrase }, phrases)
        assertEquals("no phrase twice", phrases.size, phrases.toSet().size)
        assertTrue("${phrases.size} phrases", phrases.size < CommandGrammar.MAX_PHRASES)
        assertTrue("${phrases.size} phrases", phrases.size in 1_000..3_000)
        // Vosk writes lowercase words: the grammar holds no punctuation, no catch-all, nothing to guess a command from.
        for (p in phrases) {
            assertTrue(p, p == Catalog.normalise(p))
            assertFalse(p, p.contains("[unk]"))
            assertTrue(p, p.isNotBlank() && p.length <= 64)
        }
        assertTrue("${json.length} bytes", json.length < 96_000)
        println("command grammar: ${phrases.size} phrases, ${json.toByteArray(Charsets.UTF_8).size} bytes, built in $builtMs ms (JVM)")
    }

    /** A tap-only target has no phrase, so the box's ear can never name it (the server cannot either). */
    @Test
    fun tapOnlyTargetsAreNeverOnTheBox() {
        for (id in TAP_ONLY) {
            assertTrue(id, Catalog.find(id)!!.phrases.isEmpty())
            assertFalse(id, entries.any { it.target == id })
        }
    }

    /** A guest's box hears only a guest's commands: "volume four" is one, "open camera" is not (the server's rule too). */
    @Test
    fun aGuestsBoxHearsOnlyAGuestsCommands() {
        val guest = Catalog.targets(everyApp, guest = true)
        val onBox = CommandGrammar.entries(guest)
        // Guest mode's own way out is on a guest's box (it asks first); it is not a guest target on the wire.
        assertEquals(Catalog.guestTargets.toSet() + Catalog.GUEST, onBox.map { it.target }.toSet())
        assertTrue(onBox.any { it.phrase == "volume four" })
        assertNull(Catalog.match("open camera", guest))
        assertFalse(onBox.any { it.phrase == "open camera" })
    }

    /** The box's own path takes no open-ended value: a guest's name and a family note stay the server's. */
    @Test
    fun namesAndNotesAreLeftToTheServer() {
        val guest = Catalog.find(Catalog.GUEST)!!
        assertEquals(setOf("on", "off"), CommandGrammar.forms(guest, emptyList()).map { it.value }.toSet())
        val note = Catalog.find(FamilyBoard.ADD)!!
        assertTrue(CommandGrammar.forms(note, emptyList()).isEmpty())
        assertTrue(Catalog.match("guest mode for grandma", voice) != null)
        assertFalse(entries.any { it.phrase.contains("grandma") })
        assertFalse(entries.any { it.phrase.startsWith("leave a note ") })
    }

    /** Numbers are written as Vosk writes them (words), and the catalog counts every one of them back. */
    @Test
    fun numbersInWordsAsTheCatalogCountsThem() {
        assertEquals("zero", CommandGrammar.number(0))
        assertEquals("four", CommandGrammar.number(4))
        assertEquals("nineteen", CommandGrammar.number(19))
        assertEquals("twenty", CommandGrammar.number(20))
        assertEquals("twenty five", CommandGrammar.number(25))
        assertEquals("forty five", CommandGrammar.number(45))
        assertEquals("one hundred", CommandGrammar.number(100))
        assertEquals("one hundred five", CommandGrammar.number(105))
        assertEquals("one hundred ten", CommandGrammar.number(110))
        assertEquals("seven hundred twenty", CommandGrammar.number(720))
        for (n in 0..10) assertEquals("volume $n", "$n", Catalog.match("volume ${CommandGrammar.number(n)}", voice)?.value)
        for (n in 1..720) {
            assertEquals("$n minutes", "$n", Catalog.match("do not disturb for ${CommandGrammar.number(n)} minutes", voice)?.value)
        }
        for (h in 1..12) {
            assertEquals("$h hours", "${h * 60}", Catalog.match("do not disturb for ${CommandGrammar.number(h)} hours", voice)?.value)
        }
        assertEquals("60", Catalog.match("do not disturb for an hour", voice)?.value)
    }

    private companion object {
        /** The tap-only targets: voice and the wire never name them. */
        val TAP_ONLY = setOf(Catalog.PORTAL, Catalog.PHOTO_DELETE, WorldClocks.TARGET, FamilyBoard.DELETE, Catalog.BEDTIME,
            Catalog.WAKE, Catalog.TOUCH_SOUNDS, Catalog.HEAR)
    }
}
