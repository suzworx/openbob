package `fun`.openbob.box.ui

import android.content.ContextWrapper
import androidx.compose.foundation.layout.Box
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
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageBitmapConfig
import androidx.compose.ui.graphics.colorspace.ColorSpaces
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
import `fun`.openbob.box.Live
import `fun`.openbob.box.Screen
import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.os.AppsApp
import `fun`.openbob.box.ui.os.HomeSurface
import `fun`.openbob.box.ui.os.OsDock
import `fun`.openbob.box.ui.os.OsStrip
import `fun`.openbob.box.ui.os.openPin
import `fun`.openbob.box.ui.os.rememberDock
import `fun`.openbob.box.ui.os.OsSurface
import `fun`.openbob.box.ui.os.RecentsSurface
import `fun`.openbob.box.ui.os.strip
import `fun`.openbob.box.ui.os.restSpot
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.sin

/**
 * Bob's stage never recomposes from one frame to the next: his frame loop publishes each pose to his canvas ([BobState.publish]),
 * so a frame is one redraw of his canvas and writes no state (only a trip writes where he stands), and no composable
 * runs again. A read in composition would re-run the stage every published frame, 30 to 60 times a second
 * on the Portal at idle. The real [BobStage], composed on the JVM with the Recomposer driven one vsync at a time: Android's
 * frame pipeline without the views (the nodes are never attached, laid out or drawn).
 *
 * Bob OS's shell around him is held to the same rule: at the idle home its strip, tiles and dock recompose nothing from
 * frame to frame, and opening an app recomposes as the move starts and settles, never once a frame.
 */
@OptIn(ExperimentalComposeRuntimeApi::class, ExperimentalCoroutinesApi::class)
class StageRecompositionTest {
    @Test fun idleReadyFramesRecomposeNothing() = runTest {
        val run = perform(Act.READY) { BoxVisuals() }
        assertEquals("scopes recomposed over $FRAMES idle frames (on ${run.frames} of them)", 0, run.scopes)
        // At rest the loop publishes every other frame (every frame during an idle micro): the stage really ran.
        assertTrue("poses published ${run.published} of $FRAMES", run.published >= FRAMES / 2)
        // And it published them without writing state: no snapshot observer re-runs a layer block, nothing wakes the
        // Recomposer, nothing tells the accessibility delegate a layer moved (the Portal's main thread at rest, 2026-11-29).
        assertEquals("state objects written over $FRAMES idle frames", 0, run.writes)
    }

    /** A trip writes where he stands each frame it moves him (his placement's one layer), and nothing once he has landed. */
    @Test fun onlyATripWritesStateAndOnlyWhileItMoves() = runTest {
        val run = perform(Act.READY, each = { i, bob ->
            if (i == 0) bob.aim(1280, 800, Spot.CENTRE, 800f)
            if (i == 10) bob.aim(1280, 800, Spot.PEEK, 800f)
        }) { BoxVisuals() }
        // One state (the trip) once a frame for the trip's frames (about a second), then nothing for the other nine.
        assertTrue("state writes ${run.writes} over a trip and $FRAMES frames", run.writes in 20..120)
    }

    @Test fun aLiveVoiceLevelRecomposesNothing() = runTest {
        // The mic level moves every frame while he listens (BoxVisuals): his lean and halo follow it in the layers only.
        val run = perform(Act.LISTENING) { i -> BoxVisuals(micLevel = 0.5f + 0.4f * sin(i / 6.0).toFloat()) }
        assertEquals("scopes recomposed over $FRAMES listening frames (on ${run.frames} of them)", 0, run.scopes)
        assertTrue("poses published ${run.published} of $FRAMES", run.published >= FRAMES - 1)
    }

