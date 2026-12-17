package `fun`.openbob.box

import `fun`.openbob.box.os.Alert
import `fun`.openbob.box.os.AlertKind
import `fun`.openbob.box.os.AmbientSettings
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.NightSettings
import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.Note
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.Sum
import `fun`.openbob.box.os.Sums
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.wire.AnnounceAction
import `fun`.openbob.box.wire.DeviceMode
import `fun`.openbob.box.wire.Messages
import `fun`.openbob.box.wire.OsReport
import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Bob OS's controller: it steps OsMachine, runs its effects against the box as it is today, and survives a restart. */
class OsControllerTest {
    private var saved: String? = null
    private val sets = ArrayList<Triple<Int?, String?, Boolean?>>()
    private val logs = ArrayList<String>()
    private var driven = false
    private var moves = 0
    private var now = 1_800_000_000_000L

    private var portal = 0
    private var seed = 42L

    /** What quick settings' switches asked of the box, in order: "mic=false", "brightness=40", "say=...", "wifi". */
    private val asked = ArrayList<String>()
    private val switches = object : OsSwitches {
        override fun mic(on: Boolean) { asked += "mic=$on" }
        override fun camera(on: Boolean) { asked += "camera=$on" }
        override fun silent(on: Boolean) { asked += "silent=$on" }
        override fun brightness(percent: Int?) { asked += "brightness=$percent" }
        override fun say(text: String) { asked += "say=$text" }
        override fun openWifi() { asked += "wifi" }
        override fun osState(guest: Boolean, dndUntilMs: Long?, personality: Personality?) {
            told += guest to dndUntilMs
            personalities += personality
        }
        override fun night(cap: Int?, night: Boolean, hushed: Boolean) {
            asked += "night=$cap" + (if (night != (cap != null)) " calm=$night" else "") + if (hushed != (cap != null)) " hushed=$hushed" else ""
        }
        override fun catalog(wire: String) { catalogs += wire }
        override fun remoteStop() { asked += "remote_stop" }
    }

    /** Every voice catalog the box was told to send as ui_catalog ([OsSwitches.catalog]), in order. */
    private val catalogs = ArrayList<String>()

    /** What device_state was told of Bob OS ([OsSwitches.osState]), in order: (guest, the timed do not disturb's end). */
    private val told = ArrayList<Pair<Boolean, Long?>>()

    /** The personality each of those device_state reports carried ([OsSwitches.osState]), in order. */
    private val personalities = ArrayList<Personality?>()

    /** A held voice move let run (D-37-e): the announce strip's time passes and its due comes. */
    private fun letRun(os: OsController) {
        now += OsMachine.ANNOUNCE_MS
        os.model.value.pending?.let { os.pendingDue(it.untilMs) }
    }

    private fun controller() = OsController(load = { saved }, save = { saved = it }, setBox = { v, mode, dnd -> sets += Triple(v, mode, dnd) },
        log = { logs += it }, driven = { driven }, active = { moves++ }, now = { now }, openPortal = { portal++ }, random = { seed },
        switches = switches)

    // Night (plan section 18): one night, by the schedule or a dark room

    /**
     * Bob OS's night is the one night: the schedule's hours or a dark room (the light sensor's), and the box is told once
     * the clock has said, then on every change, with the loudest Bob may speak (the calm, the chime and the cap follow it).
     */
    @Test
    fun theNightIsTheScheduleOrADarkRoomAndTheBoxIsToldEachChange() {
        val os = controller()
        val nights = { asked.filter { it.startsWith("night=") } }
        os.tick(12 * 60)
        assertEquals("day, once the clock says", listOf("night=null"), nights())
        os.live(Live(dark = true))
        assertEquals("a dark room by day is night", listOf("night=null", "night=3"), nights())
        os.live(Live(dark = false))
        os.tick(12 * 60 + 1)
        assertEquals(listOf("night=null", "night=3", "night=null"), nights())
        os.tick(23 * 60)
        os.live(Live(dark = false))
        os.tick(23 * 60 + 1)
        assertEquals("the schedule's night, in a lit room too", listOf("night=null", "night=3", "night=null", "night=3"), nights())
        os.live(Live(dark = null))
        os.tick(7 * 60)
        assertEquals("the morning", "night=null", nights().last())
        assertEquals(5, nights().size)
    }

    /**
     * Re-review F1 (row 39.7): a dark dawn keeps the night's volume cap but is day for the calm. The wake-up ends the night
     * in a dark room, so the box is told the cap holds while the night (Bob asleep, the night clock) does not come back.
     */
    @Test
    fun aDarkDawnKeepsTheCapButNotTheNightCalm() {
        val os = controller()
        val nights = { asked.filter { it.startsWith("night=") } }
        os.tick(21 * 60)
        os.live(Live(dark = true))
        os.tick(22 * 60)
        os.tick(6 * 60 + 59)
        assertEquals("night=3", nights().last())
        os.tick(7 * 60)
        assertTrue("a dark dawn stays quiet", os.model.value.quietNow)
        assertFalse("but it is day", os.model.value.nightNow)
        assertEquals("the cap holds, the calm stays off", "night=3 calm=false", nights().last())
        os.tick(7 * 60 + 1)
        assertEquals("a minute later the night does not come back", "night=3 calm=false", nights().last())
    }

    /**
     * E-35-c2: Bob OS's own do not disturb hushes the box by day as it does the nudges (OsModel.hushed): no cap and no calm,
     * only the wake chime goes silent; off again by day, the chime comes back.
     */
    @Test
    fun bobOsDoNotDisturbHushesTheWakeChimeByDayWithNoCap() {
        val os = controller()
        val nights = { asked.filter { it.startsWith("night=") } }
        os.tick(12 * 60)
        os.go("dnd", "on")
        assertTrue(os.model.value.hushed)
        assertEquals("hushed, with no cap and no calm", listOf("night=null", "night=null hushed=true"), nights())
        os.go("dnd", "off")
        assertEquals("by day, off again: the chime is back", "night=null", nights().last())
        assertEquals(3, nights().size)
    }

    /** Bedtime's goodnight and wake-up's good morning each write one journal line: the event, never the words spoken. */
    @Test
    fun bedtimeAndWakeUpEachWriteOneJournalLineWithoutTheWords() {
        val os = controller()
        os.tick(21 * 60 + 59)
        os.tick(22 * 60)
        os.tick(23 * 60)
        os.tick(7 * 60)
        val bedtime = logs.filter { it.startsWith("bedtime") }
        assertEquals(listOf("bedtime say=goodnight", "bedtime say=morning"), bedtime)
        assertTrue("$logs", logs.none { it.contains(OsMachine.SAY_GOODNIGHT) || it.contains(OsMachine.SAY_MORNING) })
        assertTrue("the lines were still said", asked.containsAll(listOf("say=${OsMachine.SAY_GOODNIGHT}", "say=${OsMachine.SAY_MORNING}")))
    }

    /** A box with no light sensor (dark null) goes by the schedule alone; with the schedule off it is never night. */
    @Test
    fun withNoLightSensorTheScheduleAloneDecides() {
        saved = OsStore.encode(OsSettings(night = NightSettings(scheduleOn = false)))
        val os = controller()
        os.live(Live(dark = null))
        os.tick(23 * 60)
        assertEquals(listOf("night=null"), asked.filter { it.startsWith("night=") })
        assertFalse(os.model.value.nightNow)
    }

    // Quick settings (S2a): the switches really act

    /** An unlocked adult: every switch reaches the box through its runner, and nothing is "logged and ignored". */
    @Test
    fun everySwitchReachesTheBox() {
        val os = controller()
        os.settings()
        os.go("home")
        asked.clear()
        os.go("qs:mic", "off")
        os.go("qs:mic", "on")
        os.go("qs:camera", "off")
        os.go("qs:camera", "on")
        os.go("qs:brightness", "40")
        os.go("qs:brightness", "auto")
        os.go("mode", "silent")
        os.go("mode", "push_to_talk")
        os.go("qs:wifi")
        assertEquals(listOf("mic=false", "mic=true", "say=${OsMachine.SAY_HANDS_FREE}", "camera=false", "camera=true", "brightness=40",
            "brightness=null", "silent=true", "silent=false", "wifi"), asked)
        assertEquals("the mode went to the box by its wire name", Triple<Int?, String?, Boolean?>(null, "ptt", false), sets.last())
        assertTrue("$logs", logs.none { it.contains("has no runner") })
    }

    /** Privacy: the mic and the camera off at once and the edge breathes; off again is asked first, then both come back. */
    @Test
    fun privacyTurnsTheMicAndTheCameraOffAtOnceAndOffAgainIsConfirmed() {
        val os = controller()
        os.settings()
        os.go("home")
        asked.clear()
        assertEquals(0L, os.breath.value)
        os.go("privacy", "on")
        assertEquals(listOf("mic=false", "camera=false"), asked)
        assertEquals(now, os.breath.value)
        assertTrue(OsStore.decode(saved).privacy)
        // The mic's own switch cannot go around it: a kind line says why.
        os.go("qs:mic", "on")
        assertEquals("say=${OsMachine.SAY_PRIVACY_ON}", asked.last())
        os.go("privacy", "off")
        assertNotNull("asked first", os.model.value.confirm)
        assertTrue(os.model.value.privacy)
        os.confirm(false)
        assertTrue("No keeps it on", os.model.value.privacy)
        os.go("privacy", "off")
        os.confirm(true)
        assertFalse(os.model.value.privacy)
        assertEquals(listOf("mic=true", "camera=true"), asked.takeLast(2))
    }

    /** Privacy and the camera switch survive a restart (an update overnight never turns them back on); the unlock never does. */
    @Test
    fun privacyAndTheCameraSwitchSurviveARestartAndAreAppliedBeforeAnyoneTouchesAnything() {
        val os = controller()
        os.settings()
        os.go("qs:camera", "off")
        os.go("privacy", "on")
        os.go("qs:brightness", "30")
        os.tick(12 * 60) // a slider's value is saved at the next tick
        asked.clear()
        val again = controller()
        assertEquals(setOf("mic=false", "camera=false", "brightness=30"), asked.toSet())
        assertTrue(again.model.value.privacy)
        assertFalse(again.model.value.unlocked)
        // Mic off by its mode is saved too.
        again.go("privacy", "off", Source.REMOTE)
        again.go("mode", "mic_off", Source.REMOTE)
        asked.clear()
        controller()
        assertTrue("$asked", "mic=false" in asked)
    }

