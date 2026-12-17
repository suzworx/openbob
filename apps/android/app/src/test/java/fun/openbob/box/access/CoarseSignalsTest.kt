package `fun`.openbob.box.access

import android.media.AudioManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** D24/E-9.2-d: only the coarse signal reaches the controller; the package itself never leaves the service. */
class CoarseSignalsTest {
    private val own = "fun.openbob.box"

    @Test
    fun anotherAppIsAppAndBobsOwnScreenIsNone() {
        assertEquals(CoarseSignal.APP, CoarseSignals.of("com.example.nanit", own, AudioManager.MODE_NORMAL))
        assertEquals(CoarseSignal.NONE, CoarseSignals.of(own, own, AudioManager.MODE_NORMAL))
        assertEquals(CoarseSignal.NONE, CoarseSignals.of(null, own, AudioManager.MODE_NORMAL))
    }

    @Test
    fun aCallWinsOverWhateverIsInFront() {
        for (mode in listOf(AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)) {
            assertEquals("mode $mode", CoarseSignal.CALL, CoarseSignals.of("com.example.nanit", own, mode))
            assertEquals("mode $mode", CoarseSignal.CALL, CoarseSignals.of(own, own, mode))
            assertEquals("mode $mode", CoarseSignal.CALL, CoarseSignals.of(null, own, mode))
        }
    }

    @Test
    fun otherAudioModesAreNotACall() {
        for (mode in listOf(AudioManager.MODE_NORMAL, AudioManager.MODE_RINGTONE)) {
            assertEquals("mode $mode", CoarseSignal.NONE, CoarseSignals.of(null, own, mode))
            assertEquals("mode $mode", CoarseSignal.APP, CoarseSignals.of("com.example.nanit", own, mode))
            assertEquals("mode $mode", false, CoarseSignals.isCallMode(mode))
        }
    }

    @Test
    fun onlyACallAudioModeSeedsACall() {
        for (mode in listOf(AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)) {
            assertEquals("mode $mode", true, CoarseSignals.isCallMode(mode))
        }
    }

    /** The controller never guesses: no signal is unknown, and only a real connected signal ends or starts a call. */
    @Test
    fun aMissingSignalIsUnknownAndARealOneSaysYesOrNo() {
        assertNull(CallSignals.active(null))
        assertEquals(false, CallSignals.active(CoarseSignal.NONE))
        assertEquals(false, CallSignals.active(CoarseSignal.APP))
        assertEquals(true, CallSignals.active(CoarseSignal.CALL))
    }
}