    /** A finger on him every frame (a poke, a drag, his eyes on it): his springs move in the layers only. */
    @Test fun aFingerOnHimRecomposesNothing() = runTest {
        // Where he stands (the layout's aim, by hand: no layout pass here), and the top of his head on the screen.
        val p = BobLayout.place(1280, 800, Spot.CENTRE)
        val x = p.left + 240f * p.scale
        val y = p.top + 70f * p.scale
        var squashed = 1f
        var slid = 0f
        val run = perform(Act.READY, each = { i, bob ->
            if (i == 0) bob.aim(1280, 800, Spot.CENTRE, 800f)
            // The last frame's pose: did the finger really poke him and drag him?
            squashed = minOf(squashed, bob.director.pose.rootSy)
            slid = maxOf(slid, abs(bob.director.pose.shiftX))
            when {
                i % 120 == 1 -> bob.touchDown(x, y)
                i % 120 in 2..90 -> bob.touchMove(x + 2f * (i % 120), y)
                i % 120 == 91 -> bob.touchUp()
            }
        }) { BoxVisuals() }
        assertEquals("scopes recomposed over $FRAMES touched frames (on ${run.frames} of them)", 0, run.scopes)
        assertTrue("poses published ${run.published} of $FRAMES", run.published >= FRAMES * 3 / 4)
        assertTrue("the finger poked him (his height at the least ${squashed})", squashed < 0.97f)
        assertTrue("and dragged him ($slid px)", slid > 2f)
    }

    /** A trip from spot to spot (here the layout's aim, by hand: this test has no layout pass) moves layers only. */
    @Test fun aTripBetweenSpotsRecomposesNothing() = runTest {
        val run = perform(Act.READY, each = { i, bob ->
            if (i == 0) bob.aim(1280, 800, Spot.CENTRE, 800f)
            if (i % 150 == 10) bob.aim(1280, 800, if ((i / 150) % 2 == 0) Spot.PEEK else Spot.CENTRE, 800f)
        }) { BoxVisuals() }
        assertEquals("scopes recomposed over $FRAMES travelling frames (on ${run.frames} of them)", 0, run.scopes)
        // Every frame of a trip is published (and every other one at rest between them).
        assertTrue("poses published ${run.published} of $FRAMES", run.published >= FRAMES * 2 / 3)
    }

    /**
     * Bob OS's idle home: Bob at rest beside the tiles on the dock's raised line, with the shell's strip, tiles and dock
     * around him as the screen composes them. Nothing of the shell reads a frame's state in composition either.
     */
    @Test fun theShellsIdleHomeRecomposesNothing() = runTest {
        val bare = perform(Act.READY) { BoxVisuals() }
        val run = perform(Act.READY, shell = { OsModel() }, each = { i, bob -> if (i == 0) bob.aimIn(Spot.HOME) }) { BoxVisuals() }
        assertEquals("scopes recomposed over $FRAMES idle frames at home (on ${run.frames} of them)", 0, run.scopes)
        assertTrue("poses published ${run.published} of $FRAMES", run.published >= FRAMES / 2)
        assertEquals("state objects written over $FRAMES idle frames at home", 0, run.writes)
        // The strip, three tiles and the dock were really composed around him: far more scopes than the bare stage has
        // (156 against 47 measured).
        assertTrue("the shell's scopes ${run.composed}, the bare stage's ${bare.composed}", run.composed > bare.composed + 40)
    }

    /** A running timer counts down on its tile once a second ([ticking]), on the wall clock: a frame recomposes nothing. */
    @Test fun aTimerOnItsTileRecomposesNothingFromFrameToFrame() = runTest {
        val box = READY.copy(timers = listOf(TimerChip("t_pasta", "timer", "Pasta", System.currentTimeMillis() + 252_000)))
        val run = perform(Act.READY, shell = { OsModel() }, box = box, each = { i, bob -> if (i == 0) bob.aimIn(Spot.HOME) }) { BoxVisuals() }
        assertEquals("scopes recomposed over $FRAMES frames with a timer on its tile (on ${run.frames} of them)", 0, run.scopes)
    }

