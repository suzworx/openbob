package `fun`.openbob.box.ui.os

import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.ui.Icons
import org.junit.Assert.assertEquals
import org.junit.Test

/** The strip's mode in a narrow window is its glyph alone (D-40.2-j): each mode needs one of its own. */
class ModeIconTest {
    @Test fun everyModeHasItsOwnIcon() {
        val icons = Mode.entries.map(::modeIcon)
        assertEquals("one icon per mode", Mode.entries.size, icons.toSet().size)
    }

    @Test fun silentIsTheCrossedSpeaker() {
        assertEquals(Icons.volumeX, modeIcon(Mode.SILENT))
    }
}
