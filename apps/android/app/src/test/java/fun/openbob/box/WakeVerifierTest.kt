package `fun`.openbob.box

import `fun`.openbob.box.audio.WakeVerifier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class WakeVerifierTest {
    @get:Rule
    val tmp = TemporaryFolder()

    /**
     * The model unpacks into a dir named by what the APK bundles (each file's path and size), so a build with another
     * model unpacks afresh (a debug build's versionCode is always 1), and the dirs of models no longer bundled go.
     */
    @Test
    fun theModelUnpacksIntoADirOfItsOwnAndOtherModelsDirsAreDeleted() {
        val files = tmp.root
        File(files, "vosk-1/am").mkdirs() // an earlier build's, keyed by its versionCode
        File(files, "crashes").mkdirs()
        val small = listOf("vosk/am/final.mdl" to 15_962_575L, "vosk/conf/model.conf" to 290L)
        val dir = WakeVerifier.unpackDir(files, small)
        assertFalse("the old model's dir is gone", File(files, "vosk-1").exists())
        assertTrue("what is not a model's stays", File(files, "crashes").exists())
        File(dir, "am").mkdirs() // unpacked
        assertEquals("the same model, in any order, the same dir", dir, WakeVerifier.unpackDir(files, small.reversed()))
        assertTrue("and it is kept", dir.exists())
        val other = WakeVerifier.unpackDir(files, listOf("vosk/am/final.mdl" to 15_962_576L, "vosk/conf/model.conf" to 290L))
        assertNotEquals("another model, another dir", dir, other)
        assertFalse("the first one's is gone", dir.exists())
    }

    @Test
    fun acceptsOnlyThePhrase() {
        assertTrue(WakeVerifier.accepts("hey bob"))
        assertTrue(WakeVerifier.accepts("bob hey bob"))
        assertTrue(WakeVerifier.accepts("hey bobby"))
        assertFalse(WakeVerifier.accepts("hey rob"))
        assertFalse(WakeVerifier.accepts("hey mom"))
        assertFalse(WakeVerifier.accepts("okay bob"))
        assertFalse(WakeVerifier.accepts("hey dad"))
        assertFalse(WakeVerifier.accepts("a new bowl"))
        assertFalse(WakeVerifier.accepts("bob"))
        assertFalse(WakeVerifier.accepts("hey"))
        assertFalse(WakeVerifier.accepts(""))
        assertFalse(WakeVerifier.accepts("[unk] bob"))
        assertFalse(WakeVerifier.accepts("a bob"))
    }

    /** In a noisy room the noise may take the "hey": "bob" alone, or after what is left of it ("a", "new"), passes. */
    @Test
    fun inANoisyRoomABobWhoseHeyWasTakenPassesToo() {
        for (text in listOf("hey bob", "bob", "a bob", "new bob", "a new bobby")) assertTrue(text, WakeVerifier.accepts(text, noisy = true))
        for (text in listOf("hey rob", "rob", "a rob", "a new bowl", "[unk] bob", "bob [unk]", "hey [unk] bob", "")) {
            assertFalse(text, WakeVerifier.accepts(text, noisy = true))
        }
    }

    /**
     * The grammar names the measured near-misses, so Vosk decodes them as themselves instead of forcing
     * them onto "hey bob" (the 2026-12-05 Portal corpus: "Hey Mom" and "Okay Bob" false-woke with the
     * old grammar).
     */
    @Test
    fun theGrammarNamesThePhraseAndTheMeasuredNearMisses() {
        assertTrue(WakeVerifier.GRAMMAR.startsWith("[\"hey bob\""))
        assertTrue(WakeVerifier.GRAMMAR.contains("\"hey mom\""))
        assertTrue(WakeVerifier.GRAMMAR.contains("\"okay bob\""))
        assertTrue(WakeVerifier.GRAMMAR.endsWith("\"[unk]\"]"))
    }
}
