package `fun`.openbob.box.ui

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.float
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.DataInputStream
import java.io.File

/**
 * The Portal's rig is the round device's rig: every part sits and turns where apps/cardputer/assets/bob/rig/rig.json
 * (device px at 0.41) puts it, and every sprite is the cut it names, at its own pixels.
 */
class RigTableTest {
    private val rig: JsonObject = Json.parseToJsonElement(File(RIG).readText()).jsonObject
    private val scale = rig["scale"]!!.jsonPrimitive.float

    private fun JsonObject.xy(key: String): Pair<Float, Float> = this[key]!!.jsonArray.let { it[0].jsonPrimitive.float to it[1].jsonPrimitive.float }

    private fun assertAt(what: String, device: Pair<Float, Float>, artX: Float, artY: Float) {
        assertEquals("$what x", device.first, artX * scale, TOLERANCE)
        assertEquals("$what y", device.second, artY * scale, TOLERANCE)
    }

    @Test fun everyPoseHasTheOneBodyWhereTheRigPutsIt() {
        val poses = rig["poses"]!!.jsonObject
        assertEquals(setOf("helper", "curious", "thoughtful", "playful"), poses.keys)
        for ((name, pose) in poses) {
            val p = pose.jsonObject
            val head = p["head"]!!.jsonObject
            assertAt("$name head", head.xy("at"), Part.HEAD.x.toFloat(), Part.HEAD.y.toFloat())
            assertAt("$name seam", head.xy("seam_pivot"), Part.HEAD.pivotX, Part.HEAD.pivotY)
            assertAt("$name belly", p["belly"]!!.jsonObject.xy("at"), Part.BELLY.x.toFloat(), Part.BELLY.y.toFloat())
            val shared = p["shared"]!!.jsonObject
            for ((key, part) in listOf("footL" to Part.FOOT_L, "footR" to Part.FOOT_R, "visor" to Part.VISOR, "button" to Part.BUTTON)) {
                val s = shared[key]!!.jsonObject
                assertEquals(0f, s["rot"]!!.jsonPrimitive.float)
                assertEquals(1f, s["scale"]!!.jsonPrimitive.float)
                assertAt("$name $key", s.xy("pivot_at"), part.pivotX, part.pivotY)
            }
        }
    }

    @Test fun everyArmSitsOnItsOwnShoulderAndTurnsAboutIt() {
        val poses = rig["poses"]!!.jsonObject
        val parts = rig["parts"]!!.jsonObject
        val arms = mapOf("armL_down" to Part.ARM_L_DOWN, "armR_wave" to Part.ARM_R_WAVE, "armL_ear" to Part.ARM_L_EAR, "armR_down" to Part.ARM_R_DOWN,
            "armL_chin" to Part.ARM_L_CHIN, "armR_down2" to Part.ARM_R_DOWN2, "armL_up" to Part.ARM_L_UP, "armR_up" to Part.ARM_R_UP)
        var seen = 0
        for ((_, pose) in poses) {
            for ((key, arm) in pose.jsonObject["arms"]!!.jsonObject) {
                val part = arms.getValue(key)
                assertAt(key, arm.jsonObject.xy("shoulder"), part.pivotX, part.pivotY)
                val pivot = parts[key]!!.jsonObject.xy("pivot")
                assertAt("$key pivot in its cut", pivot, part.pivotX - part.x, part.pivotY - part.y)
                assertEquals(key, parts[key]!!.jsonObject["front"]!!.jsonPrimitive.content.toBoolean(), part.front)
                seen++
            }
        }
        assertEquals(8, seen)
    }

    @Test fun everySpriteIsItsCutAtItsOwnPixels() {
        for (part in Part.entries) {
            val name = "rig_" + part.name.lowercase()
            val file = File(RES, "$name.png")
            assertTrue("missing ${file.name}", file.exists())
            assertEquals("${file.name} size", part.w to part.h, pngSize(file))
        }
        // The cuts are the masters, byte for byte (one head, one belly: the per-pose copies are identical).
        val masters = mapOf("rig_head" to "head_playful", "rig_belly" to "belly_playful", "rig_visor" to "visor", "rig_button" to "button",
            "rig_foot_l" to "footL", "rig_foot_r" to "footR", "rig_arm_l_down" to "armL_down", "rig_arm_r_wave" to "armR_wave",
            "rig_arm_l_ear" to "armL_ear", "rig_arm_r_down" to "armR_down", "rig_arm_l_chin" to "armL_chin", "rig_arm_r_down2" to "armR_down2",
            "rig_arm_l_up" to "armL_up", "rig_arm_r_up" to "armR_up")
        for ((res, master) in masters) {
            assertTrue(res, File(RES, "$res.png").readBytes().contentEquals(File(File(RIG).parentFile, "$master.png").readBytes()))
        }
    }

