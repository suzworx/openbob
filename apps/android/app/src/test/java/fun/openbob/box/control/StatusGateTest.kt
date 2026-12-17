package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StatusGateTest {
    private val status = ControlCodecTest.SAMPLE

    @Test
    fun theFirstStatusOnASocketAlwaysGoesUp() {
        assertTrue(StatusGate().due(status, nowMs = 0))
    }

    @Test
    fun anUnchangedStatusWaitsForTheThirtySecondBeat() {
        val gate = StatusGate()
        gate.sent(status, nowMs = 1_000)
        assertFalse(gate.due(status, nowMs = 6_000))
        assertFalse(gate.due(status, nowMs = 30_999))
        assertTrue(gate.due(status, nowMs = 31_000))
    }

    @Test
    fun anyChangedFieldGoesUpAtOnce() {
        val gate = StatusGate()
        gate.sent(status, nowMs = 0)
        for (changed in listOf(status.copy(volume = 5), status.copy(screenOn = false), status.copy(bobInFront = false),
            status.copy(batteryPercent = 99), status.copy(charging = null), status.copy(camera = true), status.copy(rssiDbm = null, wifiLevel = null))) {
            assertTrue(changed.toString(), gate.due(changed, nowMs = 5_000))
        }
    }

    @Test
    fun aNewSocketGetsTheStatusAgain() {
        val gate = StatusGate()
        gate.sent(status, nowMs = 0)
        gate.reset()
        assertTrue(gate.due(status, nowMs = 1))
    }

    @Test
    fun checkedEveryFiveSecondsAndAtLeastEveryThirty() {
        assertEquals(5_000L, StatusGate.CHECK_MS)
        assertEquals(30_000L, StatusGate.HEARTBEAT_MS)
    }
}
