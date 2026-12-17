package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** Plan 40.2 (D-40.2-r2): the started-host-set rule of [BoxRuntime], in the lifecycle orders Android delivers. */
class BoxRuntimeHostsTest {
    private class Host(val name: String) {
        override fun toString(): String = name
    }

    private val calls = mutableListOf<String>()
    private val runtime = BoxRuntime<Host>(
        start = { calls += "start" },
        stop = { calls += "stop" },
        showPill = { calls += "pill:$it" },
        close = { calls += "close" },
    )
    private val home = Host("home")
    private val split = Host("split")

    @Test
    fun bootStartsOnce() {
        runtime.attach(home)
        assertEquals(listOf("start"), calls)
        assertSame(home, runtime.current)
    }

    @Test
    fun splitStartNeverStops() {
        runtime.attach(home)
        runtime.attach(split)
        runtime.detach(home)
        assertEquals(listOf("start"), calls)
        assertSame(split, runtime.current)
    }

    @Test
    fun splitEndStopsOnceAtHomesStop() {
        runtime.attach(home)
        runtime.attach(split)
        runtime.detach(home)
        // Split ends: Android passes through HOME, then HOME goes away.
        runtime.attach(home)
        runtime.detach(split)
        assertEquals(listOf("start"), calls)
        runtime.detach(home)
        assertEquals(listOf("start", "stop", "pill:home"), calls)
    }

    @Test
    fun homeKeyDuringSplitKeepsOneStart() {
        runtime.attach(home)
        runtime.attach(split)
        // HOME's onStart before split's onStop.
        runtime.attach(home)
        runtime.detach(split)
        assertEquals(listOf("start"), calls)
        assertSame(home, runtime.current)
    }

    @Test
    fun homeKeyDuringSplitKeepsOneStartWhenSplitStopsFirst() {
        runtime.attach(split)
        runtime.attach(home)
        runtime.detach(home)
        runtime.attach(home)
        runtime.detach(split)
        assertEquals(listOf("start"), calls)
        assertSame(home, runtime.current)
    }

    @Test
    fun returnToSplitIsNeverDeaf() {
        runtime.attach(home)
        runtime.attach(split)
        runtime.detach(home)
        runtime.attach(home)
        runtime.attach(split)
        runtime.detach(home)
        assertEquals(listOf("start"), calls)
        assertSame(split, runtime.current)
    }

    @Test
    fun pauseWithoutStopNeverStops() {
        // onPause with no onStop delivers nothing to the runtime: Bob stays started.
        runtime.attach(home)
        runtime.attach(home)
        assertEquals(listOf("start"), calls)
    }

    @Test
    fun configChangeStopsAndStartsAndNeverPills() {
        runtime.register(home)
        runtime.attach(home)
        runtime.detach(home, changingConfigurations = true)
        runtime.unregister(home, finishing = false)
        val recreated = Host("home2")
        runtime.register(recreated)
        runtime.attach(recreated)
        assertEquals(listOf("start", "stop", "start"), calls)
        assertSame(recreated, runtime.current)
    }

    @Test
    fun finishingLastHostClosesOnceAndClearsHost() {
        runtime.register(home)
        runtime.attach(home)
        runtime.register(split)
        runtime.attach(split)
        runtime.detach(split)
        runtime.unregister(split, finishing = true)
        assertEquals(listOf("start"), calls)
        runtime.detach(home)
        runtime.unregister(home, finishing = true)
        runtime.unregister(home, finishing = true)
        assertEquals(1, calls.count { it == "close" })
        assertNull(runtime.current)
    }

    @Test
    fun splitFinishingLastWhileHomeIsAliveNeverClosesAndHomeRestartsTheSameBob() {
        runtime.register(home)
        runtime.attach(home)
        runtime.register(split)
        runtime.attach(split)
        // HOME is stopped behind the split, but alive.
        runtime.detach(home)
        // The split half finishes last (another app goes full screen): Bob stops, never closes.
        runtime.detach(split)
        runtime.unregister(split, finishing = true)
        assertEquals(listOf("start", "stop", "pill:split"), calls)
        assertSame(home, runtime.current)
        // Back home: the same Bob starts again.
        runtime.attach(home)
        assertEquals(listOf("start", "stop", "pill:split", "start"), calls)
        assertSame(home, runtime.current)
    }

    @Test
    fun lastHostDestroyedWhileFinishingClosesOnce() {
        runtime.register(home)
        runtime.attach(home)
        runtime.detach(home)
        runtime.unregister(home, finishing = true)
        runtime.unregister(home, finishing = true)
        assertEquals(listOf("start", "stop", "pill:home", "close"), calls)
        assertNull(runtime.current)
    }

    @Test
    fun doubleAttachDetachIsHarmless() {
        runtime.attach(home)
        runtime.attach(home)
        runtime.detach(home)
        runtime.detach(home)
        assertEquals(listOf("start", "stop", "pill:home"), calls)
    }
}
