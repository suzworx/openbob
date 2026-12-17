package `fun`.openbob.box.ui

import `fun`.openbob.box.Screen
import `fun`.openbob.box.UpdatePrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The UpdateSheet (data/bob-ds-v2 UpdateSheet): "A fresh Bob is ready", one short line and Install / Later on paper,
 * shown only at rest; when Android does not let Bob install apps yet, what to allow and one OK. No version number.
 */
class UpdateSheetTest {
    private val offer = UpdatePrompt("0.2.0")

    private fun shown(s: Screen = Screen.Ready, prompt: UpdatePrompt? = offer, selfie: Boolean = false, blank: Boolean = false,
        calm: Boolean = false) = updateFor(prompt, s, selfie, blank, calm)

    @Test fun itOffersOneShortLineWithoutAVersionAndTwoOneWordButtons() {
        assertEquals("A fresh Bob is ready", UPDATE_TITLE)
        val line = updateLine(offer)
        assertEquals("It takes about a minute. Bob is right back.", line)
        assertFalse("no version number", line.contains("0.2.0") || line.contains("Version"))
        assertTrue("one line of about 40 characters", line.length <= 44)
        // The buttons carry what they do; the one primary first.
        assertEquals(listOf(UpdateButton.INSTALL, UpdateButton.LATER), updateButtons(offer))
        assertEquals(listOf("Install", "Later"), updateButtons(offer).map { it.label })
        assertEquals(listOf(true, false), updateButtons(offer).map { it.installs })
    }

    @Test fun whenInstallsAreBlockedItSaysWhatToAllowWithOneOk() {
        val blocked = offer.copy(blocked = true)
        assertEquals("Allow app installs in Portal settings.", updateLine(blocked))
        assertEquals(listOf(UpdateButton.OK), updateButtons(blocked))
        assertEquals("OK", UpdateButton.OK.label)
        assertEquals(false, UpdateButton.OK.installs)
    }

    @Test fun itShowsOnlyAtRest() {
        assertEquals(offer, shown())
        assertEquals(offer, shown(s = Screen.UpdateRequired))
        // Never over a turn (its follow-up window included), a selfie, a blank screen or at night.
        for (s in listOf(Screen.Listening, Screen.Thinking, Screen.Speaking, Screen.Reply(1_000))) assertNull("$s", shown(s = s))
        assertNull(shown(selfie = true))
        assertNull(shown(blank = true))
        assertNull(shown(calm = true))
        // After Later it waits in the corner, not on a sheet.
        assertNull(shown(prompt = offer.copy(later = true)))
        assertNull(shown(prompt = null))
    }

    @Test fun theSheetIsTheCaptionColumnWideAndBobRidesItsTopEdge() {
        assertEquals(960, SHEET_W)
        // 16 above the grabber, the 5 px grabber, 24 to the title (64), 32, the line (56), 32, the 84 px buttons, 40 below.
        assertEquals(353, UPDATE_SHEET_H)
        // Its top at y 447; Bob's feet 4 px into it, at 0.6.
        val bob = BobLayout.place(1280, 800, Spot.SHEET, 800f - UPDATE_SHEET_H)
        assertEquals(443f, bob.feetY, 1f)
        assertEquals(0.6f, bob.scale, 0f)
    }

    @Test fun itsWordsAreSofaSizedAndTheQuietButtonIsATintNotAnOutline() {
        assertEquals(56f, Type.sheetTitle.fontSize.value, 0f)
        assertEquals(800, Type.sheetTitle.fontWeight?.weight)
        assertEquals(Bob.ink, Type.sheetTitle.color)
        assertEquals(44f, Type.sheetBody.fontSize.value, 0f)
        assertEquals(Bob.slate, Type.sheetBody.color)
        assertEquals(36f, Type.button.fontSize.value, 0f)
        assertEquals(Bob.yellow, pillFill(primary = true))
        assertEquals(Bob.ink.copy(alpha = 0.08f), pillFill(primary = false))
    }
}
