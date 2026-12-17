package `fun`.openbob.box

import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.ui.PICTURE_PX
import `fun`.openbob.box.ui.pictureSampleSize
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Row 42.1 (I-42.1-s): the server's picture opens Bob's full-screen picture surface, fetched by its id only; it closes
 * after its seconds or at a tap, and a fetch that fails closes it with picture_failed.
 */
class PictureSurfaceTest {
    private var ids = 0
    private val machine = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef", newId = { "${it}_${"%016d".format(++ids)}" })
    private var model = BoxModel()
    private var now = 1_000_000L
    private lateinit var fx: List<Effect>
    private val id = "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab"

    private fun on(e: BoxEvent): BoxModel {
        val step = machine.step(model, e, now)
        model = step.model
        fx = step.effects
        return model
    }

    private fun ready() {
        model = model.copy(hasToken = true)
        on(BoxEvent.SocketOpened)
        on(BoxEvent.Message(Server.Welcome(assistantName = true, deviceName = "Kitchen Bob", typedTurn = true)))
    }

    private fun picture(layout: Server.Picture.Layout = Server.Picture.Layout.FULL, seconds: Int = 12) =
        on(BoxEvent.Message(Server.Picture(id, "A sea otter holding a rock", "Wikimedia Commons", seconds, layout)))

    @Test
    fun `the message opens the surface and fetches the picture by its id`() {
        ready()
        picture()
        val p = model.picture!!
        assertEquals(id, p.id)
        assertEquals(Server.Picture.Layout.FULL, p.layout)
        // Before its first frame only the fetch's cap runs: its seconds and five more.
        assertEquals(now + 17_000, p.untilMs)
        assertEquals(listOf(Effect.FetchPicture(id)), fx.filterIsInstance<Effect.FetchPicture>())
        assertFalse(p.shown)
    }

    @Test
    fun `the first frame logs the time from the message, once`() {
        ready()
        picture(Server.Picture.Layout.CLUE)
        now += 340
        on(BoxEvent.PictureShown(id))
        assertTrue(model.picture!!.shown)
        assertEquals(listOf(Effect.PictureShown(340)), fx.filterIsInstance<Effect.PictureShown>())
        on(BoxEvent.PictureShown(id))
        assertTrue(fx.none { it is Effect.PictureShown })
    }

    @Test
    fun `the timer closes it its seconds after the first frame, not the message`() {
        ready()
        picture(seconds = 8)
        now += 2_000
        on(BoxEvent.PictureShown(id))
        now += 7_999
        on(BoxEvent.Tick)
        assertNotNull(model.picture)
        now += 1
        on(BoxEvent.Tick)
        assertNull(model.picture)
        assertEquals(listOf(Effect.EndPicture(failed = false)), fx.filterIsInstance<Effect.EndPicture>())
    }

    @Test
    fun `a tap closes it and starts no turn`() {
        ready()
        picture()
        on(BoxEvent.PictureShown(id))
        on(BoxEvent.Tap)
        assertNull(model.picture)
        assertEquals(Screen.Ready, model.screen)
        assertTrue(fx.none { it is Effect.StartCapture })
        assertEquals(listOf(Effect.EndPicture(failed = false)), fx.filterIsInstance<Effect.EndPicture>())
    }

    @Test
    fun `a tap while the picture is still fetched is Bob's and talks`() {
        ready()
        picture()
        on(BoxEvent.Tap)
        assertEquals(Screen.Listening, model.screen)
        assertTrue(fx.any { it is Effect.StartCapture })
        assertTrue(fx.none { it is Effect.EndPicture })
    }

    @Test
    fun `a tap during a selfie goes to the selfie, over the picture`() {
        ready()
        picture()
        on(BoxEvent.PictureShown(id))
        model = model.copy(selfie = Selfie("s1", 3, 4, receivedAtMs = now, stage = SelfieStage.PREVIEW))
        on(BoxEvent.Tap)
        assertNull(model.selfie)
        assertTrue(fx.any { it is Effect.EndSelfie })
        assertNotNull(model.picture)
        assertTrue(fx.none { it is Effect.EndPicture })
    }

    @Test
    fun `a failed fetch closes it with picture_failed`() {
        ready()
        picture()
        on(BoxEvent.PictureFailed(id))
        assertNull(model.picture)
        assertEquals(listOf(Effect.EndPicture(failed = true)), fx.filterIsInstance<Effect.EndPicture>())
    }

