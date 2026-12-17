package `fun`.openbob.box.ui.os

import android.os.Looper
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.FamilyBoard
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.Pending
import `fun`.openbob.box.ui.os.components.CANCEL
import `fun`.openbob.box.ui.os.components.announceFraction
import `fun`.openbob.box.ui.os.components.announceLine
import `fun`.openbob.box.ui.os.components.rememberAnnounceRun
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
 * D-37-f: the announce strip shows a held voice move's words where the banners show, its Cancel cancels the hold, its bar
 * runs only while armed (held, it stands full and still), and it is gone once the hold clears.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class AnnounceStripUiTest {
    private val looper get() = shadowOf(Looper.getMainLooper())
    private fun photos(armed: Boolean = true, until: Long = SystemClock.uptimeMillis() + OsMachine.ANNOUNCE_MS) =
        Pending("app:media:gallery", null, "Photos", until, armed)

    private fun line(target: String, value: String?, label: String = Catalog.find(target)!!.label) =
        announceLine(Pending(target, value, label, 0, true))

    @Test fun anAppOpens() {
        assertEquals("Opening Photos", line("app:media:gallery", null))
        assertEquals("Opening Wi-Fi", line("qs:wifi", null))
    }

    @Test fun aSpokenFamilyNoteNeverShowsItsWords() {
        val words = line(FamilyBoard.ADD, "Dad:dinner is ready")
        assertEquals("Leaving a note", words)
        assertFalse(words, "Dad" in words || "dinner" in words)
    }

    @Test fun aGuestsNameNeverShows() {
        assertEquals("Starting guest mode", line(Catalog.GUEST, "Grandma Jo"))
        assertEquals("Starting guest mode", line(Catalog.GUEST, "on"))
        assertEquals("Ending guest mode", line(Catalog.GUEST, "off"))
    }

    @Test fun aModeIsSaidInItsOwnWords() {
        assertEquals("Switching to push to talk", line("mode", "push_to_talk"))
        assertEquals("Switching to hands-free", line("mode", "hands_free"))
        assertEquals("Switching to silent", line("mode", "silent"))
    }

    @Test fun aSceneIsSaidInDisplayWords() {
        assertEquals("Switching to video call", line("scene", "video_call"))
        assertEquals("Changing the scene", line("scene", "made up words"))
    }

    @Test fun pinAndUnpinNameTheApp() {
        assertEquals("Pinning Photos to the dock", line("pin", "app:media:gallery"))
        assertEquals("Unpinning Timers from the dock", line("unpin", "app:time:timers"))
        assertEquals("Pinning to the dock", line("pin", "nonsense"))
    }

    @Test fun doNotDisturbSaysForHowLong() {
        assertEquals("Quiet for 30 minutes", line("dnd", "30"))
        assertEquals("Quiet for 1 minute", line("dnd", "1"))
        assertEquals("Quiet until morning", line("dnd", "morning"))
        assertEquals("Turning do not disturb off", line("dnd", "off"))
        assertEquals("Turning do not disturb on", line("dnd", null))
    }

    @Test fun brightnessIsAPercent() {
        assertEquals("Brightness to 50%", line("qs:brightness", "50"))
        assertEquals("Brightness to auto", line("qs:brightness", "auto"))
    }

    @Test fun switchesAndOtherSettings() {
        assertEquals("Turning idle slideshow off", line("ambient", "off"))
        assertEquals("Turning the mic on", line("qs:mic", null))
        assertEquals("Night mode to auto", line("night", "auto"))
        // A value that is not the catalog's own word is never shown.
        assertEquals("Changing night mode", line("night", "call 555 0100"))
    }

    // Review of D-37-f: a model's number that is not finite, whole and in range never crashes and is never shown.
    @Test fun aBadNumberGivesTheLabelOnlyLine() {
        assertEquals("Opening Photos", line("app:media:gallery", "NaN"))
        assertEquals("Opening Photos", line("app:media:gallery", "Infinity"))
        assertEquals("Changing the brightness", line("qs:brightness", "NaN"))
        assertEquals("Changing the brightness", line("qs:brightness", "5000"))
        assertEquals("Changing do not disturb", line("dnd", "-3"))
        assertEquals("Changing do not disturb", line("dnd", "1.5"))
        assertEquals("Changing do not disturb", line("dnd", "Infinity"))
    }

    @Test fun aHeldSettingWithNoValueIsChangingNotOpening() {
        assertEquals("Changing the scene", line("scene", null))
        assertEquals("Changing the brightness", line("qs:brightness", null))
    }

    @Test fun theBarFraction() {
        assertEquals(0f, announceFraction(2_000, 0), 0f)
        assertEquals(0.5f, announceFraction(2_000, 1_000), 0.001f)
        assertEquals(1f, announceFraction(2_000, 5_000), 0f)
    }

    @Test fun showsWhilePendingAndCancelCallsCancelPendingThenGoesWhenCleared() {
        val pending = mutableStateOf<Pending?>(photos())
        var cancels = 0
        val r = render { ShellTop(emptyList(), null, {}, {}, null, {}, reduced = true, pending = pending.value, onCancelPending = { cancels++ }) }
        val words = r.words()
        assertTrue(words.toString(), "Opening Photos" in words)
        // Read in order: the words, then Cancel.
        assertTrue(words.toString(), words.indexOf("Opening Photos") < words.indexOf(CANCEL))
        r.click(CANCEL)
        assertEquals(1, cancels)
        pending.value = null
        looper.idleFor(Duration.ofSeconds(2))
        assertFalse(r.words().toString(), r.words().any { it == "Opening Photos" || it == CANCEL })
    }

    @Test fun theBarRunsOnlyWhileArmed() {
        val pending = mutableStateOf(photos(armed = false, until = SystemClock.uptimeMillis() + OsMachine.PENDING_MAX_MS))
        lateinit var run: Animatable<Float, AnimationVector1D>
        val seen = mutableListOf<Float>()
        render {
            run = rememberAnnounceRun(pending.value, SystemClock::uptimeMillis)
            LaunchedEffect(Unit) { snapshotFlow { run.value }.collect { seen += it } }
        }
        looper.idleFor(Duration.ofMillis(800))
        // Held (Bob busy): full and still, never running.
        assertEquals(listOf(1f), seen.distinct())
        assertFalse(run.isRunning)
        // Bob is free: armed, the bar starts from empty and runs up to full.
        seen.clear()
        pending.value = photos(armed = true)
        repeat(200) { looper.idleFor(Duration.ofMillis(16)) }
        assertTrue(seen.toString(), seen.first() < 0.05f)
        assertEquals(seen.toString(), seen.sorted(), seen)
        assertEquals(1f, run.value, 0f)
        // Re-armed with a fresh end: it runs again from empty. Then held again: it stops and stands full.
        seen.clear()
        pending.value = photos(armed = true)
        looper.idleFor(Duration.ofMillis(16))
        pending.value = pending.value.copy(armed = false)
        repeat(20) { looper.idleFor(Duration.ofMillis(16)) }
        assertTrue(seen.toString(), seen.any { it < 0.05f })
        assertFalse(run.isRunning)
        assertEquals(1f, run.value, 0f)
    }

    private class Rendered(val view: ComposeView) {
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

    private fun render(content: @androidx.compose.runtime.Composable () -> Unit): Rendered {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val view = ComposeView(activity)
        view.setContent(content)
        activity.setContentView(view)
        looper.idleFor(Duration.ofMillis(16))
        return Rendered(view)
    }
}