    /**
     * Opening an app from the home and going Home again: the surface changes and Bob walks to the corner and back. The
     * move recomposes what changed as it starts and as it settles, never once a frame: the surfaces grow and fade, and he
     * travels, in their layers.
     */
    @Test fun openingAnAppRecomposesOnlyAsTheMoveStartsAndSettles() = runTest {
        val home = OsModel()
        val timers = home.copy(stack = home.stack + Surface.App("app:time:timers"), recents = listOf("app:time:timers"))
        var os by mutableStateOf(home)
        val run = perform(Act.READY, shell = { os }, each = { i, bob ->
            if (i == 0) bob.aimIn(Spot.HOME)
            // Every 150 frames (2.5 s: a move takes about 350 ms) the other surface, as a tile's tap and the dock's Home do.
            if (i % 150 == 10) {
                os = if ((i / 150) % 2 == 0) timers else home
                bob.aimIn(restSpot(os.top))
            }
        }) { BoxVisuals() }
        // Four moves in ten seconds. Each recomposes on its first frame and on a few as its transitions end (3 a move
        // measured, 12 in all); a value read in composition would recompose on every frame of the move (306 measured).
        assertTrue("frames that recomposed: ${run.frames} of $FRAMES (${run.scopes} scopes)", run.frames in 4..4 * MOVE_FRAMES)
        assertTrue("poses published ${run.published} of $FRAMES", run.published >= FRAMES * 2 / 3)
    }

    /**
     * Going home again composes nothing of the home anew (row 32.2): its tiles stay composed under the app and are only
     * shown again. Composed afresh, the nine tiles were most of a switch's one 95 ms frame on the Portal. The frames of a
     * switch back home together compose fewer scopes than the home's tiles alone are.
     */
    @Test fun goingHomeAgainComposesNoTileAnew() = runTest {
        val home = OsModel()
        val tiles = firstComposition { HomeSurface(home, READY, onGo = { _, _ -> }) }
        val timers = home.copy(stack = home.stack + Surface.App("app:time:timers"), recents = listOf("app:time:timers"))
        var os by mutableStateOf(home)
        val run = perform(Act.READY, shell = { os }, each = { i, bob ->
            if (i == 0) bob.aimIn(Spot.HOME)
            if (i == 10) os = timers
            if (i == 160) os = home
        }) { BoxVisuals() }
        val back = run.perFrame.sliceArray(160 until 160 + MOVE_FRAMES).sum()
        assertTrue("scopes composed by the switch back home: $back, the home's tiles alone: $tiles", back < tiles)
    }

    /**
     * Opening Recents again composes none of its cards anew (row 32.2): kept once opened, like the home, under the
     * surface in front. Built from nothing each time, Recents cost about 50 ms of the Portal's main thread an open. The
     * frames of the second open together compose fewer scopes than Recents alone does the first time.
     */
    @Test fun reopeningRecentsComposesNoCardAnew() = runTest {
        val home = OsModel(recents = RECENT)
        val recents = home.copy(stack = home.stack + Surface.Recents)
        val cards = firstComposition { RecentsSurface(recents, onGo = { _, _ -> }, onCloseRecent = {}, onBack = {}) }
        assertReopensForLess(home, recents, cards)
    }

    /** All apps likewise (row 32.2): its tiles stay composed once opened; anew it cost about 64 ms an open on the Portal. */
    @Test fun reopeningAllAppsComposesNoTileAnew() = runTest {
        val home = OsModel()
        val apps = home.copy(stack = home.stack + Surface.App(Catalog.APPS), recents = listOf(Catalog.APPS))
        val tiles = firstComposition { AppsApp(apps, READY, onGo = { _, _ -> }) }
        assertReopensForLess(home, apps, tiles)
    }

    /**
     * A home kept out of sight does not tick (row 32.2): with a timer running and Settings in front, its Timers tile counts
     * nothing down, so the hidden home recomposes nothing over the seconds that follow. The clock runs (virtual time, one
     * vsync a frame); shown, the tile would recompose once a second. The dock holds only Settings, so nothing else ticks.
     */
    @Test fun aHiddenHomeDoesNotTick() = runTest {
        val box = READY.copy(timers = listOf(TimerChip("t_pasta", "timer", "Pasta", System.currentTimeMillis() + 600_000)))
        val home = OsModel(pins = listOf("app:settings"))
        val settings = home.copy(stack = home.stack + Surface.App("app:settings"), recents = listOf("app:settings"))
        var os by mutableStateOf(home)
        var settled = 0
        val run = perform(Act.READY, shell = { os }, box = box, each = { i, bob ->
            if (i == 0) bob.aimIn(Spot.HOME)
            if (i == 10) os = settings
            if (i == 120) settled = 1
            testScheduler.advanceTimeBy(VSYNC_NS / 1_000_000)
        }) { BoxVisuals() }
        check(settled == 1)
        val after = run.perFrame.sliceArray(120 until FRAMES).sum()
        assertEquals("scopes recomposed over the ${(FRAMES - 120) * VSYNC_NS / 1_000_000_000} s after the home was hidden", 0, after)
    }

