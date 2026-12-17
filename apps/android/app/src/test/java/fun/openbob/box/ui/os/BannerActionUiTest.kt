package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Unpinned
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * C-19-q (review of C-19-k): an alert's action shows as "Open" and never its target's name, even under PRIVATE; Open
 * goes to onAlertAction with the alert's id; an alert without an action has no Open; the Undo banner still undoes.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class BannerActionUiTest {
    private val withAction = Alert("a1", AlertKind.INFO, "Timers", body = "Pasta", action = "app:time:timers", atMs = 10)
    private val plain = Alert("p1", AlertKind.INFO, "Family note", body = "Back at six", atMs = 10)

    @Test fun underPrivateAnActionShowsOpenAndNoTargetName() {
        val r = render(OsModel(alerts = listOf(withAction), notificationPrivacy = NotificationPrivacy.PRIVATE))
        val words = r.words()
        assertTrue(words.toString(), words.any { it == OPEN })
        assertFalse(words.toString(), words.any { "Timers" in it || "app:time" in it || "Pasta" in it })
    }

    @Test fun tappingOpenRoutesToAlertAction() {
        val r = render(OsModel(alerts = listOf(withAction), notificationPrivacy = NotificationPrivacy.PRIVATE))
        r.click(OPEN)
        assertEquals(listOf("a1"), r.actions)
        assertEquals(emptyList<Boolean>(), r.undos)
    }

    @Test fun anAlertWithoutAnActionShowsNoOpen() {
        val r = render(OsModel(alerts = listOf(plain), notificationPrivacy = NotificationPrivacy.PRIVATE))
        assertFalse(r.words().toString(), r.words().any { it == OPEN })
    }

    @Test fun theUndoBannerStillRoutesToUndo() {
        val r = render(OsModel(undo = Unpinned("app:timers", at = 1, untilMs = 99)))
        r.click(UNDO)
        assertEquals(listOf(true), r.undos)
        assertEquals(emptyList<String>(), r.actions)
    }

    private class Rendered(val view: ComposeView) {
        val actions = mutableListOf<String>()
        val undos = mutableListOf<Boolean>()
        private val looper = shadowOf(Looper.getMainLooper())

        private fun root(): SemanticsNode = (view.getChildAt(0) as RootForTest).semanticsOwner.unmergedRootSemanticsNode
        private fun all(n: SemanticsNode = root()): List<SemanticsNode> = listOf(n) + n.children.flatMap(::all)

        fun words(): List<String> = all().flatMap { n ->
            n.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
                n.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()
        }

        fun click(label: String) {
            val node = all().last { n -> n.config.getOrNull(SemanticsActions.OnClick) != null &&
                all(n).any { c -> c.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == label } } }
            node.config[SemanticsActions.OnClick].action!!.invoke()
            looper.idleFor(Duration.ofSeconds(1))
        }
    }

    private fun render(os: OsModel): Rendered {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val view = ComposeView(activity)
        val r = Rendered(view)
        view.setContent {
            ShellBanners(shellBanners(os), os.undo?.let(::undoId), onUndo = { r.undos += it }, onDismissAlert = {}, reduced = true,
                onAlertAction = { r.actions += it })
        }
        activity.setContentView(view)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))
        return r
    }
}
