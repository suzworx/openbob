package `fun`.openbob.box.os

import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.net.AgendaItem
import `fun`.openbob.box.net.Ambient
import `fun`.openbob.box.net.PhotoItem
import `fun`.openbob.box.net.RoutineItem
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SlidesTest {
    private val now = 1_764_000_000_000L
    private fun photos(n: Int): List<PhotoItem> = (0 until n).map { PhotoItem("p$it", now - 1000L * it) }
    private val tasks = listOf(TaskItem("t1", "Milk", null), TaskItem("t2", "Bins", "18:00"))
    private val routine = RoutineItem("Morning", "Sunny, 12 degrees", now - 60_000)
    private val older = RoutineItem("Night", "All locked", now - 600_000)
    private val agenda = AgendaItem("Dentist", "15:30", false)
    private val soon = TimerChip("a", "timer", "Pasta", now + 60_000)
    private val later = TimerChip("b", "timer", "", now + 600_000)
    private val done = TimerChip("c", "timer", "Eggs", now - 1)

    private fun ids(list: List<PhotoItem>): Set<String> = list.map { it.id }.toSet()

    @Test fun cardAfterEveryThreePhotosLeftoversAtTheEnd() {
        val p = photos(7)
        val slides = Slides.build(Ambient(tasks, listOf(older, routine), listOf(agenda), p), ids(p), listOf(later, soon), guest = false, now = now)
        assertEquals(
            listOf(
                Slide.Photo("p0"), Slide.Photo("p1"), Slide.Photo("p2"), Slide.Timer(soon),
                Slide.Photo("p3"), Slide.Photo("p4"), Slide.Photo("p5"), Slide.Timer(later),
                Slide.Photo("p6"), Slide.Tasks(2),
                Slide.Routine(routine), Slide.Agenda(agenda),
            ),
            slides,
        )
    }

    @Test fun onlyCachedPhotosNewestFirst() {
        val p = listOf(PhotoItem("old", now - 5000), PhotoItem("new", now), PhotoItem("gone", now - 1), PhotoItem("mid", now - 10))
        val slides = Slides.build(Ambient(photos = p), setOf("old", "new", "mid", "stray"), emptyList(), guest = false, now = now)
        assertEquals(listOf(Slide.Photo("new"), Slide.Photo("mid"), Slide.Photo("old")), slides)
    }

    @Test fun noCachedPhotosShowsTheNoPhotosCardFirst() {
        val slides = Slides.build(Ambient(tasks = tasks, photos = photos(2)), emptySet(), emptyList(), guest = false, now = now)
        assertEquals(listOf(Slide.NoPhotos, Slide.Tasks(2)), slides)
    }

    @Test fun guestSeesNoPhotosAndNoNoPhotosCard() {
        val p = photos(4)
        val slides = Slides.build(Ambient(tasks, listOf(routine), listOf(agenda), p), ids(p), listOf(soon), guest = true, now = now)
        assertEquals(listOf(Slide.Timer(soon), Slide.Tasks(2), Slide.Routine(routine), Slide.Agenda(agenda)), slides)
    }

    @Test fun eachRunningTimerIsOneCardSoonestFirstAndFiredOnesDropped() {
        val slides = Slides.build(Ambient(), emptySet(), listOf(later, done, soon), guest = true, now = now)
        assertEquals(listOf(Slide.Timer(soon), Slide.Timer(later)), slides)
    }

    @Test fun emptyFeed() {
        assertEquals(listOf(Slide.NoPhotos), Slides.build(Ambient(), emptySet(), emptyList(), guest = false, now = now))
        assertEquals(emptyList<Slide>(), Slides.build(Ambient(), emptySet(), emptyList(), guest = true, now = now))
    }

    /** E-2.1-d: the kinds the person chose choose the slides, and nothing else shows. */
    @Test fun theChosenKindsChooseTheSlides() {
        val p = photos(3)
        val ambient = Ambient(tasks, listOf(older, routine), listOf(agenda), p)
        // Timers alone: the timer cards, never a photo, a task or the "no photos" card.
        assertEquals(listOf(Slide.Timer(soon), Slide.Timer(later)),
            Slides.build(ambient, ids(p), listOf(later, soon), guest = false, now = now, kinds = listOf(Server.AmbientKind.TIMERS)))
        // No photos kind: no photos and no "no photos yet" card either.
        assertEquals(listOf(Slide.Tasks(2)),
            Slides.build(ambient, emptySet(), emptyList(), guest = false, now = now, kinds = listOf(Server.AmbientKind.TASKS)))
        // Each kind alone brings its own card, and the agenda's is the calendar's.
        assertEquals(listOf(Slide.Routine(routine)),
            Slides.build(ambient, emptySet(), emptyList(), guest = false, now = now, kinds = listOf(Server.AmbientKind.ROUTINES)))
        assertEquals(listOf(Slide.Agenda(agenda)),
            Slides.build(ambient, emptySet(), emptyList(), guest = false, now = now, kinds = listOf(Server.AmbientKind.CALENDAR)))
        // No kinds at all: no slides (the show never starts, OsMachine).
        assertEquals(emptyList<Slide>(), Slides.build(ambient, ids(p), listOf(soon), guest = false, now = now, kinds = emptyList()))
        // Every kind (the default) is everything: photos and cards together.
        assertTrue(Slides.build(ambient, ids(p), listOf(soon), guest = false, now = now).any { it is Slide.Photo })
    }
}
