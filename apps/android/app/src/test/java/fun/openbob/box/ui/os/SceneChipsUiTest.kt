package `fun`.openbob.box.ui.os

import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.ui.os.components.BannerSpec
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.time.Duration

/**
 * E-9.2-c: the two scene chips the shell draws under the strip — "Kitchen mode?" with Yes / Not now, and "Back to normal"
 * after an automatic switch; each button carries the exact callback the machine expects.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class SceneChipsUiTest {
    @Test
    fun theSuggestionSaysItsSceneAndAnswersYesOrNotNow() {
        val answers = mutableListOf<Boolean>()
        val r = render { SceneChips("kitchen", null, onAnswer = { answers += it }, onGo = { _, _ -> }) }
        val words = r.words()
        assertTrue(words.toString(), "Kitchen mode?" in words)
        assertTrue(words.toString(), SCENE_YES in words)
        assertTrue(words.toString(), SCENE_NOT_NOW in words)
        r.click(SCENE_NOT_NOW)
        r.click(SCENE_YES)
        assertEquals(listOf(false, true), answers)
    }

    @Test
    fun theSuggestionAndABannerBothStayInTheTree() {
        val r = render {
            ShellTop(listOf(BannerSpec("b1", Tone.INFO, OsIcons.bell, "Family note")), null, {}, {}, null, {}, reduced = false,
                scene = { SceneChips("kitchen", null, onAnswer = {}, onGo = { _, _ -> }) })
        }
        val words = r.words()
        assertTrue(words.toString(), "Kitchen mode?" in words)
        assertTrue("the banner is still there under it: $words", "Family note" in words)
    }

    /**
     * The regression the review caught: the shell draws ShellTop after quick settings, so the chips used to float over
     * the sheet and win the touch. With the sheet open they are not composed at all, and the sheet's own controls are.
     */
    @Test
    fun quickSettingsHidesTheSceneChipsAndShowsItsOwnControls() {
        val os = OsModel(quickSettings = true, sceneSuggest = "kitchen", guestServer = true)
        val r = render {
            BobOs(os, null, READY, LIVE, visuals = { BoxVisuals() }, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {}, onTap = {},
                onNightCalm = {}, onGate = {}, onLock = {}, onPreviewView = {}, onInstallUpdate = {}, onLaterUpdate = {}, onGesture = {})
        }
        val words = r.words()
        assertFalse("the sheet covers the chip: $words", "Kitchen mode?" in words)
        assertTrue("the sheet's controls are there: $words", "Volume" in words && "Brightness" in words)
    }

    @Test
    fun backToNormalGoesToTheSceneTargetsNormal() {
        var got: Pair<String, String?>? = null
        val r = render { SceneChips(null, "kitchen", onAnswer = {}, onGo = { target, value -> got = target to value }) }
        assertTrue(r.words().toString(), SCENE_BACK in r.words())
        r.click(SCENE_BACK)
        assertEquals("scene" to Catalog.NORMAL, got)
    }

    @Test
    fun noChipWhenThereIsNeitherASuggestionNorAnAutomaticScene() {
        val r = render { SceneChips(null, null, onAnswer = {}, onGo = { _, _ -> }) }
        val words = r.words()
        assertFalse(words.toString(), SCENE_BACK in words || SCENE_YES in words || SCENE_NOT_NOW in words)
    }

    private companion object {
        val READY = BoxModel(screen = Screen.Ready, hasToken = true, welcomed = true)
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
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

    private var controller: ActivityController<ComponentActivity>? = null

    /** A composed activity holds a running recomposer; left undestroyed, every later test's looper drives it too. */
    @After
    fun tearDown() {
        controller?.pause()?.stop()?.destroy()
        controller = null
    }

    private fun render(content: @Composable () -> Unit): Rendered {
        val c = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        controller = c
        val activity = c.get()
        val view = ComposeView(activity)
        view.setContent(content)
        activity.setContentView(view)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16))
        return Rendered(view)
    }
}
