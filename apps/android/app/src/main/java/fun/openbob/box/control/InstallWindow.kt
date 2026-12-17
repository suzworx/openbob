package `fun`.openbob.box.control

import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

/**
 * How the box is being used, as the control service learns it from Bob's screen and the audio mode. Any of these keeps
 * an overnight update out: a turn (Bob listening, thinking or speaking, a follow-up window, a pairing code), a guest, a
 * ring, a selfie on screen, or a call.
 */
data class BoxUse(
    val turn: Boolean = false,
    val guest: Boolean = false,
    val ringing: Boolean = false,
    val selfie: Boolean = false,
    /** A phone or video call is up (the audio mode is a call's). */
    val inCall: Boolean = false,
) {
    /** Nobody is using the box: no turn, no call, no guest, no ring, no selfie. */
    val idle: Boolean get() = !turn && !guest && !ringing && !selfie && !inCall
}

/** The box's power: [batteryPercent] 0..100 (null when unknown), [charging] null when it cannot be known. */
data class BoxPower(val batteryPercent: Int?, val charging: Boolean?)

/**
 * Row 27.1 (owner OTA a): when a downloaded update may install by itself. Only in the small hours (02:00 local up to,
 * not including, 05:00), only while the box is idle, and only with enough power: on the charger or over
 * [BATTERY_PERCENT] full, and never under [MIN_PERCENT] (a half-done install on a dying battery is worse than an old
 * build). Each window installs at most once; [installedOn] carries that across a control-process restart. Pure: the
 * clock, the zone and what the box knows are given, so the JVM tests need no Android.
 */
class InstallWindow(
    private val clock: Clock,
    private val zone: ZoneId = clock.zone,
    /** The window (a local date) that already auto-installed, loaded from the box's storage; null for none. */
    private var installedOn: LocalDate? = null,
    /** Keeps a window that just auto-installed, so a restart inside it does not install a second time. */
    private val keep: (LocalDate) -> Unit = {},
) {
    /** Whether [now] falls in the window: 02:00 is in, 05:00 is out. */
    fun open(now: Instant = clock.instant()): Boolean {
        val time = now.atZone(zone).toLocalTime()
        return !time.isBefore(START) && time.isBefore(END)
    }

    /** Whether the automatic install may start now: open, idle, enough power, and nothing installed in this window yet. */
    fun eligible(use: BoxUse, power: BoxPower, now: Instant = clock.instant()): Boolean =
        open(now) && use.idle && enough(power) && installedOn != windowDay(now)

    /** An automatic install is starting: the rest of this window is spent. */
    fun used(now: Instant = clock.instant()) {
        val day = windowDay(now)
        installedOn = day
        keep(day)
    }

    /** The window's local date at [now], the one [keep] stores. */
    fun windowDay(now: Instant = clock.instant()): LocalDate = now.atZone(zone).toLocalDate()

    /**
     * The power rule, fail closed: an unknown reading is never enough; under [MIN_PERCENT] refuses even on the charger;
     * otherwise the charger is enough, and on the battery only more than [BATTERY_PERCENT].
     */
    private fun enough(power: BoxPower): Boolean {
        val percent = power.batteryPercent ?: return false
        if (percent < MIN_PERCENT) return false
        return power.charging == true || percent > BATTERY_PERCENT
    }

    companion object {
        /** 02:00 local, the window's first minute. */
        val START: LocalTime = LocalTime.of(2, 0)

        /** 05:00 local, the window's end (exclusive). */
        val END: LocalTime = LocalTime.of(5, 0)

        /** Below this charge Bob never installs, charging or not. */
        const val MIN_PERCENT = 20

        /** On the battery, Bob waits until it is more than this; on the charger, this is enough. */
        const val BATTERY_PERCENT = 50
    }
}
