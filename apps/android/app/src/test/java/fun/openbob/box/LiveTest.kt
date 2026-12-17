package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The screen composes from [Live]; Bob's levels change about a hundred times a second, so they go to [BoxVisuals] only
 * and are read in his draw, never in composition (PR #1468 review: a copy in Live recomposed the screen per level).
 */
class LiveTest {
    /**
     * The privacy dot's truth: Bob's own stream and camera session, as they open and close. The camera is on from the
     * moment it is asked to open (never later than the camera itself) until the shot, the end, or a failure to open.
     */
    @Test fun theDotFollowsTheMicStreamAndTheCameraSession() {
        val start = Live()
        assertFalse(start.micOn || start.cameraOn)
        assertTrue(start.sensed(Sensing.MIC_OPENED).micOn)
        assertFalse("a mic that failed to open is no mic", start.sensed(Sensing.MIC_UNAVAILABLE).micOn)
        assertFalse(start.sensed(Sensing.MIC_OPENED).sensed(Sensing.MIC_CLOSED).micOn)
        val opening = start.sensed(Sensing.MIC_OPENED).sensed(Sensing.CAMERA_OPENING)
        assertTrue(opening.cameraOn && opening.micOn)
        for (end in listOf(Sensing.CAMERA_SHOT, Sensing.CAMERA_RELEASED, Sensing.CAMERA_FAILED)) {
            assertFalse("$end", opening.sensed(end).cameraOn)
            assertTrue("$end leaves the mic as it was", opening.sensed(end).micOn)
        }
        // Released twice (the shot, then the selfie's end) is still off; the mic's events never touch the camera.
        assertFalse(opening.sensed(Sensing.CAMERA_SHOT).sensed(Sensing.CAMERA_RELEASED).cameraOn)
        assertTrue(opening.sensed(Sensing.MIC_CLOSED).cameraOn)
        assertEquals(Sensing.entries.size, 7)
    }

    @Test fun theLevelsNeverReachTheSnapshotTheScreenComposesFrom() {
        val live = Live::class.java.declaredFields.map { it.name }
        assertFalse(live.toString(), live.any { it.endsWith("Level") })
        assertTrue(BoxVisuals::class.java.declaredFields.map { it.name }.containsAll(listOf("micLevel", "speakLevel")))
    }
}
