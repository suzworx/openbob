package `fun`.openbob.box.control

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Row 27.1 (owner OTA a): updates install overnight only. The window is 02:00-05:00 local, the box must be idle (no
 * turn, call, guest, ring or selfie) and the power must be safe, and one window installs at most once. A fake clock and
 * zone only: no Android, no wall clock.
 */
class InstallWindowTest {
    private val zone = ZoneId.of("America/New_York")
    private val day = LocalDate.of(2026, 12, 5)

    /** A fixed instant at [hour]:[minute] on [day] in [zone]. */
    private fun at(hour: Int, minute: Int, second: Int = 0): Instant = day.atTime(hour, minute, second).atZone(zone).toInstant()

    private fun window(now: Instant = at(3, 0), installedOn: LocalDate? = null, keep: (LocalDate) -> Unit = {}) =
        InstallWindow(Clock.fixed(now, zone), zone, installedOn, keep)

    private val charging = BoxPower(80, true)
    private val resting = BoxUse()

    @Test
    fun theWindowIsTwoInTheMorningUntilFiveLocal() {
        val w = window()
        assertFalse("01:59 is too early", w.open(at(1, 59)))
        assertTrue("02:00 is the first minute", w.open(at(2, 0)))
        assertTrue("04:59 is the last", w.open(at(4, 59)))
        assertFalse("05:00 is over", w.open(at(5, 0)))
    }

    /** The window is local time, never the clock's own zone: 09:00 UTC is 04:00 in New York (open), 09:00 UTC (closed). */
    @Test
    fun theWindowFollowsTheBoxesLocalZone() {
        val nineUtc = day.atTime(9, 0).atZone(ZoneId.of("UTC")).toInstant()
        val utc = Clock.fixed(nineUtc, ZoneId.of("UTC"))
        assertTrue("04:00 in New York", InstallWindow(utc, zone).open())
        assertFalse("09:00 in UTC", InstallWindow(utc, ZoneId.of("UTC")).open())
        // And the other way: 09:00 in New York is 14:00 UTC, closed in New York and 03:00 in Auckland (open).
        val nineNewYork = day.atTime(9, 0).atZone(zone).toInstant()
        assertFalse(InstallWindow(Clock.fixed(nineNewYork, zone), zone).open())
        assertTrue(InstallWindow(Clock.fixed(nineNewYork, zone), ZoneId.of("Pacific/Auckland")).open())
    }

    @Test
    fun theBoxMustBeIdleToInstall() {
        val w = window()
        assertTrue(w.eligible(resting, charging))
        for (busy in listOf(BoxUse(turn = true), BoxUse(guest = true), BoxUse(ringing = true), BoxUse(selfie = true),
            BoxUse(inCall = true))) {
            assertFalse(busy.toString(), w.eligible(busy, charging))
            assertFalse(busy.toString(), busy.idle)
        }
        assertTrue(resting.idle)
    }

    @Test
    fun onTheChargerTheBatteryOnlyHasToBeAboveTwenty() {
        val w = window()
        assertTrue("20 % on the charger is enough", w.eligible(resting, BoxPower(20, true)))
        assertFalse("19 % refuses even on the charger", w.eligible(resting, BoxPower(19, true)))
        assertTrue(w.eligible(resting, BoxPower(50, true)))
    }

    @Test
    fun onTheBatteryItNeedsMoreThanHalf() {
        val w = window()
        assertFalse("50 % on the battery is not more than half", w.eligible(resting, BoxPower(50, false)))
        assertTrue("51 % on the battery is enough", w.eligible(resting, BoxPower(51, false)))
        assertFalse("20 % on the battery: over half is still needed", w.eligible(resting, BoxPower(20, false)))
        // Charging unknown, the battery alone decides: over half is enough, at or under it is not.
        assertTrue(w.eligible(resting, BoxPower(60, null)))
        assertFalse(w.eligible(resting, BoxPower(40, null)))
    }

    @Test
    fun anUnknownReadingNeverInstalls() {
        val w = window()
        assertFalse("no percentage", w.eligible(resting, BoxPower(null, true)))
        assertFalse("no percentage, no charger", w.eligible(resting, BoxPower(null, null)))
    }

    @Test
    fun nothingInstallsOutsideTheWindow() {
        for (now in listOf(at(1, 59), at(5, 0), at(12, 0), at(23, 59))) {
            assertFalse(now.toString(), window(now).eligible(resting, charging, now))
        }
    }

    @Test
    fun oneWindowInstallsOnlyOnce() {
        val kept = ArrayList<LocalDate>()
        val w = window(keep = { kept += it })
        assertTrue(w.eligible(resting, charging, at(2, 0)))
        w.used(at(2, 0))
        assertEquals(listOf(day), kept)
        assertFalse("the same window is spent", w.eligible(resting, charging, at(2, 1)))
        assertFalse(w.eligible(resting, charging, at(4, 59)))
        // Tomorrow's window is a new one.
        val tomorrow = at(2, 30).plusSeconds(24 * 60 * 60)
        assertTrue(w.eligible(resting, charging, tomorrow))
    }

    @Test
    fun aRestartInsideTheWindowInstallsNoSecondTime() {
        val w = window(installedOn = day)
        assertFalse(w.eligible(resting, charging, at(3, 0)))
        assertTrue(window(installedOn = day.minusDays(1)).eligible(resting, charging, at(3, 0)))
    }

    @Test
    fun usedKeepsTheWindowsLocalDayEvenAcrossAUtcMidnight() {
        // 23:30 in New York on the 5th is already 04:30 on the 6th in UTC: the window still belongs to the 5th.
        val kept = ArrayList<LocalDate>()
        val w = window(keep = { kept += it })
        val lateNight = day.atTime(23, 30).atZone(zone).toInstant()
        assertEquals(LocalDate.of(2026, 12, 6), lateNight.atZone(ZoneId.of("UTC")).toLocalDate())
        w.used(lateNight)
        assertEquals(listOf(day), kept)
        assertFalse(w.eligible(resting, charging, day.atTime(4, 0).atZone(zone).toInstant()))
        assertTrue(w.eligible(resting, charging, day.plusDays(1).atTime(2, 0).atZone(zone).toInstant()))
    }

    /** The window's identity is the box's local date, and the UTC date is never consulted: 00:00 UTC is still the 5th. */
    @Test
    fun theWindowDayIsTheBoxesLocalDateAtTheUtcMidnightBoundary() {
        val w = window()
        val utcMidnight = day.plusDays(1).atStartOfDay(ZoneId.of("UTC")).toInstant()
        assertEquals("19:00 in New York on the 5th", day, w.windowDay(utcMidnight))
        assertEquals("23:00 in New York on the 5th", day, w.windowDay(utcMidnight.plusSeconds(4 * 60 * 60)))
        assertEquals("00:00 in New York on the 6th", day.plusDays(1), w.windowDay(utcMidnight.plusSeconds(5 * 60 * 60)))
    }
}