    @Test fun theEyesCanLookAroundAndStayInsideTheVisor() {
        for (eye in listOf(Part.EYE_L, Part.EYE_R)) {
            assertTrue(eye.x - Rig.EYE_ROOM_X >= Part.VISOR.x && eye.y - Rig.EYE_ROOM_Y >= Part.VISOR.y)
            assertTrue(eye.x + eye.w + Rig.EYE_ROOM_X <= Part.VISOR.x + Part.VISOR.w)
            assertTrue(eye.y + eye.h + Rig.EYE_ROOM_Y <= Part.VISOR.y + Part.VISOR.h)
        }
        assertTrue(Rig.GAZE_X < Rig.EYE_ROOM_X && Rig.GAZE_Y < Rig.EYE_ROOM_Y)
        // The owner's painted eyes: about 79 px apart on an axis tilted about 8.4 degrees (the right eye higher).
        val dx = Part.EYE_R.pivotX - Part.EYE_L.pivotX
        val dy = Part.EYE_L.pivotY - Part.EYE_R.pivotY
        assertEquals(79.3f, kotlin.math.hypot(dx, dy), 1f)
        assertEquals(8.4, Math.toDegrees(kotlin.math.atan2(dy.toDouble(), dx.toDouble())), 0.5)
    }

    @Test fun armsComeInTheOwnersPairsNeverFlipped() {
        for (pair in Arms.entries) {
            assertTrue(pair.left.name.startsWith("ARM_L") && pair.right.name.startsWith("ARM_R"))
            assertNotEquals(pair.left, pair.right)
        }
        assertEquals(Part.ARM_L_DOWN to Part.ARM_R_DOWN, Arms.REST.left to Arms.REST.right)
        // A tuck folds each hand in toward the body: hanging arms turn up and in, raised arms down and in.
        assertEquals(-1f, Part.ARM_L_DOWN.tuck)
        assertEquals(1f, Part.ARM_R_DOWN.tuck)
        assertEquals(1f, Part.ARM_L_EAR.tuck)
        assertEquals(-1f, Part.ARM_R_WAVE.tuck)
    }

    @Test fun theEarmuffsSitOverHisEarsInsideTheCanvasAndFadeIn() {
        val alpha = alphaRow(File(RES, "rig_head.png"), Earmuffs.CUP_Y.toInt() - Part.HEAD.y)
        val solid = alpha.indices.filter { alpha[it] > 128 }
        val edges = listOf(solid.first() + Part.HEAD.x, solid.last() + Part.HEAD.x)
        for ((cup, edge) in Earmuffs.CUPS.zip(edges)) {
            // Centred on the shell's edge (a muff over the ear, half on him), never clipped by the canvas.
            assertEquals("cup over the edge at x $edge", edge.toFloat(), cup.x, Earmuffs.CUP_RX / 2)
            assertTrue(cup.x - Earmuffs.CUP_RX >= 0f && cup.x + Earmuffs.CUP_RX <= Rig.CANVAS)
            assertTrue(cup.y - Earmuffs.CUP_RY >= Part.VISOR.y && cup.y + Earmuffs.CUP_RY <= Part.HEAD.pivotY)
        }
        // The slot: put on, it fades in over PROP_FADE_MS; taken off, it fades out and the slot empties.
        val d = BobDirector(1)
        d.place(Act.READY, 10_000, 60_000)
        d.frame(10_000, 10_000, 12, 0f, 0f, 0, 0)
        assertEquals(Prop.NONE to 0f, d.pose.prop to d.pose.propA)
        d.prop = Prop.EARMUFFS
        var t = 10_000L
        while (t < 10_400) { t += 16; d.frame(t, t, 12, 0f, 0f, 0, 0) }
        assertEquals(Prop.EARMUFFS to 1f, d.pose.prop to d.pose.propA)
        d.prop = Prop.NONE
        while (t < 10_800) { t += 16; d.frame(t, t, 12, 0f, 0f, 0, 0) }
        assertEquals(Prop.NONE, d.pose.prop)
    }

