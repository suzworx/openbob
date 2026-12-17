package `fun`.openbob.box.ui.os.apps

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlin.math.abs

/** The clock face's hands, degrees clockwise from twelve. */
internal data class Hands(val hourDeg: Float, val minuteDeg: Float, val secondDeg: Float)

internal fun hands(t: LocalTime): Hands {
    val s = t.second.toFloat()
    val m = t.minute + s / 60f
    return Hands((t.hour % 12 + m / 60f) * 30f, m * 6f, s * 6f)
}

/**
 * How a world clock in [zone] stands to [home] at [at], in words a family reads at a glance: "Same time", "1 hour ahead",
 * "5:30 ahead, tomorrow", "5 hours behind, yesterday".
 */
internal fun offsetLine(zone: ZoneId, home: ZoneId, at: Instant): String {
    val diffMin = (zone.rules.getOffset(at).totalSeconds - home.rules.getOffset(at).totalSeconds) / 60
    val there = at.atZone(zone).toLocalDate()
    val here = at.atZone(home).toLocalDate()
    val day = when (ChronoUnit.DAYS.between(here, there)) {
        1L -> ", tomorrow"
        -1L -> ", yesterday"
        else -> ""
    }
    if (diffMin == 0) return "Same time$day"
    val a = abs(diffMin)
    val amount = when {
        a % 60 != 0 -> "%d:%02d".format(a / 60, a % 60)
        a == 60 -> "1 hour"
        else -> "${a / 60} hours"
    }
    return "$amount ${if (diffMin > 0) "ahead" else "behind"}$day"
}

/** Bedtime and wake-up's steppers: a tap moves the time [STEP_MIN] minutes, round the clock, and shows it with am or pm. */
internal object BedtimeSteps {
    const val STEP_MIN = 15
    private const val DAY_MIN = 24 * 60

    /** [minute] moved one step [by] (+1 later, -1 earlier), snapped to the step and round midnight. */
    fun step(minute: Int, by: Int): Int {
        val snapped = minute / STEP_MIN * STEP_MIN
        val next = if (by < 0 && snapped != minute) snapped else snapped + by * STEP_MIN
        return next.mod(DAY_MIN)
    }

    /** "9:30 pm", "7:00 am", "12:00 am": a bedtime and a wake-up never read alike. */
    fun label(minute: Int): String {
        val h = minute / 60
        return "%d:%02d %s".format(if (h % 12 == 0) 12 else h % 12, minute % 60, if (h < 12) "am" else "pm")
    }
}