    /**
     * A child at a locked box: every row behind the gate brings the card and nothing reaches the box; the open rows (the
     * sheet itself, the volume, the brightness, do not disturb and its lengths, Home) never ask.
     */
    @Test
    fun aChildsTapsInQuickSettingsChangeOnlyWhatIsEveryones() {
        val os = controller()
        os.box(ready)
        os.tick(12 * 60)
        asked.clear() // the day, told once the clock said
        os.go("qs")
        assertTrue(os.model.value.quickSettings)
        for ((target, value) in listOf("qs:mic" to "off", "qs:camera" to "off", "privacy" to "on", "mode" to "silent", "mode" to "mic_off",
            "qs:wifi" to null)) {
            os.go(target, value)
            assertNotNull("$target $value asks", os.model.value.gate)
            assertTrue("the sheet stays under the card", os.model.value.quickSettings)
            os.gateClose()
        }
        assertEquals("nothing reached the box", emptyList<String>(), asked)
        assertTrue(sets.isEmpty())
        assertTrue(os.model.value.micOn && os.model.value.cameraOn && !os.model.value.privacy)
        // Everyone's rows.
        os.go("qs:volume", "3")
        os.go("qs:brightness", "50")
        os.go("dnd", "15")
        os.go("dnd", "off")
        os.go("dnd", "morning")
        os.go("home")
        assertNull("none of them asked", os.model.value.lastSum.takeIf { os.model.value.gate != null })
        assertNull(os.model.value.gate)
        // E-35-c2: each do not disturb change hushes or un-hushes the wake chime (no cap, no calm).
        assertEquals(listOf("brightness=50", "night=null hushed=true", "night=null", "night=null hushed=true"), asked)
        assertEquals(listOf<Triple<Int?, String?, Boolean?>>(Triple(3, null, null), Triple(null, "wake", true), Triple(null, "wake", false),
            Triple(null, "wake", true)), sets)
        assertFalse("Home closed the sheet", os.model.value.quickSettings)
    }