    /** The probe itself: the same clock, the home in front, and its Timers tile does recompose as the seconds pass. */
    @Test fun aShownHomeTicks() = runTest {
        val box = READY.copy(timers = listOf(TimerChip("t_pasta", "timer", "Pasta", System.currentTimeMillis() + 600_000)))
        val home = OsModel(pins = listOf("app:settings"))
        val run = perform(Act.READY, shell = { home }, box = box, each = { i, bob ->
            if (i == 0) bob.aimIn(Spot.HOME)
            testScheduler.advanceTimeBy(VSYNC_NS / 1_000_000)
        }) { BoxVisuals() }
        assertTrue("scopes recomposed by the shown tile's countdown: ${run.scopes}", run.scopes > 0)
    }

    /** Opens [there] from [home], goes back, opens it again: the second open's frames compose fewer scopes than [fresh]. */
    private fun TestScope.assertReopensForLess(home: OsModel, there: OsModel, fresh: Int) {
        var os by mutableStateOf(home)
        val run = perform(Act.READY, shell = { os }, each = { i, bob ->
            if (i == 0) bob.aimIn(Spot.HOME)
            if (i == 10) os = there
            if (i == 160) os = home
            if (i == 310) os = there
        }) { BoxVisuals() }
        val again = run.perFrame.sliceArray(310 until 310 + MOVE_FRAMES).sum()
        assertTrue("scopes composed by opening it again: $again, composed fresh: $fresh", again < fresh)
    }

    /** The stage's layout aim, by hand (no layout pass here): [spot] on the Portal's screen, on the dock's raised line. */
    private fun BobState.aimIn(spot: Spot) = aim(1280, 800, spot, 800f, raise = dockLift(docked = true, 1280, 800))

    /** The scopes [content] composes the first time, as the stage's runs compose it. */
    private fun TestScope.firstComposition(content: @Composable () -> Unit): Int {
        val recomposer = Recomposer(coroutineContext)
        launch(BroadcastFrameClock()) { recomposer.runRecomposeAndApplyChanges() }
        runCurrent()
        val composition = Composition(Nowhere(), recomposer)
        val scopes = Scopes()
        composition.setObserver(scopes)
        composition.setContent { Locals(content) }
        val entered = scopes.entered
        composition.dispose()
        recomposer.cancel()
        return entered
    }

    /** What the layout nodes read when composed, as the window gives them on the device. */
    @Composable
    private fun Locals(content: @Composable () -> Unit) {
        CompositionLocalProvider(LocalDensity provides Density(1f), LocalLayoutDirection provides LayoutDirection.Ltr,
            LocalViewConfiguration provides Touch, LocalFontFamilyResolver provides NoFonts, content = content)
    }

    private class Run(val scopes: Int, val frames: Int, val published: Int, val composed: Int, val writes: Int, val perFrame: IntArray)