    @Test fun theMoonFloatsByHisHeadInsideTheCanvasAndNeverOverTheVisor() {
        val moon = androidx.compose.ui.geometry.Rect(Moon.C, Moon.R)
        assertTrue("inside the canvas: $moon", moon.left >= 0f && moon.top >= 0f && moon.right <= Rig.CANVAS && moon.bottom <= Rig.CANVAS)
        val visor = androidx.compose.ui.geometry.Rect(Part.VISOR.x.toFloat(), Part.VISOR.y.toFloat(),
            (Part.VISOR.x + Part.VISOR.w).toFloat(), (Part.VISOR.y + Part.VISOR.h).toFloat())
        assertTrue("clear of the visor: $moon over $visor", !moon.overlaps(visor))
        // By his head: level with the shell's top half, beside it.
        assertTrue(moon.center.y < Part.VISOR.y + Part.VISOR.h && moon.left >= Part.VISOR.x + Part.VISOR.w)
    }

    @Test fun theCameraFloatsAtElevenInsideTheCanvasClearOfTheVisorAndTheHead() {
        // Its corners turned by its lean about its centre: all on the canvas, none over the visor or the head shell.
        val b = Camera.BOUNDS
        val r = Math.toRadians(Camera.DEG.toDouble())
        val corners = listOf(b.topLeft, b.topRight, b.bottomLeft, b.bottomRight).map {
            Camera.C.x + (it.x * Math.cos(r) - it.y * Math.sin(r)).toFloat() to Camera.C.y + (it.x * Math.sin(r) + it.y * Math.cos(r)).toFloat()
        }
        val left = corners.minOf { it.first }
        val right = corners.maxOf { it.first }
        val top = corners.minOf { it.second }
        val bottom = corners.maxOf { it.second }
        assertTrue("inside the canvas", left >= 0f && top >= 0f && right <= Rig.CANVAS && bottom <= Rig.CANVAS)
        assertTrue("left of the visor and its eyes", right < Part.VISOR.x && right < Part.EYE_L.x)
        // Clear of the head shell: at each of its rows the shell starts right of the camera.
        for (y in top.toInt()..bottom.toInt()) {
            val row = y - Part.HEAD.y
            if (row < 0 || row >= Part.HEAD.h) continue
            val solid = alphaRow(File(RES, "rig_head.png"), row).indexOfFirst { it > 128 }
            if (solid >= 0) assertTrue("clear of the shell at y $y", right < solid + Part.HEAD.x)
        }
        // It rides the one prop slot and fades in like the others.
        val d = BobDirector(1)
        d.place(Act.READY, 10_000, 60_000)
        d.frame(10_000, 10_000, 12, 0f, 0f, 0, 0)
        d.prop = Prop.CAMERA
        var t = 10_000L
        while (t < 10_400) { t += 16; d.frame(t, t, 12, 0f, 0f, 0, 0) }
        assertEquals(Prop.CAMERA to 1f, d.pose.prop to d.pose.propA)
    }

