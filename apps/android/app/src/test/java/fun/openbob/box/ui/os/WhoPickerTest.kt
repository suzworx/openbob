package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.os.People
import `fun`.openbob.box.ui.os.components.WHO_CLOSE
import `fun`.openbob.box.ui.os.components.WHO_GUEST
import `fun`.openbob.box.ui.os.components.WHO_HINT
import `fun`.openbob.box.ui.os.components.WHO_JUST_BOB
import `fun`.openbob.box.ui.os.components.WHO_TITLE
import `fun`.openbob.box.ui.os.components.WhoCard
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
 * Row 26.1 (owner O1 a): the household's names live on the box only, and the "Who's this?" card offers them, Just Bob and
 * the existing guest flow. A greeting, not a setting: the card never asks for the grown-up sum.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class WhoPickerTest {
    @Test fun namesAreTrimmedSafeCappedAndDeduplicated() {
        val bell = Char(7); val rlo = Char(0x202E); val zws = Char(0x200B)
        var list = emptyList<String>()
        for (n in listOf("Grandma", "  Sam  ", "", "   ", "sam", "${rlo}Ann$zws$bell")) list = People.add(list, n)
        assertEquals(listOf("Ann", "sam", "Grandma"), list)
        assertEquals("Ann", People.saved(list, "ann"))
        for (i in 1..10) list = People.add(list, "Person $i")
        assertEquals(People.MAX, list.size)
        assertEquals("Person 10", list.first())
        assertEquals("Person 10", People.saved(list, "person 10"))
        assertNull(People.saved(list, "nobody"))
        // Guest mode's own "on" and "off" are never a household name either.
        assertEquals(list, People.add(list, "on"))
        assertEquals(list, People.add(list, "off"))
    }

    @Test fun typedNamesLoseInvisibleCharactersAndRefuseBlankOnOff() {
        val zws = Char(0x200B); val zwj = Char(0x200D); val rlo = Char(0x202E); val lri = Char(0x2066); val bell = Char(7)
        assertEquals("Sam", personNameStart("S${zws}a${zwj}m"))
        assertEquals("Sue", personNameStart("${rlo}Sue$lri$bell"))
        assertNull(personNameStart("$zws$rlo${Char(0)}"))
        assertNull(personNameStart("o${zws}n"))
        assertNull(personNameStart("off"))
        assertNull(personNameStart("   "))
    }

    @Test fun theCardOffersTheNamesJustBobGuestAndClose() {
        val picked = ArrayList<String?>()
        var guest = false
        var closed = false
        val root = render(listOf("Grandma", "Sam"), onPick = { picked += it }, onGuest = { guest = true }, onClose = { closed = true })
        assertNotNull(byText(root(), WHO_TITLE))
        assertNotNull(byText(root(), WHO_HINT))
        click(root(), "Grandma")
        click(root(), "Sam")
        assertEquals(listOf("Grandma", "Sam"), picked)
        click(root(), WHO_JUST_BOB)
        assertEquals(listOf("Grandma", "Sam", ""), picked)
        click(root(), WHO_GUEST)
        assertTrue(guest)
        click(root(), WHO_CLOSE)
        assertTrue(closed)
    }

    private fun render(names: List<String>, onPick: (String) -> Unit, onGuest: () -> Unit, onClose: () -> Unit): () -> SemanticsNode {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val view = ComposeView(activity).apply {
            setContent {
                WhoCard(names, onPick = onPick, onJustBob = { onPick("") }, onGuest = onGuest, onClose = onClose)
            }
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
        idle()
    }

    /** The pressable node [node]'s words belong to (itself or the nearest parent with a click). */
    private fun owner(node: SemanticsNode): SemanticsNode =
        generateSequence(node) { it.parent }.first { it.config.contains(SemanticsActions.OnClick) }

    private fun byText(root: SemanticsNode, words: String): SemanticsNode? =
        find(root) { n -> n.config.getOrNull(SemanticsProperties.Text)?.any { it.text == words } == true }

    private fun find(n: SemanticsNode, p: (SemanticsNode) -> Boolean): SemanticsNode? =
        if (p(n)) n else n.children.firstNotNullOfOrNull { find(it, p) }
}
