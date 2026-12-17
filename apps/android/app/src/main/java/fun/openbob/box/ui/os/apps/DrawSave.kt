package `fun`.openbob.box.ui.os.apps

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import `fun`.openbob.box.SelfieUpload
import java.io.ByteArrayOutputStream

/*
 * Draw's "Save" (row 39.5): the page as a JPEG, the same picture the screen shows, for the Camera's own upload path
 * (BoxController.saveDrawing: the selfie mint, then the selfie upload), so the drawing lands in Photos like a photo.
 */

/** Where a save stands: the Save button's words and what shows after it. */
internal enum class DrawSave(val label: String) {
    IDLE("Save"), SAVING("Saving..."), SAVED("Save"), FAILED("Try again");
}

/** The one kind line after a failed save (the button then says "Try again"). */
internal const val SAVE_FAILED_LINE = "Bob couldn't save it"
internal const val SAVED_LINE = "Saved to Photos!"

/**
 * The page ([width] x [height] px, [pageColor] ARGB) with its [strokes] in [paints] (ARGB) at [brushPx], as a JPEG within
 * the upload's 1 MiB ([SelfieUpload.fit]), or null when none fits or the page has no size yet.
 */
internal fun drawingJpeg(strokes: List<Stroke>, width: Int, height: Int, brushPx: Float, pageColor: Int, paints: List<Int>): ByteArray? {
    if (width <= 0 || height <= 0) return null
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    try {
        val canvas = Canvas(bitmap)
        canvas.drawColor(pageColor)
        val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            strokeWidth = brushPx
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        for (s in strokes) {
            pen.color = paints[s.color.coerceIn(paints.indices)]
            if (s.dot) {
                pen.style = Paint.Style.FILL
                canvas.drawCircle(s.points[0], s.points[1], brushPx / 2, pen)
            } else {
                pen.style = Paint.Style.STROKE
                val path = Path().apply {
                    moveTo(s.points[0], s.points[1])
                    for (i in 2 until s.points.size step 2) lineTo(s.points[i], s.points[i + 1])
                }
                canvas.drawPath(path, pen)
            }
        }
        return SelfieUpload.fit(null) { quality, scale ->
            val out = if (scale == 1f) bitmap
            else Bitmap.createScaledBitmap(bitmap, (width * scale).toInt().coerceAtLeast(1), (height * scale).toInt().coerceAtLeast(1), true)
            ByteArrayOutputStream().use { stream ->
                out.compress(Bitmap.CompressFormat.JPEG, quality, stream)
                if (out !== bitmap) out.recycle()
                stream.toByteArray()
            }
        }
    } finally {
        bitmap.recycle()
    }
}

/** Bob's hop (px) for a saved picture: a little higher the more was drawn, from [HOP_MIN_PX] to [HOP_MAX_PX]. */
internal fun cheerHop(strokes: Int): Float =
    HOP_MIN_PX + (HOP_MAX_PX - HOP_MIN_PX) * (strokes.coerceIn(0, HOP_FULL_STROKES) / HOP_FULL_STROKES.toFloat())

internal const val HOP_MIN_PX = 24f
internal const val HOP_MAX_PX = 48f
private const val HOP_FULL_STROKES = 30
