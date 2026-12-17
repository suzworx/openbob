package `fun`.openbob.box.ui.os

import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.net.AgendaItem
import `fun`.openbob.box.net.RoutineItem
import `fun`.openbob.box.os.AmbientSettings
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Slide
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.Chrome
import `fun`.openbob.box.ui.chromeFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The slideshow's order (rows 2.1-e, 2.1-f): photos and cards, wrapping, a bad photo skipped; a tap pauses; a ring wins. */
class SlideShowTest {
    private val a = Slide.Photo("a")
    private val b = Slide.Photo("b")
    private val c = Slide.Photo("c")
    private val tasks = Slide.Tasks(2)
    private val timer = Slide.Timer(TimerChip("t1", "timer", "Pasta", 252_000))

    @Test fun everySlideHasAScreenCardsToo() {
        val slides = listOf(Slide.NoPhotos, a, tasks, b, timer)
        assertEquals(slides, SlideShow.shown(slides))
    }

    @Test fun itAdvancesAndWraps() {
        assertEquals(1, SlideShow.next(listOf(a, b, c), 0, emptySet()))
        assertEquals(0, SlideShow.next(listOf(a, b, c), 2, emptySet()))
    }

    @Test fun itStepsOntoCardsAndPastThem() {
        val slides = listOf(a, tasks, b, timer)
        assertEquals(1, SlideShow.next(slides, 0, emptySet()))
        assertEquals(2, SlideShow.next(slides, 1, emptySet()))
        assertEquals(0, SlideShow.next(slides, 3, emptySet()))
    }

    @Test fun aMissingOrBrokenPhotoIsSkipped() {
        assertEquals(2, SlideShow.next(listOf(a, b, c), 0, setOf("b")))
        assertEquals(0, SlideShow.next(listOf(a, b, c), 0, setOf("b", "c")))
        // A card is never bad: with every photo broken the cards still show.
        assertEquals(1, SlideShow.next(listOf(a, tasks, b), 1, setOf("a", "b")))
        assertFalse(SlideShow.isBad(tasks, setOf("a")))
    }

    @Test fun noSlideLeftMeansNoSlide() {
        assertNull(SlideShow.next(emptyList(), 0, emptySet()))
        assertNull(SlideShow.next(listOf(a, b), 0, setOf("a", "b")))
    }

    @Test fun eachCardSaysItsThingAsATile() {
        assertEquals(CardFace("Tasks", "2 to do", OsIcons.listChecks), SlideShow.face(tasks, 0))
        assertEquals(CardFace("Pasta", "4:12", OsIcons.timer, Tone.TIMER), SlideShow.face(timer, 0))
        assertEquals(CardFace("Morning news", "Sunny, 18", OsIcons.sparkles),
            SlideShow.face(Slide.Routine(RoutineItem("Morning news", "Sunny, 18", 1)), 0))
        assertEquals("All day", SlideShow.face(Slide.Agenda(AgendaItem("Pip's birthday", "2026-12-04", allDay = true)), 0)!!.line)
        assertEquals("15:30", SlideShow.face(Slide.Agenda(AgendaItem("Dentist", "15:30", allDay = false)), 0)!!.line)
        assertEquals(CardFace("Photos", "None yet", OsIcons.images), SlideShow.face(Slide.NoPhotos, 0))
        assertNull(SlideShow.face(a, 0))
    }

    @Test fun aTapPausesTheShowAndBringsTheChromeBack() {
        val playing = OsModel(stack = listOf(Surface.Home, Surface.Ambient))
        val paused = playing.copy(ambient = AmbientSettings(paused = true))
        assertTrue(SlideShow.advances(paused = false))
        assertFalse(SlideShow.advances(paused = true))
        // E-2.1-f2: the show's big clock only while it plays; paused, the strip's clock is the one time on the screen.
        assertTrue(SlideShow.showsClock(paused = false))
        assertFalse(SlideShow.showsClock(paused = true))
        // Playing: immersive, so only the privacy dot over the show; paused: the strip and the dock are back.
        assertTrue(SlideShow.immersive(playing))
        assertFalse(SlideShow.immersive(paused))
        assertFalse(SlideShow.immersive(OsModel()))
        assertEquals(Chrome(surface = true, dock = false, strip = false, dot = true, immersive = true), chrome(immersive = SlideShow.immersive(playing)))
        assertEquals(Chrome(surface = true, dock = true, strip = true, dot = true), chrome(immersive = SlideShow.immersive(paused)))
    }

    @Test fun aRingingTimerInterruptsTheShow() {
        // The ring takes the screen under the strip: the surface (and the show with it) makes way for its card.
        val ring = chrome(immersive = true, ringing = true)
        assertFalse(ring.surface)
        assertFalse(ring.immersive)
    }

    /**
     * E-2.1-d: the hold is the person's saved slide length, never a number of the shell's: a web setting of five seconds
     * shows each slide for five, and the default is the settings' own ten.
     */
    @Test fun theSavedSlideLengthIsTheHold() {
        assertEquals(5_000L, SlideShow.holdMs(OsModel(ambient = AmbientSettings(slideMs = 5_000))))
        assertEquals(AmbientSettings().slideMs, SlideShow.holdMs(OsModel()))
        // Never a zero hold (a saved line out of range is the store's to fix; the show still moves).
        assertEquals(1L, SlideShow.holdMs(OsModel(ambient = AmbientSettings(slideMs = 0))))
    }

    private fun chrome(immersive: Boolean, ringing: Boolean = false): Chrome =
        chromeFor(forward = false, calm = false, camera = false, ringing = ringing, sheet = false, blank = false, immersive = immersive)
}
