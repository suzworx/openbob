package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** The control service runs in its own process, so it reads the UI process's prefs file itself, fresh every time. */
class TokenFileTest {
    @get:Rule val tmp = TemporaryFolder()

    /** What SharedPreferencesImpl writes. */
    private fun prefsXml(token: String?): String = buildString {
        append("<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n")
        append("    <string name=\"pair_claim\">0123456789abcdef0123456789abcdef</string>\n")
        if (token != null) append("    <string name=\"device_token\">$token</string>\n")
        append("    <int name=\"volume\" value=\"5\" />\n    <boolean name=\"dnd\" value=\"false\" />\n</map>\n")
    }

    private fun file(): File = TokenFile.prefs(tmp.root).also { it.parentFile!!.mkdirs() }

    @Test
    fun readsBobsPrefsFileInHisDataDir() {
        assertEquals(File(tmp.root, "shared_prefs/bob-box.xml"), TokenFile.prefs(tmp.root))
    }

    @Test
    fun readsTheDeviceToken() {
        file().writeText(prefsXml("olxd_abc123"))
        assertEquals("olxd_abc123", TokenFile.read(file()))
    }

    @Test
    fun aRepairedTokenIsSeenOnTheNextReadNeverACachedOne() {
        file().writeText(prefsXml("olxd_old"))
        assertEquals("olxd_old", TokenFile.read(file()))
        file().writeText(prefsXml("olxd_new"))
        assertEquals("olxd_new", TokenFile.read(file()))
        file().writeText(prefsXml(null))
        assertNull(TokenFile.read(file()))
    }

    @Test
    fun midWriteTheBackupHoldsTheLastCompleteFile() {
        // SharedPreferencesImpl renames the file to .bak, writes the new one, then deletes the .bak.
        file().writeText("<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name=\"device_tok")
        File(file().path + ".bak").writeText(prefsXml("olxd_last"))
        assertEquals("olxd_last", TokenFile.read(file()))
    }

    @Test
    fun noFileNoTokenOrABrokenFileIsUnpaired() {
        assertNull(TokenFile.read(file()))
        file().writeText(prefsXml(""))
        assertNull(TokenFile.read(file()))
        file().writeText("not xml")
        assertNull(TokenFile.read(file()))
    }

    @Test
    fun escapedCharactersReadBack() {
        file().writeText(prefsXml("olxd_a&amp;b"))
        assertEquals("olxd_a&b", TokenFile.read(file()))
    }
}
