package `fun`.openbob.box.control

import `fun`.openbob.box.BoxController
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * The device token, read straight from Bob's prefs file on every call. The UI process owns it (it pairs and writes
 * it); the control service runs in another process, where SharedPreferences would keep serving its first, cached
 * read (MODE_MULTI_PROCESS is deprecated and unreliable), so a re-paired Bob would knock with a revoked token.
 */
object TokenFile {
    /** Bob's prefs file under [dataDir] (Context.getDataDir()). */
    fun prefs(dataDir: File): File = File(dataDir, "shared_prefs/${BoxController.PREFS}.xml")

    /** The token, or null when unpaired (no file, no token, or a file mid-write with no backup). */
    fun read(prefs: File): String? {
        // SharedPreferencesImpl renames the file to .bak before writing a new one and deletes it after: while a
        // .bak is there it is the last complete file.
        val backup = File(prefs.path + ".bak")
        val file = if (backup.exists()) backup else prefs
        if (!file.exists()) return null
        return try {
            val strings = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
            (0 until strings.length).map { strings.item(it) as Element }
                .firstOrNull { it.getAttribute("name") == BoxController.KEY_TOKEN }?.textContent?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }
}
