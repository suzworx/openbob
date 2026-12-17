package `fun`.openbob.box.ui

import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFontFamilyResolver
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * The print lets go of the selfie once it has gone (review, 2026-11-27): the photo never outlives the print. The real
 * [PolaroidPrint], composed on the JVM with the Recomposer driven one vsync at a time (as [StageRecompositionTest]):
 * the print stays while it fades and drops (duration-card-out, 300 ms), then nothing holds it or its bitmap.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PrintReleaseTest {
    @Test fun thePhotoIsLetGoOnceThePrintHasGone() = runTest {
        val vsync = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext)
        launch(vsync) { recomposer.runRecomposeAndApplyChanges() }
        runCurrent()
        val shot = Print(photo(), PrintLine.SENT)
        val held = Holder<Print>()
        var print by mutableStateOf<Print?>(shot)
        val composition = Composition(Nowhere(), recomposer)
        composition.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f), LocalLayoutDirection provides LayoutDirection.Ltr,
                LocalViewConfiguration provides Touch, LocalFontFamilyResolver provides NoFonts) {
                PolaroidPrint(print, reduced = false, onClose = {}, held = held)
            }
        }
        runCurrent()
        assertSame("the print holds the photo while the selfie's preview lasts", shot, held.value)

        // The selfie ends (BoxMachine drops it after previewS, or a tap closes it): the print fades and drops away over
        // duration-card-out (300 ms), which starts two frames on (one recomposes it, the next starts its exit).
        print = null
        frames(vsync, 15)
        assertSame("250 ms on, the last print still shows as it leaves", shot, held.value)
        frames(vsync, 9)
        assertNull("400 ms on it has gone, and nothing holds it or its photo", held.value)

        composition.dispose()
        recomposer.cancel()
    }

    /** [count] vsyncs at 60 Hz, each after the snapshot's changes are applied (the window does both every frame). */
    private fun TestScope.frames(vsync: BroadcastFrameClock, count: Int) {
        repeat(count) {
            Snapshot.sendApplyNotifications()
            clock += VSYNC_NS
            vsync.sendFrame(clock)
            runCurrent()
        }
    }

    private var clock = System.nanoTime()

    /** A selfie with nothing behind it: no pixels are drawn here (the mockable android.jar reads every size as 0). */
    private fun photo(): Bitmap {
        val unsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        return unsafe.javaClass.getMethod("allocateInstance", Class::class.java).invoke(unsafe, Bitmap::class.java) as Bitmap
    }

    /** Takes the print's layout nodes and keeps none: only the composition runs here. */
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

    private companion object {
        const val VSYNC_NS = 16_666_667L
        /** The print's line is composed, never measured, so no font is ever loaded through this context. */
        val NoFonts = createFontFamilyResolver(ContextWrapper(null))
    }
}
