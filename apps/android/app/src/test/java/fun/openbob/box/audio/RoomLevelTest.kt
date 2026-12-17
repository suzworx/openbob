package `fun`.openbob.box.audio

import `fun`.openbob.box.os.KitchenSignal
import kotlin.math.pow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** E-9.2-b2: the slow room level behind the kitchen signal's noise term. Pure JVM: no clock, no microphone. */
class RoomLevelTest {
    private fun dbfs(db: Double): Float = 10.0.pow(db / 20).toFloat()

    /** Feeds [ms] of a steady [rms] in [stepMs] steps; the highest level it reached. */
    private fun RoomLevel.steady(rms: Float, ms: Int, stepMs: Int = 10): Float {
        var top = 0f
        repeat(ms / stepMs) { top = maxOf(top, feed(rms, stepMs.toFloat())) }
        return top
    }

    @Test
    fun aSteadilyNoisyRoomIsBusyWithinTenSeconds() {
        val room = RoomLevel()
        val kitchen = dbfs(-25.0) // loudness ~0.61, so the 0.3 bar is crossed in about 3 s
        room.steady(kitchen, 2_000)
        assertTrue("still quiet after 2 s: ${room.level}", room.level < KitchenSignal.BUSY_ROOM)
        room.steady(kitchen, 8_000)
        assertTrue("busy after 10 s: ${room.level}", room.level >= KitchenSignal.BUSY_ROOM)
    }

    @Test
    fun oneShortLoudBurstNeverMakesTheRoomBusy() {
        val room = RoomLevel()
        // A door slam: 0.3 s at full scale, then quiet. It peaks near 0.07.
        val slam = room.steady(1f, 300)
        assertTrue("a 0.3 s slam peaked at $slam", slam < KitchenSignal.BUSY_ROOM)
        // A whole second at full scale stays under the bar too (about 0.22).
        assertTrue("1 s at full scale", RoomLevel().steady(1f, 1_000) < KitchenSignal.BUSY_ROOM)
        // And the slam is gone well inside the release time.
        room.steady(0f, 5_000)
        assertTrue("back under the bar: ${room.level}", room.level < KitchenSignal.BUSY_ROOM)
    }

    @Test
    fun silenceStaysExactlyZero() {
        val room = RoomLevel()
        repeat(600) { room.feed(0f, 10f) }
        assertEquals(0f, room.level, 0f)
        // A meter reading under the loudness floor is silence as well.
        repeat(600) { room.feed(dbfs(-60.0), 10f) }
        assertEquals(0f, room.level, 0f)
    }

    @Test
    fun aLongNoisyStretchNeverGoesOverOne() {
        val top = RoomLevel().steady(1f, 300_000)
        assertTrue("top=$top", top <= 1f)
        assertEquals(1f, top, 1e-3f)
    }

    @Test
    fun resetGoesBackToSilenceAtOnce() {
        val room = RoomLevel()
        room.steady(dbfs(-25.0), 30_000)
        assertTrue("busy before the reset: ${room.level}", room.level >= KitchenSignal.BUSY_ROOM)
        room.reset()
        assertEquals(0f, room.level, 0f)
        room.steady(0f, 10_000)
        assertEquals(0f, room.level, 0f)
    }

    /**
     * E-9.2-b5: Bob's own voice (speaking, or a sound of his playing) is never room noise. Marked own, its readings are
     * dropped: they never raise the meter, and a busy room holds through them rather than falling as he goes quiet.
     */
    @Test
    fun bobsOwnVoiceIsNeverRoomNoise() {
        val room = RoomLevel()
        repeat(600) { room.feed(1f, 10f, own = true) }
        assertEquals("his voice alone is silence", 0f, room.level, 0f)
        // A busy room stays busy while he talks: own readings neither add nor release.
        room.steady(dbfs(-25.0), 10_000)
        val busy = room.level
        assertTrue("busy first: $busy", busy >= KitchenSignal.BUSY_ROOM)
        repeat(1_000) { room.feed(0f, 10f, own = true) }
        assertEquals("the room's reading holds through his voice", busy, room.level, 1e-5f)
        // Once he stops, the room reads again and lets go.
        room.steady(0f, 12_000)
        assertTrue("released after his voice: ${room.level}", room.level < KitchenSignal.BUSY_ROOM)
    }

    @Test
    fun theSameSteadySoundLandsOnTheSameNumberAtAnyStep() {
        val kitchen = dbfs(-25.0)
        // 10 s of it three ways. The 10 ms steps stay above the follower's silence floor (its first step is ~0.0015),
        // so no step is dropped and the three runs are the same curve.
        val fine = RoomLevel().apply { steady(kitchen, 10_000, stepMs = 10) }.level
        val coarse = RoomLevel().apply { steady(kitchen, 10_000, stepMs = 100) }.level
        val one = RoomLevel().apply { feed(kitchen, 10_000f) }.level
        assertEquals(fine, coarse, 1e-3f)
        assertEquals(fine, one, 1e-3f)
    }
}