    @Test fun theShhHandStaysOnTheCanvasAndItsFingerTouchesTheVisorsLowerEdgeUnderTheEye() {
        val arm = Shh.ARM
        // The hand once up, turned about its shoulder (with a little sway either side): all of it on the canvas.
        fun up(x: Float, y: Float, deg: Float): Pair<Float, Float> {
            val r = Math.toRadians(deg.toDouble())
            val dx = x - arm.pivotX
            val dy = y - arm.pivotY
            return (arm.pivotX + dx * Math.cos(r) - dy * Math.sin(r)).toFloat() to (arm.pivotY + dx * Math.sin(r) + dy * Math.cos(r)).toFloat()
        }
        for (deg in listOf(Shh.DEG - 2f, Shh.DEG, Shh.DEG + 2f)) {
            for (cx in listOf(arm.x, arm.x + arm.w)) for (cy in listOf(arm.y, arm.y + arm.h)) {
                val (x, y) = up(cx.toFloat(), cy.toFloat(), deg)
                assertTrue("hand corner ($x, $y) at $deg", x >= 0f && y >= 0f && x <= Rig.CANVAS && y <= Rig.CANVAS)
            }
        }
        // The finger's tip (the top of its round end) and the round end's middle, once the hand is up.
        val f = Shh.FINGER
        val (_, tipY) = up(arm.x + f.center.x, arm.y + f.top, Shh.DEG)
        val (endX, endY) = up(arm.x + f.center.x, arm.y + f.top + f.width / 2, Shh.DEG)
        // It lands on the visor's lower edge there: its round end straddles the glass's last row.
        val col = endX.toInt() - Part.VISOR.x
        val edge = (0 until Part.VISOR.h).last { alphaRow(File(RES, "rig_visor.png"), it)[col] > 128 } + Part.VISOR.y
        assertTrue("tip $tipY above the visor edge $edge", tipY < edge)
        assertTrue("round end $endY on the visor edge $edge", endY > edge - f.width && endY < edge + f.width / 2)
        // And never over an eye: the whole finger is below the left eye's cut.
        val eye = Part.EYE_L
        assertTrue("tip $tipY under the eye", tipY > eye.y + eye.h)
        // Nor does it borrow clay from outside its own cut.
        assertTrue(f.left + Shh.FROM.x >= 0f && f.right + Shh.FROM.x <= arm.w && f.bottom + Shh.FROM.y <= arm.h)
        // The prop drives it: put on, the thoughtful pair comes in and the hand turns up; taken off, it goes back.
        val d = BobDirector(1)
        d.place(Act.READY, 10_000, 60_000)
        d.frame(10_000, 10_000, 12, 0f, 0f, 0, 0)
        d.prop = Prop.SHH
        var t = 10_000L
        while (t < 11_200) { t += 16; d.frame(t, t, 12, 0f, 0f, 0, 0) }
        assertEquals(Prop.SHH to Arms.CHIN.left, d.pose.prop to d.pose.armL)
        assertEquals(1f, d.shh)
        assertEquals("turned up by the shh", Shh.DEG + d.pose.headDeg, d.pose.armLDeg, 1.5f)
        d.prop = Prop.NONE
        while (t < 12_600) { t += 16; d.frame(t, t, 12, 0f, 0f, 0, 0) }
        assertEquals(Prop.NONE to Arms.REST.left, d.pose.prop to d.pose.armL)
        assertEquals(0f, d.shh)
    }

    /** One row's alpha of an 8-bit RGBA, non-interlaced PNG (the rig's cuts), unfiltered. */
    private fun alphaRow(file: File, row: Int): IntArray {
        val bytes = file.readBytes()
        val (w, h) = pngSize(file)
        val idat = java.io.ByteArrayOutputStream()
        var at = 8
        while (at < bytes.size) {
            val len = java.nio.ByteBuffer.wrap(bytes, at, 4).int
            val type = String(bytes, at + 4, 4, Charsets.US_ASCII)
            if (type == "IDAT") idat.write(bytes, at + 8, len)
            at += 12 + len
        }
        val raw = java.util.zip.InflaterInputStream(idat.toByteArray().inputStream()).readBytes()
        val stride = w * 4
        var prev = IntArray(stride)
        for (y in 0 until h) {
            val f = raw[y * (stride + 1)].toInt()
            val cur = IntArray(stride)
            for (i in 0 until stride) {
                val x = raw[y * (stride + 1) + 1 + i].toInt() and 0xFF
                val a = if (i >= 4) cur[i - 4] else 0
                val b = prev[i]
                val c = if (i >= 4) prev[i - 4] else 0
                cur[i] = (x + when (f) {
                    1 -> a
                    2 -> b
                    3 -> (a + b) / 2
                    4 -> { val pa = Math.abs(b - c); val pb = Math.abs(a - c); val pc = Math.abs(a + b - 2 * c); if (pa <= pb && pa <= pc) a else if (pb <= pc) b else c }
                    else -> 0
                }) and 0xFF
            }
            if (y == row) return IntArray(w) { cur[it * 4 + 3] }
            prev = cur
        }
        error("row $row outside ${file.name}")
    }

    private fun pngSize(file: File): Pair<Int, Int> = DataInputStream(file.inputStream()).use { s ->
        s.skipBytes(16)
        s.readInt() to s.readInt()
    }

    private companion object {
        const val RIG = "../../cardputer/assets/bob/rig/rig.json"
        const val RES = "src/main/res/drawable-nodpi"
        /** rig.json rounds device px to 0.1. */
        const val TOLERANCE = 0.06f
    }
}
