package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.ui.os.components.BannerStack
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

/**
 * Row 19 on the screen: the shell's banner for an alert says [fun.openbob.box.os.bannerBody]'s line, so under PRIVATE a
 * timer's label or a message's words are in neither the drawn text nor the semantics a screen reader reads; FULL shows them.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class BannerPrivacyUiTest {
    private val timer = Alert("t1", AlertKind.TIMER, "Timer", body = "Pasta")
    private val note = Alert("n1", AlertKind.INFO, "Family note", body = "Mum: pick up milk")

    @Test fun privateShowsTheKindLineNeverTheBody() {
        val words = semanticsText(listOf(timer, note), NotificationPrivacy.PRIVATE)
        assertTrue(words.toString(), words.any { "Timer's done" in it })
        assertFalse(words.toString(), words.any { "Pasta" in it })
        val inbox = semanticsText(listOf(note), NotificationPrivacy.PRIVATE)
        assertTrue(inbox.toString(), inbox.any { "New message" in it })
        assertFalse(inbox.toString(), inbox.any { "milk" in it })
    }

    @Test fun autoIsPrivateUntilTheHouseholdIsKnown() {
        val words = semanticsText(listOf(note), NotificationPrivacy.AUTO)
        assertFalse(words.toString(), words.any { "milk" in it })
    }

    @Test fun fullShowsTheBody() {
        assertTrue(semanticsText(listOf(timer), NotificationPrivacy.FULL).any { "Pasta" in it })
        assertTrue(semanticsText(listOf(note), NotificationPrivacy.FULL).any { "Mum: pick up milk" in it })
    }

    /** Every text and description in the rendered BannerStack's unmerged semantics tree. */
    private fun semanticsText(alerts: List<Alert>, privacy: NotificationPrivacy): List<String> {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val view = ComposeView(activity).apply {
            setContent { BannerStack(alerts.map { alertBanner(it, privacy) }, onAction = {}, onDismiss = {}, reduced = true) }
        }
        activity.setContentView(view)
        shadowOf(Looper.getMainLooper()).idle()
        val root = (view.getChildAt(0) as RootForTest).semanticsOwner.unmergedRootSemanticsNode
        val out = mutableListOf<String>()
        fun walk(n: SemanticsNode) {
            n.config.getOrNull(SemanticsProperties.Text)?.forEach { out += it.text }
            n.config.getOrNull(SemanticsProperties.ContentDescription)?.let { out += it }
            n.children.forEach(::walk)
        }
        walk(root)
        return out
    }
}
