package `fun`.openbob.box.ui

import androidx.compose.ui.input.key.Key
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A sheet never needs a touch to go away (PR #1468 review): Back and a keyboard's Escape close it. */
class SheetsTest {
    @Test fun backAndEscapeCloseASheetWhileEnterAndSpacePressTheControlInFocus() {
        assertTrue(closesSheet(Key.Back))
        assertTrue(closesSheet(Key.Escape))
        assertFalse(closesSheet(Key.Enter))
        assertFalse(closesSheet(Key.Spacebar))
    }
}
