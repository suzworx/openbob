package `fun`.openbob.box.ui

import androidx.compose.ui.text.TextStyle
import `fun`.openbob.box.ui.os.OsType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** E-9.1-c: Kitchen's own sizes, pinned as pure rules (the render shows them on screen). */
class KitchenLayoutTest {
    @Test fun onlyTheKitchenSceneIsKitchen() {
        assertTrue(inKitchen("kitchen"))
        for (scene in listOf("conversation", "game", "video_call", "selfie", "normal", null)) assertFalse("$scene", inKitchen(scene))
    }

    /** The escaped defect: the at-rest invitation is a soft hint and keeps its own size in Kitchen; replies grow. */
    @Test fun theAtRestInvitationKeepsItsHintSizeInKitchen() {
        assertEquals("a soft hint is the hint, anywhere", Type.hint, bottomStyle(soft = true, kitchen = true))
        assertEquals("its size is the hint's", Type.hint.fontSize, bottomStyle(soft = true, kitchen = true).fontSize)
        assertEquals("a reply in Kitchen grows", 44f, bottomStyle(soft = false, kitchen = true).fontSize.value, 0f)
        assertEquals("another scene's reply is unchanged", Type.caption, bottomStyle(soft = false, kitchen = false))
        assertEquals("and another scene's hint is the hint", Type.hint, bottomStyle(soft = true, kitchen = false))
    }

    @Test fun kitchenCaptionsStepUpOneSizeAndKeepTheirColour() {
        val caption = Type.caption
        val bigger = kitchenCaption(caption, kitchen = true)
        assertEquals("one step up from 32", 44f, bigger.fontSize.value, 0f)
        assertEquals("its 44/56 line", 56f, bigger.lineHeight.value, 0f)
        assertTrue("bigger than the stage's", bigger.fontSize.value > caption.fontSize.value)
        assertEquals("the caption's own colour stays", caption.color, bigger.color)
        // A hint keeps its sky, and another scene keeps exactly the style it had.
        assertEquals(Type.hint.color, kitchenCaption(Type.hint, kitchen = true).color)
        assertEquals(caption, kitchenCaption(caption, kitchen = false))
    }

    @Test fun kitchenTimersStartAtTheLargestNumericToken() {
        assertEquals(listOf(OsType.numericXl, OsType.numeric), kitchenTimerSteps())
        assertEquals("the largest numeric token first", 96f, kitchenTimerSteps().first().fontSize.value, 0f)
        assertEquals("the fallback is the stage's own timer size", OsType.timerValue, kitchenTimerSteps().last())
    }

    @Test fun aLongCountdownStillHasAStepToFallBackTo() {
        val steps = kitchenTimerSteps()
        assertTrue("more than one step", steps.size > 1)
        assertTrue("the fallback is smaller", steps.last().fontSize.value < steps.first().fontSize.value)
        assertEquals("and never below the stage's own timer", OsType.timerValue.fontSize.value, steps.last().fontSize.value, 0f)
    }
}
