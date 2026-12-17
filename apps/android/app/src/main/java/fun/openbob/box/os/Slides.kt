package `fun`.openbob.box.os

import `fun`.openbob.box.TimerChip
import `fun`.openbob.box.net.AgendaItem
import `fun`.openbob.box.net.Ambient
import `fun`.openbob.box.net.RoutineItem
import `fun`.openbob.box.wire.Server

/** One slide of the ambient slideshow (row 2.1): a cached photo or a card. */
sealed interface Slide {
    data class Photo(val id: String) : Slide
    data class Tasks(val count: Int) : Slide
    data class Routine(val item: RoutineItem) : Slide
    data class Agenda(val item: AgendaItem) : Slide
    data class Timer(val timer: TimerChip) : Slide
    data object NoPhotos : Slide
}

/**
 * The slideshow's slide list, pure (no clock, no Android): the kinds the person chose ([AmbientSettings.kinds]) and
 * nothing else — photos the feed lists AND [PhotoCache] holds, newest first, with the cards between them. Cards, in this
 * order: each running timer (soonest first), the pending tasks count, the newest routine result, the next agenda item. A
 * guest sees no photos at all (D41 O62), so only the cards, and no "no photos yet" card; otherwise no cached photo puts
 * it first. No kinds is no list, the show then never starts (OsMachine).
 */
object Slides {
    /** Interleave rule: one card after every [EVERY] photos; cards left over follow the last photo. */
    const val EVERY = 3

    fun build(ambient: Ambient, cached: Set<String>, timers: List<TimerChip>, guest: Boolean, now: Long,
        kinds: List<Server.AmbientKind> = Server.AmbientKind.entries): List<Slide> {
        val cards = buildList {
            if (Server.AmbientKind.TIMERS in kinds) {
                timers.filter { it.firesAtMs > now }.sortedBy { it.firesAtMs }.forEach { add(Slide.Timer(it)) }
            }
            if (Server.AmbientKind.TASKS in kinds) ambient.tasks.size.takeIf { it > 0 }?.let { add(Slide.Tasks(it)) }
            if (Server.AmbientKind.ROUTINES in kinds) ambient.routines.maxByOrNull { it.at }?.let { add(Slide.Routine(it)) }
            if (Server.AmbientKind.CALENDAR in kinds) ambient.agenda.firstOrNull()?.let { add(Slide.Agenda(it)) }
        }
        if (guest || Server.AmbientKind.PHOTOS !in kinds) return cards
        val photos = ambient.photos.filter { it.id in cached }.distinctBy { it.id }.sortedByDescending { it.at }.map { Slide.Photo(it.id) }
        if (photos.isEmpty()) return listOf(Slide.NoPhotos) + cards
        val left = cards.iterator()
        return buildList {
            photos.chunked(EVERY).forEach { run ->
                addAll(run)
                if (left.hasNext()) add(left.next())
            }
            left.forEach { add(it) }
        }
    }
}
