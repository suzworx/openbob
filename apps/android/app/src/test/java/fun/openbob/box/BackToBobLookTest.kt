package `fun`.openbob.box

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import android.widget.Button
import androidx.compose.ui.graphics.toArgb
import `fun`.openbob.box.ui.Bob
import `fun`.openbob.box.ui.Part
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * D-40.1-b2: the "Back to Bob" button's look. TalkBack reads "Back to Bob" as a button, the disc is 58 dp in the 64 dp
 * target, a part that fails to load logs one line and the rest still draws. With -Pbob.shots a render at the Portal Go's
 * 160 dpi goes to docs/plans/evidence/40.1/ for self-QA; routine runs write nothing.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], qualifiers = "mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BackToBobLookTest {
    private val app = RuntimeEnvironment.getApplication()
    private val density = app.resources.displayMetrics.density
    private val logs = ArrayList<String>()

    /** The rig PNGs decoded by path from the source tree (the files the merged resources carry), through the view's load seam. */
    private val rig: (Part) -> Bitmap? = { part ->
        BitmapFactory.decodeFile(File("src/main/res/drawable-nodpi", "rig_${part.name.lowercase()}.png").path)
    }

    private fun laidOut(load: (Part) -> Bitmap? = rig): BackToBobOverlay.ButtonView {
        val px = (BackToBobOverlay.SIZE * density).toInt()
        return BackToBobOverlay.ButtonView(app, { logs += it }, load).apply {
            measure(View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY))
            layout(0, 0, px, px)
        }
    }

    private fun render(view: View): Bitmap =
        Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }

    @Test fun talkBackReadsBackToBobAsAButtonOn58dpDiscIn64dpTarget() {
        val view = laidOut()
        assertEquals("Back to Bob", view.contentDescription)
        assertEquals(Button::class.java.name, view.accessibilityClassName)
        assertTrue(view.isClickable)
        assertEquals(58f, view.discPx / density, 0.01f)
        assertTrue(BackToBobOverlay.SIZE >= 64)
        assertTrue(logs.isEmpty())
    }

    @Test fun aMissingPartLogsOneLineAndTheDiscStillDraws() {
        val view = laidOut { part -> if (part == Part.HEAD) throw IllegalStateException("gone") else rig(part) }
        val shot = render(view)
        assertEquals(listOf("back to bob art missing part=HEAD"), logs)
        // The disc's ink shows just inside its rim, left of centre (the head is gone, the visor still draws).
        val c = view.width / 2
        assertEquals(Bob.ink.toArgb(), shot.getPixel(c - (view.discPx / 2 * 0.8f).toInt(), c))
    }

    @Test fun rendersBobOnTheDisc() {
        val view = laidOut()
        val shot = render(view)
        val c = view.width / 2
        // Bob's head covers the centre, and the corners stay clear for the app behind.
        assertTrue(shot.getPixel(c, c) ushr 24 == 0xFF)
        val ink = Bob.ink.toArgb()
        assertTrue("Bob's head drew on the disc", (c - 12..c + 12).any { x -> (c - 12..c + 12).any { y -> shot.getPixel(x, y) != ink } })
        assertEquals(0, shot.getPixel(0, 0) ushr 24)
        if (System.getProperty("bob.shots") == null) return
        // A 4x copy for the eye, on a light and a dark ground, as it floats over any app.
        val scale = 4
        val w = view.width * scale
        val out = Bitmap.createBitmap(w * 2, view.height * scale, Bitmap.Config.ARGB_8888)
        Canvas(out).apply {
            drawColor(android.graphics.Color.rgb(0xF4, 0xF4, 0xF4))
            drawRect(w.toFloat(), 0f, out.width.toFloat(), out.height.toFloat(), Paint().apply { color = android.graphics.Color.rgb(0x20, 0x20, 0x20) })
            val big = Bitmap.createScaledBitmap(shot, w, view.height * scale, true)
            drawBitmap(big, 0f, 0f, null)
            drawBitmap(big, w.toFloat(), 0f, null)
        }
        val dir = File("../../../docs/plans/evidence/40.1").apply { mkdirs() }
        File(dir, "back-to-bob-button.png").outputStream().use { out.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
