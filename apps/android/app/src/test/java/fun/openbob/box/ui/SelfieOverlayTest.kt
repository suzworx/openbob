package `fun`.openbob.box.ui

import `fun`.openbob.box.Selfie
import `fun`.openbob.box.SelfieStage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The SelfieOverlay's countdown (data/bob-ds-v2 SelfieOverlay): 3, 2, 1, one numeral each duration-count in step with
 * Bob's voice, each fading in and settling from 1.12 over duration-state and fading out over duration-tap just before
 * the next; figures centred on countdown-y, low and clear of faces; the "Camera on" pill top right with a sky dot.
 */
class SelfieOverlayTest {
    private val start = 1_000_000L
    private val selfie = Selfie("selfie-1", countdownS = 3, previewS = 4, stage = SelfieStage.COUNTDOWN, countdownAtMs = start)

    private fun look(ms: Long, reduced: Boolean = false) = numeralLook(selfie, start + ms, reduced)

    @Test fun eachNumeralHasItsOwnSecondThenTheShot() {
        assertEquals(listOf(3, 3, 2, 2, 1, 1, 0), listOf(0L, 999, 1_000, 1_999, 2_000, 2_999, 3_000).map { look(it).digit })
        // Nothing shows before the count or at the shot.
        assertEquals(0f, look(-200).alpha, 0f)
        assertEquals(0f, look(3_000).alpha, 0f)
    }

    @Test fun aNumeralFadesInAndSettlesFromALittleLarger() {
        assertEquals(0f, look(0).alpha, 0f)
        assertEquals(1.12f, look(0).scale, 0.001f)
        // The entrance curve: most of the way there by half its 350 ms.
        assertTrue(look(175).alpha > 0.8f)
        assertEquals(1f, look(350).alpha, 0f)
        assertEquals(1f, look(350).scale, 0.001f)
        assertEquals(1f, look(700).alpha, 0f)
    }

    @Test fun itFadesOutJustBeforeTheNextAndTheNextFadesIn() {
        // Out over the last 120 ms of its second (duration-tap), on the exit curve.
        assertEquals(1f, look(880).alpha, 0f)
        val fading = look(940).alpha
        assertTrue("$fading", fading > 0f && fading < 1f)
        assertTrue(look(999).alpha < 0.05f)
        assertEquals(2, look(1_000).digit)
        assertEquals(0f, look(1_000).alpha, 0f)
        assertEquals(1f, look(1_350).alpha, 0f)
    }

    @Test fun reducedMotionFadesWithoutScaling() {
        for (ms in listOf(0L, 100, 350, 900, 990)) {
            assertEquals(1f, look(ms, reduced = true).scale, 0f)
            assertEquals(look(ms).alpha, look(ms, reduced = true).alpha, 0f)
        }
    }

    @Test fun theFiguresAreCentredLowOnCountdownY() {
        // The 220 px figures (Nunito's cap height, 0.705 em) centred on y 600: their baseline 77.5 px below it.
        assertEquals(600f + 0.705f * 220f / 2f, COUNT_BASELINE, 0.5f)
        assertEquals(220f, Type.countdown.fontSize.value, 0f)
        assertEquals(Bob.paper, Type.countdown.color)
    }

    @Test fun theCameraPillSaysCameraOnWithASkyDotNeverCoral() {
        assertEquals("Camera on", CAMERA_ON)
        assertEquals(Bob.sky, CAMERA_DOT)
        assertNotEquals(Bob.coral, CAMERA_DOT)
        assertEquals(36f, Type.pill.fontSize.value, 0f)
        assertEquals(Bob.paper, Type.pill.color)
        // 16 above and below its 36 px line: 68 px, centred on icons-y (82), so its top is the safe margin's 48.
        assertEquals(48, PILL_TOP)
    }
}
