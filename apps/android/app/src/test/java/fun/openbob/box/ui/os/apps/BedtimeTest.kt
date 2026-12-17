package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.NightCalm
import `fun`.openbob.box.os.AmbientSettings
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.NightSettings
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.Source
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Row 39.7's bedtime and wake-up with Bob, and row 39.9's night-calm hold after Calm. */
class BedtimeTest {
    private val now = 1_000_000L
    private fun box() = OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false))

    @Test fun theSteppersMoveAQuarterHourRoundTheClock() {
        assertEquals(22 * 60 + 15, BedtimeSteps.step(22 * 60, +1))
        assertEquals(21 * 60 + 45, BedtimeSteps.step(22 * 60, -1))
        assertEquals(0, BedtimeSteps.step(23 * 60 + 45, +1))
        assertEquals(23 * 60 + 45, BedtimeSteps.step(0, -1))
        // An odd minute snaps to the step either way.
        assertEquals(7 * 60 + 15, BedtimeSteps.step(7 * 60 + 7, +1))
        assertEquals(7 * 60, BedtimeSteps.step(7 * 60 + 7, -1))
        assertEquals("9:30 pm", BedtimeSteps.label(21 * 60 + 30))
        assertEquals("7:00 am", BedtimeSteps.label(7 * 60))
        assertEquals("12:00 am", BedtimeSteps.label(0))
        assertEquals("12:15 pm", BedtimeSteps.label(12 * 60 + 15))
    }

    @Test fun settingBedtimeAsksTheGrownUpSumThenMovesTheNightSchedule() {
        var m = OsMachine.step(box(), OsEvent.GateSeed(7), now).model
        m = OsMachine.step(m, OsEvent.Go(Catalog.BEDTIME, "${20 * 60 + 30}", Source.TOUCH), now).model
        assertNotNull("the gate asks first", m.gate)
        assertEquals(22 * 60, m.night.fromMin)
        var fx: List<OsEffect> = emptyList()
        for (d in "%02d".format(m.gate!!.sum.answer)) OsMachine.step(m, OsEvent.GateDigit(d.digitToInt()), now).let { m = it.model; fx = it.effects }
        assertEquals(20 * 60 + 30, m.night.fromMin)
        assertTrue("kept across a restart", fx.any { it is OsEffect.Persist && it.settings.night.fromMin == 20 * 60 + 30 })
        // Unlocked now: wake-up goes straight through; nonsense is ignored.
        m = OsMachine.step(m, OsEvent.Go(Catalog.WAKE, "${6 * 60 + 45}", Source.TOUCH), now).model
        assertEquals(6 * 60 + 45, m.night.untilMin)
        assertEquals(m.night, OsMachine.step(m, OsEvent.Go(Catalog.WAKE, "9999", Source.TOUCH), now).model.night)
        assertEquals(NightSettings(fromMin = 20 * 60 + 30, untilMin = 6 * 60 + 45),
            OsStore.decode(OsStore.encode(OsSettings(night = m.night))).night)
    }

    @Test fun atBedtimeBobSaysGoodnightAndNightComesAtWakeUpGoodMorning() {
        val m = box().copy(night = NightSettings(fromMin = 21 * 60, untilMin = 7 * 60))
        val evening = OsMachine.step(m, OsEvent.Tick(21 * 60 - 1), now).model
        assertFalse(evening.nightNow)
        val bed = OsMachine.step(evening, OsEvent.Tick(21 * 60), now + 60_000)
        assertTrue("the night theme comes on", bed.model.nightNow)
        assertTrue(bed.effects.contains(OsEffect.Say(OsMachine.SAY_GOODNIGHT)))
        // Every other minute of the night says nothing.
        assertFalse(OsMachine.step(bed.model, OsEvent.Tick(21 * 60 + 1), now + 120_000).effects.any { it is OsEffect.Say })
        val dawn = OsMachine.step(bed.model.copy(minute = 7 * 60 - 1), OsEvent.Tick(7 * 60), now + 180_000)
        assertFalse("the day theme comes back", dawn.model.nightNow)
        assertTrue(dawn.effects.contains(OsEffect.Say(OsMachine.SAY_MORNING)))
        // The first Tick after a start (at bedtime) never says goodnight: only the clock passing it does.
        assertNull(OsMachine.bedtime(box().copy(night = m.night), 21 * 60))
        // No schedule, no words.
        assertNull(OsMachine.bedtime(m.copy(minute = 21 * 60 - 1, night = m.night.copy(scheduleOn = false)), 21 * 60))
    }

    @Test fun aRunningCalmAndHalfAMinuteAfterHoldTheNightGlowOff() {
        val idle = NightCalm.IDLE_MS * 2
        assertTrue(NightCalm.calm(true, idle, night = true))
        // Running: never dims, however long since the last touch.
        assertFalse(NightCalm.calm(true, idle, night = true, held = NightCalm.held(now, inUse = true, endedAtMs = 0)))
        // "Well done!" and "Again" stay lit for 30 s after it ends, then the glow comes.
        assertFalse(NightCalm.calm(true, idle, night = true, held = NightCalm.held(now + 29_000, inUse = false, endedAtMs = now)))
        assertTrue(NightCalm.calm(true, idle, night = true, held = NightCalm.held(now + NightCalm.AFTER_USE_MS, inUse = false, endedAtMs = now)))
        // Never used: nothing held.
        assertFalse(NightCalm.held(now, inUse = false, endedAtMs = 0))
    }
}
