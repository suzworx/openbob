package `fun`.openbob.box.ui

import android.content.ContextWrapper
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ExperimentalComposeRuntimeApi
import androidx.compose.runtime.RecomposeScope
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.tooling.CompositionObserver
import androidx.compose.runtime.tooling.ObservableComposition
import androidx.compose.runtime.tooling.setObserver
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFontFamilyResolver
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.BoxVisuals
import `fun`.openbob.box.Screen
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.os.OsDock
import `fun`.openbob.box.ui.os.openPin
import `fun`.openbob.box.ui.os.rememberDock
import `fun`.openbob.box.ui.os.restSpot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The dock and the line under Bob recompose only when what they show changes (row 32.2, the Portal's 1201h profile: they
 * cost 2 to 6.5 ms of every switch frame). A switch Home -> Timers -> Home with Timers not pinned changes neither: the
 * dock's pins and its open pin stay, the line stays (its width under Bob is read in layout). Each part is composed as the
 * screen calls it; its recompositions are the scopes the switch enters with the part less those it enters without it.
 */
@OptIn(ExperimentalComposeRuntimeApi::class, ExperimentalCoroutinesApi::class)
class DockLineRecompositionTest {
    @Test fun aSwitchThatChangesNotTheDockRecomposesNoDock() = runTest {
        val dock = cost(HOME, TIMERS) { os, drawn -> Dock(os, drawn) }
        assertEquals("dock scopes entered over Home -> Timers -> Home", SKIPS, dock)
    }

    @Test fun aSwitchThatChangesNotTheLineRecomposesNoLine() = runTest {
        val line = cost(HOME, TIMERS) { os, drawn -> Line(os, SAY, drawn) }
        assertEquals("line scopes entered over Home -> Timers -> Home", SKIPS, line)
    }

    /** The probes: a new pin does recompose the dock, a new line the line, and the line's width follows Bob's spot. */
    @Test fun theDockAndTheLineStillChangeWhenTheyReallyDo() = runTest {
        val pinned = HOME.copy(pins = HOME.pins + "app:calendar")
        assertTrue("dock scopes recomposed by a new pin", cost(HOME, pinned) { os, drawn -> Dock(os, drawn) } > 0)
        var said by mutableStateOf<Line?>(SAY)
        val line = cost(HOME, HOME, between = { said = if (said == SAY) OTHER else SAY }) { os, drawn -> Line(os, said, drawn) }
        assertTrue("line scopes recomposed by a new line: $line", line > 0)
        var column: (() -> Float)? = null
        val widths = mutableListOf<Float>()
        switches(HOME, TIMERS, between = { column?.let { widths += it() } }) { os -> column = rememberColumn(restSpot(os.top)) }
        assertEquals(listOf(1f, BobLayout.HOME_COLUMN), widths)
    }

    @Composable
    private fun BoxScope.Dock(os: OsModel, drawn: Boolean) {
        val pins = rememberDock(os)
        if (drawn) OsDock(shown = true, pins, openPin(os, pins), READY.timers, reduced = false, onGo = { _, _ -> })
    }

    @Composable
    private fun BoxScope.Line(os: OsModel, line: Line?, drawn: Boolean) {
        val column = rememberColumn(restSpot(os.top))
        if (drawn) BottomLine(line, READY.turnHandle, { BoxVisuals() }, docked = true, column)
    }

    /**
     * Scopes the drawn part recomposes while the shell goes [a] -> [b] -> [a], doing [between] after each switch settles:
     * [site] composed with the part drawn less [site] composed without it (the call site's own scopes).
     */
    private fun TestScope.cost(a: OsModel, b: OsModel, between: () -> Unit = {}, site: @Composable BoxScope.(OsModel, Boolean) -> Unit): Int =
        switches(a, b, between) { os -> site(os, true) } - switches(a, b, between) { os -> site(os, false) }

    private fun TestScope.switches(a: OsModel, b: OsModel, between: () -> Unit, part: @Composable BoxScope.(OsModel) -> Unit): Int {
        val vsync = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext)
        launch(vsync) { recomposer.runRecomposeAndApplyChanges() }
        runCurrent()
        val composition = Composition(Nowhere(), recomposer)
        val scopes = Scopes()
        composition.setObserver(scopes)
        var os by mutableStateOf(a)
        composition.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f), LocalLayoutDirection provides LayoutDirection.Ltr,
                LocalViewConfiguration provides Touch, LocalFontFamilyResolver provides NoFonts) {
                Box { part(os) }
            }
        }
        runCurrent()
        scopes.entered = 0
        var t = System.nanoTime()
        for (i in 0 until 60) {
            if (i == 10) os = b
            if (i == 40) os = a
            if (i == 30 || i == 59) between()
            Snapshot.sendApplyNotifications()
            t += 16_666_667L
            vsync.sendFrame(t)
            runCurrent()
        }
        composition.dispose()
        recomposer.cancel()
        return scopes.entered
    }

    private class Scopes : CompositionObserver {
        var entered = 0
        override fun onBeginComposition(composition: ObservableComposition) = Unit
        override fun onScopeEnter(scope: RecomposeScope) { entered++ }
        override fun onReadInScope(scope: RecomposeScope, value: Any) = Unit
        override fun onScopeExit(scope: RecomposeScope) = Unit
        override fun onEndComposition(composition: ObservableComposition) = Unit
        override fun onScopeInvalidated(scope: RecomposeScope, value: Any?) = Unit
        override fun onScopeDisposed(scope: RecomposeScope) = Unit
    }

    private class Nowhere : AbstractApplier<Any>(Unit) {
        override fun insertTopDown(index: Int, instance: Any) = Unit
        override fun insertBottomUp(index: Int, instance: Any) = Unit
        override fun remove(index: Int, count: Int) = Unit
        override fun move(from: Int, to: Int, count: Int) = Unit
        override fun onClear() = Unit
    }

    private object Touch : ViewConfiguration {
        override val longPressTimeoutMillis = 400L
        override val doubleTapTimeoutMillis = 300L
        override val doubleTapMinTimeMillis = 40L
        override val touchSlop = 8f
    }

    private val NoFonts = createFontFamilyResolver(ContextWrapper(null))

    private companion object {
        /**
         * The two switches enter the part's own scope once each to find its inputs unchanged and skip it: nothing under it
         * runs (before, 24 dock and 22 line scopes ran). The observer counts a skipped scope's entry too.
         */
        const val SKIPS = 2
        val READY = BoxModel(screen = Screen.Ready, hasToken = true)
        /** Settings pinned, Timers not: opening Timers changes nothing the dock shows. */
        val HOME = OsModel(pins = listOf("app:settings"))
        val TIMERS = HOME.copy(stack = HOME.stack + Surface.App("app:time:timers"), recents = listOf("app:time:timers"))
        val SAY = Line.Say("Hi there", soft = false)
        val OTHER = Line.Say("Bye now", soft = false)
    }
}
