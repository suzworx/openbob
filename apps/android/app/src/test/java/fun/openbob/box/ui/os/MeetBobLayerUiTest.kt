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
import `fun`.openbob.box.Live
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.MeetBob
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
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
 * E-34-b: Meet Bob's card is drawn over the shell while the tour runs, with the card's own words, Skip always on screen,
 * Next and the progress dots; a guest's tour is the one guest card; and Settings carries "Meet Bob" to replay it.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@LooperMode(LooperMode.Mode.PAUSED)
class MeetBobLayerUiTest {
    @Test
    fun theCardShowsItsWordsWithSkipNextAndItsPlaceInTheTour() {
        var got: Pair<String, String?>? = null
        val r = render { MeetBobLayer(MeetBob(1, 0), onGo = { target, value -> got = target to value }) }
        val words = r.words()
        assertTrue(words.toString(), OsMachine.MEET_CARDS[1] in words)
        assertTrue(words.toString(), "Skip" in words)
        assertTrue(words.toString(), "Next" in words)
        assertTrue("its place in the tour: $words", "Card 2 of 3" in words)
        r.click("Skip")
        assertEquals(Catalog.MEET_SKIP to null, got)
        r.click("Next")
        assertEquals(Catalog.MEET_NEXT to null, got)
    }

    @Test
    fun aGuestsTourIsTheOneGuestCard() {
        val r = render { MeetBobLayer(MeetBob(0, 0, guest = true), onGo = { _, _ -> }) }
        val words = r.words()
        assertTrue(words.toString(), OsMachine.MEET_GUEST_CARD in words)
        assertTrue("one card: $words", "Card 1 of 1" in words)
        assertFalse("never the household's greeting", OsMachine.MEET_CARDS[0] in words)
        assertTrue("Skip is always on screen", "Skip" in words)
    }

    @Test
    fun noCardWhileTheTourIsNotRunning() {
        val r = render { MeetBobLayer(null, onGo = { _, _ -> }) }
        val words = r.words()
        assertFalse(words.toString(), words.any { it == "Skip" || it == "Next" })
        assertFalse(words.toString(), OsMachine.MEET_CARDS.any { it in words })
    }

    @Test
    fun settingsCarriesMeetBobToReplayTheTour() {
        var got: String? = null
        val r = render { SettingsApp(OsModel(), Live(), onGo = { target, _ -> got = target }, onNightCalm = {}) }
        assertTrue(r.words().toString(), "Meet Bob" in r.words())
        r.click("Meet Bob")
        assertEquals(Catalog.MEET, got)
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

    /** A composed activity holds a running recomposer; left undestroyed, every later test's looper drives it too (and the
     * suite's heap climbs until NightClockBannerTest OOMs, 2026-12-03). Close it with the test. */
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
