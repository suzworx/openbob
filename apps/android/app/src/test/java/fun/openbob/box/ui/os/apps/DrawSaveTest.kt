package `fun`.openbob.box.ui.os.apps

import android.graphics.BitmapFactory
import android.graphics.Color
import `fun`.openbob.box.SelfieUpload
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/** Draw's Save (row 39.5): the page goes up as a real JPEG of what is on screen, within the upload's 1 MiB. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class DrawSaveTest {
    private val paper = Color.rgb(255, 253, 246)
    private val red = Color.rgb(240, 122, 106)
    private val paints = listOf(red, Color.BLUE)

    @Test fun thePageBecomesAJpegWithItsStrokesInTheirPaints() {
        val line = Stroke(0, listOf(20f, 50f, 180f, 50f))
        val dot = Stroke(1, listOf(100f, 120f))
        val jpeg = drawingJpeg(listOf(line, dot), 200, 160, 20f, paper, paints)
        assertNotNull(jpeg)
        jpeg!!
        assertTrue("a JPEG the server accepts (SOI + marker)", jpeg[0] == 0xFF.toByte() && jpeg[1] == 0xD8.toByte() && jpeg[2] == 0xFF.toByte())
        assertTrue(jpeg.size <= SelfieUpload.MAX_BYTES)
        val back = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)
        assertEquals(200, back.width)
        assertEquals(160, back.height)
        assertNear(red, back.getPixel(100, 50))
        assertNear(Color.BLUE, back.getPixel(100, 120))
        assertNear(paper, back.getPixel(10, 150))
    }

    @Test fun aPageWithNoSizeYetSavesNothing() {
        assertNull(drawingJpeg(listOf(Stroke(0, listOf(1f, 1f))), 0, 0, 20f, paper, paints))
    }

    @Test fun bobHopsHigherTheMoreWasDrawn() {
        assertEquals(HOP_MIN_PX, cheerHop(0), 0f)
        assertTrue(cheerHop(10) > cheerHop(1))
        assertEquals(HOP_MAX_PX, cheerHop(500), 0f)
    }

    @Test fun aFailedSaveOffersATryAgain() {
        assertEquals("Try again", DrawSave.FAILED.label)
        assertEquals("Save", DrawSave.IDLE.label)
    }

    private fun assertNear(want: Int, got: Int) {
        val close = abs(Color.red(want) - Color.red(got)) < 24 && abs(Color.green(want) - Color.green(got)) < 24 &&
            abs(Color.blue(want) - Color.blue(got)) < 24
        assertTrue("want #%06X got #%06X".format(want and 0xFFFFFF, got and 0xFFFFFF), close)
    }
}
