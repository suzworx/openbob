package `fun`.openbob.box

import `fun`.openbob.box.control.ControlBridge
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Row 15.2: the control channel's mirror commands reach the one Bob of the process, and a start with no window is refused. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class MirrorControlTest {
    private val box = BoxController(RuntimeEnvironment.getApplication())

    @After
    fun closeBox() = box.close()

    /** A start can only be taken while a host has handed its window: otherwise the ack is an error and nothing captures. */
    @Test
    fun aMirrorStartWithNoWindowInFrontIsRefused() {
        assertEquals(ControlBridge.NOBODY, box.control(null, null, null, mirrorStart = 2))
    }

    /** A stop is always taken: with no window there is no loop to end, and the server is told so. */
    @Test
    fun aMirrorStopWithNoWindowIsStillTaken() {
        assertEquals(ControlBridge.TAKEN, box.control(null, null, null, mirrorStop = true))
    }

    /** The owner ended the remote session: the mirror ends with it, and the notice goes as before. */
    @Test
    fun aRemoteEndIsStillTaken() {
        assertEquals(ControlBridge.TAKEN, box.control(null, null, null, remote = false to null))
    }

    /** A late host callback after close must never build a fresh MirrorCapture (its executor would never be shut down). */
    @Test
    fun aHostCallbackAfterCloseNeverBuildsAFreshMirror() {
        box.close()
        box.mirrorPaused()
        box.stopMirror(MirrorPolicy.Stop.CLOSED)
        assertEquals(ControlBridge.NOBODY, box.control(null, null, null, mirrorStart = 2))
        assertEquals(ControlBridge.TAKEN, box.control(null, null, null, mirrorStop = true))
        assertEquals(ControlBridge.TAKEN, box.control(null, null, null, remote = false to null))
        val field = BoxController::class.java.getDeclaredField("mirror").apply { isAccessible = true }
        assertFalse((field.get(box) as Lazy<*>).isInitialized())
    }
}
