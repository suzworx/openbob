package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The live mirror's rules and its upload loop (row 15.2), pure: 1..5 fps, only while Bob's window is resumed and
 * unlocked, the camera's picture always black, one frame in flight (a newer one is dropped, never queued), and a 409
 * ending it. The Android half is MirrorCapture.
 */
class MirrorLoopTest {
    private val sent = ArrayList<ByteArray>()
    private val logs = ArrayList<String>()
    private var clock = 1_000L
    private val loop = MirrorLoop({ sent += it }, now = { clock }, log = { logs += it })

    @Test
    fun fpsIsBoundedToOneToFiveAndTheIntervalFollows() {
        assertEquals(1, MirrorPolicy.fps(0))
        assertEquals(1, MirrorPolicy.fps(1))
        assertEquals(5, MirrorPolicy.fps(5))
        assertEquals(5, MirrorPolicy.fps(6))
        assertEquals(1_000L, MirrorPolicy.intervalMs(0))
        assertEquals(1_000L, MirrorPolicy.intervalMs(1))
        assertEquals(500L, MirrorPolicy.intervalMs(2))
        assertEquals(333L, MirrorPolicy.intervalMs(3))
        assertEquals(250L, MirrorPolicy.intervalMs(4))
        assertEquals(200L, MirrorPolicy.intervalMs(5))
        assertEquals(200L, MirrorPolicy.intervalMs(9))
    }

    @Test
    fun aFrameIsTakenOnlyWhileBobsWindowIsResumedAndUnlocked() {
        loop.start(2)
        assertTrue(loop.mayCapture(resumed = true, locked = false))
        assertFalse(loop.mayCapture(resumed = false, locked = false))
        assertFalse(loop.mayCapture(resumed = true, locked = true))
        assertFalse(loop.mayCapture(resumed = false, locked = true))
        loop.stop(MirrorPolicy.Stop.LOCKED)
        assertFalse(loop.mayCapture(resumed = true, locked = false))
    }

    @Test
    fun theCameraPreviewIsBlackedOutNeverMirrored() {
        assertTrue(loop.blackedOut(cameraOn = true))
        assertFalse(loop.blackedOut(cameraOn = false))
    }

    @Test
    fun theFirstFrameIsDueAtOnceAndThenAtTheFps() {
        loop.start(5)
        assertTrue(loop.due(clock))
        assertTrue(loop.offer(ByteArray(10)))
        loop.sent(201)
        assertFalse(loop.due(clock + 199))
        assertTrue(loop.due(clock + 200))
        clock += 200
        assertTrue(loop.offer(ByteArray(10)))
        assertEquals(2, loop.frames)
    }

    @Test
    fun oneUploadInFlightAndAFrameDueMeanwhileIsDroppedNotQueued() {
        loop.start(5)
        assertTrue(loop.offer(ByteArray(10)))
        assertEquals(1, sent.size)
        assertFalse(loop.offer(ByteArray(11)))
        assertEquals(1, sent.size)
        assertEquals(1, loop.dropped)
        loop.sent(201)
        assertTrue(loop.offer(ByteArray(12)))
        assertEquals(2, sent.size)
        assertEquals(2, loop.frames)
    }

    @Test
    fun a409EndsTheLoopOnceAndNoFrameGoesAfterIt() {
        loop.start(2)
        assertTrue(loop.offer(ByteArray(10)))
        loop.sent(409)
        assertEquals(MirrorPolicy.Stop.NOT_MIRRORING, loop.stop)
        assertFalse(loop.requested)
        assertFalse(loop.offer(ByteArray(11)))
        assertEquals(1, sent.size)
        assertEquals(1, logs.count { it.startsWith("mirror ended") })
        assertTrue(logs.last().contains("reason=not_mirroring"))
        assertTrue(logs.last().contains("status=409"))
        // A late second 409 is not a second end: the first reason and one line are kept.
        loop.sent(409)
        assertEquals(MirrorPolicy.Stop.NOT_MIRRORING, loop.stop)
        assertEquals(1, logs.count { it.startsWith("mirror ended") })
    }

    @Test
    fun aFrameOverTheMiBLimitIsDroppedAndTheLoopGoesOn() {
        loop.start(1)
        assertFalse(loop.offer(ByteArray(MirrorPolicy.MAX_BYTES + 1)))
        assertTrue(sent.isEmpty())
        assertNull(loop.stop)
        assertEquals(1, loop.dropped)
        assertTrue(loop.offer(ByteArray(MirrorPolicy.MAX_BYTES)))
        assertEquals(1, sent.size)
    }

    @Test
    fun everyStopReasonEndsItAndTheFirstReasonIsKept() {
        for (reason in MirrorPolicy.Stop.entries) {
            val one = MirrorLoop({})
            one.start(2)
            one.stop(reason)
            assertEquals(reason, one.stop)
            assertFalse(one.requested)
            one.stop(MirrorPolicy.Stop.REMOTE_ENDED)
            assertEquals(reason, one.stop)
        }
    }

    @Test
    fun leavingTheForegroundEndsTheLoop() {
        loop.start(1)
        loop.foreground(true)
        assertNull(loop.stop)
        loop.foreground(false)
        assertEquals(MirrorPolicy.Stop.LEFT_FOREGROUND, loop.stop)
        assertFalse(loop.mayCapture(resumed = true, locked = false))
    }

    @Test
    fun aNewStartAfterAStopBeginsAFreshMirror() {
        loop.start(1)
        loop.stop(MirrorPolicy.Stop.STOPPED)
        loop.start(4)
        assertNull(loop.stop)
        assertTrue(loop.requested)
        assertEquals(4, loop.fps)
        assertTrue(loop.due(clock))
    }

    @Test
    fun aFrameThatFitsGoesAsItIs() {
        val jpeg = ByteArray(MirrorPolicy.MAX_BYTES)
        assertSame(jpeg, MirrorPolicy.fit(jpeg) { _, _ -> error("re-encoded a frame that fits") })
    }

    @Test
    fun aFrameOverTheCapIsReencodedSmallerUntilItFits() {
        assertEquals(1_048_576, MirrorPolicy.MAX_BYTES)
        val tried = ArrayList<Pair<Int, Float>>()
        val fitted = MirrorPolicy.fit(ByteArray(MirrorPolicy.MAX_BYTES + 1)) { quality, scale ->
            tried += quality to scale
            ByteArray(if (tried.size < 3) MirrorPolicy.MAX_BYTES + 1 else 500_000)
        }
        assertEquals(500_000, fitted!!.size)
        assertEquals(3, tried.size)
        assertEquals(MirrorPolicy.JPEG_QUALITY, tried.first().first)
        // Each try is no bigger than the last: lower quality first, then fewer pixels.
        for (i in 1 until tried.size) {
            assertTrue(tried[i].first <= tried[i - 1].first)
            assertTrue(tried[i].second <= tried[i - 1].second)
        }
    }

    @Test
    fun noReencodeThatFitsDropsTheFrame() {
        assertNull(MirrorPolicy.fit(ByteArray(MirrorPolicy.MAX_BYTES + 1)) { _, _ -> ByteArray(MirrorPolicy.MAX_BYTES + 1) })
    }
}