    /** The sheet's ways in and out: the strip (a Go), the top swipe (a gesture), its X, Back, Home, and Bob's own moments. */
    @Test
    fun quickSettingsOpenFromTheStripOrASwipeAndCloseEveryWay() {
        val os = controller()
        os.box(ready)
        fun open(source: Source = Source.TOUCH) {
            os.go("qs", source = source)
            assertTrue(os.model.value.quickSettings)
        }
        open()
        os.go("qs:close") // its X, a tap beside it
        assertFalse(os.model.value.quickSettings)
        open(Source.GESTURE) // a swipe down from the top edge
        os.back()
        assertFalse(os.model.value.quickSettings)
        os.go("app:time:timers")
        open()
        os.back()
        assertEquals("Back closed the sheet, not the app", Surface.App("app:time:timers"), os.model.value.top)
        open()
        os.go("home")
        assertFalse(os.model.value.quickSettings)
        assertEquals(Surface.Home, os.model.value.top)
        // Bob's moments take the screen: a turn, a ring, the selfie, the update's card.
        val ring = ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now)))
        for (taking in listOf(ready.copy(screen = Screen.Listening, turnHandle = 2), ring)) {
            os.box(ready)
            open()
            os.box(taking)
            assertFalse("${taking.moment()}", os.model.value.quickSettings)
        }
        os.box(ready)
        open()
        os.live(Live(update = UpdatePrompt("0.2.0")))
        assertFalse(os.model.value.quickSettings)
    }

    /** Do not disturb with a timer: on at the box, its end kept here, and off again by itself when the time is up. */
    @Test
    fun doNotDisturbForFifteenMinutesEndsByItself() {
        val os = controller()
        os.box(ready)
        os.tick(12 * 60)
        os.go("dnd", "15")
        assertEquals(now + 15 * 60_000, os.model.value.dndUntilMs)
        assertEquals(Triple<Int?, String?, Boolean?>(null, "wake", true), sets.last())
        os.box(ready.copy(settings = DeviceSettings(dnd = true))) // the box reports it on: the end stays
        assertEquals(now + 15 * 60_000, os.model.value.dndUntilMs)
        now += 15 * 60_000
        os.tick(12 * 60 + 15)
        assertFalse(os.model.value.dnd)
        assertEquals(Triple<Int?, String?, Boolean?>(null, "wake", false), sets.last())
    }

    /** A brightness drag passes many values: the window follows each, the line is saved once, at the next tick. */
    @Test
    fun aSliderIsSavedOnceAtTheNextTickNotAtEveryStep() {
        val os = controller()
        os.box(ready)
        os.tick(12 * 60)
        val before = saved
        for (v in 10..50 step 5) os.go("qs:brightness", "$v")
        assertEquals("nothing saved mid-drag", before, saved)
        assertEquals("brightness=50", asked.last())
        os.tick(12 * 60)
        assertEquals(50, OsStore.decode(saved).brightness)
        val after = saved
        os.tick(12 * 60)
        assertEquals("once", after, saved)
        // Any other change saves at once, the slider's value with it.
        os.go("qs:brightness", "60")
        os.go("dnd", "on")
        assertEquals(60, OsStore.decode(saved).brightness)
        assertTrue(OsStore.decode(saved).dndUntilMs != 0L)
    }

    /** A timed do not disturb keeps its end across a restart, and one whose time ran out meanwhile ends at the first tick. */
    @Test
    fun aTimedDoNotDisturbSurvivesARestartAndEndsOnTime() {
        val os = controller()
        os.box(ready)
        os.tick(12 * 60)
        os.go("dnd", "15")
        val end = now + 15 * 60_000
        // Restarted 5 minutes later: the box's own dnd comes back on, and the end with it.
        now += 5 * 60_000
        val again = controller()
        again.box(ready.copy(settings = DeviceSettings(dnd = true)))
        again.tick(12 * 60 + 5)
        assertEquals(end, again.model.value.dndUntilMs)
        // Restarted after the end (overnight): the first tick ends it and tells the box.
        now = end + 60 * 60_000
        sets.clear()
        val later = controller()
        later.box(ready.copy(settings = DeviceSettings(dnd = true)))
        assertTrue("on until the first tick", later.model.value.dnd)
        later.tick(13 * 60)
        assertFalse(later.model.value.dnd)
        assertEquals(Triple<Int?, String?, Boolean?>(null, "wake", false), sets.last())
    }

    /** Under privacy the mic's switch still answers a tap: after the sum, Bob says why it stays off. */
    @Test
    fun underPrivacyTheMicSwitchSaysWhyAfterTheGate() {
        val os = controller()
        os.box(ready)
        os.go("privacy", "on", Source.REMOTE)
        os.go("qs")
        asked.clear()
        os.go("qs:mic", "on")
        assertNotNull(os.model.value.gate)
        os.answer()
        assertEquals(listOf("say=${OsMachine.SAY_PRIVACY_ON}"), asked)
        assertTrue(os.model.value.privacy)
        os.go("qs:camera", "on") // unlocked now: at once
        assertEquals("say=${OsMachine.SAY_PRIVACY_ON}", asked.last())
    }

    /** A ring under a waiting confirm: the card makes way, and nothing was turned off. */
    @Test
    fun aRingClosesAWaitingConfirmAsNo() {
        val os = controller()
        os.box(ready)
        os.go("privacy", "on", Source.REMOTE)
        os.go("privacy", "off", Source.REMOTE)
        assertNotNull(os.model.value.confirm)
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        assertNull(os.model.value.confirm)
        assertTrue(os.model.value.privacy)
    }

    /**
     * C-19-l: a finished timer raises one TIMER banner (the only producer of [fun.openbob.box.os.OsEvent.AlertIn] today), so
     * notification privacy can be seen: PRIVATE shows "Timer's done", never the label; FULL shows the label. An alarm
     * raises none, and the same ring reported again raises no second one.
     */
    @Test
    fun aFinishedTimerRaisesATimerAlert() {
        val os = controller()
        os.box(ready)
        val ringing = ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now)))
        os.box(ringing)
        os.box(ringing)
        val alert = os.model.value.alerts.single()
        assertEquals(AlertKind.TIMER, alert.kind)
        assertEquals("Timer's done", `fun`.openbob.box.os.bannerBody(alert, NotificationPrivacy.PRIVATE, householdPresent = false))
        assertEquals("Timer", `fun`.openbob.box.os.bannerTitle(alert, NotificationPrivacy.PRIVATE))
        assertFalse(`fun`.openbob.box.os.bannerBody(alert, NotificationPrivacy.PRIVATE, false).contains("Pasta"))
        assertEquals("Pasta timer done", `fun`.openbob.box.os.bannerBody(alert, NotificationPrivacy.FULL, false))
        os.box(ready)
        os.box(ready.copy(rings = listOf(Ring("ann_sample_alarm_01", "alarm", "Gym", startedAtMs = now))))
        assertEquals(1, os.model.value.alerts.size)
    }

    /** C-19-m: a ring the person stopped (tap, Stop, wake word) takes its banner with it: no stale clutter. */
    @Test
    fun aDismissedRingClearsItsBanner() {
        val os = controller()
        os.box(ready)
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        assertEquals(1, os.model.value.alerts.size)
        os.box(ready.copy(rang = listOf("ann_sample_timer_01" to AnnounceAction.DISMISSED)))
        assertTrue(os.model.value.alerts.isEmpty())
    }

    /** C-19-m: a ring that ended with nobody there keeps its banner, so whoever comes back sees the timer finished. */
    @Test
    fun aMissedRingKeepsItsBanner() {
        val os = controller()
        os.box(ready)
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        os.box(ready.copy(rang = listOf("ann_sample_timer_01" to AnnounceAction.MISSED)))
        assertEquals("timer:ann_sample_timer_01", os.model.value.alerts.single().id)
    }

    /** C-19-n: timer A is stopped while timer B waits; in one step A's banner goes and B's comes. */
    @Test
    fun aStoppedRingHandsItsBannerToTheNextTimer() {
        val os = controller()
        os.box(ready)
        val b = Ring("ann_sample_timer_02", "timer", "Eggs")
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now), b)))
        assertEquals(listOf("timer:ann_sample_timer_01"), os.model.value.alerts.map { it.id })
        os.box(ready.copy(rings = listOf(b.copy(startedAtMs = now + 1)), rang = listOf("ann_sample_timer_01" to AnnounceAction.DISMISSED)))
        assertEquals(listOf("timer:ann_sample_timer_02"), os.model.value.alerts.map { it.id })
    }

    /** C-19-m: a banner dismissed while its ring still sounds stays gone when the same ring is reported again. */
    @Test
    fun aBannerDismissedMidRingIsNotRaisedAgain() {
        val os = controller()
        os.box(ready)
        val ringing = ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now)))
        os.box(ringing)
        os.dismissAlert("timer:ann_sample_timer_01")
        assertTrue(os.model.value.alerts.isEmpty())
        os.box(ringing.copy(ringChangedAtMs = now + 1))
        assertTrue(os.model.value.alerts.isEmpty())
    }

    // C-19-k: a banner's action is a TOUCH go, under the same guest and gate rules, then the banner goes.

    @Test
    fun aBannersActionOpensItsTarget() {
        val os = controller()
        os.box(ready)
        os.alert(Alert("info:pasta", AlertKind.INFO, "Pasta", action = "app:time:timers"))
        os.alertAction("info:pasta")
        assertEquals(Surface.App("app:time:timers"), os.model.value.top)
        assertTrue(os.model.value.alerts.isEmpty())
    }

    @Test
    fun aGuestsBannerActionToAHouseholdAppIsRefused() {
        saved = OsStore.encode(OsSettings(guest = "Grandma"))
        val os = controller()
        os.box(ready)
        os.alert(Alert("info:set", AlertKind.INFO, "Settings", action = "app:settings"))
        os.alertAction("info:set")
        assertEquals(Surface.Home, os.model.value.top)
        assertEquals(OsMachine.SAY_HOUSEHOLD, os.model.value.lastRefusal)
        assertNull("refused, not gated", os.model.value.gate)
    }

    @Test
    fun aGatedBannerActionAsksForTheGate() {
        val os = controller()
        os.box(ready)
        os.alert(Alert("info:upd", AlertKind.INFO, "Settings", action = "app:settings"))
        os.alertAction("info:upd")
        assertNotNull(os.model.value.gate)
        assertEquals(Surface.Home, os.model.value.top)
    }

    /** C-19-q: a gated Open whose gate is closed keeps its banner, so the person can tap Open again. */
    @Test
    fun aGatedBannerActionWhoseGateClosesKeepsTheBanner() {
        val os = controller()
        os.box(ready)
        os.alert(Alert("info:upd", AlertKind.INFO, "Settings", action = "app:settings"))
        os.alertAction("info:upd")
        os.gateClose()
        assertNull(os.model.value.gate)
        assertEquals(listOf("info:upd"), os.model.value.alerts.map { it.id })
    }

    /** C-19-q: when the gated move lands (the sum answered), the banner goes then. */
    @Test
    fun aGatedBannerActionGoesOnceTheGateIsAnswered() {
        val os = controller()
        os.box(ready)
        os.alert(Alert("info:upd", AlertKind.INFO, "Settings", action = "app:settings"))
        os.alertAction("info:upd")
        os.answer()
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        assertTrue(os.model.value.alerts.isEmpty())
    }

    /** C-19-r: a gate that timed out lets its banner's Open go; Settings opened later from the tile keeps the banner. */
    @Test
    fun aGatedBannerActionWhoseGateTimesOutKeepsTheBannerThroughALaterPass() {
        val os = controller()
        os.box(ready)
        // A timer's banner (it lives an hour), so the gate times out while the banner still shows.
        os.alert(Alert("timer:upd", AlertKind.TIMER, "Settings", action = "app:settings"))
        os.alertAction("timer:upd")
        now += OsMachine.GATE_MS
        os.tick(12 * 60)
        assertNull("timed out", os.model.value.gate)
        assertEquals(listOf("timer:upd"), os.model.value.alerts.map { it.id })
        os.settings()
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        assertEquals(listOf("timer:upd"), os.model.value.alerts.map { it.id })
    }

    /** C-19-r: a wrong answer keeps the banner; Open again and a right answer lets it go. */
    @Test
    fun aGatedBannerActionWrongThenReopenedAndRightGoes() {
        val os = controller()
        os.box(ready)
        os.alert(Alert("info:upd", AlertKind.INFO, "Settings", action = "app:settings"))
        os.alertAction("info:upd")
        "%02d".format((os.model.value.gate!!.sum.answer + 1) % 100).forEach { os.gateDigit(it.digitToInt()) }
        assertNull("wrong answer closes the card", os.model.value.gate)
        assertEquals(listOf("info:upd"), os.model.value.alerts.map { it.id })
        os.alertAction("info:upd")
        os.answer()
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        assertTrue(os.model.value.alerts.isEmpty())
    }

    /** C-19-s: Bob busy (a ring holds the screen) when a gated Open is tapped: the card gives way, so the banner stays. */
    @Test
    fun aGatedBannerActionWhileBobIsBusyKeepsTheBanner() {
        val os = controller()
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        os.alert(Alert("info:upd", AlertKind.INFO, "Settings", action = "app:settings"))
        os.alertAction("info:upd")
        assertNull(os.model.value.gate)
        assertEquals(Surface.Home, os.model.value.top)
        assertTrue("info:upd" in os.model.value.alerts.map { it.id })
    }

    /** C-19-t: an Open whose target is already on screen (NOOP) did its job: the banner goes and the app stays on top. */
    @Test
    fun aBannerActionToTheAppAlreadyOnScreenDismissesTheBanner() {
        val os = controller()
        os.box(ready)
        os.go("app:time:timers")
        assertEquals(Surface.App("app:time:timers"), os.model.value.top)
        os.alert(Alert("info:pasta", AlertKind.INFO, "Pasta", action = "app:time:timers"))
        os.alertAction("info:pasta")
        assertEquals(Surface.App("app:time:timers"), os.model.value.top)
        assertTrue(os.model.value.alerts.isEmpty())
    }

    /** A grown-up answers the gate's sum (read off the card). */
    private fun OsController.answer() = "%02d".format(model.value.gate!!.sum.answer).forEach { gateDigit(it.digitToInt()) }

    /** Settings, as a grown-up opens it: the tap, then the sum. */
    private fun OsController.settings() {
        go("app:settings")
        answer()
    }

    /** Muted, the slider stands at 0 whatever volume is stored, so a tap anywhere on it (the stored value too) unmutes. */
    @Test
    fun aMutedBoxShowsVolumeZeroSoAnyTapOnTheSliderUnmutes() {
        val os = controller()
        os.box(ready.copy(settings = DeviceSettings(volume = 6, muted = true)))
        assertEquals(0, os.model.value.volume)
        os.go("qs:volume", "6")
        assertEquals(listOf(Triple<Int?, String?, Boolean?>(6, null, null)), sets)
        os.box(ready.copy(settings = DeviceSettings(volume = 6, muted = false)))
        assertEquals(6, os.model.value.volume)
    }

    // The grown-up gate (decision D28)

    /** The sums start from a real random seed, drawn once; a driven run (portal:shots) pins it so a scenario can answer. */
    @Test
    fun theGatesSumsAreSeededAtRandomAndPinnedInADrivenRun() {
        val os = controller()
        os.go("app:settings")
        val first = Sums.next(42, null)
        assertEquals(first.first, os.model.value.gate!!.sum)
        assertNull("the card is no refusal", os.model.value.lastRefusal)
        seed = 43 // drawn once: a later draw changes nothing
        os.gateClose()
        os.go("app:settings")
        assertEquals(Sums.next(first.second, first.first).first, os.model.value.gate!!.sum)
        driven = true
        val shots = controller()
        assertNull(shots.command("go app:settings"))
        assertEquals(Sum(7, 4), shots.model.value.gate!!.sum)
        assertEquals(Sums.next(OsController.DRIVEN_SEED, null).first, shots.model.value.gate!!.sum)
    }

    @Test
    fun theGateKeepsSettingsShutUntilTheSumIsAnsweredThenThePadlockLocksAgain() {
        val os = controller()
        os.box(ready)
        os.go("app:settings")
        assertEquals(Surface.Home, os.model.value.top)
        os.gateDigit(0)
        os.gateErase()
        os.gateDigit(0)
        os.gateDigit(0) // wrong: no answer is 00
        assertNull(os.model.value.gate)
        assertEquals(Surface.Home, os.model.value.top)
        assertFalse(os.model.value.unlocked)
        os.settings()
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        assertTrue(os.model.value.unlocked)
        // The way out to the Portal's own Settings is behind the same gate: open now, asked for once locked.
        os.go("portal")
        assertEquals(1, portal)
        os.lock()
        assertFalse(os.model.value.unlocked)
        assertEquals(listOf<Surface>(Surface.Home), os.model.value.stack)
        os.go("portal")
        assertEquals(1, portal)
        assertNotNull(os.model.value.gate)
        os.gateClose()
        assertNull(os.model.value.gate)
    }

    /** Two minutes from the answer, by the controller's own tick: Settings left open goes home. */
    @Test
    fun whenTheTimeIsUpAnOpenSettingsGoesHomeAndARestartStartsLocked() {
        val os = controller()
        os.settings()
        now += OsMachine.UNLOCK_MS - 1
        os.tick(12 * 60)
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        now += 1
        os.tick(12 * 60)
        assertFalse(os.model.value.unlocked)
        // Settings goes home; the idle box may already be on its slideshow over Home (E-2.1-d).
        assertEquals("Settings goes home", Surface.Home, os.model.value.stack.first())
        // Unlocked again, then the app restarts (an update overnight): nothing saved unlocks it.
        os.settings()
        os.go("qs:volume", "4")
        os.go("pin", "app:apps") // something is saved meanwhile
        assertNotNull(saved)
        val again = controller()
        assertFalse(again.model.value.unlocked)
        again.go("app:settings")
        assertNotNull(again.model.value.gate)
        assertEquals(Surface.Home, again.model.value.top)
    }

    /**
     * Bob's moments keep their rights: a ring, the selfie and the update's card take the screen and the gate's card closes
     * (a ring is then stopped by one tap, which is the box's own and never a Go). A turn closes it too; a line of his, or
     * a pairing code, does not.
     */
    @Test
    fun aRingTheSelfieAndTheUpdatesCardCloseTheGatesCard() {
        val ring = ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now)))
        val selfie = ready.copy(selfie = Selfie("selfie_0123456789abcdef0123", 3, 4, stage = SelfieStage.COUNTDOWN))
        val turn = ready.copy(screen = Screen.Listening, turnHandle = 3)
        for (taking in listOf(ring, selfie, turn)) {
            val os = controller()
            os.box(ready)
            os.go("app:settings")
            assertNotNull(os.model.value.gate)
            os.box(taking)
            assertNull("${taking.moment()}", os.model.value.gate)
            assertEquals(Surface.Home, os.model.value.top)
        }
        // Under a ring a gated move never leaves a card behind it.
        val os = controller()
        os.box(ring)
        os.go("app:settings")
        assertNull(os.model.value.gate)
        // The update's card, when it shows (at rest, not after Later).
        os.box(ready)
        os.live(Live(update = UpdatePrompt("0.2.0", later = true)))
        os.go("app:settings")
        assertNotNull("an update that waits as a glyph takes nothing", os.model.value.gate)
        os.live(Live(update = UpdatePrompt("0.2.0")))
        assertNull(os.model.value.gate)
        os.live(Live())
        // What does not take the screen from it: a line he says, the pairing code.
        for (staying in listOf(ready.copy(lastNotice = "Your Pasta timer went off"), BoxModel(screen = Screen.Pairing("TEST-CODE", null)))) {
            os.box(staying)
            os.go("app:settings")
            assertNotNull("${staying.moment()}", os.model.value.gate)
            assertNull("the card is no step past him", os.aside.value)
            os.gateClose()
        }
    }

    /**
     * A moment with no end of its own (the pairing code, the link down) is never aside at home, however home is reached:
     * the padlock and the end of the two minutes send an open Settings home too, and the code must be there.
     */
    @Test
    fun lockingOrTheTimeRunningOutBringsAStayingMomentBackWithHome() {
        val stuck = listOf(BoxModel(screen = Screen.Pairing("TEST-CODE", "https://example.test/pair", now + 600_000)),
            ready.copy(screen = Screen.Offline(now + 4_000)))
        for (box in stuck) for (byPadlock in listOf(true, false)) {
            val os = controller()
            os.box(box)
            os.settings()
            assertEquals("${box.screen}: Settings steps past it", box.moment(), os.aside.value)
            if (byPadlock) os.lock() else {
                now += OsMachine.UNLOCK_MS
                os.tick(12 * 60)
            }
            assertEquals(listOf<Surface>(Surface.Home), os.model.value.stack)
            assertNull("${box.screen} padlock=$byPadlock: home shows it again", os.aside.value)
        }
    }

    /**
     * Quick settings are no step past Bob: a kind line he says while the sheet is open (the mic back on: "I'm listening
     * for Hey Bob again") is still his when it closes, by its X, a tap beside it or Back. Seen on the emulator.
     */
    @Test
    fun openingAndClosingQuickSettingsNeverStepsPastBob() {
        val os = controller()
        val said = ready.copy(lastNotice = OsMachine.SAY_HANDS_FREE)
        os.box(said)
        for (close in listOf<() -> Unit>({ os.go("qs:close") }, { os.back() })) {
            os.go("qs")
            assertNull("opening it", os.aside.value)
            close()
            assertFalse(os.model.value.quickSettings)
            assertNull("closing it", os.aside.value)
        }
    }

    /** Back that went nowhere (at home), or only closed the gate's card, is no step past Bob's turn. */
    @Test
    fun backThatMovesNothingNeverStepsPastBob() {
        val os = controller()
        val turn = ready.copy(screen = Screen.Speaking, turnHandle = 9)
        os.box(turn)
        os.back()
        assertNull("Back at home", os.aside.value)
        os.box(ready)
        os.go("app:settings")
        assertNotNull(os.model.value.gate)
        os.box(ready.copy(lastNotice = "Your Pasta timer went off"))
        os.back()
        assertNull(os.model.value.gate)
        assertNull("Back that only closed the card", os.aside.value)
        // Back that leaves an app is a move, as ever.
        os.go("app:time:timers")
        os.forward()
        os.back()
        assertNotNull(os.aside.value)
    }

    /**
     * Voice at the box: a mode the server sets while Bob is in a turn here was asked for by voice (BoxMachine hands it
     * over). Locked, it is not applied and the card shows, over his turn; the right answer applies it. Unlocked, it goes
     * straight back to the box.
     */
    @Test
    fun aModeAskedForByVoiceInATurnMeetsTheGate() {
        val os = controller()
        val turn = ready.copy(screen = Screen.Speaking, turnHandle = 5)
        os.box(turn)
        os.modeByVoice("ptt")
        val gate = os.model.value.gate
        assertNotNull(gate)
        assertEquals(Triple("mode", "push_to_talk", Source.VOICE), Triple(gate!!.target, gate.value, gate.source))
        assertTrue("nothing reached the box: $sets", sets.isEmpty())
        assertNull("a setting never steps past Bob", os.aside.value)
        os.box(ready) // his turn ends: the card waits
        assertNotNull(os.model.value.gate)
        os.answer()
        assertEquals(listOf(Triple<Int?, String?, Boolean?>(null, "ptt", false)), sets)
        // Unlocked now: the next one asks nothing.
        os.box(turn)
        os.modeByVoice("wake")
        assertNull(os.model.value.gate)
        // Held while Bob talks (D-37-e); his turn ends, the strip runs out and the mode goes through.
        os.box(ready)
        letRun(os)
        assertEquals(Triple<Int?, String?, Boolean?>(null, "wake", false), sets.last())
        os.modeByVoice("nonsense") // a mode this box does not know is nothing
        assertEquals(2, sets.size)
    }


    /** A person using the box (a tile, the dock, a slider) keeps it out of the night's calm; the clock and the box do not. */
    @Test
    fun everyMoveAPersonMakesKeepsTheBoxAwake() {
        val os = controller()
        os.go("app:time:timers")
        os.go("qs:volume", "3")
        os.back()
        os.go("recents")
        os.closeRecent("app:time:timers")
        assertEquals(5, moves)
        os.tick(12 * 60)
        os.box(BoxModel(screen = Screen.Ready))
        os.go("home", source = Source.SYSTEM)
        os.back(Source.SYSTEM)
        assertEquals(5, moves)
    }

    /**
     * Row 26.1: the first turn of a session asks who is here, the pick greets them on the box, and no name ever reaches the
     * journal. The names live in the saved line only (the box's own store), never in a log line.
     */
    @Test
    fun theWhoPickerAsksOnTheFirstTurnAndNamesNeverReachTheJournal() {
        saved = OsStore.encode(OsSettings(people = listOf("Grandma", "Sam"), seen = true))
        val os = controller()
        os.box(ready)
        assertNull(os.model.value.who)
        os.box(ready.copy(screen = Screen.Listening, turnHandle = 1))
        assertEquals(listOf("Grandma", "Sam"), os.model.value.who?.names)
        os.go(OsMachine.WHO_PICK, "Grandma")
        assertEquals("Grandma", os.model.value.person)
        assertTrue("the greeting waits for the turn to end", "say=Hi Grandma!" !in asked)
        os.box(ready)
        assertTrue("the greeting stays on the box, said after the reply", "say=Hi Grandma!" in asked)
        assertTrue("no journal line carries a name: $logs", logs.none { it.contains("Grandma") || it.contains("Sam") })
        assertTrue("the saved line keeps them locally", checkNotNull(saved).contains("Grandma"))
    }

    private val ready = BoxModel(screen = Screen.Ready, welcomed = true)

    @Test
    fun everyTapIsOneGoAndBackWalksHome() {
        val os = controller()
        assertEquals(Surface.Home, os.model.value.top)
        os.go("app:time:timers")
        assertEquals(Surface.App("app:time:timers"), os.model.value.top)
        os.settings()
        os.go("recents")
        assertEquals(Surface.Recents, os.model.value.top)
        assertEquals(listOf("app:settings", "app:time:timers"), os.model.value.recents)
        os.closeRecent("app:time:timers")
        assertEquals(listOf("app:settings"), os.model.value.recents)
        os.back()
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        os.go("home")
        assertEquals(listOf<Surface>(Surface.Home), os.model.value.stack)
        os.back() // never past Home
        assertEquals(listOf<Surface>(Surface.Home), os.model.value.stack)
    }

    /** The speaker, the mode and do not disturb stay the box's own settings (BoxMachine): asked for there, mirrored here. */
    @Test
    fun volumeAndDoNotDisturbGoToTheBoxAndComeBackFromIt() {
        val os = controller()
        os.box(ready.copy(settings = DeviceSettings(volume = 5)))
        os.go("qs:volume", "7")
        assertEquals(listOf(Triple<Int?, String?, Boolean?>(7, null, null)), sets)
        os.go("dnd", "on")
        assertEquals(Triple<Int?, String?, Boolean?>(null, "wake", true), sets.last())
        // The box took both and says so: mirrored, never sent back.
        sets.clear()
        os.box(ready.copy(settings = DeviceSettings(volume = 7, dnd = true)))
        assertEquals(7, os.model.value.volume)
        assertTrue(os.model.value.dnd)
        // The web turns do not disturb off and Bob down: the same way in.
        os.box(ready.copy(settings = DeviceSettings(volume = 2, dnd = false)))
        assertEquals(2, os.model.value.volume)
        assertFalse(os.model.value.dnd)
        assertEquals(emptyList<Triple<Int?, String?, Boolean?>>(), sets)
    }

    @Test
    fun whatAPersonChangedSurvivesARestart() {
        val os = controller()
        // The dock is for grown-ups to change (D28): this is about saving, so the box is unlocked first.
        os.settings()
        os.go("home")
        os.go("unpin", "app:settings")
        assertEquals(listOf("app:time:timers"), os.model.value.dock)
        assertEquals(listOf("app:time:timers"), OsStore.decode(saved).pins)
        os.go("app:time:timers")
        val again = controller() // the app was restarted
        assertEquals(listOf("app:time:timers"), again.model.value.dock)
        assertEquals(Surface.Home, again.model.value.top) // a restart is back at Home
        assertEquals(OsModel().enabledApps, again.model.value.enabledApps)
    }

    /**
     * Every effect has its runner, so none is "logged and ignored" any more (`OsController.run`'s `when` is exhaustive,
     * so the compiler proves it): the walk-up's glow lands on the shell's flow (E-3.3-c) and says nothing.
     */
    @Test
    fun everyEffectHasItsRunnerAndTheWalkUpGlowIsTheShells() {
        val os = controller()
        os.run(OsEffect.Glow(AlertKind.INFO))
        os.run(OsEffect.Glow(AlertKind.INFO))
        assertEquals("the ask's time, on the shell's glow", now, os.glow.value)
        assertTrue(logs.isEmpty())
        // The night's volume cap has its runner too: each change reaches the box, never the log.
        os.go("night", "on")
        os.go("night", "off")
        os.go("night", "on")
        assertEquals(listOf("night=3", "night=null", "night=3"), asked.filter { it.startsWith("night=") })
        assertEquals(0, logs.count { it.contains("NightVolume") })
        assertEquals(emptyList<Triple<Int?, String?, Boolean?>>(), sets)
        // What it could carry out, it did: privacy, from the owner's phone, is a saved setting.
        os.go("privacy", "on", Source.REMOTE)
        assertTrue(OsStore.decode(saved).privacy)
    }

    /**
     * E-2.1-d: the slideshow follows its saved setting. On, a quiet Home enters the Ambient surface after its window (the
     * default two minutes; a tap's quiet counts from the last touch); off, the box stays on Home however long it waits.
     */
    @Test
    fun theSlideshowStartsAfterTheQuietMinutesWhenItIsOnAndStaysOffWhenItIsOff() {
        val os = controller()
        os.box(ready)
        os.tick(12 * 60) // the quiet window starts at the first tick
        now += AmbientSettings().startAfterMs - 1
        os.tick(12 * 60)
        assertEquals("not yet: the window is not over", listOf<Surface>(Surface.Home), os.model.value.stack)
        now += 1
        os.tick(12 * 60)
        assertEquals(listOf<Surface>(Surface.Home, Surface.Ambient), os.model.value.stack)

        // Off (a person's own switch, saved): the same quiet minutes keep the box on Home.
        val off = controller()
        off.go("ambient", "off")
        assertFalse(off.model.value.ambient.enabled)
        off.box(ready)
        off.tick(12 * 60)
        repeat(10) {
            now += 60_000
            off.tick(12 * 60)
        }
        assertEquals(listOf<Surface>(Surface.Home), off.model.value.stack)
        assertEquals(12 * 60, off.model.value.minute)
    }

    @Test
    fun bobBusyFollowsTheTurn() {
        val os = controller()
        os.box(ready)
        assertFalse(os.model.value.bobBusy)
        os.box(ready.copy(screen = Screen.Listening, turnHandle = 1))
        assertTrue(os.model.value.bobBusy)
        os.box(ready.copy(screen = Screen.Speaking, turnHandle = 1))
        assertTrue(os.model.value.bobBusy)
        os.box(ready.copy(turnHandle = 1))
        assertFalse(os.model.value.bobBusy)
    }

    /**
     * Bob has the floor while he has a moment (a turn, a line he must say); a person who navigates steps past it, and he
     * stays aside until his next one. A ring and the selfie hold: navigation never steps past them.
     */
    @Test
    fun navigatingStepsPastBobsMomentUntilHisNextOne() {
        val os = controller()
        val offline = ready.copy(screen = Screen.Offline(now + 4_000))
        os.box(offline)
        assertNull(os.aside.value)
        os.go("qs:volume", "3") // a setting is not navigation
        assertNull(os.aside.value)
        os.settings() // the way to Portal settings while he is offline
        assertEquals(offline.moment(), os.aside.value)
        os.box(ready.copy(screen = Screen.Connecting)) // still the same trouble: he stays aside
        assertNotNull(os.aside.value)
        os.box(ready) // back online
        assertNull(os.aside.value)
        val turn = ready.copy(screen = Screen.Speaking, turnHandle = 4)
        os.box(turn)
        os.back()
        assertEquals(turn.moment(), os.aside.value)
        os.box(ready.copy(screen = Screen.Listening, turnHandle = 5)) // they talk to him again: a new moment
        assertNull(os.aside.value)
        val ringing = ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now)))
        os.box(ringing)
        os.go("home")
        assertNull(os.aside.value)
        os.go("app:time:timers", source = Source.SYSTEM) // the box itself never steps past him
        os.box(turn.copy(turnHandle = 6))
        os.go("home", source = Source.SYSTEM)
        assertNull(os.aside.value)
    }

    /**
     * Pairing, the link down and an update that is needed have no end of their own, so a step past one always has a way
     * back: a touch on Bob brings him forward, and at home such a moment is never stepped past (it is the home's own face
     * until it ends, so a tap on the dock can never lose the pairing code).
     */
    @Test
    fun aMomentWithNoEndOfItsOwnComesBackOnATouchOnBobAndAtHome() {
        val stuck = listOf(BoxModel(screen = Screen.Pairing("TEST-CODE", "https://example.test/pair", now + 600_000)),
            ready.copy(screen = Screen.Offline(now + 4_000)), ready.copy(screen = Screen.UpdateRequired))
        for (box in stuck) {
            val os = controller()
            os.box(box)
            os.go("home")
            assertNull("${box.screen}: home never hides it", os.aside.value)
            os.go("app:time:timers")
            assertEquals("${box.screen}: an app steps past it", box.moment(), os.aside.value)
            os.forward() // a touch on Bob
            assertNull("${box.screen}: a touch on Bob brings it back", os.aside.value)
            os.go("recents")
            assertNotNull(os.aside.value)
            os.back() // Timers again: still aside
            assertNotNull(os.aside.value)
            os.back() // home: he is forward with it
            assertNull("${box.screen}: Back to home brings it back", os.aside.value)
            os.go("app:time:timers")
            os.go("home")
            assertNull("${box.screen}: so does Home", os.aside.value)
        }
        // A turn ends by itself: going home steps past it as any move does, and a touch on Bob still brings him forward.
        val os = controller()
        val turn = ready.copy(screen = Screen.Speaking, turnHandle = 4)
        os.box(turn)
        os.go("home")
        assertEquals(turn.moment(), os.aside.value)
        os.forward()
        assertNull(os.aside.value)
    }

    /** portal:shots drives a box whose link is off: nothing it does may be saved over the household's own settings. */
    @Test
    fun aDrivenBoxSavesNothing() {
        driven = true
        val os = controller()
        // The dock is for grown-ups to change (D28): this is about saving, so the box is unlocked first.
        os.settings()
        os.go("home")
        os.go("unpin", "app:settings")
        assertEquals(listOf("app:time:timers"), os.model.value.dock)
        assertNull(saved)
    }

    /**
     * A control go says what it did (security review F3): moved, asked (the gate's card or a confirm card is up), refused
     * (a guest's lock, an app not on this box), or nothing to do. Only a refusal is an error on the wire.
     */
    @Test
    fun aControlGoSaysWhetherItMovedAskedWasRefusedOrChangedNothing() {
        val os = controller()
        assertEquals(GoOutcome.NOOP, os.fromControl("home", null))
        assertEquals(GoOutcome.TAKEN, os.fromControl("app:time:timers", null))
        assertEquals(Surface.App("app:time:timers"), os.model.value.top)
        assertEquals(GoOutcome.ASKED, os.fromControl("app:settings", null))
        assertNotNull(os.model.value.gate)
        assertEquals(GoOutcome.REFUSED, controller().fromControl("app:tasks", null)) // not on this box (D10)
        assertEquals("an unknown target is refused", GoOutcome.REFUSED, controller().fromControl("app:teleport", null))
        // Guest mode on: a household app is locked.
        assertNull(os.command("go:app:settings"))
        os.answer()
        assertNull(os.command("go:home"))
        os.box(ready.copy(osSettings = true))
        assertNull(os.command("go guest Grandma Rose"))
        os.confirm(true)
        assertEquals("Grandma Rose", os.model.value.guest)
        val before = os.model.value.stack
        assertEquals(GoOutcome.REFUSED, os.fromControl("app:settings", null))
        assertEquals(before, os.model.value.stack)
        // Guest mode's way out is gated and risky: the gate's card (then the confirm card) waits on the household.
        assertEquals(GoOutcome.ASKED, os.fromControl("guest", "off"))
        assertTrue(os.model.value.gate != null || os.model.value.confirm != null)
        assertEquals("still a guest's box", "Grandma Rose", os.model.value.guest)
    }

    /**
     * D-24.1-b: a voice go (the server's ui command) reports its verdict, for the ui_result a later unit sends: done, asked
     * (the gate's card or a confirm card is up) or refused with the line Bob says.
     */
    @Test
    fun aVoiceMoveReportsItsVerdict() {
        val os = controller()
        val done = os.fromServer("app:time:timers", null, confirm = true)
        assertEquals("held on the strip, ok at once (D-37-e3)", VoiceVerdict("app:time:timers", GoOutcome.ANNOUNCED, null), done)
        assertTrue(done.ok)
        val asked = os.fromServer("app:settings", null, confirm = true)
        assertEquals(GoOutcome.ASKED, asked.outcome)
        assertFalse("not done yet: ok is taken or nothing to change", asked.ok)
        assertEquals("the gate is up: a grown-up unlocks it", OsMachine.SAY_GROWN_UP, asked.line)
        // A voice privacy-off is refused with its line: a tap turns privacy off.
        val shy = controller()
        shy.go("privacy", "on", Source.REMOTE)
        val off = shy.fromServer("privacy", "off", confirm = true)
        assertEquals(VoiceVerdict("privacy", GoOutcome.REFUSED, OsMachine.SAY_PRIVACY_TAP), off)
        assertFalse(off.ok)
        // Guest mode on: a household app is refused with the household line.
        os.answer()
        os.box(ready.copy(osSettings = true))
        assertNull(os.command("go guest Grandma Rose"))
        os.confirm(true)
        assertEquals("Grandma Rose", os.model.value.guest)
        val locked = os.fromServer("app:settings", null, confirm = true)
        assertEquals(VoiceVerdict("app:settings", GoOutcome.REFUSED, OsMachine.SAY_HOUSEHOLD), locked)
    }

    /**
     * D-24.1-c: the box answers each server ui with exactly one ui_result: the target as received, ok when the move was
     * taken or changed nothing, and the refusal's fixed line only when it was refused.
     */
    @Test
    fun oneUiResultPerUi() {
        fun result(os: OsController, raw: String): JsonObject {
            val msg = Messages.parse(raw)!!
            val step = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef").step(ready, BoxEvent.Message(msg), now)
            val sent = step.effects.filterIsInstance<Effect.OsUi>().map { ui -> os.fromServer(ui.target, ui.value, ui.confirm).let { v -> Messages.uiResult(v.target, v.ok, v.line) } }
            assertEquals("one ui_result per ui", 1, sent.size)
            val obj = Json.parseToJsonElement(sent.single()).jsonObject
            assertEquals(JsonPrimitive("ui_result"), obj["type"])
            assertNull("no turn_ref", obj["turn_ref"])
            assertNull("no seq", obj["seq"])
            return obj["payload"]!!.jsonObject
        }
        val os = controller()
        os.box(ready.copy(osSettings = true))
        val timers = result(os, """{"v":1,"type":"ui","id":"uicm_abcdef0123","payload":{"target":"app:time:timers"}}""")
        assertEquals(Json.parseToJsonElement("""{"target":"app:time:timers","ok":true}"""), timers)
        val shy = controller()
        shy.go("privacy", "on", Source.REMOTE)
        val off = result(shy, """{"v":1,"type":"ui","id":"uicm_abcdef0124","payload":{"target":"privacy","value":"off","confirm":true}}""")
        assertEquals(Json.parseToJsonElement("""{"target":"privacy","ok":false,"line":"${OsMachine.SAY_PRIVACY_TAP}"}"""), off)
    }

    /**
     * D-24.1-h: asked has two screens. The gate's card (a gated target, the box locked) gets the grown-up line; a confirm
     * card alone (the box unlocked) gets the neutral tap-yes line: Bob never sends a child to find a grown-up for nothing.
     */
    @Test
    fun askedSaysGrownUpOnlyWhenTheGateIsUp() {
        val os = controller()
        os.box(ready.copy(osSettings = true))
        val gate = os.fromServer("guest", "on", confirm = true)
        assertNotNull(os.model.value.gate)
        assertEquals(VoiceVerdict("guest", GoOutcome.ASKED, OsMachine.SAY_GROWN_UP), gate)
        os.answer()
        os.confirm(false)
        assertNull(os.model.value.confirm)
        // Unlocked now: the same risky go raises only the confirm card, which anyone at the box can tap.
        val card = os.fromServer("guest", "on", confirm = true)
        assertNull(os.model.value.gate)
        assertEquals("guest", os.model.value.confirm?.target)
        assertEquals(VoiceVerdict("guest", GoOutcome.ASKED, OsMachine.SAY_ASKED), card)
        assertEquals("Tap yes on my screen to finish", OsMachine.SAY_ASKED)
    }

    /** D-24.1-b review: a voice go's verdict when it raises a confirm card, finds the box busy, changes nothing, or is the card's yes. */
    @Test
    fun aVoiceMoveReportsAskedBusyNoopAndTheConfirmedYes() {
        val os = controller()
        os.box(ready.copy(osSettings = true))
        assertEquals(VoiceVerdict("home", GoOutcome.NOOP, null), os.fromServer("home", null, confirm = true))
        assertTrue(os.fromServer("home", null, confirm = true).ok)
        // Guest mode asks first (a confirm-card target): the gate's card waits on a grown-up, so asked, not ok, the gate's line.
        val asked = os.fromServer("guest", "on", confirm = true)
        assertEquals(VoiceVerdict("guest", GoOutcome.ASKED, OsMachine.SAY_GROWN_UP), asked)
        assertFalse(asked.ok)
        assertEquals(Json.parseToJsonElement("""{"target":"guest","ok":false,"line":"${OsMachine.SAY_GROWN_UP}"}"""),
            Json.parseToJsonElement(Messages.uiResult(asked.target, asked.ok, asked.line)).jsonObject["payload"])
        os.answer()
        assertEquals("guest", os.model.value.confirm?.target)
        // Unconfirmed, for the target the confirm card waits on: the person's yes.
        val yes = os.fromServer("guest", "on", confirm = false)
        assertEquals(VoiceVerdict("guest", GoOutcome.TAKEN, null), yes)
        assertNull(os.model.value.confirm)
        assertNotNull(os.model.value.guest)
        // A card this go raised gave way to Bob's moment (a ring) at once: busy, never ok, the busy line.
        val ringing = controller()
        ringing.box(ready.copy(osSettings = true, rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        val busy = ringing.fromServer("guest", "on", confirm = true)
        assertEquals(VoiceVerdict("guest", GoOutcome.BUSY, OsMachine.SAY_BUSY), busy)
        assertFalse(busy.ok)
    }

    /** Security review F4: while a card is up a control go or Back changes nothing and says busy; a touch Back closes it. */
    @Test
    fun aControlGoOrBackWhileACardIsUpIsBusy() {
        val os = controller()
        assertEquals(GoOutcome.ASKED, os.fromControl("app:settings", null))
        val gate = os.model.value.gate
        assertNotNull(gate)
        assertEquals(GoOutcome.BUSY, os.fromControl("privacy", "on"))
        assertEquals(GoOutcome.BUSY, os.fromControl("back", null))
        assertEquals(gate, os.model.value.gate)
        assertNull(os.model.value.confirm)
        os.back()
        assertNull("a person's Back still closes the gate's card", os.model.value.gate)
        os.settings() // unlocked: the confirm card comes up with no sum before it
        assertEquals(GoOutcome.ASKED, os.fromControl("privacy", "on"))
        val card = os.model.value.confirm
        assertNotNull(card)
        assertEquals(GoOutcome.BUSY, os.fromControl("home", null))
        assertEquals(GoOutcome.BUSY, os.fromControl("back", null))
        assertEquals(card, os.model.value.confirm)
        os.back()
        assertNull("a person's Back still closes the confirm card", os.model.value.confirm)
    }

    /** A card a control go just raised that Bob's moment closed at once (a ring) was not taken: busy, not nothing. */
    @Test
    fun aControlGoWhoseCardGaveWayToBobsMomentIsBusy() {
        val os = controller()
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        assertEquals(GoOutcome.BUSY, os.fromControl("privacy", "on"))
        assertNull(os.model.value.confirm)
    }

    /** The debug driver's `os` commands: `go <target> [value]` (also `go:<target>`) and `back`, as a person's tap. */
    @Test
    fun theDriversCommandsAreGoAndBack() {
        val os = controller()
        assertNull(os.command("go app:time:timers"))
        assertEquals(Surface.App("app:time:timers"), os.model.value.top)
        assertNull(os.command("back"))
        assertEquals(Surface.Home, os.model.value.top)
        assertNull("the gate's card is no refusal", os.command("go:app:settings"))
        assertEquals(Surface.Home, os.model.value.top)
        os.answer()
        assertEquals(Surface.App("app:settings"), os.model.value.top)
        assertNull(os.command("go qs:volume 4"))
        assertEquals(4, os.model.value.volume)
        assertNull(os.command("go:home"))
        os.box(ready.copy(osSettings = true)) // a server that keeps guests private
        assertNull(os.command("go guest Grandma Rose"))
        os.confirm(true)
        assertEquals("Grandma Rose", os.model.value.guest)
        // What it cannot take is refused with why, and nothing moves.
        val before = os.model.value
        assertEquals("unknown os command dance: go <target> [value] or back", os.command("dance"))
        assertEquals("unknown target app:teleport", os.command("go app:teleport"))
        assertEquals(OsMachine.SAY_HOUSEHOLD, os.command("go app:settings")) // a guest may not
        assertEquals(before.stack, os.model.value.stack)
        assertEquals(OsMachine.SAY_NOT_HERE, controller().command("go app:tasks")) // not on this box yet (D10)
    }

    /** device_state's Bob OS keys: told at start (the saved settings) and on every change of guest mode or a timed DND. */
    @Test
    fun theBoxIsToldOfGuestModeAndATimedDoNotDisturb() {
        val os = controller()
        assertEquals(listOf(false to null), told)
        os.go("dnd", "on")
        assertEquals("do not disturb with no end has no end to tell", listOf(false to null), told)
        os.go("dnd", "15")
        assertEquals(false to now + 15 * 60_000L, told.last())
        os.go("dnd", "off")
        assertEquals(false to null, told.last())
        os.go("qs:volume", "3")
        assertEquals("nothing it tells changed", 3, told.size)
    }

    /**
     * A web change of a Bob OS key is the owner's from afar: applied as a remote move, never gated, through to a guest's
     * box, and each to the same target a person reaches.
     */
    @Test
    fun aWebChangeOfABobOsKeyIsARemoteMoveNeverGated() {
        val os = controller()
        guestMode(os, "Grandma")
        os.lock()
        asked.clear()
        os.fromWeb(micOff = null, silent = true, dndUntilMs = now + 600_000)
        assertNull("no sum for the owner from afar", os.model.value.gate)
        assertEquals(Mode.SILENT, os.model.value.mode)
        assertEquals(now + 600_000, os.model.value.dndUntilMs)
        assertEquals(true to now + 600_000, told.last())
        // Silent off goes back to the wire's mode; an end already past is off.
        os.fromWeb(micOff = null, silent = false, dndUntilMs = now - 1)
        assertEquals(Mode.ofWire(os.model.value.wireMode), os.model.value.mode)
        assertEquals(0L, os.model.value.dndUntilMs)
        asked.clear()
        os.fromWeb(micOff = true, silent = null, dndUntilMs = null)
        assertNull(os.model.value.gate)
        assertEquals(listOf("mic=false"), asked)
        assertEquals("Grandma", os.model.value.guest)
    }

    /** The mic comes back on only at the box: the web's mic_off false and Silent both leave a mic the household shut off. */
    @Test
    fun theWebNeverReopensAMicTheHouseholdSwitchedOff() {
        val os = controller()
        os.settings()
        os.go("qs:mic", "off")
        os.lock()
        asked.clear()
        val before = os.model.value
        os.fromWeb(micOff = false, silent = null, dndUntilMs = null)
        assertEquals(before, os.model.value)
        os.fromWeb(micOff = null, silent = true, dndUntilMs = null)
        assertEquals(Mode.MIC_OFF, os.model.value.mode)
        assertFalse(os.model.value.micOn)
        assertEquals(emptyList<String>(), asked)
        // And on a box whose mic is on, mic_off false changes nothing either.
        val on = controller()
        val was = on.model.value
        on.fromWeb(micOff = false, silent = null, dndUntilMs = null)
        assertEquals(was, on.model.value)
    }

    /** The web's do not disturb with no end (dnd_until null) clears a timed end: on with no end, or off. */
    @Test
    fun theWebsNoEndClearsATimedDoNotDisturb() {
        val os = controller()
        os.go("dnd", "15")
        assertEquals(false to now + 15 * 60_000L, told.last())
        os.fromWeb(micOff = null, silent = null, dndUntilMs = 0, dnd = true)
        assertEquals(Long.MAX_VALUE, os.model.value.dndUntilMs)
        assertEquals(false to null, told.last())
        os.go("dnd", "15")
        os.fromWeb(micOff = null, silent = null, dndUntilMs = 0, dnd = false)
        assertEquals(0L, os.model.value.dndUntilMs)
        // Absent, it is not Bob OS's to change.
        os.go("dnd", "15")
        os.fromWeb(micOff = null, silent = null, dndUntilMs = null, dnd = false)
        assertEquals(now + 15 * 60_000L, os.model.value.dndUntilMs)
    }

    /**
     * The web's personality (device_control personality, row 16) is Bob OS's own saved setting: applied, kept over a restart
     * and carried in device_state; absent, left alone. A change of only the personality changes nothing else.
     */
    @Test
    fun theWebsPersonalityIsAppliedSavedAndReported() {
        val os = controller()
        val before = os.model.value
        os.fromWeb(micOff = null, silent = null, dndUntilMs = null, personality = Personality.PLAYFUL)
        assertEquals(before.copy(personality = Personality.PLAYFUL), os.model.value)
        assertEquals(Personality.PLAYFUL, OsStore.decode(saved).personality)
        assertEquals(Personality.PLAYFUL, personalities.last())
        val restarted = controller()
        assertEquals(Personality.PLAYFUL, restarted.model.value.personality)
        restarted.fromWeb(micOff = null, silent = true, dndUntilMs = null, personality = null)
        assertEquals(Personality.PLAYFUL, restarted.model.value.personality)
        // The catalog's setting (voice, and quick settings later) reaches the same personality.
        restarted.fromServer("personality", "calm", confirm = false)
        letRun(restarted)
        assertEquals(Personality.CALM, restarted.model.value.personality)
    }

    /** Row 2.2: the web's slideshow (device_control ambient, ambient_photos) is applied and survives a restart; absent, left alone. */
    @Test
    fun theWebsSlideshowIsAppliedAndSaved() {
        val os = controller()
        val web = Server.Ambient(enabled = true, startAfterS = 300, slideS = 20, kinds = listOf(Server.AmbientKind.TIMERS))
        os.fromWeb(micOff = null, silent = null, dndUntilMs = null, ambient = web, ambientPhotos = Server.AmbientPhotos.SELFIES_AND_CHAT)
        val want = AmbientSettings(enabled = true, startAfterMs = 300_000, slideMs = 20_000, kinds = listOf(Server.AmbientKind.TIMERS),
            photos = Server.AmbientPhotos.SELFIES_AND_CHAT)
        assertEquals(want, os.model.value.ambient)
        val restarted = controller()
        assertEquals(want, restarted.model.value.ambient)
        restarted.fromWeb(micOff = null, silent = true, dndUntilMs = null)
        assertEquals(want, restarted.model.value.ambient)
        // Photos alone change only the photos.
        restarted.fromWeb(micOff = null, silent = null, dndUntilMs = null, ambientPhotos = Server.AmbientPhotos.SELFIES)
        assertEquals(want.copy(photos = Server.AmbientPhotos.SELFIES), restarted.model.value.ambient)
    }

    /** The web's notification privacy is Bob OS's own saved setting: applied, kept over a restart; absent, left alone. */
    @Test
    fun theWebsNotificationPrivacyIsAppliedAndSaved() {
        val os = controller()
        os.fromWeb(micOff = null, silent = null, dndUntilMs = null, notificationPrivacy = NotificationPrivacy.PRIVATE)
        assertEquals(NotificationPrivacy.PRIVATE, os.model.value.notificationPrivacy)
        assertEquals(NotificationPrivacy.PRIVATE, OsStore.decode(saved).notificationPrivacy)
        val restarted = controller()
        assertEquals(NotificationPrivacy.PRIVATE, restarted.model.value.notificationPrivacy)
        restarted.fromWeb(micOff = null, silent = true, dndUntilMs = null, notificationPrivacy = null)
        assertEquals(NotificationPrivacy.PRIVATE, restarted.model.value.notificationPrivacy)
        assertEquals(NotificationPrivacy.PRIVATE, OsStore.decode(saved).notificationPrivacy)
    }

    /** D-25.2-c: the web's voice commands change the catalog, so the box sends ui_catalog again with them in it. */
    @Test
    fun voiceCommandsFromTheWebReSendTheVoiceCatalog() {
        val os = controller()
        val start = catalogs.size
        val vc = `fun`.openbob.box.os.VoiceCommands(mapOf("app:time:clock" to listOf("what time")), setOf("app:tasks"))
        os.fromWeb(null, null, null, voiceCommands = vc)
        assertEquals(start + 1, catalogs.size)
        assertTrue(catalogs.last().contains("\"what time\""))
        assertFalse(catalogs.last().contains("\"app:tasks\""))
        os.fromWeb(null, null, null, voiceCommands = vc)
        assertEquals(start + 1, catalogs.size)
    }

    /**
     * The voice catalog (Catalog.wire of what is reachable here) is told at start and again whenever it changes: guest mode
     * narrows it to a guest's targets, and a move that changes nothing reachable tells nothing.
     */
    @Test
    fun theBoxIsToldItsVoiceCatalogAtStartAndOnEveryChange() {
        val os = controller()
        assertEquals(listOf(Catalog.wire(Catalog.targets(os.model.value.enabledApps))), catalogs)
        os.go("qs:volume", "3")
        assertEquals(1, catalogs.size)
        guestMode(os, "Grandma")
        assertEquals(2, catalogs.size)
        assertEquals(Catalog.wire(Catalog.targets(os.model.value.enabledApps, guest = true)), catalogs.last())
    }

    /**
     * End to end on the JVM: the server's ui message (device_ui) as the socket hands it over, through BoxMachine's
     * effect, into Bob OS as a voice move: "Bob, tell Dad dinner is ready" leaves the note on the Family board.
     */
    @Test
    fun theServersUiCommandLeavesAFamilyNote() {
        val os = controller()
        os.box(ready.copy(osSettings = true))
        val msg = Messages.parse("""{"v":1,"type":"ui","id":"uicm_abcdef0123","payload":{"target":"setting:family:note","value":"Dad: Dinner is ready!"}}""")!!
        val step = BoxMachine("0.1.0", "PortalGo", "0123456789abcdef0123456789abcdef").step(ready, BoxEvent.Message(msg), now)
        val ui = step.effects.filterIsInstance<Effect.OsUi>().single()
        os.fromServer(ui.target, ui.value, ui.confirm)
        letRun(os)
        assertEquals(listOf(Note(now, "Dad", "Dinner is ready!")), os.model.value.familyNotes)
    }

    /**
     * State changed during the hold (D-37-e3): the lock ran out while Bob talked over a held mode, so at its due the move
     * is gated again, never carried out on the strength of an unlock that has ended.
     */
    @Test
    fun aHeldMoveIsGatedAtItsDueWhenTheLockRanOutMeanwhile() {
        val os = controller()
        val turn = ready.copy(screen = Screen.Speaking, turnHandle = 5)
        os.box(turn)
        os.modeByVoice("ptt")
        os.box(ready)
        os.answer() // unlocked: the mode goes through
        assertEquals(1, sets.size)
        now += OsMachine.UNLOCK_MS - 1_000
        os.modeByVoice("wake")
        assertNotNull("unlocked: held on the strip, no card", os.model.value.pending)
        assertNull(os.model.value.gate)
        os.box(turn) // Bob talks: the hold freezes while the lock runs out
        now += 5_000
        os.tick(12 * 60)
        assertNotNull("frozen, not dropped", os.model.value.pending)
        os.box(ready)
        letRun(os)
        assertNotNull("locked again: the grown-up gate asks", os.model.value.gate)
        assertEquals("nothing reached the box: $sets", 1, sets.size)
    }

    /** A ui command without confirm for the target the box's confirm card waits on is the person's yes (device_ui confirmed). */
    @Test
    fun aConfirmedUiCommandAnswersTheWaitingCard() {
        val os = controller()
        os.box(ready.copy(osSettings = true))
        os.go("guest", "on")
        os.answer()
        assertEquals("guest", os.model.value.confirm?.target)
        os.fromServer("guest", "on", confirm = false)
        assertNull(os.model.value.confirm)
        assertNotNull(os.model.value.guest)
    }

    /** Guest mode as a grown-up turns it on: the toggle, the sum, the confirm. */
    private fun guestMode(os: OsController, name: String? = null) {
        os.box(ready.copy(osSettings = true))
        os.go("guest", name ?: "on")
        os.answer()
        os.confirm(true)
    }

    /** Whether the server keeps guests private follows the box: this socket's welcome, and unknown while offline. */
    @Test
    fun theServerSaysWhetherGuestModeMayStart() {
        val os = controller()
        assertNull(os.model.value.guestServer)
        os.box(ready)
        assertEquals(false, os.model.value.guestServer)
        assertEquals(OsMachine.SAY_GUEST_SERVER, os.command("go guest on"))
        os.box(ready.copy(osSettings = true))
        assertEquals(true, os.model.value.guestServer)
        os.box(BoxModel(screen = Screen.Offline(0)))
        assertNull(os.model.value.guestServer)
        // Saved guest mode, then an older server: still a guest's screen, and Bob says why it is not private.
        guestMode(os, "Grandma")
        asked.clear()
        os.box(ready)
        assertEquals("Grandma", os.model.value.guest)
        assertEquals(listOf("say=${OsMachine.SAY_GUEST_UNGUARDED}"), asked)
    }

    /** Guest mode is saved: a restart mid-visit (a crash) comes back in it, and tells the box at once, before any socket. */
    @Test
    fun guestModeSurvivesARestartAndIsToldAtStart() {
        val os = controller()
        guestMode(os, "Grandma")
        assertEquals("Grandma", os.model.value.guest)
        told.clear()
        val again = controller()
        assertEquals("Grandma", again.model.value.guest)
        assertEquals(listOf(true to null), told)
        again.go("guest", "off")
        again.answer()
        again.confirm(true)
        assertNull(again.model.value.guest)
        assertEquals(false to null, told.last())
        told.clear()
        assertNull(controller().model.value.guest)
        assertEquals(listOf(false to null), told)
    }

    /** Row 26.3: a guest introduced by name is remembered between visits, on the box only (decision O7). */
    @Test
    fun pastGuestsComeBackAfterARestart() {
        val os = controller()
        guestMode(os, "Grandma")
        os.go("guest", "off")
        os.answer()
        os.confirm(true)
        assertNull(os.model.value.guest)
        assertEquals("ending guest mode keeps the name", listOf("Grandma"), os.model.value.pastGuests)
        val again = controller() // the app was restarted
        assertEquals(listOf("Grandma"), again.model.value.pastGuests)
        assertNull(again.model.value.guest)
    }

    /**
     * C-26.3-c: with no past guests, Guest mode still opens the guest sheet after the gate: New guest and a plain Guest.
     * New guest's name entry starts guest mode with that name: kept as a past guest, told as guest=true, and greeted.
     */
    @Test
    fun aNewGuestIsStartedWithTheirName() {
        val os = controller()
        os.box(ready.copy(osSettings = true))
        os.go("qs")
        assertEquals("locked: the gate comes first", OsMachine.GUEST_PICK, `fun`.openbob.box.ui.os.guestTap(os.model.value))
        os.go(Catalog.GUEST, `fun`.openbob.box.ui.os.guestTap(os.model.value))
        os.answer()
        assertNull("the sheet opens, nothing starts", os.model.value.confirm)
        val picks = `fun`.openbob.box.ui.os.guestPicks(os.model.value)
        assertEquals(listOf(`fun`.openbob.box.ui.os.GUEST_NEW, `fun`.openbob.box.ui.os.GUEST_PLAIN), picks.map { it.label })
        assertEquals("a plain Guest keeps today's unnamed path", "on", picks[1].id)
        assertNull("on is refused as a name", `fun`.openbob.box.ui.os.guestNameStart(" On "))
        assertNull("off too", `fun`.openbob.box.ui.os.guestNameStart("off"))
        assertNull("blank too", `fun`.openbob.box.ui.os.guestNameStart("  "))
        val (target, name) = checkNotNull(`fun`.openbob.box.ui.os.guestNameStart(" Aunt Sue "))
        told.clear()
        os.go(target, name)
        os.confirm(true)
        assertEquals("Aunt Sue", os.model.value.guest)
        assertEquals(listOf("Aunt Sue"), os.model.value.pastGuests)
        assertEquals(true to null, told.last())
        assertTrue(asked.contains("say=Hi Aunt Sue, nice to meet you!"))
    }

    /** A past guest's name never leaves the box: not in device_state, not in ui_catalog. */
    @Test
    fun aPastGuestsNameIsNeverOnTheWire() {
        val os = controller()
        guestMode(os, "Grandma Rose")
        os.go("guest", "off")
        os.answer()
        os.confirm(true)
        assertEquals(listOf("Grandma Rose"), controller().model.value.pastGuests)
        assertTrue(told.isNotEmpty())
        for ((guest, dnd) in told) {
            val json = Messages.deviceState(5, false, DeviceMode.entries.first(), false, 80, true, "1.0",
                OsReport(micOff = false, silent = false, dndUntilMs = dnd, guest = guest))
            assertFalse(json, json.contains("Grandma", ignoreCase = true))
        }
        assertTrue(catalogs.isNotEmpty())
        catalogs.forEach { assertFalse(it, it.contains("Grandma", ignoreCase = true)) }
    }

    @Test
    fun aMomentIsWhatGivesBobTheFloor() {
        assertNull(ready.moment())
        assertNull(ready.copy(timers = listOf(TimerChip("t1", "timer", "Pasta", now + 60_000))).moment())
        val turn = ready.copy(screen = Screen.Listening, turnHandle = 3)
        // One turn is one moment, from his listening to his answer's card and the window after it.
        val one = listOf(turn, turn.copy(screen = Screen.Thinking), turn.copy(screen = Screen.Speaking), turn.copy(screen = Screen.Reply(now + 8_000)),
            turn.copy(screen = Screen.Error("turn_failed", now + 4_000)), turn.copy(screen = Screen.Ready, scene = SceneCard("weather_sun", null, 21, now)))
        assertEquals(1, one.map { it.moment() }.toSet().size)
        assertTrue(turn.moment() != turn.copy(turnHandle = 4).moment())
        // The link, pairing, an update that is needed and a line he must say are moments too.
        assertEquals(ready.copy(screen = Screen.Connecting).moment(), ready.copy(screen = Screen.Offline(now)).moment())
        for (m in listOf(ready.copy(screen = Screen.Pairing(null, null)), ready.copy(screen = Screen.UpdateRequired),
            ready.copy(lastNotice = "Your Pasta timer went off"))) assertNotNull(m.moment())
        // Pairing, the link and a needed update stay until something outside ends them; a turn and a line end by themselves.
        for (m in listOf(ready.copy(screen = Screen.Pairing(null, null)), ready.copy(screen = Screen.UpdateRequired),
            ready.copy(screen = Screen.Connecting), ready.copy(screen = Screen.Offline(now)))) assertTrue("${m.screen}", m.moment()!!.stays)
        for (m in listOf(turn, ready.copy(lastNotice = "Your Pasta timer went off"))) assertFalse("${m.screen}", m.moment()!!.stays)
        // A ring and the selfie hold the floor: nothing steps past them.
        val ring = ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))).moment()
        val selfie = ready.copy(selfie = Selfie("selfie_0123456789abcdef0123", 3, 4, stage = SelfieStage.COUNTDOWN)).moment()
        assertTrue(ring!!.holds && selfie!!.holds)
        assertFalse(turn.moment()!!.holds)
        // A ring still waiting for Bob to be free, and a selfie not on screen yet, are not his moment yet.
        assertNull(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta"))).moment())
        assertNull(ready.copy(selfie = Selfie("selfie_0123456789abcdef0123", 3, 4)).moment())
    }

    /** Every effect has a runner now (the `when` is exhaustive): the switches reach the box, the glow its flow, a step nothing. */
    @Test
    fun theSwitchesHaveRunnersAndSoDoesTheWalkUpGlow() {
        val os = controller()
        val run = listOf(OsEffect.SetMic(false), OsEffect.SetCameraAllowed(false), OsEffect.SetSilent(true), OsEffect.SetBrightness(40),
            OsEffect.OpenWifi, OsEffect.Say("hi"), OsEffect.PrivacyBreath, OsEffect.NightVolume(3))
        run.forEach(os::run)
        // The cap alone: the model's own night (the calm) is off, as at a dark dawn.
        assertEquals(listOf("mic=false", "camera=false", "silent=true", "brightness=40", "wifi", "say=hi", "night=3 calm=false"), asked)
        assertEquals(now, os.breath.value)
        assertTrue(logs.isEmpty())
        // The walk-up's light (E-3.3-c): its runner, twice, is still one ask's time and never a log line.
        os.run(OsEffect.Glow(AlertKind.INFO))
        os.run(OsEffect.Glow(AlertKind.INFO))
        assertEquals(now, os.glow.value)
        assertTrue("every effect has its runner", logs.isEmpty())
        assertEquals(emptyList<Triple<Int?, String?, Boolean?>>(), sets)
        assertNull(saved)
        os.run(OsEffect.Persist(OsSettings(pins = listOf("app:time:timers"))))
        assertEquals(listOf("app:time:timers"), OsStore.decode(saved).pins)
    }

    /**
     * Row 15.4: someone controlling the box from afar shows while they do; their end clears it, and the person at the box
     * tapping Stop clears it too and tells the server (remote_stop), once.
     */
    @Test
    fun aRemoteSessionShowsUntilItEndsOrThePersonAtTheBoxStopsIt() {
        val os = controller()
        os.remote("Sam", active = true)
        assertEquals("Sam", os.model.value.remote)
        os.remote(null, active = false)
        assertNull(os.model.value.remote)
        assertTrue(asked.isEmpty())
        os.remote("Sam", active = true)
        os.stopRemote()
        assertNull(os.model.value.remote)
        assertEquals(listOf("remote_stop"), asked)
        // Nothing showing: a second Stop sends nothing.
        os.stopRemote()
        assertEquals(listOf("remote_stop"), asked)
    }
}
