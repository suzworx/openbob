package `fun`.openbob.box.audio

import `fun`.openbob.box.os.KitchenSignal
import kotlin.math.pow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * E-9.2-b5: the small seam around [RoomLevel] that holds whether Bob's own voice is playing. A stop while he speaks must
 * free the meter (BoxController.stop calls [RoomMeter.speech] false), or every later reading would be marked own.
 */
class RoomMeterTest {
    private fun dbfs(db: Double): Float = 10.0.pow(db / 20).toFloat()

    private fun RoomMeter.steady(rms: Float, ms: Int, stepMs: Int = 10): Float {
        var top = 0f
        repeat(ms / stepMs) { top = maxOf(top, feed(rms, stepMs.toFloat())) }
        return top
    }

    @Test
    fun aStopWhileBobSpeaksLeavesTheMeterFreeToMoveAgain() {
        val meter = RoomMeter()
        meter.speech(true)
        meter.steady(dbfs(-25.0), 10_000)
        assertEquals("his voice never raises the room", 0f, meter.level, 0f)
        // The box stopped mid-speech: BoxController.stop() calls this, so PlaybackDrained is not needed.
        meter.speech(false)
        meter.steady(dbfs(-25.0), 10_000)
        assertTrue("the room reads again after the stop: ${meter.level}", meter.level >= KitchenSignal.BUSY_ROOM)
    }

    @Test
    fun hisVoiceHoldsTheRoomsLastReadingAndLetsItGoAfter() {
        val meter = RoomMeter()
        meter.steady(dbfs(-25.0), 10_000)
        val busy = meter.level
        assertTrue("busy first: $busy", busy >= KitchenSignal.BUSY_ROOM)
        meter.speech(true)
        meter.steady(0f, 12_000)
        assertEquals("his voice's silence does not release the room", busy, meter.level, 1e-5f)
        meter.speech(false)
        meter.steady(0f, 12_000)
        assertTrue("the room releases once he stops: ${meter.level}", meter.level < KitchenSignal.BUSY_ROOM)
    }

    @Test
    fun resetClearsTheRoomEvenWhileHeSpeaks() {
        val meter = RoomMeter()
        meter.steady(dbfs(-25.0), 10_000)
        meter.speech(true)
        meter.reset()
        assertEquals(0f, meter.level, 0f)
    }
}
