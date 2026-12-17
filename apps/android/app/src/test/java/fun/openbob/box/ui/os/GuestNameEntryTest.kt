package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.Live
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

/**
 * New guest's name entry (C-26.3-i): a typed name loses control, zero-width and bidi characters, Start is disabled for a
 * name it would refuse, and on the screen the picker's New guest chip opens the entry, whose field a screen reader hears
 * by its hint and whose Cancel goes back to the picker.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class GuestNameEntryTest {
    @Test fun aNameLosesZeroWidthBidiAndControlCharacters() {
        val zws = Char(0x200B); val zwj = Char(0x200D); val rlo = Char(0x202E); val lri = Char(0x2066); val bell = Char(7)
        assertEquals("Sam", guestNameStart("S${zws}a${zwj}m")?.second)
        assertEquals("Sue", guestNameStart("${rlo}Sue$lri$bell")?.second)
        assertNull("only invisible characters is blank", guestNameStart("$zws$rlo${Char(0)}"))
        assertNull("o-zws-n is still on", guestNameStart("o${zws}n"))
    }

    @Test fun newGuestOpensTheEntryAndCancelGoesBack() {
        val root = render()
        click(root(), GUEST_NEW)
        idle()
        val field = find(root()) { it.config.getOrNull(SemanticsProperties.ContentDescription)?.contains(GUEST_NAME_HINT) == true }
        assertNotNull("the field is read by its hint", field)
        val start = owner(checkNotNull(byText(root(), GUEST_START)) { "Start shows" })
        assertTrue("Start is disabled while the name is blank", start.config.contains(SemanticsProperties.Disabled))
        click(root(), GUEST_CANCEL)
        idle()
        assertNotNull("Cancel goes back to the picker", byText(root(), GUEST_NEW))
        assertNull("and the entry is gone", byText(root(), GUEST_START))
    }

    private fun render(): () -> SemanticsNode {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val os = OsModel(quickSettings = true, guestServer = true, unlockedUntilMs = OsMachine.UNLOCK_MS)
        val view = ComposeView(activity).apply {
            setContent { QuickSettingsContent(os, Live(wakePhrase = "Hey Bob"), onGo = { _, _ -> }, picking = true) }
        }
        activity.setContentView(view)
        idle()
        return { (view.getChildAt(0) as RootForTest).semanticsOwner.unmergedRootSemanticsNode }
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun click(root: SemanticsNode, words: String) {
        val node = checkNotNull(byText(root, words)) { "no $words" }
        val clickable = owner(node)
        clickable.config[SemanticsActions.OnClick].action?.invoke()
    }

    /** The pressable node [node]'s words belong to (itself or the nearest parent with a click). */
    private fun owner(node: SemanticsNode): SemanticsNode =
        generateSequence(node) { it.parent }.first { it.config.contains(SemanticsActions.OnClick) }

    private fun byText(root: SemanticsNode, words: String): SemanticsNode? =
        find(root) { n -> n.config.getOrNull(SemanticsProperties.Text)?.any { it.text == words } == true }

    private fun find(n: SemanticsNode, p: (SemanticsNode) -> Boolean): SemanticsNode? =
        if (p(n)) n else n.children.firstNotNullOfOrNull { find(it, p) }
}