    /**
     * Composes the stage in [act] as the screen does (unpinned: his own frame loop), then runs [FRAMES] vsyncs, each
     * after [levels] gives that frame's inputs and [each] does what a person does then (a finger, a new spot): how many
     * scopes recomposed, on how many frames, and how many frames published a pose.
     */
    private fun TestScope.perform(act: Act, shell: (() -> OsModel)? = null, box: BoxModel = READY, each: (Int, BobState) -> Unit = { _, _ -> },
        levels: (Int) -> BoxVisuals): Run {
        val vsync = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext)
        launch(vsync) { recomposer.runRecomposeAndApplyChanges() }
        // Running before the stage composes, as the window's recomposer is (one that starts later recomposes everything once).
        runCurrent()
        val composition = Composition(Nowhere(), recomposer)
        val scopes = Scopes()
        composition.setObserver(scopes)
        val bob = BobState(SEED, pinned = null)
        var visuals by mutableStateOf(levels(0))
        composition.setContent {
            Locals {
                if (shell == null) {
                    BobStage(bob, art, act, Spot.CENTRE, NoSheet, { visuals }, running = true, quiet = false, card = false, reduced = false)
                } else Box {
                    // Bob OS around him, as BoxView composes a frame: the surface under him, the dock over him, the strip over all.
                    val os = shell()
                    OsSurface(shown = true, os, box, LIVE, reduced = false, onGo = { _, _ -> }, onBack = {}, onCloseRecent = {},
                        onNightCalm = {})
                    BobStage(bob, art, act, restSpot(os.top), NoSheet, { visuals }, running = true, quiet = false, card = false,
                        reduced = false, docked = true)
                    val pins = rememberDock(os)
                    OsDock(shown = true, pins, openPin(os, pins), box.timers, reduced = false, onGo = { _, _ -> })
                    OsStrip(box.screen, box.settings, LIVE, OsModel().strip(), dotOnly = false)
                }
            }
        }
        assertTrue("the observer saw the first composition", scopes.entered > 0)
        val composed = scopes.entered
        runCurrent()
        scopes.entered = 0
        // Every state object written from here on (the visuals are set only when a frame's levels change).
        var writes = 0
        val watch = Snapshot.registerApplyObserver { changed, _ -> writes += changed.size }
        var frames = 0
        var published = 0
        val perFrame = IntArray(FRAMES)
        var t = System.nanoTime()
        for (i in 0 until FRAMES) {
            val next = levels(i)
            if (next != visuals) visuals = next
            each(i, bob)
            val before = scopes.entered
            val shown = bob.published
            t += VSYNC_NS
            vsync.sendFrame(t)
            runCurrent()
            perFrame[i] = scopes.entered - before
            if (scopes.entered > before) frames++
            if (bob.published != shown) published++
            Snapshot.sendApplyNotifications()
        }
        watch.dispose()
        composition.dispose()
        recomposer.cancel()
        return Run(scopes.entered, frames, published, composed, writes, perFrame)
    }

    /** Counts the scopes that run: the first composition, then every recomposition. */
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

    /** Takes the stage's layout nodes and keeps none: only the composition runs here. */
    private class Nowhere : AbstractApplier<Any>(Unit) {
        override fun insertTopDown(index: Int, instance: Any) = Unit
        override fun insertBottomUp(index: Int, instance: Any) = Unit
        override fun remove(index: Int, count: Int) = Unit
        override fun move(from: Int, to: Int, count: Int) = Unit
        override fun onClear() = Unit
    }

    /** The layout nodes read these when composed (the window gives them on the device). */
    private object Touch : ViewConfiguration {
        override val longPressTimeoutMillis = 400L
        override val doubleTapTimeoutMillis = 300L
        override val doubleTapMinTimeMillis = 40L
        override val touchSlop = 8f
    }

    /**
     * Text asks for the fonts when it is composed and uses them only when measured, which nothing here is: the real
     * resolver over a context that holds nothing (the unit tests' android.jar answers every call with a default).
     */
    private val NoFonts = createFontFamilyResolver(ContextWrapper(null))

    /** A stand-in for every cut: nothing is drawn, so no pixels are needed. */
    private object Blank : ImageBitmap {
        override val width = 1
        override val height = 1
        override val colorSpace = ColorSpaces.Srgb
        override val hasAlpha = true
        override val config = ImageBitmapConfig.Argb8888
        override fun readPixels(buffer: IntArray, startX: Int, startY: Int, width: Int, height: Int, bufferOffset: Int, stride: Int) = Unit
        override fun prepareToDraw() = Unit
    }

    private companion object {
        /** Ten seconds at 60 Hz. */
        const val FRAMES = 600
        const val VSYNC_NS = 16_666_667L
        /** The frames of one move that may recompose: its first, and the few on which its transitions end (never its 21 or more). */
        const val MOVE_FRAMES = 6
        /** Five apps lately opened, as Recents shows them. */
        val RECENT = listOf("app:time:timers", "app:play:games", "app:settings", "app:media:gallery", "app:time:clock")
        /** Bob at rest, paired and welcomed, on a box that hears its wake word. */
        val READY = BoxModel(screen = Screen.Ready, hasToken = true)
        val LIVE = Live(wakePhrase = "Hey Bob", batteryPct = 82, micOn = true)
        /** The screen's seed with no device name ("bob"), as the renders. */
        val SEED = "bob".hashCode()
        val art = RigArt(Array(Part.entries.size) { Blank })
    }
}