    @Test
    fun `a late answer for an older picture changes nothing`() {
        ready()
        picture()
        on(BoxEvent.PictureFailed("00000000-0000-4000-8000-000000000000"))
        assertNotNull(model.picture)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun `a fetch that never lands closes at its cap as picture_failed`() {
        ready()
        picture(seconds = 8)
        now += 12_999
        on(BoxEvent.Tick)
        assertNotNull(model.picture)
        now += 1
        on(BoxEvent.Tick)
        assertNull(model.picture)
        assertEquals(listOf(Effect.EndPicture(failed = true)), fx.filterIsInstance<Effect.EndPicture>())
    }

    @Test
    fun `the system's Back closes it and goes no further`() {
        ready()
        picture()
        on(BoxEvent.PictureShown(id))
        on(BoxEvent.ClosePicture)
        assertNull(model.picture)
        assertEquals(Screen.Ready, model.screen)
        assertEquals(listOf(Effect.EndPicture(failed = false)), fx.filterIsInstance<Effect.EndPicture>())
        on(BoxEvent.ClosePicture)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun `a spoken back closes it and never reaches Bob OS`() {
        ready()
        picture()
        on(BoxEvent.Message(Server.Ui("back", null, false)))
        assertNull(model.picture)
        assertEquals(listOf(Effect.EndPicture(failed = false)), fx.filterIsInstance<Effect.EndPicture>())
        assertTrue(fx.none { it is Effect.OsUi })
        // With no picture up, back is Bob OS's as before.
        on(BoxEvent.Message(Server.Ui("back", null, false)))
        assertEquals(listOf(Effect.OsUi("back", null, false)), fx.filterIsInstance<Effect.OsUi>())
    }

    @Test
    fun `a newer picture replaces the old one and the old fetch's answer is dropped`() {
        ready()
        picture()
        on(BoxEvent.PictureShown(id))
        val newer = "11111111-2222-4333-8444-555555555555"
        on(BoxEvent.Message(Server.Picture(newer, "A red panda", "Wikimedia Commons", 10, Server.Picture.Layout.FULL)))
        assertEquals(newer, model.picture!!.id)
        assertFalse(model.picture!!.shown)
        assertEquals(listOf(Effect.EndPicture(failed = false)), fx.filterIsInstance<Effect.EndPicture>())
        assertEquals(listOf(Effect.FetchPicture(newer)), fx.filterIsInstance<Effect.FetchPicture>())
        // The old fetch lands late, as a frame or a miss: the newer one stays, untouched.
        on(BoxEvent.PictureShown(id))
        assertTrue(fx.isEmpty())
        on(BoxEvent.PictureFailed(id))
        assertTrue(fx.isEmpty())
        assertEquals(newer, model.picture!!.id)
        assertFalse(model.picture!!.shown)
    }

    @Test
    fun `a clue picture never holds its caption, so the screen cannot show it`() {
        ready()
        picture(Server.Picture.Layout.CLUE)
        val p = model.picture!!
        assertEquals("", p.caption)
        assertEquals("Wikimedia Commons", p.source)
        on(BoxEvent.PictureShown(id))
        assertEquals("", model.picture!!.caption)
    }

    @Test
    fun `Back during a selfie over the picture leaves the picture to the selfie`() {
        ready()
        picture()
        on(BoxEvent.PictureShown(id))
        model = model.copy(selfie = Selfie("s1", 3, 4, receivedAtMs = now, stage = SelfieStage.PREVIEW))
        assertFalse(BoxMachine.pictureTakesBack(model))
        on(BoxEvent.ClosePicture)
        assertNotNull(model.picture)
        assertTrue(fx.none { it is Effect.EndPicture })
        on(BoxEvent.Message(Server.Ui(Catalog.BACK, null, false)))
        assertNotNull(model.picture)
        assertTrue(fx.none { it is Effect.EndPicture })
        assertEquals(listOf(Effect.OsUi(Catalog.BACK, null, false)), fx.filterIsInstance<Effect.OsUi>())
    }

    @Test
    fun `a pending selfie does not hide the picture from Back`() {
        ready()
        picture()
        model = model.copy(selfie = Selfie("s1", 3, 4, receivedAtMs = now, stage = SelfieStage.PENDING))
        assertTrue(BoxMachine.pictureTakesBack(model))
    }

    @Test
    fun `its words print as lengths only`() {
        ready()
        picture()
        assertFalse(model.toString().contains("otter"))
        assertFalse(model.toString().contains("Wikimedia"))
    }

    @Test
    fun `a 640 or 960 source decodes at sample 1, for every pixel on the screen (A6)`() {
        assertEquals(1, pictureSampleSize(640, 400, PICTURE_PX))
        assertEquals(1, pictureSampleSize(960, 636, PICTURE_PX))
        assertEquals(1, pictureSampleSize(PICTURE_PX, 800, PICTURE_PX))
    }

    @Test
    fun `a much larger image is sampled by the largest power of two that still clears the screen (A6)`() {
        assertEquals(2, pictureSampleSize(2560, 1600, PICTURE_PX))
        assertEquals(2, pictureSampleSize(3900, 2583, PICTURE_PX))
        assertEquals(4, pictureSampleSize(5120, 3200, PICTURE_PX))
    }

    @Test
    fun `a missing size or limit never divides by zero (A6)`() {
        assertEquals(1, pictureSampleSize(0, 0, PICTURE_PX))
        assertEquals(1, pictureSampleSize(640, 400, 0))
        assertEquals(1, pictureSampleSize(-1, 400, PICTURE_PX))
    }
}
