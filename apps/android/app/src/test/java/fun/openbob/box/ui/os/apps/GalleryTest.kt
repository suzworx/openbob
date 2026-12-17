package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.os.AmbientSettings
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Surface
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Gallery (row 39.1, decision D39): the household's photos from the server's list, newest first, without the ones
 * removed here; a photo or the slideshow is the app's page (Back leaves it); removing one asks the grown-up sum.
 */
class GalleryTest {
    private var model = OsModel(enabledApps = Catalog.working, ambient = AmbientSettings(enabled = false), guestServer = true)
    private var fx: List<OsEffect> = emptyList()
    private val now = 1_000_000L

    private fun on(e: OsEvent) {
        val step = OsMachine.step(model, e, now)
        model = step.model
        fx = step.effects
    }

    private fun go(target: String, value: String? = null, source: Source = Source.TOUCH) = on(OsEvent.Go(target, value, source))

    @Test
    fun theListParsesTheServersPhotosNewestFirstAndSkipsWhatIsNotAPhoto() {
        val json = """{"photos":[{"id":"msg_aaaaaaaa","at":10},{"id":"msg_bbbbbbbb","at":30},{"bad":1},{"id":"msg_cccccccc","at":20}]}"""
        assertEquals(listOf("msg_bbbbbbbb", "msg_cccccccc", "msg_aaaaaaaa"), Gallery.parse(json).map { it.id })
        assertEquals(emptyList<GalleryPhoto>(), Gallery.parse("not json"))
        assertEquals(emptyList<GalleryPhoto>(), Gallery.parse("""{"photos":"x"}"""))
    }

    @Test
    fun aRemovedPhotoStaysOutOfTheGrid() {
        val photos = listOf(GalleryPhoto("a", 3), GalleryPhoto("b", 2), GalleryPhoto("c", 1))
        assertEquals(listOf("a", "c"), Gallery.shown(photos, setOf("b")).map { it.id })
    }

    @Test
    fun swipingWrapsAroundAndTheSlideshowMovesOn() {
        assertEquals(1, Gallery.step(0, +1, 3))
        assertEquals(0, Gallery.step(2, +1, 3))
        assertEquals(2, Gallery.step(0, -1, 3))
        assertEquals(0, Gallery.step(5, +1, 0))
    }

    @Test
    fun aPhotoOrTheSlideshowIsTheAppsPageAndBackLeavesIt() {
        go(PHOTOS)
        go(PHOTOS, Gallery.photoPage("msg_bbbbbbbb"))
        val top = model.top as Surface.App
        assertEquals("msg_bbbbbbbb", Gallery.photoOf(top.pages.last()))
        assertFalse(Gallery.isSlideshow(top.pages.last()))
        on(OsEvent.Back(Source.TOUCH))
        assertEquals(Surface.App(PHOTOS, emptyList()), model.top)
        go(PHOTOS, Gallery.SLIDESHOW)
        assertTrue(Gallery.isSlideshow((model.top as Surface.App).pages.last()))
        assertNull(Gallery.photoOf(Gallery.SLIDESHOW))
    }

    @Test
    fun removingAPhotoAsksTheGrownUpSumFirstAndOnlyThenRemovesIt() {
        go(Catalog.PHOTO_DELETE, "msg_bbbbbbbb")
        val gate = model.gate
        assertNotNull("a child's tap meets the sum", gate)
        assertEquals(emptyList<OsEffect>(), fx)
        "%02d".format(gate!!.sum.answer).forEach { on(OsEvent.GateDigit(it.digitToInt())) }
        assertEquals(listOf(OsEffect.DeletePhoto("msg_bbbbbbbb")), fx)
        // Unlocked, the next one goes at once.
        go(Catalog.PHOTO_DELETE, "msg_cccccccc")
        assertEquals(listOf(OsEffect.DeletePhoto("msg_cccccccc")), fx)
    }

    @Test
    fun aWrongSumRemovesNothing() {
        go(Catalog.PHOTO_DELETE, "msg_bbbbbbbb")
        "%02d".format((model.gate!!.sum.answer + 1) % 100).forEach { on(OsEvent.GateDigit(it.digitToInt())) }
        assertTrue(fx.none { it is OsEffect.DeletePhoto })
        assertNull(model.gate)
    }

    @Test
    fun aGuestMayLookAtThePhotosButNeverRemoveOne() {
        model = model.copy(guest = "Sam")
        assertTrue(model.allowed(PHOTOS))
        go(Catalog.PHOTO_DELETE, "msg_bbbbbbbb")
        assertNull(model.gate)
        assertTrue(fx.none { it is OsEffect.DeletePhoto })
        assertEquals(OsMachine.SAY_HOUSEHOLD, model.lastRefusal)
    }

    @Test
    fun deleteIsNeverSaidAloudNorOnTheWire() {
        assertEquals(emptyList<String>(), Catalog.find(Catalog.PHOTO_DELETE)!!.phrases)
        assertFalse(Catalog.wire(Catalog.targets(Catalog.appIds)).contains(Catalog.PHOTO_DELETE))
        assertTrue(PHOTOS in Catalog.working)
    }

    @Test
    fun theSlideshowAsksForTheChosenFolderAndTheGridForEveryPhoto() {
        val server = "wss://bob.example/v2/cardputer"
        assertEquals("https://bob.example/v2/device/ambient/photos?slideshow=1", Gallery.listUrl(server, slideshow = true).toString())
        assertEquals("https://bob.example/v2/device/ambient/photos", Gallery.listUrl(server, slideshow = false).toString())
    }

    @Test
    fun theSlideshowsControlsHideAfterThreeQuietSecondsAndATouchBringsThemBack() {
        val opened = 50_000L
        assertTrue(Gallery.controlsShown(touchedAt = opened, now = opened))
        assertTrue(Gallery.controlsShown(touchedAt = opened, now = opened + 2_999))
        assertFalse(Gallery.controlsShown(touchedAt = opened, now = opened + 3_000))
        val touched = opened + 10_000
        assertTrue(Gallery.controlsShown(touchedAt = touched, now = touched))
        assertFalse(Gallery.controlsShown(touchedAt = touched, now = touched + Gallery.CONTROLS_MS))
    }

    @Test
    fun onlyTheSlideshowWithItsControlsGoneIsImmersiveAndATouchEndsIt() {
        val opened = 50_000L
        assertFalse(Gallery.immersive(slideshow = true, touchedAt = opened, now = opened + 2_999))
        assertTrue(Gallery.immersive(slideshow = true, touchedAt = opened, now = opened + 3_000))
        assertFalse(Gallery.immersive(slideshow = false, touchedAt = opened, now = opened + 60_000))
        val touched = opened + 60_000
        assertFalse(Gallery.immersive(slideshow = true, touchedAt = touched, now = touched))
    }

    @Test
    fun aPhotoPageKeepsItsControlsAndOnlyTheSlideshowLosesThem() {
        val opened = 50_000L
        assertTrue(Gallery.controls(slideshow = false, touchedAt = opened, now = opened + 60_000))
        assertFalse(Gallery.controls(slideshow = true, touchedAt = opened, now = opened + 3_000))
        assertTrue(Gallery.controls(slideshow = true, touchedAt = opened, now = opened + 2_999))
    }
}
