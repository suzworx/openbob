package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import `fun`.openbob.box.NightCalm
import `fun`.openbob.box.net.TaskItem
import `fun`.openbob.box.wire.Server
import org.junit.Test

class OsMachineTest {
    private var model = EVERY
    private var now = 1_000_000L
    private lateinit var fx: List<OsEffect>
    /** Every effect since the test began. */
    private val seen = ArrayList<OsEffect>()
    /** The last step's done and oops ([OsEffect.PlayAck]). */
    private var acks: List<OsEffect.PlayAck> = emptyList()

    private fun on(e: OsEvent): OsModel {
        // A grown-up is at the box (EVERY): the unlock is fresh at every step, since no window can be endless.
        if (model.unlocked) model = model.copy(unlockedUntilMs = now + OsMachine.UNLOCK_MS)
        val step = OsMachine.step(model, e, now)
        model = step.model
        // E-35-d's done and oops are kept apart ([acks]), so every other test's exact effects stay as they were.
        fx = step.effects.filterNot { it is OsEffect.PlayAck }
        acks = step.effects.filterIsInstance<OsEffect.PlayAck>()
        seen += fx
        return model
    }

    private fun go(target: String, value: String? = null, source: Source = Source.TOUCH): OsModel = on(OsEvent.Go(target, value, source))

    /** A voice move let run: announced and held (D-37-e), then its strip's time is up. */
    private fun said(target: String, value: String? = null): OsModel {
        go(target, value, Source.VOICE)
        val p = model.pending ?: return model
        now = p.untilMs
        return on(OsEvent.PendingDue(p.untilMs))
    }

    /** Guest mode on as the household does it (the box here is unlocked): the move, then the confirm card's yes. */
    private fun guestIn(name: String? = null, source: Source = Source.TOUCH): OsModel {
        go("guest", name ?: "on", source)
        return on(OsEvent.ConfirmAnswer(true))
    }

    /** A grown-up of the household unlocks the box again (guest mode locks it as it starts). */
    private fun unlock() {
        model = model.copy(unlockedUntilMs = now + OsMachine.UNLOCK_MS)
    }
    private fun tick(minute: Int = NOON): OsModel = on(OsEvent.Tick(minute))
    private fun app(id: String, vararg pages: String): Surface = Surface.App(id, pages.toList())
    private fun alert(id: String, kind: AlertKind): Alert = Alert(id, kind, "Title $id")
    private fun ids(): List<String> = model.alerts.map { it.id }

    private val showing = listOf(Surface.Home, Surface.Ambient)

    // Navigation

    @Test
    fun homeFromAnywhereClosesQuickSettingsRecentsAndAConfirm() {
        go("app:tasks")
        go("app:music")
        go("recents")
        go("privacy", "on")
        go("qs")
        go("privacy", "off")
        assertNotNull(model.confirm)
        go("home")
        assertEquals(HOME, model.stack)
        assertFalse(model.quickSettings)
        assertNull(model.confirm)
        assertTrue(model.privacy)
        assertEquals(listOf("app:music", "app:tasks"), model.recents) // the list stays, its surface closes
    }

    /** The confirm card sits above everything and anything but its answer cancels it, so Back takes it first. */
    @Test
    fun backCancelsAConfirmThenClosesQuickSettingsThenAPageThenASurfaceButNeverLeavesHome() {
        go("app:tasks", "today")
        go("app:tasks", "t-42")
        go("privacy", "on")
        go("qs")
        go("privacy", "off")
        assertNotNull(model.confirm)
        on(OsEvent.Back(Source.GESTURE))
        assertNull(model.confirm)
        assertTrue(model.privacy)
        assertTrue(model.quickSettings)
        on(OsEvent.Back(Source.GESTURE))
        assertFalse(model.quickSettings)
        assertEquals(listOf(Surface.Home, app("app:tasks", "today", "t-42")), model.stack)
        on(OsEvent.Back(Source.TOUCH))
        assertEquals(listOf(Surface.Home, app("app:tasks", "today")), model.stack)
        on(OsEvent.Back(Source.TOUCH))
        assertEquals(listOf(Surface.Home, app("app:tasks")), model.stack)
        on(OsEvent.Back(Source.TOUCH))
        assertEquals(HOME, model.stack)
        val atHome = model
        on(OsEvent.Back(Source.TOUCH))
        assertEquals(atHome, model)
        assertTrue(fx.isEmpty())
    }

    @Test
    fun goBackIsBack() {
        go("app:tasks")
        assertEquals(app("app:tasks"), model.top)
        go("privacy", "on")
        go("privacy", "off")
        go("back", source = Source.VOICE) // cancelling the confirm is the whole step
        assertNull(model.confirm)
        assertEquals(app("app:tasks"), model.top)
        go("back", source = Source.VOICE)
        assertEquals(HOME, model.stack)
    }

    @Test
    fun anAppOpensOnTopOnceAndJoinsRecentsNewestFirst() {
        go("app:tasks")
        go("app:music")
        go("app:tasks")
        assertEquals(listOf(Surface.Home, app("app:music"), app("app:tasks")), model.stack)
        assertEquals(app("app:tasks"), model.top)
        assertEquals(listOf("app:tasks", "app:music"), model.recents)
        assertTrue(fx.isEmpty()) // Bob's own apps are only the stack: nothing to launch
    }

    @Test
    fun recentsKeepTheEightNewest() {
        val apps = Catalog.appIds.toList()
        apps.forEach { go(it) }
        assertEquals(apps.reversed().take(8), model.recents)
    }

    @Test
    fun anAppOpensAtAPageAndItsPagesStack() {
        go("app:tasks", "today")
        go("app:tasks", "t-42")
        go("app:tasks", "t-42") // the same page again goes no deeper
        assertEquals(app("app:tasks", "today", "t-42"), model.top)
        go("app:music")
        go("app:tasks") // back where it was left
        assertEquals(app("app:tasks", "today", "t-42"), model.top)
        go("app:music")
        go("app:tasks", "week") // a page from elsewhere opens the app at that page
        assertEquals(listOf(Surface.Home, app("app:music"), app("app:tasks", "week")), model.stack)
        go("app:music", " ") // a blank page is no page
        assertEquals(app("app:music"), model.top)
    }

    @Test
    fun anAppNotOnThisBoxIsRefusedKindly() {
        model = EVERY.copy(enabledApps = setOf("app:time:timers"))
        go("app:baby")
        assertEquals(HOME, model.stack)
        assertEquals(OsMachine.SAY_NOT_HERE, model.lastRefusal)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_NOT_HERE)), fx)
        go("app:time:timers")
        assertNull(model.lastRefusal)
        assertEquals(app("app:time:timers"), model.top)
    }

    @Test
    fun recentsToggleAndChoosingFromThemOpensTheApp() {
        go("app:tasks")
        go("app:music")
        go("recents")
        assertEquals(Surface.Recents, model.top)
        go("recents")
        assertEquals(app("app:music"), model.top)
        go("recents")
        go("app:tasks")
        assertEquals(listOf(Surface.Home, app("app:music"), app("app:tasks")), model.stack)
    }

    @Test
    fun closingARecentRemovesItFromRecentsAndTheStack() {
        go("app:tasks")
        go("app:music")
        go("recents")
        on(OsEvent.CloseRecent("app:tasks"))
        assertEquals(listOf("app:music"), model.recents)
        assertEquals(listOf(Surface.Home, app("app:music"), Surface.Recents), model.stack)
    }

    /** "Close this": CloseRecent by voice, for the app on top. */
    @Test
    fun closeClosesTheAppOnTopAndForgetsIt() {
        go("app:tasks")
        go("app:music")
        go("qs")
        go("close", source = Source.VOICE)
        assertEquals(listOf(Surface.Home, app("app:tasks")), model.stack)
        assertEquals(listOf("app:tasks"), model.recents)
        assertFalse(model.quickSettings)
        go("close")
        assertEquals(HOME, model.stack)
        assertTrue(model.recents.isEmpty())
    }

    /** Home puts every app away, never its place: from its pin or from Recents it comes back where it was left. */
    @Test
    fun goingHomeKeepsAnAppsPlaceForItsPinAndRecents() {
        go("app:tasks", "today")
        go("app:tasks", "t-42")
        go("app:music")
        go("home")
        assertEquals(HOME, model.stack)
        go("app:tasks") // its pin, or its card in Recents
        assertEquals(listOf(Surface.Home, app("app:tasks", "today", "t-42")), model.stack)
        go("home")
        go("recents")
        go("app:tasks")
        assertEquals(listOf(Surface.Home, app("app:tasks", "today", "t-42")), model.stack)
        // A page asked for from elsewhere still opens the app at that page.
        go("home")
        go("app:tasks", "week")
        assertEquals(app("app:tasks", "week"), model.top)
        // Closing an app forgets its place: from Recents, by "close this", and when it drops off the eight recents.
        go("app:tasks", "t-7")
        go("home")
        on(OsEvent.CloseRecent("app:tasks"))
        go("app:tasks")
        assertEquals(app("app:tasks"), model.top)
        go("app:tasks", "today")
        go("close")
        go("app:tasks")
        assertEquals(app("app:tasks"), model.top)
        go("app:tasks", "today")
        go("home")
        (Catalog.appIds - "app:tasks").forEach { go(it) }
        assertFalse("app:tasks" in model.recents)
        go("app:tasks")
        assertEquals(app("app:tasks"), model.top)
    }

    @Test
    fun quickSettingsOpenAndCloseAndTalkingToBobClosesThem() {
        go("qs")
        assertTrue(model.quickSettings)
        go("qs:close")
        assertFalse(model.quickSettings)
        go("qs:close")
        assertFalse(model.quickSettings)
        go("qs")
        on(OsEvent.BobBusy(true))
        assertFalse(model.quickSettings)
        assertTrue(model.bobBusy)
        go("qs")
        go("recents")
        assertFalse(model.quickSettings)
        go("qs")
        go("app:media:gallery")
        assertFalse(model.quickSettings)
        on(OsEvent.BobBusy(false))
        assertFalse(model.bobBusy)
    }

    @Test
    fun anUnknownTargetOrValueChangesNothing() {
        val start = model.copy(lastTouchMs = now)
        go("teleport")
        go("close") // nothing open
        go("dnd", "morning") // no clock yet to count from
        go("mode", "disco")
        go("qs:volume", "loud")
        go("qs:volume", "NaN")
        go("qs:brightness", "dim")
        go("qs:mic", "maybe")
        go("qs:camera", "maybe")
        go("dnd", "soon")
        go("privacy", "maybe")
        go("night", "maybe")
        go("ambient", "maybe")
        go("scene", "disco")
        go("scene")
        go("pin", "app:moon")
        go("pin")
        go("unpin", "qs:volume")
        assertEquals(start, model)
        assertTrue(seen.isEmpty())
    }

    // Quick settings

    @Test
    fun volumeIsSetClampedEvenWhenItLooksUnchanged() {
        go("qs:volume", "4")
        assertEquals(listOf(OsEffect.SetVolume(4), OsEffect.VolumeTick), fx)
        assertEquals(4, model.volume)
        go("qs:volume", "4")
        assertEquals(listOf(OsEffect.SetVolume(4), OsEffect.VolumeTick), fx) // the speaker may have moved under it
        go("qs:volume", "15")
        assertEquals(listOf(OsEffect.SetVolume(10), OsEffect.VolumeTick), fx)
        go("qs:volume", "-3")
        assertEquals(listOf(OsEffect.SetVolume(0)), fx)
        go("qs:volume", " 6.4 ")
        assertEquals(listOf(OsEffect.SetVolume(6), OsEffect.VolumeTick), fx)
    }

    @Test
    fun brightnessTakesAPercentOrAutoAndIsSaved() {
        go("qs:brightness", "30")
        assertEquals(30, model.brightness)
        assertEquals(listOf(OsEffect.SetBrightness(30), OsEffect.Persist(model.settings)), fx)
        go("qs:brightness", "130")
        assertEquals(100, model.brightness)
        go("qs:brightness", "Auto")
        assertNull(model.brightness)
        assertEquals(listOf(OsEffect.SetBrightness(null), OsEffect.Persist(model.settings)), fx)
    }

    /** One state behind the mic toggle and the Mic off chip, so they never disagree. */
    @Test
    fun theMicToggleIsTheMicOffMode() {
        go("mode", "push_to_talk")
        go("qs:mic", "off")
        assertFalse(model.micOn)
        assertEquals(Mode.MIC_OFF, model.mode)
        assertEquals(listOf(OsEffect.SetMic(false), OsEffect.ApplyBoxSettings("ptt", false), OsEffect.Persist(model.settings)), fx)
        go("qs:mic", "off")
        assertTrue(fx.isEmpty())
        go("qs:mic", "on")
        assertTrue(model.micOn)
        assertEquals(Mode.PUSH_TO_TALK, model.mode) // back to the mode it left
        assertEquals(listOf(OsEffect.SetMic(true), OsEffect.ApplyBoxSettings("ptt", false), OsEffect.Persist(model.settings)), fx)
        go("qs:mic")
        assertFalse(model.micOn)
        go("qs:mic")
        assertTrue(model.micOn)
        go("qs:mic", "on")
        assertTrue(fx.isEmpty())
    }

    @Test
    fun aWireModeTheBoxDoesNotKnowFallsBackToHandsFree() {
        model = EVERY.copy(mode = Mode.MIC_OFF, wireMode = "chatty")
        go("qs:mic", "on")
        assertEquals(Mode.HANDS_FREE, model.mode)
        model = EVERY.copy(wireMode = "chatty")
        on(OsEvent.SettingsLoaded(OsSettings(mode = Mode.PUSH_TO_TALK)))
        assertEquals(Mode.HANDS_FREE, model.mode)
    }

    @Test
    fun turningTheMicBackOnReturnsToTheModeBeforeMicOff() {
        go("mode", "silent")
        go("qs:mic", "off")
        assertEquals(Mode.MIC_OFF, model.mode)
        go("qs:mic", "on")
        assertEquals(Mode.SILENT, model.mode)
        go("mode", "announce_only")
        go("mode", "mic_off")
        go("qs:mic")
        assertEquals(Mode.ANNOUNCE_ONLY, model.mode)
        go("mode", "push_to_talk")
        go("qs:mic", "off")
        on(OsEvent.BoxSettingsChanged(5, "wake", false)) // the web chose hands-free while the mic was off
        assertEquals(Mode.MIC_OFF, model.mode)
        go("qs:mic", "on")
        assertEquals(Mode.HANDS_FREE, model.mode) // the newer choice wins
    }

    @Test
    fun theModeBeforeMicOffOutlivesARestart() {
        go("mode", "silent")
        go("qs:mic", "off")
        val saved = fx.filterIsInstance<OsEffect.Persist>().single().settings
        assertEquals(Mode.SILENT, saved.beforeMicOff)
        model = EVERY // a restart
        on(OsEvent.SettingsLoaded(saved))
        assertEquals(Mode.MIC_OFF, model.mode)
        assertEquals(saved, model.settings)
        go("qs:mic", "on")
        assertEquals(Mode.SILENT, model.mode)
    }

    /** Row 6.3, review F2: a mode asked for by voice, then its card closed with a tap, never applies later. */
    @Test
    fun aVoiceModeCancelledOnItsCardNeverApplies() {
        // Locked: the gate's card holds the voice move; the person closes it, and nothing that follows runs it.
        model = EVERY.copy(unlockedUntilMs = 0)
        val start = model.mode
        go("mode", "push_to_talk", Source.VOICE)
        assertEquals("mode", model.gate?.target)
        on(OsEvent.GateClose)
        assertNull(model.gate)
        on(OsEvent.GateDigit(1))
        on(OsEvent.GateDigit(2))
        on(OsEvent.ConfirmAnswer(true))
        assertEquals(start, model.mode)
        assertTrue(seen.none { it is OsEffect.ApplyBoxSettings || it is OsEffect.Persist })

        // Unlocked: guest mode by voice waits on the confirm card; No, then a stray yes, leave it off.
        model = EVERY
        seen.clear()
        go(Catalog.GUEST, "on", Source.VOICE)
        assertEquals(Catalog.GUEST, model.confirm?.target)
        on(OsEvent.ConfirmAnswer(false))
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.confirm)
        assertNull(model.guest)
        assertEquals(EVERY.mode, model.mode)
        assertTrue(seen.none { it is OsEffect.Persist })
    }

    @Test
    fun aVoiceModeWithNoCardAppliesOnce() {
        said("mode", "push_to_talk")
        assertEquals(Mode.PUSH_TO_TALK, model.mode)
        assertNull(model.gate)
        assertNull(model.confirm)
        assertEquals(1, seen.count { it is OsEffect.ApplyBoxSettings })
        on(OsEvent.ConfirmAnswer(true))
        on(OsEvent.GateClose)
        assertEquals(1, seen.count { it is OsEffect.ApplyBoxSettings })
        assertEquals(Mode.PUSH_TO_TALK, model.mode)
    }

    @Test
    fun theCameraToggleAllowsOrBlocksTheCamera() {
        go("qs:camera", "off")
        assertFalse(model.cameraOn)
        assertEquals(listOf(OsEffect.SetCameraAllowed(false), OsEffect.Persist(model.settings)), fx)
        go("qs:camera")
        assertTrue(model.cameraOn)
        assertEquals(listOf(OsEffect.SetCameraAllowed(true), OsEffect.Persist(model.settings)), fx)
        go("qs:camera", "on")
        assertTrue(fx.isEmpty())
    }

    /** The camera is the person's choice under privacy, like the mic: privacy off gives back what was there. */
    @Test
    fun privacyOffNeverTurnsOnACameraThatWasOff() {
        go("qs:camera", "off")
        go("privacy", "on")
        assertFalse(fx.any { it is OsEffect.SetCameraAllowed }) // already off
        go("privacy", "off")
        on(OsEvent.ConfirmAnswer(true))
        assertFalse(model.privacy)
        assertFalse(model.cameraOn)
        assertEquals(listOf(OsEffect.SetMic(true), OsEffect.Persist(model.settings)), fx)
        go("qs:camera", "on")
        assertTrue(model.cameraOn)
        go("privacy", "on")
        go("qs:camera", "off") // turned off under privacy, it stays off after
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx)
        go("privacy", "off")
        on(OsEvent.ConfirmAnswer(true))
        assertFalse(model.cameraOn)
    }

    @Test
    fun wifiOpensTheSystemsPanel() {
        go("qs:wifi")
        assertEquals(listOf(OsEffect.OpenWifi), fx)
    }

    @Test
    fun doNotDisturbForMinutesEndsWhenTheTimeRunsOut() {
        go("dnd", "30")
        assertEquals(now + 30 * MINUTE, model.dndUntilMs)
        assertTrue(model.dnd)
        assertEquals(listOf(OsEffect.ApplyBoxSettings("wake", true)), toBox())
        now += 30 * MINUTE - 1
        tick()
        assertTrue(model.dnd)
        assertTrue(fx.isEmpty())
        now += 1
        tick()
        assertFalse(model.dnd)
        assertEquals(listOf(OsEffect.ApplyBoxSettings("wake", false)), toBox())
    }

    @Test
    fun doNotDisturbOnLastsUntilTurnedOff() {
        go("dnd", "on")
        assertEquals(Long.MAX_VALUE, model.dndUntilMs)
        now += 365 * 24 * 60 * MINUTE
        tick()
        assertTrue(model.dnd)
        go("dnd", "off")
        assertEquals(0L, model.dndUntilMs)
        assertEquals(listOf(OsEffect.ApplyBoxSettings("wake", false)), toBox())
        go("dnd") // no value toggles: on until turned off
        assertEquals(Long.MAX_VALUE, model.dndUntilMs)
        go("dnd")
        assertFalse(model.dnd)
    }

    @Test
    fun doNotDisturbRunsAMinuteToTwelveHoursAndANewEndSendsNothingNew() {
        go("dnd", "900")
        assertEquals(now + 720 * MINUTE, model.dndUntilMs)
        go("dnd", "0")
        assertEquals(now + MINUTE, model.dndUntilMs)
        assertTrue(toBox().isEmpty()) // still on: the box already knows (the new end is saved)
    }

    /** "Until morning": to the night schedule's end, counted from the last Tick's local minute. */
    @Test
    fun doNotDisturbUntilMorningRunsToTheEndOfTheNightSchedule() {
        tick(22 * 60 + 30)
        go("dnd", "morning")
        assertEquals(now + 510 * MINUTE, model.dndUntilMs) // 22:30 to 07:00
        assertEquals(listOf(OsEffect.ApplyBoxSettings("wake", true)), toBox())
        tick(6 * 60 + 59)
        go("dnd", "Morning")
        assertEquals(now + MINUTE, model.dndUntilMs)
        tick(7 * 60)
        go("dnd", "morning")
        assertEquals(now + 24 * 60 * MINUTE, model.dndUntilMs) // the next morning
        on(OsEvent.SettingsLoaded(OsSettings(night = NightSettings(untilMin = 6 * 60))))
        tick(5 * 60)
        go("dnd", "morning")
        assertEquals(now + 60 * MINUTE, model.dndUntilMs)
    }

    @Test
    fun modesMapToTheWire() {
        assertEquals("wake", Mode.HANDS_FREE.wire("ptt"))
        assertEquals("ptt", Mode.PUSH_TO_TALK.wire("wake"))
        assertEquals("announce_only", Mode.ANNOUNCE_ONLY.wire("wake"))
        assertEquals("ptt", Mode.MIC_OFF.wire("ptt"))
        assertEquals("announce_only", Mode.SILENT.wire("announce_only"))
        assertEquals(Mode.HANDS_FREE, Mode.ofWire("wake"))
        assertEquals(Mode.PUSH_TO_TALK, Mode.ofWire("ptt"))
        assertEquals(Mode.ANNOUNCE_ONLY, Mode.ofWire("announce_only"))
        assertNull(Mode.ofWire("silent"))
        assertEquals(Mode.MIC_OFF, Mode.of("mic_off"))
        assertNull(Mode.of("MIC_OFF"))
    }

    @Test
    fun aModeChangeGoesToTheBoxWithItsWireMode() {
        go("mode", "push_to_talk")
        assertEquals("ptt", model.wireMode)
        assertEquals(listOf(OsEffect.ApplyBoxSettings("ptt", false), OsEffect.Persist(model.settings)), fx)
        go("mode", "silent") // keeps the last wire mode
        assertEquals(Mode.SILENT, model.mode)
        assertEquals(listOf(OsEffect.SetSilent(true), OsEffect.ApplyBoxSettings("ptt", false), OsEffect.Persist(model.settings)), fx)
        go("mode", "mic_off")
        assertEquals(listOf(OsEffect.SetMic(false), OsEffect.SetSilent(false), OsEffect.ApplyBoxSettings("ptt", false),
            OsEffect.Persist(model.settings)), fx)
        go("mode", "Hands free") // as said, too
        assertEquals(Mode.HANDS_FREE, model.mode)
        val back = listOf(OsEffect.SetMic(true), OsEffect.ApplyBoxSettings("wake", false), OsEffect.Persist(model.settings))
        assertEquals(back + OsEffect.Say(OsMachine.SAY_HANDS_FREE), fx)
        go("mode", "hands_free")
        assertTrue(fx.isEmpty())
    }

    /** Switching modes says nothing aloud, except back to hands-free (plan section 6). */
    @Test
    fun backToHandsFreeBobSaysHesListeningForHeyBobAgain() {
        assertEquals("I'm listening for “Hey Bob” again", OsMachine.SAY_HANDS_FREE)
        go("mode", "push_to_talk")
        assertFalse(fx.any { it is OsEffect.Say })
        go("mode", "hands_free")
        assertEquals(OsEffect.Say(OsMachine.SAY_HANDS_FREE), fx.last())
        go("qs:mic", "off")
        go("qs:mic", "on", Source.REMOTE) // D31: the web may switch the mic off, never back on
        assertFalse(model.micOn)
        assertTrue(fx.isEmpty())
        go("qs:mic", "on")
        assertTrue(fx.contains(OsEffect.Say(OsMachine.SAY_HANDS_FREE)))
        on(OsEvent.BoxSettingsChanged(5, "ptt", false))
        on(OsEvent.BoxSettingsChanged(5, "wake", false)) // the web switched it back
        assertTrue(fx.contains(OsEffect.Say(OsMachine.SAY_HANDS_FREE)))
        go("mode", "silent")
        on(OsEvent.SettingsLoaded(OsSettings(mode = Mode.HANDS_FREE))) // a restore says nothing
        assertEquals(Mode.HANDS_FREE, model.mode)
        assertFalse(fx.any { it is OsEffect.Say })
    }

    /** Hands-free while privacy keeps the mic off: Bob must not claim he is listening. */
    @Test
    fun handsFreeUnderPrivacyNeverClaimsToBeListening() {
        go("mode", "push_to_talk")
        go("privacy", "on")
        go("mode", "hands_free")
        assertEquals(Mode.HANDS_FREE, model.mode)
        assertFalse(model.micOn)
        assertFalse(fx.contains(OsEffect.Say(OsMachine.SAY_HANDS_FREE)))
        go("mode", "push_to_talk", Source.REMOTE)
        on(OsEvent.BoxSettingsChanged(5, "wake", false)) // the web, too
        assertEquals(Mode.HANDS_FREE, model.mode)
        assertFalse(fx.contains(OsEffect.Say(OsMachine.SAY_HANDS_FREE)))
        assertFalse(seen.contains(OsEffect.Say(OsMachine.SAY_HANDS_FREE)))
    }

    @Test
    fun leavingMicOffUnderPrivacyKeepsTheMicOff() {
        go("privacy", "on")
        go("mode", "mic_off")
        assertFalse(fx.any { it is OsEffect.SetMic })
        go("mode", "announce_only")
        assertFalse(model.micOn)
        assertFalse(fx.any { it is OsEffect.SetMic })
    }

    // Privacy

    @Test
    fun privacyOnStopsTheMicAndCameraWithOneRedBreath() {
        go("privacy", "on")
        assertTrue(model.privacy)
        assertFalse(model.micOn)
        assertFalse(model.cameraOn)
        val off = listOf(OsEffect.SetMic(false), OsEffect.SetCameraAllowed(false), OsEffect.Persist(model.settings))
        assertEquals(listOf(OsEffect.PrivacyBreath) + off, fx)
        go("privacy", "on")
        assertTrue(fx.isEmpty())
        go("qs:mic", "on")
        assertFalse(model.micOn)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_PRIVACY_ON)), fx)
        go("qs:camera", "on")
        assertFalse(model.cameraOn)
        assertEquals(OsMachine.SAY_PRIVACY_ON, model.lastRefusal)
    }

    @Test
    fun privacyOffAsksFirstAndIsNeverTakenByVoice() {
        go("privacy", "on")
        go("privacy", "off", Source.VOICE)
        assertTrue(model.privacy)
        assertNull(model.confirm)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_PRIVACY_TAP)), fx)
        assertEquals(OsMachine.SAY_PRIVACY_TAP, model.lastRefusal)
        go("privacy", "off", Source.REMOTE)
        assertEquals(Confirm("privacy", "off", now + 10_000), model.confirm)
        assertTrue(model.privacy)
        assertTrue(fx.isEmpty())
        on(OsEvent.ConfirmAnswer(true))
        assertFalse(model.privacy)
        assertTrue(model.micOn)
        assertTrue(model.cameraOn)
        assertNull(model.confirm)
        assertEquals(listOf(OsEffect.SetMic(true), OsEffect.SetCameraAllowed(true), OsEffect.Persist(model.settings)), fx)
    }

    @Test
    fun privacyOffInMicOffModeLeavesTheMicOff() {
        go("mode", "mic_off")
        go("privacy") // no value toggles: on
        assertTrue(model.privacy)
        go("privacy") // and off, which asks first
        on(OsEvent.ConfirmAnswer(true))
        assertFalse(model.privacy)
        assertFalse(model.micOn)
        assertTrue(model.cameraOn)
        assertFalse(fx.contains(OsEffect.SetMic(true)))
    }

    @Test
    fun privacyOffWhileItIsOffAsksNothing() {
        go("privacy", "off")
        assertNull(model.confirm)
        assertTrue(fx.isEmpty())
    }

    /** Plan section 24: "yes" or a tap confirms, anything else cancels. */
    @Test
    fun aConfirmIsDroppedByNoBackAnyOtherMoveOrTenSeconds() {
        fun asked() {
            go("privacy", "on")
            go("privacy", "off")
            assertNotNull(model.confirm)
        }
        asked()
        on(OsEvent.ConfirmAnswer(false))
        assertNull(model.confirm)
        assertTrue(model.privacy)
        asked()
        on(OsEvent.Back(Source.TOUCH))
        assertNull(model.confirm)
        for (move in listOf(OsEvent.Go("home", source = Source.TOUCH), OsEvent.Go("qs:volume", "3", Source.VOICE),
            OsEvent.Go("app:media:gallery", source = Source.REMOTE), OsEvent.Go("teleport", source = Source.TOUCH))) {
            asked()
            on(move)
            assertNull(move.toString(), model.confirm)
            assertTrue(model.privacy)
        }
        asked()
        on(OsEvent.Touched) // the touch on the card's own button
        on(OsEvent.Presence)
        assertNotNull(model.confirm)
        now += 9_999
        tick()
        assertNotNull(model.confirm)
        now += 1
        tick()
        assertNull(model.confirm)
        assertTrue(model.privacy)
    }

    @Test
    fun aConfirmThatRanOutCannotBeAnswered() {
        go("privacy", "on")
        go("privacy", "off")
        now += 10_000
        on(OsEvent.ConfirmAnswer(true))
        assertTrue(model.privacy)
        assertNull(model.confirm)
        on(OsEvent.ConfirmAnswer(true)) // nothing is waiting
        assertTrue(model.privacy)
        assertTrue(fx.isEmpty())
    }

    // Night

    @Test
    fun nightFollowsTheScheduleAcrossMidnightOrADarkRoom() {
        assertFalse(model.nightNow) // no clock yet
        tick(21 * 60 + 59)
        assertFalse(model.nightNow)
        tick(22 * 60)
        assertTrue(model.nightNow)
        tick(3 * 60)
        assertTrue(model.nightNow)
        tick(7 * 60)
        assertFalse(model.nightNow)
        on(OsEvent.Dark(true))
        assertTrue(model.nightNow)
        on(OsEvent.Dark(false))
        assertFalse(model.nightNow)
        on(OsEvent.SettingsLoaded(OsSettings(night = NightSettings(scheduleOn = false))))
        tick(23 * 60)
        assertFalse(model.nightNow)
        on(OsEvent.SettingsLoaded(OsSettings(night = NightSettings(fromMin = 13 * 60, untilMin = 15 * 60))))
        tick(14 * 60) // a schedule within one day
        assertTrue(model.nightNow)
        tick(15 * 60)
        assertFalse(model.nightNow)
    }

    /**
     * Row 39.7, Portal 2026-12-01: at the 07:00 wake-up the room still read 13 lux, the dark room held night and the night
     * clock covered "Good morning, sunshine!" after 3 s. Now the wake-up ends the night even in a dark room: the day (and
     * the greeting) stays, held at the night's floor ([OsModel.dawn]) until the room is lit once, and bedtime brings the
     * night back.
     */
    @Test
    fun theMorningStaysInADarkRoomUntilTheLightComesOn() {
        fun lux(l: Float) = on(OsEvent.Dark(NightCalm.dark(l, model.dark)))
        tick(21 * 60)
        lux(5f)
        tick(22 * 60)
        tick(6 * 60 + 59)
        assertTrue(model.nightNow)
        tick(7 * 60)
        assertEquals("the greeting plays at the night's volume", listOf(OsEffect.Say(OsMachine.SAY_MORNING)), fx)
        assertFalse("the day comes at wake-up, dark or not", model.nightNow)
        assertTrue("held at the night's floor", model.dawn)
        assertTrue("a dark room stays quiet at dawn", model.quietNow)
        go("qs:volume", "4")
        assertFalse("no tick under a finger at dawn", fx.contains(OsEffect.VolumeTick))
        lux(13f)
        lux(5f)
        tick(7 * 60 + 3)
        assertFalse("the dark room does not bring the night back", model.nightNow)
        assertTrue(model.dawn)
        assertTrue(fx.isEmpty())
        lux(45f)
        assertEquals("the lit room gives the volume back", listOf(OsEffect.NightVolume(null)), fx)
        assertFalse(model.nightNow)
        assertFalse("lit once: a normal day", model.dawn)
        lux(5f)
        assertTrue("after the light, a dark room is night again", model.nightNow)
        lux(45f)
        lux(5f)
        tick(21 * 60)
        on(OsEvent.Dark(false))
        tick(7 * 60) // wake-up in a lit room: nothing held
        assertFalse(model.dawn)
        lux(5f)
        tick(8 * 60)
        assertTrue(model.nightNow)
        // A dawn the light never ended: bedtime brings the night back and ends it.
        model = model.copy(dawn = true)
        tick(22 * 60)
        assertTrue(model.nightNow)
        assertFalse(model.dawn)
    }

    /** Review of row 39.7: a dawn holds only while the schedule that started it is on, so it can never stick for good. */
    @Test
    fun aDawnEndsWhenTheScheduleIsTurnedOffInADarkRoom() {
        tick(21 * 60)
        on(OsEvent.Dark(true))
        tick(6 * 60 + 59)
        tick(7 * 60)
        assertTrue(model.dawn)
        assertFalse(model.nightNow)
        model = model.copy(night = model.night.copy(scheduleOn = false))
        assertTrue("schedule off mid-dawn: a dark room is night again", model.nightNow)
        model = model.copy(night = model.night.copy(scheduleOn = true, untilMin = model.night.fromMin))
        assertTrue("a collapsed schedule holds no dawn either", model.nightNow)
    }

    @Test
    fun aForcedNightLastsUntilTheMorningAndAForcedDayUntilTheEvening() {
        tick(20 * 60)
        go("night", "on")
        assertTrue(model.nightNow)
        tick(20 * 60)
        tick(21 * 60)
        tick(23 * 60)
        tick(6 * 60 + 59)
        assertEquals(true, model.nightForced)
        tick(7 * 60)
        assertNull(model.nightForced)
        assertFalse(model.nightNow)
        tick(23 * 60 + 30)
        go("night", "off")
        assertFalse(model.nightNow)
        tick(3 * 60)
        tick(12 * 60)
        on(OsEvent.Dark(true))
        assertFalse(model.nightNow) // off, even in a dark room
        tick(22 * 60)
        assertNull(model.nightForced)
        assertTrue(model.nightNow)
        on(OsEvent.Dark(false))
        tick(23 * 60)
        go("night", "on")
        tick(8 * 60) // a box that slept through the morning still ends it
        assertNull(model.nightForced)
    }

    @Test
    fun nightTogglesOrFollowsTheScheduleAndIsNeverSaved() {
        go("night", "on") // before the clock is known
        tick(7 * 60) // the first tick crosses nothing
        assertEquals(true, model.nightForced)
        go("night", "auto")
        tick(NOON)
        go("night")
        assertTrue(model.nightNow)
        go("night")
        assertFalse(model.nightNow)
        assertEquals(false, model.nightForced)
        go("night", "auto")
        assertNull(model.nightForced)
        assertFalse(seen.any { it is OsEffect.Persist })
    }

    /** Plan section 18: Bob is quieter at night; the controller lowers the volume and gives it back in the morning. */
    @Test
    fun nightCapsTheVolumeAndMorningLiftsTheCap() {
        tick(21 * 60 + 59)
        assertTrue(fx.isEmpty())
        tick(22 * 60)
        // Bedtime: Bob's goodnight comes with the night (row 39.7), and wake-up's good morning with the day.
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_GOODNIGHT), OsEffect.NightVolume(3)), fx)
        tick(23 * 60)
        assertTrue(fx.isEmpty())
        tick(7 * 60)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_MORNING), OsEffect.NightVolume(null)), fx)
        on(OsEvent.Dark(true))
        assertEquals(listOf(OsEffect.NightVolume(3)), fx)
        on(OsEvent.Dark(false))
        assertEquals(listOf(OsEffect.NightVolume(null)), fx)
        go("night", "on")
        assertEquals(listOf(OsEffect.NightVolume(3)), fx)
    }

    /** Night shows the night clock, so nightfall ends the slideshow however it comes. */
    @Test
    fun nightfallEndsTheSlideshow() {
        model = EVERY.copy(stack = showing, minute = 21 * 60 + 59)
        tick(22 * 60)
        assertEquals(HOME, model.stack)
        model = EVERY.copy(stack = showing, minute = NOON)
        on(OsEvent.Dark(true))
        assertEquals(HOME, model.stack)
        model = EVERY.copy(stack = showing, minute = NOON)
        said("night", "on")
        assertEquals(HOME, model.stack)
        model = EVERY.copy(stack = showing, minute = NOON)
        tick(NOON + 1) // daytime goes on
        assertEquals(showing, model.stack)
    }

    // The slideshow

    @Test
    fun theSlideshowStartsAfterTwoQuietMinutesOnHome() {
        tick() // the quiet counts from the first tick
        now += 119_999
        tick()
        assertEquals(HOME, model.stack)
        now += 1
        tick()
        assertEquals(showing, model.stack)
        assertTrue(fx.isEmpty())
    }

    /**
     * Row 2.2 (E-2.1-d): the web's slide length and kinds are kept whole, and the show reads them (the list filters by
     * the kinds, the hold is [AmbientSettings.slideMs]); no kinds, no slideshow.
     */
    @Test
    fun theSlideshowKeepsTheWebsSlideLengthAndKinds() {
        val s = AmbientSettings(slideMs = 20_000, kinds = listOf(Server.AmbientKind.TIMERS, Server.AmbientKind.PHOTOS))
        model = EVERY.copy(ambient = s)
        on(OsEvent.AmbientSet(s))
        assertEquals(20_000L, model.ambient.slideMs)
        assertEquals(listOf(Server.AmbientKind.TIMERS, Server.AmbientKind.PHOTOS), model.ambient.kinds)
        // No kinds: nothing to show, so the box stays on Home however quiet it is.
        model = EVERY.copy(lastTouchMs = now - 600_000, ambient = s.copy(kinds = emptyList()))
        tick()
        assertEquals(HOME, model.stack)
    }

    /**
     * Row 2.2 (C-2.2-g): the web's slideshow settings are saved like any other, and the box then runs on them: its own
     * start-after window, its kinds, its slide length (E-2.1-d).
     */
    @Test
    fun theWebsSlideshowSettingsAreSavedAndRunTheSlideshow() {
        val web = AmbientSettings(enabled = true, startAfterMs = 60_000, slideMs = 6_000, kinds = listOf(Server.AmbientKind.PHOTOS))
        model = EVERY.copy(ambient = AmbientSettings(enabled = false), lastTouchMs = now)
        on(OsEvent.AmbientSet(web))
        assertEquals(web, model.ambient)
        assertEquals(web, model.settings.ambient)
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx)
        now += 600_000
        tick()
        assertEquals(showing, model.stack)
    }

    @Test
    fun theSlideshowWaitsWhileAnythingIsOpen() {
        val quiet = EVERY.copy(lastTouchMs = now - 600_000)
        fun starts(m: OsModel, minute: Int = NOON): Boolean {
            model = m
            tick(minute)
            return model.top == Surface.Ambient
        }
        // A quiet Home starts it (E-2.1-d); everything below is what keeps it from starting.
        assertTrue(starts(quiet))
        assertFalse(starts(quiet.copy(stack = listOf(Surface.Home, app("app:media:gallery")))))
        assertFalse(starts(quiet.copy(stack = listOf(Surface.Home, Surface.Recents))))
        assertFalse(starts(quiet.copy(quickSettings = true)))
        assertFalse(starts(quiet.copy(confirm = Confirm("privacy", "off", now + 5_000))))
        assertFalse(starts(quiet.copy(alerts = listOf(alert("u", AlertKind.URGENT).copy(atMs = now)))))
        assertFalse(starts(quiet.copy(alerts = listOf(alert("b", AlertKind.BABY).copy(atMs = now)))))
        assertTrue(starts(quiet.copy(alerts = listOf(alert("t", AlertKind.TIMER).copy(atMs = now)))))
        assertFalse(starts(quiet.copy(bobBusy = true)))
        assertFalse(starts(quiet, minute = 23 * 60)) // night
        assertFalse(starts(quiet.copy(dark = true)))
        assertFalse(starts(quiet.copy(ambient = AmbientSettings(enabled = false))))
        assertFalse(starts(quiet.copy(lastTouchMs = now - 60_000)))
        assertTrue(starts(quiet.copy(ambient = AmbientSettings(startAfterMs = 60_000), lastTouchMs = now - 60_000)))
    }

    @Test
    fun aTouchPausesTheSlideshowASecondLeavesIt() {
        model = EVERY.copy(stack = showing)
        on(OsEvent.Touched)
        assertEquals(Surface.Ambient, model.top)
        assertTrue(model.ambient.paused)
        on(OsEvent.Touched)
        assertEquals(HOME, model.stack)
        assertFalse(model.ambient.paused)
        on(OsEvent.Touched)
        assertEquals(HOME, model.stack)
        assertEquals(now, model.lastTouchMs)
    }

    @Test
    fun aPausedSlideshowResumesAfterFifteenQuietSeconds() {
        model = EVERY.copy(stack = showing)
        on(OsEvent.Touched)
        now += 14_999
        tick()
        assertTrue(model.ambient.paused)
        now += 1
        tick()
        assertFalse(model.ambient.paused)
        assertEquals(Surface.Ambient, model.top)
    }

    @Test
    fun goingAnywhereLeavesTheSlideshowButASettingDoesNot() {
        val paused = EVERY.copy(stack = showing, ambient = AmbientSettings(paused = true))
        model = paused
        go("home")
        assertEquals(HOME, model.stack)
        assertFalse(model.ambient.paused)
        model = paused
        go("app:media:gallery")
        assertEquals(listOf(Surface.Home, app("app:media:gallery")), model.stack)
        assertFalse(model.ambient.paused)
        model = paused
        go("qs")
        assertEquals(HOME, model.stack)
        assertTrue(model.quickSettings)
        model = paused
        go("recents")
        assertEquals(listOf(Surface.Home, Surface.Recents), model.stack)
        model = paused
        on(OsEvent.Back(Source.GESTURE))
        assertEquals(HOME, model.stack)
        assertFalse(model.ambient.paused)
        model = paused
        go("qs:volume", "3")
        assertEquals(showing, model.stack)
    }

    @Test
    fun talkingToBobWakesTheScreenAndRestartsTheQuietMinutes() {
        model = EVERY.copy(stack = showing, lastTouchMs = now - 600_000)
        on(OsEvent.BobBusy(true))
        assertEquals(HOME, model.stack)
        now += 30_000
        on(OsEvent.BobBusy(false))
        now += 119_999
        tick()
        assertEquals(HOME, model.stack)
        now += 1
        tick()
        assertEquals(Surface.Ambient, model.top)
    }

    @Test
    fun aWalkUpGlowsInTheSlideshowOrAtNightAndNeverMakesASound() {
        model = EVERY.copy(stack = showing)
        on(OsEvent.Presence)
        assertEquals(listOf(OsEffect.Glow(AlertKind.INFO)), fx)
        assertEquals(Surface.Ambient, model.top)
        model = EVERY
        tick(NOON)
        on(OsEvent.Presence)
        assertTrue(fx.isEmpty())
        tick(23 * 60)
        on(OsEvent.Presence)
        assertEquals(listOf(OsEffect.Glow(AlertKind.INFO)), fx)
    }

    @Test
    fun turningTheSlideshowOffStopsItAndIsSaved() {
        model = EVERY.copy(stack = showing)
        go("ambient", "off")
        assertFalse(model.ambient.enabled)
        assertEquals(HOME, model.stack)
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx)
        go("ambient")
        assertTrue(model.ambient.enabled)
        model = model.copy(stack = showing)
        on(OsEvent.SettingsLoaded(OsSettings(ambient = AmbientSettings(enabled = false))))
        assertEquals(HOME, model.stack)
    }

    // Alerts

    @Test
    fun alertsRankUrgentAndBabyThenTimersThenInfoNewestFirst() {
        for ((id, kind) in listOf("i1" to AlertKind.INFO, "t1" to AlertKind.TIMER, "u1" to AlertKind.URGENT, "i2" to AlertKind.INFO,
            "b1" to AlertKind.BABY)) {
            on(OsEvent.AlertIn(alert(id, kind)))
            now += 1
        }
        assertEquals(listOf("b1", "u1", "t1", "i2", "i1"), ids())
        assertEquals(Tone.BABY, OsMachine.edgeTone(model))
        on(OsEvent.AlertIn(alert("i3", AlertKind.INFO).copy(atMs = 5)))
        assertEquals(now, model.alerts.single { it.id == "i3" }.atMs) // stamped when it arrives
        on(OsEvent.AlertIn(alert("i4", AlertKind.INFO)))
        assertEquals(listOf("i4", "i3"), ids().filter { it == "i3" || it == "i4" }) // the same moment: the later one first
    }

    /** E-11.2-a: one map from kind to tone: blue info, amber timer, red urgent, baby its own; each kind its own tone. */
    @Test
    fun everyAlertKindHasExactlyOneToneOfItsOwn() {
        assertEquals(mapOf(AlertKind.INFO to Tone.INFO, AlertKind.TIMER to Tone.TIMER, AlertKind.URGENT to Tone.URGENT,
            AlertKind.BABY to Tone.BABY), AlertKind.entries.associateWith { it.tone })
        assertEquals(AlertKind.entries.size, AlertKind.entries.map { it.tone }.toSet().size)
        assertFalse(AlertKind.entries.any { it.tone == Tone.NEUTRAL })
        for (kind in AlertKind.entries) {
            model = EVERY
            on(OsEvent.AlertIn(alert("a", kind)))
            assertEquals(kind.name, kind.tone, OsMachine.edgeTone(model))
        }
    }

    /** Info fades after eight seconds; urgent and baby alerts never age out, they stay until dismissed. */
    @Test
    fun infoFadesAfterEightSecondsTheRestStayUntilDismissed() {
        for (kind in listOf(AlertKind.URGENT, AlertKind.BABY)) {
            on(OsEvent.AlertIn(alert("i", AlertKind.INFO)))
            on(OsEvent.AlertIn(alert("u", kind)))
            now += 7_999
            tick()
            assertEquals(kind.name, listOf("u", "i"), ids())
            now += 1
            tick()
            assertEquals(kind.name, listOf("u"), ids())
            now += 24 * 60 * MINUTE
            tick()
            assertEquals(kind.name, listOf("u"), ids())
            on(OsEvent.DismissAlert("u"))
            assertTrue(kind.name, model.alerts.isEmpty())
            assertNull(kind.name, OsMachine.edgeTone(model))
        }
    }

    /** C-19-n: a missed timer's banner tells whoever comes back, then goes after an hour instead of staying forever. */
    @Test
    fun aTimerBannerAgesOutAfterAnHour() {
        on(OsEvent.AlertIn(alert("t", AlertKind.TIMER)))
        now += 60 * MINUTE - 1
        tick()
        assertEquals(listOf("t"), ids())
        now += 1
        tick()
        assertTrue(model.alerts.isEmpty())
    }

    /**
     * Plan sections 11 and 18: urgent and baby alerts always sound; info only when nothing asks for quiet; a timer's banner
     * never nudges, since its ring is its sound.
     */
    @Test
    fun urgentAndBabyAlwaysNudgeInfoOnlyWhenNothingAsksForQuietAndTimersNever() {
        fun nudges(m: OsModel, kind: AlertKind): Boolean {
            model = m
            on(OsEvent.AlertIn(alert("a", kind)))
            return fx.contains(OsEffect.PlayNudge(kind))
        }
        val day = EVERY.copy(minute = NOON)
        for (k in AlertKind.entries) assertEquals(k.name, k != AlertKind.TIMER, nudges(day, k)) // a timer's ring is its sound
        for (quiet in listOf(day.copy(mode = Mode.SILENT), day.copy(dndUntilMs = Long.MAX_VALUE), day.copy(minute = 23 * 60))) {
            assertFalse(nudges(quiet, AlertKind.INFO))
            assertFalse(nudges(quiet, AlertKind.TIMER))
            assertTrue(nudges(quiet, AlertKind.URGENT))
            assertTrue(nudges(quiet, AlertKind.BABY))
        }
    }

    @Test
    fun atMostFiveAlertsDroppingTheOldestInfoFirst() {
        for ((id, kind) in listOf("i1" to AlertKind.INFO, "i2" to AlertKind.INFO, "i3" to AlertKind.INFO, "t1" to AlertKind.TIMER,
            "u1" to AlertKind.URGENT, "t2" to AlertKind.TIMER)) {
            on(OsEvent.AlertIn(alert(id, kind)))
            now += 1
        }
        assertEquals(listOf("u1", "t2", "t1", "i3", "i2"), ids())
        assertTrue(fx.isEmpty()) // a timer never nudges: its ring is the sound
        model = EVERY
        for (i in 1..5) {
            on(OsEvent.AlertIn(alert("u$i", AlertKind.URGENT)))
            now += 1
        }
        on(OsEvent.AlertIn(alert("late", AlertKind.INFO)))
        assertEquals(listOf("u5", "u4", "u3", "u2", "u1"), ids())
        assertTrue(fx.isEmpty()) // dropped at once, so no nudge for it
    }

    @Test
    fun anAlertAlreadyShownIsReplacedQuietly() {
        on(OsEvent.AlertIn(alert("b", AlertKind.BABY)))
        now += 5
        on(OsEvent.AlertIn(alert("b", AlertKind.BABY).copy(title = "Still stirring")))
        assertEquals(listOf("Still stirring"), model.alerts.map { it.title })
        assertTrue(fx.isEmpty())
    }

    @Test
    fun urgentAndBabyAlertsWakeTheScreenFromTheSlideshow() {
        model = EVERY.copy(stack = showing)
        on(OsEvent.AlertIn(alert("t", AlertKind.TIMER)))
        assertEquals(Surface.Ambient, model.top)
        on(OsEvent.AlertIn(alert("b", AlertKind.BABY)))
        assertEquals(HOME, model.stack)
        assertEquals(Tone.BABY, OsMachine.edgeTone(model))
    }

    // Guests

    /** D31: the owner may switch the mic off from afar during a visit; reopening it is for the box alone. */
    @Test
    fun theWebCanSwitchTheMicOffDuringAGuestsVisit() {
        guestIn("Grandma")
        assertTrue(model.micOn)
        go("qs:mic", "off", Source.REMOTE)
        assertEquals(Mode.MIC_OFF, model.mode)
        assertFalse(model.micOn)
        assertTrue(fx.contains(OsEffect.SetMic(false)))
        for (source in listOf(Source.REMOTE, Source.CONTROL)) {
            go("qs:mic", "on", source)
            go("mode", "hands_free", source)
            assertEquals(Mode.MIC_OFF, model.mode)
            assertFalse(model.micOn)
            assertFalse(fx.any { it is OsEffect.SetMic })
        }
    }

    /** D31 outside a visit: a control go never reopens the mic, unlocked or locked, and raises no gate for nothing. */
    @Test
    fun aControlGoNeverReopensTheMicAndRaisesNoGate() {
        for (unlockedUntil in listOf(null, 0L)) {
            model = EVERY.copy(mode = Mode.MIC_OFF)
            unlockedUntil?.let { model = model.copy(unlockedUntilMs = it) }
            for ((target, value) in listOf("qs:mic" to "on", "qs:mic" to null, "mode" to "hands_free", "mode" to "silent")) {
                val before = model
                go(target, value, Source.CONTROL)
                assertEquals(before.copy(lastTouchMs = model.lastTouchMs), model) // only the step's activity clock moves
                assertNull(model.gate)
                assertTrue(fx.isEmpty())
            }
        }
    }

    @Test
    fun aGuestReachesOnlyGuestThings() {
        guestIn("Grandma", Source.VOICE)
        assertEquals("Grandma", model.guest)
        go("app:tasks")
        assertEquals(HOME, model.stack)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_HOUSEHOLD)), fx)
        assertEquals(OsMachine.SAY_HOUSEHOLD, model.lastRefusal)
        go("dnd", "30")
        assertFalse(model.dnd)
        go("app:media:gallery")
        assertEquals(app("app:media:gallery"), model.top)
        go("qs:volume", "3")
        assertEquals(listOf(OsEffect.SetVolume(3), OsEffect.VolumeTick), fx)
        assertTrue(model.allowed("qs:volume"))
        assertFalse(model.allowed("ambient")) // owner requirement 26: no settings, the slideshow's switch neither
        assertFalse(model.allowed("app:media:camera"))
        assertTrue(model.allowed("guest")) // the way out stays in reach
        assertFalse(model.allowed("qs:mic"))
        assertFalse(model.allowed("app:settings"))
        assertFalse(model.allowed("teleport"))
    }

    @Test
    fun allowedAlsoMeansTheAppIsOnThisBox() {
        model = EVERY.copy(enabledApps = setOf("app:media:gallery"))
        assertTrue(model.allowed("app:media:gallery"))
        assertFalse(model.allowed("app:music"))
        assertTrue(model.allowed("qs:mic"))
    }

    @Test
    fun guestModeClosesHouseholdApps() {
        go("app:tasks")
        go("app:media:gallery")
        go("qs")
        guestIn("Grandma")
        assertEquals(listOf(Surface.Home, app("app:media:gallery")), model.stack)
        assertFalse("quick settings close on the way in", model.quickSettings)
        // Saved, so a restart mid-visit keeps the guest's boundary.
        assertEquals(OsEffect.Persist(model.settings), seen.filterIsInstance<OsEffect.Persist>().last())
        assertEquals("Grandma", model.settings.guest)
    }

    /** Guest mode coming on asks first too (it hides the household's things), with the name it will take; no, and nothing. */
    @Test
    fun startingGuestModeAsksFirst() {
        go("guest", "Grandma")
        assertNull(model.guest)
        assertEquals(Confirm("guest", "Grandma", now + 10_000), model.confirm)
        on(OsEvent.ConfirmAnswer(false))
        assertNull(model.guest)
        go("guest")
        assertEquals(Confirm("guest", "on", now + 10_000), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertEquals("", model.guest)
        // By voice the card asks too, and its yes (a tap, or "yes") starts it.
        unlock()
        go("guest", "off")
        on(OsEvent.ConfirmAnswer(true))
        unlock()
        go("guest", "Grandpa", Source.VOICE)
        assertEquals(Confirm("guest", "Grandpa", now + 10_000), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertEquals("Grandpa", model.guest)
    }

    /** At the box guest mode is for grown-ups either way (D28): the sum first, then the card. */
    @Test
    fun guestModeOnAndOffAreBothBehindTheGate() {
        model = model.copy(unlockedUntilMs = 0)
        go("guest", "on")
        assertNotNull(model.gate)
        assertNull(model.confirm)
        "%02d".format(model.gate!!.sum.answer).forEach { on(OsEvent.GateDigit(it.digitToInt())) }
        assertEquals(Confirm("guest", "on", now + 10_000), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertEquals("", model.guest)
        go("guest", "off")
        assertNotNull(model.gate)
        assertEquals("", model.guest)
    }

    /**
     * Starting guest mode locks the box at once: a guest's tap on the way out right after asks the sum (never the confirm
     * alone), and the strip shows no open padlock to the guest.
     */
    @Test
    fun startingGuestModeLocksTheBox() {
        assertTrue(model.unlocked)
        guestIn("Grandma")
        assertFalse(model.unlocked)
        go("guest", "off", Source.TOUCH)
        assertEquals("guest", model.gate?.target)
        assertNull(model.confirm)
        assertEquals("Grandma", model.guest)
    }

    /**
     * Guest mode fails safe: it starts only where this socket's welcome said the server keeps a guest's turns private
     * (os_settings). An older server, or none yet (offline), refuses it kindly at once, with no sum and no card.
     */
    @Test
    fun guestModeStartsOnlyWhereTheServerKeepsGuestsPrivate() {
        for (server in listOf(null, false)) {
            model = EVERY.copy(guestServer = server)
            for (source in listOf(Source.TOUCH, Source.VOICE)) {
                go("guest", "Grandma", source)
                assertNull(model.guest)
                assertNull(model.confirm)
                assertNull(model.gate)
                assertEquals(OsMachine.SAY_GUEST_SERVER, model.lastRefusal)
                assertEquals(listOf(OsEffect.Say(OsMachine.SAY_GUEST_SERVER)), fx)
            }
            model = model.copy(unlockedUntilMs = 0)
            go("guest", "on")
            assertNull("refused before the sum: $server", model.gate)
        }
        // The card waited while the server went away: its yes starts nothing.
        model = EVERY
        go("guest", "on")
        assertNotNull(model.confirm)
        on(OsEvent.GuestServer(null))
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.guest)
        assertEquals(OsMachine.SAY_GUEST_SERVER, model.lastRefusal)
    }

    /**
     * Guest mode saved before a restart, on a server that turns out not to keep guests private: the screen stays a guest's
     * (the safe side), Bob says once that the server is not protecting them, and a grown-up can still end it.
     */
    @Test
    fun savedGuestModeOnAnOlderServerStaysAGuestsAndSaysSo() {
        model = EVERY.copy(unlockedUntilMs = 0, guestServer = null)
        on(OsEvent.SettingsLoaded(OsSettings(guest = "Grandma")))
        on(OsEvent.GuestServer(false))
        assertEquals("Grandma", model.guest)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_GUEST_UNGUARDED)), fx)
        on(OsEvent.GuestServer(false))
        assertEquals(emptyList<OsEffect>(), fx)
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:music"), model.tiles)
        unlock()
        go("guest", "off")
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.guest)
        // The household's box on that server says nothing.
        on(OsEvent.GuestServer(null))
        on(OsEvent.GuestServer(false))
        assertEquals(emptyList<OsEffect>(), fx)
    }

    /** The household's pages (an album in Photos) are not a guest's to see: neither in what stays open nor kept for later. */
    @Test
    fun guestModeDropsTheHouseholdsPages() {
        go("app:media:gallery", "album-1")
        go("app:music", "playlist-2")
        go("home")
        go("app:media:gallery", "album-3")
        guestIn("Grandma")
        assertEquals(listOf(Surface.Home, app("app:media:gallery")), model.stack)
        assertEquals(emptyMap<String, List<String>>(), model.places)
        go("app:music")
        assertEquals(app("app:music"), model.top)
    }

    @Test
    fun endingGuestModeAsksFirst() {
        go("guest", "off")
        assertNull(model.confirm) // no guest: nothing to end
        guestIn("Grandma")
        unlock()
        go("guest", "off", Source.TOUCH)
        assertEquals("Grandma", model.guest)
        assertEquals(Confirm("guest", "off", now + 10_000), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.guest)
        go("app:tasks")
        assertEquals(app("app:tasks"), model.top)
    }

    @Test
    fun guestModeNeverEndsByVoice() {
        guestIn("Grandma")
        go("guest", "off", Source.VOICE)
        assertEquals("Grandma", model.guest)
        assertNull(model.confirm)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_GUEST_TAP)), fx)
        assertEquals(OsMachine.SAY_GUEST_TAP, model.lastRefusal)
        go("guest", source = Source.VOICE) // the toggle neither
        assertEquals("Grandma", model.guest)
        assertNull("no sum to answer for nothing", model.gate)
        unlock()
        go("guest", "Grandpa", Source.VOICE) // a new guest's name is fine
        assertEquals("Grandpa", model.guest)
    }

    /** The owner helping from afar is the household: remote moves go through guest mode. */
    @Test
    fun theOwnerCanHelpAGuestFromAfar() {
        guestIn("Grandma")
        go("app:tasks", source = Source.REMOTE)
        assertEquals(app("app:tasks"), model.top)
        go("dnd", "30", Source.REMOTE)
        assertTrue(model.dnd)
        go("privacy", "on", Source.REMOTE)
        go("privacy", "off", Source.REMOTE)
        on(OsEvent.ConfirmAnswer(true)) // the yes, on the box, finishes what the owner asked
        assertFalse(model.privacy)
        go("guest", "off", Source.REMOTE)
        assertEquals(Confirm("guest", "off", now + 10_000), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.guest)
    }

    @Test
    fun aGuestWithoutANameTheToggleAndANewName() {
        guestIn("on")
        assertEquals("", model.guest)
        unlock()
        go("guest") // toggles off, which asks first
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.guest)
        go("guest") // toggles on, which asks first too
        on(OsEvent.ConfirmAnswer(true))
        assertEquals("", model.guest)
        unlock()
        go("guest", " Aunt Sue ") // a new name asks nothing
        assertEquals("Aunt Sue", model.guest)
        go("guest", "on") // already a guest: she keeps her name
        assertEquals("Aunt Sue", model.guest)
        go("guest", "off")
        on(OsEvent.ConfirmAnswer(false))
        assertEquals("Aunt Sue", model.guest)
    }

    /** Row 26.3: a guest the box has met before is welcomed back by name, in any case. */
    @Test
    fun aKnownGuestIsGreetedByName() {
        model = model.copy(pastGuests = listOf("Grandma"))
        guestIn("grandma")
        // The saved spelling wins (C-26.3-b): on screen and in the greeting.
        assertEquals("Grandma", model.guest)
        assertTrue(fx.contains(OsEffect.Say("Hi Grandma, welcome back!")))
    }

    /**
     * Row 26.3 privacy (C-26.3-g): a grown-up forgets one past guest on the confirm card; saved, so a restart keeps it
     * forgotten. A No keeps the name, and locked nothing is asked.
     */
    @Test
    fun forgettingOneGuestPersistsAndSurvivesARestart() {
        model = model.copy(pastGuests = listOf("Grandma", "Sam"))
        on(OsEvent.ForgetGuest("Sam"))
        assertEquals(Confirm(OsMachine.FORGET_GUEST, "Sam", now + OsMachine.CONFIRM_MS), model.confirm)
        on(OsEvent.ConfirmAnswer(false))
        assertEquals(listOf("Grandma", "Sam"), model.pastGuests)
        on(OsEvent.ForgetGuest("sam"))
        on(OsEvent.ConfirmAnswer(true))
        assertEquals(listOf("Grandma"), model.pastGuests)
        val saved = fx.filterIsInstance<OsEffect.Persist>().single().settings
        assertEquals(listOf("Grandma"), saved.pastGuests)
        model = EVERY // a restart
        on(OsEvent.SettingsLoaded(saved))
        assertEquals(listOf("Grandma"), model.pastGuests)
        // Locked: the names are behind the gate, so nothing is asked.
        val locked = OsMachine.step(model.copy(unlockedUntilMs = 0), OsEvent.ForgetGuest("Grandma"), now).model
        assertNull(locked.confirm)
    }

    /** C-26.3-g: Forget all guests empties the list, even the guest visiting now, whose guest mode stays on after a restart too. */
    @Test
    fun forgettingAllGuestsPersistsAndKeepsGuestModeOn() {
        model = model.copy(pastGuests = listOf("Sam"))
        guestIn("Grandma")
        assertEquals(listOf("Grandma", "Sam"), model.pastGuests)
        unlock()
        on(OsEvent.ForgetGuest(null))
        assertEquals(Confirm(OsMachine.FORGET_GUEST, null, now + OsMachine.CONFIRM_MS), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertEquals(emptyList<String>(), model.pastGuests)
        assertEquals("guest mode stays on", "Grandma", model.guest)
        val saved = fx.filterIsInstance<OsEffect.Persist>().single().settings
        assertEquals(emptyList<String>(), saved.pastGuests)
        model = EVERY // a restart mid-visit
        on(OsEvent.SettingsLoaded(saved))
        assertEquals("Grandma", model.guest)
        assertEquals("a restart does not remember her again", emptyList<String>(), model.pastGuests)
    }

    /** Row 26.3: a first-time named guest is welcomed; a guest with no name hears nothing new. */
    @Test
    fun aNewGuestIsWelcomed() {
        guestIn("Aunt Sue")
        assertTrue(fx.contains(OsEffect.Say("Hi Aunt Sue, nice to meet you!")))
        unlock()
        go("guest", "off")
        on(OsEvent.ConfirmAnswer(true))
        unlock()
        guestIn("on")
        assertTrue(fx.none { it is OsEffect.Say && it.text.startsWith("Hi ") })
    }

    /** C-26.3-h: a guest named "on" or "off" (any case) would read as Guest mode's own values: never kept as a past guest. */
    @Test
    fun aGuestNamedOnOrOffIsNotKept() {
        assertEquals(emptyList<String>(), PastGuests.add(emptyList(), "On"))
        assertEquals(listOf("Sam"), PastGuests.add(listOf("Sam"), " OFF "))
        assertEquals(listOf("Sam"), PastGuests.clean(listOf("on", "Sam", "Off")))
    }

    /** Row 26.3: the welcome keeps the night calm and Silent: no greeting aloud then. */
    @Test
    fun noGreetingAtNightOrInSilent() {
        val day = model
        for (quiet in listOf(day.copy(mode = Mode.SILENT), day.copy(nightForced = true))) {
            model = quiet.copy(pastGuests = listOf("Grandma"))
            guestIn("Grandma")
            assertEquals("Grandma", model.guest)
            assertTrue(fx.none { it is OsEffect.Say && it.text.startsWith("Hi ") })
        }
    }

    // The dock

    @Test
    fun theDockShowsUpToFourPinsOfAppsOnThisBox() {
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:music", "app:tasks"), EVERY.dock)
        val few = EVERY.copy(enabledApps = setOf("app:media:gallery", "app:time:timers", "app:apps"))
        assertEquals(listOf("app:time:timers", "app:media:gallery"), few.dock)
        assertEquals(PINS, few.pins) // kept for the apps that come later
        assertEquals(PINS, few.settings.pins)
    }

    /** Decision D10: the box as it ships offers exactly the apps that have a screen, and pins only those. */
    @Test
    fun theDefaultBoxOffersOnlyTheAppsThatWorkAndPinsOnlyThose() {
        val box = OsModel()
        assertEquals(setOf("app:time:timers", "app:play:games", "app:apps", "app:settings", "app:media:gallery", "app:media:camera",
            "app:play:draw", "app:calm:breathe", "app:time:clock", "app:play:stories", "app:family:board",
            "app:info:weather"), Catalog.working)
        assertEquals(Catalog.working, box.enabledApps)
        assertTrue(box.pins.toString(), box.pins.isNotEmpty() && box.pins.all { it in Catalog.working })
        assertEquals(box.pins, box.dock)
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:media:camera", "app:settings", "app:play:games", "app:play:draw",
            "app:calm:breathe", "app:time:clock", "app:apps"), box.tiles)
        model = box
        go("app:tasks")
        assertEquals(OsMachine.SAY_NOT_HERE, model.lastRefusal)
    }

    /** Row 4.1 (D10): the Tasks tile is off until its feed has answered once; then it is on the box, and it opens. */
    @Test
    fun theTasksTileAppearsOnlyWhenItsFeedWorks() {
        model = OsModel()
        assertFalse(Catalog.TASKS in model.enabledApps)
        assertFalse(Catalog.TASKS in model.apps)
        on(OsEvent.TasksIn(emptyList()))
        assertTrue(Catalog.TASKS in model.enabledApps)
        assertTrue(Catalog.TASKS in model.apps)
        assertTrue(fx.none { it is OsEffect.Persist })
        go(Catalog.TASKS)
        assertNull(model.lastRefusal)
    }

    /** Each answer of the feed replaces the list: never merged, and an empty answer empties it. */
    @Test
    fun aTasksInEventReplacesTheList() {
        model = OsModel()
        val first = listOf(TaskItem("t1", "a", null), TaskItem("t2", "b", "2026-12-01"))
        on(OsEvent.TasksIn(first))
        assertEquals(first, model.tasks)
        val second = listOf(TaskItem("t3", "c", null))
        on(OsEvent.TasksIn(second))
        assertEquals(second, model.tasks)
        on(OsEvent.TasksIn(emptyList()))
        assertEquals(emptyList<TaskItem>(), model.tasks)
    }

    /** D40: a pin saved under Timers' old id comes back as the new one, and the old id still opens it. */
    @Test
    fun anOldAppIdStillPinsAndOpens() {
        on(OsEvent.SettingsLoaded(OsSettings(pins = listOf("app:timers", "app:settings"))))
        assertEquals(listOf("app:time:timers", "app:settings"), model.pins)
        go("app:timers")
        assertEquals(Surface.App("app:time:timers"), model.top)
    }

    /** The home is a 3 x 3 grid: at most nine tiles, All apps always the last (the rest live in it, never a folder). */
    @Test
    fun theHomeShowsAtMostNineTilesAndAllAppsIsAlwaysTheLast() {
        assertEquals(listOf("app:tasks", "app:time:timers", "app:calendar", "app:media:gallery", "app:music", "app:smarthome", "app:baby", "app:calls",
            "app:apps"), EVERY.tiles)
        assertEquals(OsModel.TILES_MAX, EVERY.tiles.size)
        // Everything, the three that did not fit included, is in All apps (which never lists itself).
        assertEquals(Catalog.appIds - "app:apps", EVERY.apps.toSet())
        assertEquals(listOf("app:media:camera", "app:settings", "app:play:games", "app:play:draw", "app:calm:breathe", "app:time:clock",
            "app:play:stories", "app:family:board", "app:info:weather"), EVERY.apps - EVERY.tiles.toSet())
        val few = EVERY.copy(enabledApps = setOf("app:settings", "app:time:timers", "app:apps"))
        assertEquals(listOf("app:time:timers", "app:settings", "app:apps"), few.tiles)
        assertEquals(listOf("app:time:timers", "app:settings"), few.apps)
    }

    /** A guest's home, dock and Recents hold only what a guest may open; the household's come back with the household. */
    @Test
    fun aGuestSeesNoHouseholdTilesPinsOrRecents() {
        go("app:tasks")
        go("app:media:gallery", "album-1")
        go("home")
        guestIn("Grandma", Source.VOICE)
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:music"), model.tiles) // no All apps nor Selfie: they are the household's
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:music"), model.dock)
        assertEquals(listOf("app:media:gallery"), model.recents)
        go("app:media:gallery") // the household's place in Photos is not hers
        assertEquals(app("app:media:gallery"), model.top)
        unlock()
        go("guest", "off")
        on(OsEvent.ConfirmAnswer(true))
        assertEquals(PINS, model.dock) // the pins were never changed, only hidden
        assertEquals(PINS, model.settings.pins)
        assertNull(model.settings.guest)
    }

    /** A restart mid-visit comes back in guest mode, with only what a guest may open. */
    @Test
    fun savedGuestModeComesBackAtTheNextStart() {
        model = EVERY.copy(unlockedUntilMs = 0)
        on(OsEvent.SettingsLoaded(OsSettings(guest = "Grandma")))
        assertEquals("Grandma", model.guest)
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:music"), model.tiles)
        assertFalse(seen.any { it is OsEffect.Persist })
        on(OsEvent.SettingsLoaded(OsSettings()))
        assertNull(model.guest)
    }

    @Test
    fun pinningKeepsAtMostFourAppsOnThisBoxAndIsSaved() {
        model = EVERY.copy(enabledApps = Catalog.appIds - "app:baby")
        go("unpin", "app:music")
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:tasks"), model.dock)
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx)
        go("pin", "calendar") // the id without its prefix, as a model may say it
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:tasks", "app:calendar"), model.dock)
        go("pin", "app:music")
        assertEquals(OsMachine.SAY_DOCK_FULL, model.lastRefusal)
        assertEquals(4, model.dock.size)
        go("unpin", "app:tasks")
        go("pin", "app:baby")
        assertEquals(OsMachine.SAY_NOT_HERE, model.lastRefusal)
        go("pin", "app:time:timers") // already pinned
        assertTrue(fx.isEmpty())
        go("unpin", "app:baby") // not pinned
        assertTrue(fx.isEmpty())
    }

    /**
     * Plan section 4: a mistaken unpin comes back with one tap. The Undo banner shows for six seconds and puts the app
     * back where it was on the dock (and saved); its X, or the six seconds, let it go.
     */
    @Test
    fun anUnpinOffersUndoForSixSecondsAndPutsTheAppBackWhereItWas() {
        model = EVERY.copy(enabledApps = Catalog.appIds - "app:baby")
        val before = model.dock
        go("unpin", "app:media:gallery")
        assertEquals(Unpinned("app:media:gallery", 1, now + OsMachine.UNDO_MS), model.undo)
        now += OsMachine.UNDO_MS - 1
        tick()
        on(OsEvent.UndoUnpin(take = true))
        assertEquals("back where it was", before, model.dock)
        assertNull(model.undo)
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx.filterIsInstance<OsEffect.Persist>())
        // The X lets it go.
        go("unpin", "app:media:gallery")
        on(OsEvent.UndoUnpin(take = false))
        assertNull(model.undo)
        assertFalse("app:media:gallery" in model.dock)
        // Six seconds later it is gone, and a late Undo does nothing.
        go("pin", "app:media:gallery")
        go("unpin", "app:media:gallery")
        now += OsMachine.UNDO_MS
        tick()
        assertNull("the banner went with its six seconds", model.undo)
        on(OsEvent.UndoUnpin(take = true))
        assertFalse("app:media:gallery" in model.dock)
        // Unpinning what is not pinned offers nothing.
        go("unpin", "app:calendar")
        assertNull(model.undo)
    }

    /** Plan section 5: a volume tick at the new level under a person's finger, never in Silent, at night, at 0 or by voice. */
    @Test
    fun theVolumeTicksUnderAFingerOnlyWhereASoundIsWelcome() {
        model = OsModel()
        tick()
        go("qs:volume", "4")
        assertEquals(listOf(OsEffect.SetVolume(4), OsEffect.VolumeTick), fx.filter { it is OsEffect.SetVolume || it == OsEffect.VolumeTick })
        go("qs:volume", "0")
        assertFalse("at 0 there is nothing to hear", OsEffect.VolumeTick in fx)
        go("qs:volume", "5", Source.VOICE)
        assertFalse("by voice Bob answers himself", OsEffect.VolumeTick in fx)
        go("qs:volume", "6", Source.REMOTE)
        assertFalse("from afar nobody is there to hear it", OsEffect.VolumeTick in fx)
        model = model.copy(mode = Mode.SILENT)
        go("qs:volume", "3")
        assertFalse("Silent", OsEffect.VolumeTick in fx)
        model = model.copy(mode = Mode.HANDS_FREE, nightForced = true)
        go("qs:volume", "2")
        assertFalse("night", OsEffect.VolumeTick in fx)
        assertEquals(2, model.volume)
    }

    // Remote, scenes, the box's settings

    @Test
    fun aRemoteSessionIsShownWhileItLasts() {
        on(OsEvent.RemoteStarted("Sam"))
        assertEquals("Sam", model.remote)
        on(OsEvent.RemoteEnded)
        assertNull(model.remote)
    }

    @Test
    fun aSceneAPersonChoosesIsManualAndSaved() {
        assertEquals("conversation", model.scene)
        assertFalse(model.sceneManual)
        said("scene", "kitchen")
        assertEquals("kitchen", model.scene)
        assertTrue(model.sceneManual)
        assertEquals(OsEffect.Persist(model.settings), fx.last())
        assertEquals("kitchen", model.settings.scene)
        assertTrue(model.settings.sceneManual)
        go("scene", "video call")
        assertEquals("video_call", model.scene)
    }

    /** E-35-d: "done" when a person's ask lands, never for the box's own move; "oops" when a turn fails; hushed, neither. */
    @Test
    fun doneWhenAPersonsAskLandsOopsWhenATurnFailsAndHushedNeither() {
        val done = OsEffect.PlayAck(`fun`.openbob.box.audio.Nudge.DONE)
        val oops = OsEffect.PlayAck(`fun`.openbob.box.audio.Nudge.OOPS)
        model = EVERY.copy(minute = NOON)
        go("scene", "game", Source.SYSTEM)
        assertFalse(done in acks)
        go("scene", "kitchen")
        assertTrue(done in acks)
        go("scene", "kitchen") // nothing changed: nothing landed
        assertFalse(done in acks)
        on(OsEvent.SettingsLoaded(model.settings.copy(scene = "disco")))
        assertFalse(done in acks)
        on(OsEvent.TurnFailed)
        assertEquals(listOf(oops), acks)
        for (hushed in listOf(EVERY.copy(minute = NOON, mode = Mode.SILENT), EVERY.copy(minute = NOON, dndUntilMs = Long.MAX_VALUE), EVERY.copy(minute = 23 * 60))) {
            model = hushed
            go("scene", "disco")
            assertFalse(done in acks)
            on(OsEvent.TurnFailed)
            assertFalse(oops in acks)
        }
    }

    /** E-9.1-d: Kitchen raises the speaker one step and leaving gives it back. */
    @Test
    fun kitchenRaisesTheVolumeOneStepAndLeavingGivesItBack() {
        model = EVERY.copy(minute = NOON, volume = 5)
        go("scene", "kitchen")
        assertEquals(6, model.volume)
        assertTrue(OsEffect.SetVolume(6) in fx)
        go("scene", "normal")
        assertEquals(5, model.volume)
        assertTrue(OsEffect.SetVolume(5) in fx)
        assertNull(model.settings.kitchenBefore)
    }

    /** E-9.1-d: at the top, or at the night cap, Kitchen raises nothing and leaving gives nothing back. */
    @Test
    fun kitchenNeverRaisesPastTheTopOrTheNightCap() {
        for (start in listOf(EVERY.copy(minute = NOON, volume = 10), EVERY.copy(minute = NOON, nightForced = true, volume = OsMachine.NIGHT_VOLUME_CAP))) {
            model = start
            go("scene", "kitchen")
            assertEquals(start.volume, model.volume)
            assertFalse(fx.any { it is OsEffect.SetVolume })
            go("scene", "normal")
            assertFalse(fx.any { it is OsEffect.SetVolume })
        }
        // At night under the cap, one step up to it and no further.
        model = EVERY.copy(minute = NOON, nightForced = true, volume = OsMachine.NIGHT_VOLUME_CAP - 1)
        go("scene", "kitchen")
        assertEquals(OsMachine.NIGHT_VOLUME_CAP, model.volume)
    }

    /** E-9.1-d: a person who moved the volume in Kitchen keeps theirs on leaving. */
    @Test
    fun aVolumeAPersonSetInKitchenIsKeptOnLeaving() {
        model = EVERY.copy(minute = NOON, volume = 5)
        go("scene", "kitchen")
        go("qs:volume", "8")
        go("scene", "normal")
        assertEquals(8, model.volume)
        assertFalse(fx.any { it is OsEffect.SetVolume })
    }

    /** E-9.1-d: a restart in Kitchen never steps again, and leaving afterwards still gives the volume back. */
    @Test
    fun aRestartInKitchenNeverStepsTwice() {
        model = EVERY.copy(minute = NOON, volume = 5)
        go("scene", "kitchen")
        val saved = OsStore.decode(OsStore.encode(model.settings))
        model = EVERY.copy(minute = NOON, volume = 6)
        on(OsEvent.SettingsLoaded(saved))
        assertEquals("kitchen", model.scene)
        assertEquals(6, model.volume)
        assertFalse(fx.any { it is OsEffect.SetVolume })
        go("scene", "kitchen")
        assertEquals(6, model.volume)
        go("scene", "normal")
        assertEquals(5, model.volume)
    }

    /** E-9.1-a: a pinned scene holds against the box's own (automatic) scene change until a person picks again. */
    @Test
    fun aManualScenePinHoldsAgainstAnAutomaticChangeAndNormalModeClearsIt() {
        // Unpinned, an automatic change moves the scene and pins nothing.
        go("scene", "game", Source.SYSTEM)
        assertEquals("game", model.scene)
        assertFalse(model.sceneManual)
        go("scene", "kitchen")
        go("scene", "game", Source.SYSTEM)
        assertEquals("kitchen", model.scene)
        assertTrue(model.sceneManual)
        // A person picking again moves it.
        said("scene", "selfie")
        assertEquals("selfie", model.scene)
        // "Normal mode" is the default scene, unpinned: automatic changes move it again.
        said("scene", Catalog.NORMAL)
        assertEquals("conversation", model.scene)
        assertFalse(model.sceneManual)
        go("scene", "game", Source.SYSTEM)
        assertEquals("game", model.scene)
    }

    /** E-9.1-a: the saved scene and its pin come back after a restart. */
    @Test
    fun theSavedSceneComesBackAfterARestart() {
        go("scene", "kitchen")
        val saved = OsStore.encode(model.settings)
        model = EVERY
        on(OsEvent.SettingsLoaded(OsStore.decode(saved)))
        assertEquals("kitchen", model.scene)
        assertTrue(model.sceneManual)
        go("scene", "game", Source.SYSTEM)
        assertEquals("kitchen", model.scene)
    }

    /** E-9.1-f: the Call scene turns do not disturb on, and leaving gives back what it was. */
    @Test
    fun theCallSceneTurnsDoNotDisturbOnAndLeavingGivesItBack() {
        model = EVERY.copy(minute = NOON)
        go("scene", "video call")
        assertEquals("video_call", model.scene)
        assertTrue(model.dnd)
        assertEquals(0L, model.callDndBefore)
        assertTrue("the box is told", fx.any { it is OsEffect.ApplyBoxSettings && it.dnd })
        go("scene", "normal")
        assertFalse(model.dnd)
        assertNull(model.callDndBefore)
        assertTrue("the box is told", fx.any { it is OsEffect.ApplyBoxSettings && !it.dnd })
    }

    /** E-9.1-f: a person's own change in the Call scene stays on leaving, and one already on is never taken. */
    @Test
    fun aDoNotDisturbAPersonSetInTheCallSceneIsKeptAndOneAlreadyOnIsLeftAlone() {
        model = EVERY.copy(minute = NOON)
        go("scene", "video_call")
        go("dnd", "off")
        go("scene", "normal")
        assertFalse(model.dnd)
        // Already on (a timed one): nothing is taken, so nothing is given back.
        val until = now + 30 * MINUTE
        model = EVERY.copy(minute = NOON, dndUntilMs = until)
        go("scene", "video_call")
        assertEquals(until, model.dndUntilMs)
        assertNull(model.callDndBefore)
        go("scene", "normal")
        assertEquals(until, model.dndUntilMs)
    }

    /** E-9.1-f: a restart in the Call scene never turns do not disturb on twice, and leaving afterwards still gives it back. */
    @Test
    fun aRestartInTheCallSceneNeverStacksASecondChange() {
        model = EVERY.copy(minute = NOON)
        go("scene", "video_call")
        val saved = OsStore.decode(OsStore.encode(model.settings))
        model = EVERY.copy(minute = NOON)
        on(OsEvent.SettingsLoaded(saved))
        assertEquals("video_call", model.scene)
        assertTrue(model.dnd)
        assertEquals(0L, model.callDndBefore)
        tick()
        go("scene", "video_call") // nothing changed: nothing stacked
        assertEquals(0L, model.callDndBefore)
        go("scene", "normal")
        assertFalse(model.dnd)
    }

    /**
     * E-11.1-d (plan section 11: "an alert during a call (light only)"): in the Call scene every alert still shows -
     * banner, edge light and the screen it keeps - and nothing sounds, urgent and baby included.
     */
    @Test
    fun inTheCallSceneAnAlertShowsAndNothingSounds() {
        model = EVERY.copy(minute = NOON)
        go("scene", "video call")
        for ((id, kind) in listOf("i" to AlertKind.INFO, "u" to AlertKind.URGENT, "b" to AlertKind.BABY)) {
            now += 1
            on(OsEvent.AlertIn(alert(id, kind)))
            assertTrue("the banner for $kind is up", id in ids())
            assertNotNull("the edge light shows it", OsMachine.edgeTone(model))
            assertFalse("$kind stays light only in a call", OsEffect.PlayNudge(kind) in fx)
        }
    }

    /**
     * E-11.1-d: the Call scene's quiet is the scene's own, not the do not disturb it turns on - it holds when a person
     * pinned the scene by hand and when they turned do not disturb off during the call.
     */
    @Test
    fun theCallScenesQuietIsTheSceneEvenWithDoNotDisturbOff() {
        model = EVERY.copy(minute = NOON)
        go("scene", "video call")
        assertTrue(model.sceneManual)
        go("dnd", "off") // the person's own choice during the call stays theirs
        assertFalse(model.dnd)
        for (kind in AlertKind.entries) {
            now += 1
            on(OsEvent.AlertIn(alert("a${kind.name}", kind)))
            assertTrue("$kind still shows", "a${kind.name}" in ids())
            assertFalse("$kind stays light only", OsEffect.PlayNudge(kind) in fx)
        }
    }

    /** E-11.1-d: leaving the Call scene gives the *next* alert its sound back, and nothing replays the ones it missed. */
    @Test
    fun leavingTheCallSceneSoundsTheNextAlertAndReplaysNothing() {
        model = EVERY.copy(minute = NOON)
        go("scene", "video call")
        now += 1
        on(OsEvent.AlertIn(alert("missed", AlertKind.URGENT)))
        assertFalse(OsEffect.PlayNudge(AlertKind.URGENT) in fx)
        go("scene", "normal")
        assertEquals("conversation", model.scene)
        assertFalse("leaving replays nothing", seen.any { it is OsEffect.PlayNudge })
        now += 1
        on(OsEvent.AlertIn(alert("after", AlertKind.URGENT)))
        assertTrue("the normal rule is back for the next alert", OsEffect.PlayNudge(AlertKind.URGENT) in fx)
    }

    /** E-9.1-f: the Selfie scene follows the selfie in progress and gives the scene back; a pinned scene is never moved. */
    @Test
    fun theSelfieSceneFollowsTheSelfieAndGivesTheSceneBack() {
        model = EVERY.copy(minute = NOON, scene = "kitchen")
        on(OsEvent.SelfieShown(true))
        assertEquals("selfie", model.scene)
        assertFalse(model.sceneManual)
        assertEquals("kitchen", model.sceneBeforeSelfie)
        on(OsEvent.SelfieShown(false))
        assertEquals("kitchen", model.scene)
        assertNull(model.sceneBeforeSelfie)
        // Conversation is the default a selfie goes back to.
        model = EVERY.copy(minute = NOON)
        on(OsEvent.SelfieShown(true))
        on(OsEvent.SelfieShown(false))
        assertEquals(Catalog.SCENES.first(), model.scene)
        assertEquals("conversation", model.scene)
        // A scene a person pinned is never moved.
        model = EVERY.copy(minute = NOON, scene = "game", sceneManual = true)
        on(OsEvent.SelfieShown(true))
        assertEquals("game", model.scene)
        // No selfie lives through a restart: an automatic Selfie scene comes back as the default.
        model = EVERY.copy(minute = NOON)
        on(OsEvent.SelfieShown(true))
        on(OsEvent.SettingsLoaded(OsStore.decode(OsStore.encode(model.settings))))
        assertEquals("conversation", model.scene)
    }

    @Test
    fun theServersBoxSettingsAreReflectedAndNeverSentBack() {
        on(OsEvent.BoxSettingsChanged(7, "ptt", true))
        assertEquals(7, model.volume)
        assertEquals(Mode.PUSH_TO_TALK, model.mode)
        assertEquals(Long.MAX_VALUE, model.dndUntilMs)
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx) // the mode is saved; nothing goes back
        on(OsEvent.BoxSettingsChanged(7, "wake", false))
        assertEquals(Mode.HANDS_FREE, model.mode)
        assertFalse(model.dnd)
        on(OsEvent.BoxSettingsChanged(15, "turbo", false))
        assertEquals(10, model.volume)
        assertEquals(Mode.HANDS_FREE, model.mode)
        assertEquals("wake", model.wireMode)
        assertFalse(seen.any { it is OsEffect.ApplyBoxSettings || it is OsEffect.SetVolume })
    }

    @Test
    fun micOffAndSilentOutliveTheWireModeChangingUnderThem() {
        go("mode", "silent")
        on(OsEvent.BoxSettingsChanged(5, "ptt", false))
        assertEquals(Mode.SILENT, model.mode)
        assertEquals("ptt", model.wireMode)
        go("mode", "mic_off")
        assertTrue(fx.contains(OsEffect.ApplyBoxSettings("ptt", false)))
        on(OsEvent.BoxSettingsChanged(5, "announce_only", false))
        assertEquals(Mode.MIC_OFF, model.mode)
        go("qs:mic", "on")
        assertEquals(Mode.SILENT, model.mode) // back to the mode before Mic off
        assertEquals("announce_only", model.wireMode)
    }

    @Test
    fun aTimedDoNotDisturbKeepsItsEndWhenTheBoxReportsItOn() {
        go("dnd", "30")
        on(OsEvent.BoxSettingsChanged(5, "wake", true))
        assertEquals(now + 30 * MINUTE, model.dndUntilMs)
    }

    // Saved settings

    @Test
    fun loadedSettingsApplyWithoutBeingSavedOrSentAgain() {
        model = EVERY.copy(enabledApps = setOf("app:music", "app:media:gallery"))
        val saved = OsSettings(pins = listOf("app:music"), brightness = 140, privacy = true, ambient = AmbientSettings(slideMs = 6_000),
            edits = CommandEdits(disabled = setOf("app:music")), notificationPrivacy = NotificationPrivacy.PRIVATE)
        on(OsEvent.SettingsLoaded(saved))
        assertEquals(listOf(OsEffect.SetMic(false), OsEffect.SetCameraAllowed(false), OsEffect.SetBrightness(100)), fx)
        assertEquals(saved.copy(brightness = 100), model.settings)
        assertFalse(model.cameraOn) // privacy keeps it off, the choice under it stays
    }

    /** A pin for an app that is not on this box yet is kept, and shows once the app is. */
    @Test
    fun aPinForAnAppThatComesLaterIsKept() {
        model = EVERY.copy(enabledApps = setOf("app:music", "app:media:gallery", "app:tasks"))
        on(OsEvent.SettingsLoaded(OsSettings(pins = listOf("app:baby", "app:music", "app:music", "app:media:gallery"))))
        assertEquals(listOf("app:baby", "app:music", "app:media:gallery"), model.pins)
        assertEquals(listOf("app:music", "app:media:gallery"), model.dock)
        go("pin", "app:tasks") // the dock's three shown leave room for a fourth
        assertEquals(listOf("app:music", "app:media:gallery", "app:tasks"), model.dock)
        go("unpin", "app:music")
        assertEquals(listOf("app:baby", "app:media:gallery", "app:tasks"), model.settings.pins)
        model = model.copy(enabledApps = model.enabledApps + "app:baby")
        assertEquals(listOf("app:baby", "app:media:gallery", "app:tasks"), model.dock)
    }

    /**
     * At most four pins are kept. A new pin with four kept makes room by dropping the oldest one not on screen, so when
     * D10 turns on an app with a held pin, the person's newer pins stay on screen.
     */
    @Test
    fun aHeldPinNeverPushesNewerPinsOffTheDock() {
        model = EVERY.copy(enabledApps = Catalog.appIds - "app:baby" - "app:calls")
        on(OsEvent.SettingsLoaded(OsSettings(pins = listOf("app:baby", "app:calls", "app:time:timers", "app:media:gallery", "app:music"))))
        assertEquals(listOf("app:baby", "app:calls", "app:time:timers", "app:media:gallery"), model.pins) // at most four kept
        go("pin", "app:tasks") // four kept, two held: the oldest held one makes room
        assertEquals(listOf("app:calls", "app:time:timers", "app:media:gallery", "app:tasks"), model.pins)
        assertEquals(listOf(OsEffect.Persist(model.settings)), fx)
        go("pin", "app:music")
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:tasks", "app:music"), model.pins)
        model = model.copy(enabledApps = Catalog.appIds) // D10: the baby monitor and calls work now
        assertEquals(listOf("app:time:timers", "app:media:gallery", "app:tasks", "app:music"), model.dock)
        go("pin", "app:baby") // all four on screen
        assertEquals(OsMachine.SAY_DOCK_FULL, model.lastRefusal)
        assertEquals(4, model.pins.size)
        model = EVERY.copy(enabledApps = Catalog.appIds - "app:baby")
        on(OsEvent.SettingsLoaded(OsSettings(pins = listOf("app:baby", "app:time:timers", "app:media:gallery"))))
        go("pin", "app:music") // room for a fourth: nothing is dropped
        model = model.copy(enabledApps = Catalog.appIds)
        assertEquals(listOf("app:baby", "app:time:timers", "app:media:gallery", "app:music"), model.dock) // the newer pin stays too
    }

    @Test
    fun aLoadedModeKeepsMicOffAndSilentButTheWireDecidesTheRest() {
        on(OsEvent.BoxSettingsChanged(5, "ptt", false))
        on(OsEvent.SettingsLoaded(OsSettings(mode = Mode.HANDS_FREE)))
        assertEquals(Mode.PUSH_TO_TALK, model.mode)
        on(OsEvent.SettingsLoaded(OsSettings(mode = Mode.MIC_OFF)))
        assertEquals(Mode.MIC_OFF, model.mode)
        assertEquals(listOf(OsEffect.SetMic(false)), fx)
        on(OsEvent.SettingsLoaded(OsSettings(mode = Mode.SILENT)))
        assertEquals(Mode.SILENT, model.mode)
    }

    @Test
    fun onlyASavedSettingChangingSavesThem() {
        go("qs:volume", "3")
        go("app:tasks")
        go("night", "on")
        on(OsEvent.AlertIn(alert("i", AlertKind.INFO)))
        tick()
        on(OsEvent.Touched)
        assertFalse(seen.any { it is OsEffect.Persist })
        go("mode", "silent")
        assertTrue(fx.contains(OsEffect.Persist(model.settings)))
        // Do not disturb's end is saved, so a timed one survives a restart.
        go("dnd", "15")
        assertTrue(fx.contains(OsEffect.Persist(model.settings)))
    }

    /** D-40.4-e: the slideshow said opens Photos at its full-screen slideshow page. */
    @Test
    fun theSlideshowSaidOpensPhotosAtTheSlideshow() {
        val m = Catalog.match("turn on the slideshow", Catalog.targets(model.enabledApps))!!
        said(m.target.id, m.value)
        assertEquals(app("app:media:gallery", "slideshow"), model.stack.last())
    }

    /** D-40.4-e3: "stop the slideshow" leaves the Photos slideshow for the grid; the idle slideshow switch stays as it was. */
    @Test
    fun stoppingTheSlideshowLeavesPhotosSlideshowNotTheIdleSwitch() {
        go("app:media:gallery", "slideshow")
        val enabled = model.ambient.enabled
        val m = Catalog.match("stop the slideshow", Catalog.targets(model.enabledApps))!!
        said(m.target.id, m.value)
        assertEquals(app("app:media:gallery"), model.stack.last())
        assertEquals(enabled, model.ambient.enabled)
    }

    /** What this step sent the box, without the save. */
    private fun toBox(): List<OsEffect> = fx.filterNot { it is OsEffect.Persist }

    @Test
    fun theDefaultModelHoldsTheDefaultSettingsAndPausingIsNotOne() {
        assertEquals(OsSettings(), OsModel().settings)
        assertEquals(OsSettings(), OsModel(ambient = AmbientSettings(paused = true)).settings)
    }

    // Voice

    @Test
    fun voiceThatTurnsTheMicOffSaysTheWayBack() {
        go("mode", "mic_off", Source.VOICE)
        assertTrue(fx.contains(OsEffect.Say(OsMachine.SAY_MIC_OFF)))
        assertNull(model.lastRefusal) // not a refusal
        go("mode", "hands_free")
        go("privacy", "on", Source.VOICE)
        assertTrue(fx.contains(OsEffect.Say(OsMachine.SAY_MIC_OFF)))
        go("privacy", "off")
        on(OsEvent.ConfirmAnswer(true))
        go("qs:mic", "off")
        assertFalse(fx.any { it is OsEffect.Say })
    }

    @Test
    fun aCommandSwitchedOffForVoiceIsRefusedOnlyToVoice() {
        model = EVERY.copy(edits = CommandEdits(disabled = setOf("app:music")))
        go("app:music", source = Source.VOICE)
        assertEquals(HOME, model.stack)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_VOICE_OFF)), fx)
        go("app:music", source = Source.TOUCH)
        assertEquals(app("app:music"), model.top)
    }

    /** D-25.2-c2: a target switched off for voice from the WEB (voiceCommands, not saved edits) is refused only to voice. */
    @Test
    fun aCommandSwitchedOffForVoiceFromTheWebIsRefusedOnlyToVoice() {
        model = EVERY.copy(voiceCommands = VoiceCommands(disabled = setOf("app:music")))
        go("app:music", source = Source.VOICE)
        assertEquals(HOME, model.stack)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_VOICE_OFF)), fx)
        go("app:music", source = Source.TOUCH)
        assertEquals(app("app:music"), model.top)
    }

    @Test
    fun theQuietMinutesCountFromAPersonsLastMove() {
        go("qs:volume", "3", Source.REMOTE)
        assertEquals(now, model.lastTouchMs)
        val moved = now
        now += 10
        go("app:tasks", source = Source.SYSTEM)
        on(OsEvent.Back(Source.SYSTEM))
        on(OsEvent.Dark(true))
        on(OsEvent.Presence)
        on(OsEvent.RemoteStarted("Sam"))
        on(OsEvent.AlertIn(alert("i", AlertKind.INFO)))
        tick()
        assertEquals(moved, model.lastTouchMs)
        on(OsEvent.DismissAlert("i"))
        assertEquals(now, model.lastTouchMs)
    }

    /** Silent is a mode of its own: entering and leaving it tells the box, and a restart into it does too. */
    @Test
    fun silentTellsTheBoxOnTheWayInAndOut() {
        go("mode", "silent")
        assertEquals(Mode.SILENT, model.mode)
        assertTrue(fx.toString(), OsEffect.SetSilent(true) in fx)
        go("mode", "silent")
        assertTrue("already silent", fx.none { it is OsEffect.SetSilent })
        go("mode", "push_to_talk")
        assertTrue(fx.toString(), OsEffect.SetSilent(false) in fx)
        go("mode", "mic_off")
        assertTrue(fx.none { it is OsEffect.SetSilent })
        // Saved as silent: the next start is silent before anyone touches anything.
        model = EVERY
        on(OsEvent.SettingsLoaded(OsSettings(mode = Mode.SILENT)))
        assertTrue(fx.toString(), OsEffect.SetSilent(true) in fx)
    }

    // The control channel's go (the web or phone, unconfirmed): held to the box's own rules

    @Test
    fun controlGoHomeAndBackMoveTheScreen() {
        go("app:music")
        go("app:tasks")
        go("back", source = Source.CONTROL)
        assertEquals(app("app:music"), model.stack.last())
        go("home", source = Source.CONTROL)
        assertEquals(HOME, model.stack)
    }

    @Test
    fun controlGoPrivacyOrGuestChangesNothingWithoutTheHouseholdsYes() {
        go("privacy", "ON", Source.CONTROL)
        assertFalse(model.privacy)
        // The card carries the direction it asks about, so its words match it (on here, never "Turn off").
        assertEquals(Confirm("privacy", "on", now + OsMachine.CONFIRM_MS), model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertTrue("the household's yes at the box lets it through", model.privacy)
        go("guest", "on", Source.CONTROL)
        assertNull(model.guest)
        assertEquals("guest", model.confirm?.target)
        on(OsEvent.ConfirmAnswer(true))
        assertNotNull("the household's yes at the box lets it through", model.guest)
    }

    @Test
    fun controlGoPrivacyOffWhileOnAsksFirst() {
        model = model.copy(privacy = true)
        go("privacy", "off", Source.CONTROL)
        assertTrue(model.privacy)
        assertEquals(Confirm("privacy", "off", now + OsMachine.CONFIRM_MS), model.confirm)
    }

    /** A remote go that would change nothing (privacy off while off, guest off with no guest) puts no card up. */
    @Test
    fun controlGoThatChangesNothingAsksNothing() {
        go("privacy", "off", Source.CONTROL)
        assertNull(model.confirm)
        model = model.copy(privacy = true)
        go("privacy", "on", Source.CONTROL)
        assertNull(model.confirm)
        go("guest", "off", Source.CONTROL)
        assertNull(model.confirm)
        assertNull(model.guest)
    }

    @Test
    fun controlGoToAGatedTargetAsksTheGateWhileLocked() {
        model = model.copy(unlockedUntilMs = 0)
        go("app:settings", source = Source.CONTROL)
        assertNotNull(model.gate)
        assertFalse(model.stack.any { it is Surface.App && it.app == "app:settings" })
        // The owner's web settings are signed in and stay ungated (REMOTE is not the control channel's go).
        model = model.copy(gate = null)
        go("qs:mic", "off", Source.REMOTE)
        assertNull(model.gate)
    }

    /**
     * Security review F4: a card someone may be answering at the box is never swapped or closed from afar. With the
     * confirm card up a control go (another risky target, or Home) or Back leaves it as it is; a touch Back still closes it.
     */
    @Test
    fun controlGoOrBackNeverSwapsOrClosesAWaitingConfirm() {
        go("privacy", "on", Source.CONTROL)
        val card = model.confirm
        assertEquals("privacy", card?.target)
        go("guest", "on", Source.CONTROL)
        assertEquals("the card a person may be answering stays", card, model.confirm)
        go("home", source = Source.CONTROL)
        assertEquals(card, model.confirm)
        on(OsEvent.Back(Source.CONTROL))
        assertEquals(card, model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertTrue("the yes lands on the card that was shown", model.privacy)
        assertNull(model.guest)
        go("guest", "on", Source.CONTROL)
        assertNotNull(model.confirm)
        on(OsEvent.Back(Source.TOUCH))
        assertNull("a person's Back still closes it", model.confirm)
    }

    @Test
    fun controlGoOrBackNeverClosesTheGatesCard() {
        model = model.copy(unlockedUntilMs = 0)
        go("app:settings", source = Source.CONTROL)
        val gate = model.gate
        assertNotNull(gate)
        go("home", source = Source.CONTROL)
        assertEquals(gate, model.gate)
        go("privacy", "on", Source.CONTROL)
        assertEquals(gate, model.gate)
        assertNull(model.confirm)
        on(OsEvent.Back(Source.CONTROL))
        assertEquals(gate, model.gate)
        on(OsEvent.Back(Source.TOUCH))
        assertNull(model.gate)
    }

    @Test
    fun controlGoKeepsAGuestToGuestTargets() {
        guestIn("Sam")
        go("app:tasks", source = Source.CONTROL)
        assertFalse(model.stack.any { it is Surface.App && it.app == "app:tasks" })
    }

    /** D-25.2-c: the web's voice commands are live on the model and never touch the saved settings. */
    @Test
    fun voiceCommandsSetIsLiveAndLeavesSavedSettingsAlone() {
        val before = model.settings
        val vc = VoiceCommands(mapOf("app:time:clock" to listOf("what time")), setOf("app:calendar"))
        on(OsEvent.VoiceCommandsSet(vc))
        assertEquals(vc, model.voiceCommands)
        assertEquals(before, model.settings)
        assertTrue("app:calendar" in model.voiceEdits.disabled)
        assertEquals(listOf("what time"), model.voiceEdits.aliases["app:time:clock"])
    }

    // D-37-e: a voice move is announced, held ANNOUNCE_MS, then done unless cancelled.

    private fun due(): OsModel = on(OsEvent.PendingDue(model.pending!!.untilMs))
    private fun opened(id: String): Boolean = model.stack.any { it is Surface.App && it.app == id }

    // Review of D-37-f: a voice value the catalog does not take ("NaN" from a model) is refused at once, never held.
    @Test
    fun anInvalidVoiceValueIsRefusedNeverHeld() {
        val before = model.settings
        for (bad in listOf("NaN", "Infinity", "5000", "1.5")) {
            go("qs:brightness", bad, Source.VOICE)
            assertNull(bad, model.pending)
            assertEquals(bad, OsMachine.SAY_CANT_SET, model.lastRefusal)
            assertEquals(bad, before, model.settings)
        }
        go("qs:brightness", "50", Source.VOICE)
        assertNotNull(model.pending)
    }

    @Test
    fun anAnnouncedActionRunsUnlessCancelled() {
        go("app:music", source = Source.VOICE)
        val p = model.pending
        assertNotNull(p)
        assertEquals("app:music", p!!.target)
        assertEquals("Music", p.label)
        assertTrue(p.armed)
        assertEquals(now + OsMachine.ANNOUNCE_MS, p.untilMs)
        assertFalse(opened("app:music"))
        now += OsMachine.ANNOUNCE_MS - OsMachine.DUE_SLACK_MS - 1
        on(OsEvent.PendingDue(p.untilMs))
        assertFalse("not yet elapsed", opened("app:music"))
        now += 1 // a hair early, inside the slack (D-37-e3): it counts
        on(OsEvent.PendingDue(p.untilMs))
        assertTrue(opened("app:music"))
        assertNull(model.pending)
        go("app:tasks", source = Source.VOICE)
        on(OsEvent.CancelPending)
        assertNull(model.pending)
        assertFalse(opened("app:tasks"))
    }

    @Test
    fun volumeAndNavigationActAtOnce() {
        go("qs:volume", "8", source = Source.VOICE)
        assertNull(model.pending)
        assertEquals(8, model.volume)
        go("qs", source = Source.VOICE)
        assertNull(model.pending)
        assertTrue(model.quickSettings)
        go("qs:close", source = Source.VOICE)
        go("app:music")
        go("home", source = Source.VOICE)
        assertNull(model.pending)
        assertEquals(HOME, model.stack)
        go("recents", source = Source.VOICE)
        assertNull(model.pending)
        assertEquals(Surface.Recents, model.top)
    }

    /** D-7.2-b4: a restore that brings guest mode back never carries a move the household held (load() drops it). */
    @Test
    fun aRestoreIntoGuestModeDropsTheHeldMove() {
        go("app:music", source = Source.VOICE)
        assertNotNull(model.pending)
        on(OsEvent.SettingsLoaded(OsSettings(guest = "Grandma")))
        assertEquals("Grandma", model.guest)
        assertNull(model.pending)
    }

    /** D-37-e2: saying cancel while a move is held drops it, and the move never runs. */
    @Test
    fun voiceCancelDropsThePending() {
        go("qs")
        go("app:music", source = Source.VOICE)
        assertNotNull(model.pending)
        go("cancel", source = Source.VOICE)
        assertNull(model.pending)
        // Cancel is its own branch, never the nav fallthrough that closes quick settings.
        assertTrue(model.quickSettings)
        assertNull(model.lastRefusal)
        assertTrue(fx.none { it is OsEffect.Say })
        now += OsMachine.ANNOUNCE_MS
        on(OsEvent.PendingDue(now))
        assertFalse(opened("app:music"))
    }

    /**
     * D-int-1b: a guest's "cancel" never meets a move the household held: guest mode starting (by voice or touch) drops it,
     * so the guest's cancel has nothing to drop and says so.
     */
    @Test
    fun aGuestsCancelNeverMeetsTheHouseholdsHeldMove() {
        for (source in listOf(Source.TOUCH, Source.VOICE)) {
            model = EVERY
            on(OsEvent.BobBusy(true))
            go("app:music", source = Source.VOICE)
            assertNotNull(model.pending)
            guestIn(source = source)
            assertNotNull(model.guest)
            assertNull(source.name, model.pending)
            go("cancel", source = Source.VOICE)
            assertEquals(OsMachine.SAY_NOTHING_TO_CANCEL, model.lastRefusal)
        }
    }

    /** D-37-e2: "never mind" while a voice-asked confirm card waits closes it, and is never "nothing to cancel". */
    @Test
    fun voiceCancelClosesAWaitingConfirmQuietly() {
        go(Catalog.GUEST, "Grandma Rose", Source.VOICE)
        assertEquals(Catalog.GUEST, model.confirm?.target)
        go("cancel", source = Source.VOICE)
        assertNull(model.confirm)
        assertNull(model.lastRefusal)
        assertTrue(fx.none { it is OsEffect.Say })
        assertNull(model.guest)
    }

    /** D-37-e2: cancel with nothing held is refused out loud, so the model never hears Done for nothing. */
    @Test
    fun cancelWithNothingPendingSaysSo() {
        val before = model.stack
        go("cancel", source = Source.VOICE)
        assertEquals(OsMachine.SAY_NOTHING_TO_CANCEL, model.lastRefusal)
        assertEquals(listOf(OsEffect.Say(OsMachine.SAY_NOTHING_TO_CANCEL)), fx)
        assertEquals(before, model.stack)
    }

    @Test
    fun aStaleDueAfterCancelDoesNothing() {
        go("app:music", source = Source.VOICE)
        val stale = model.pending!!.untilMs
        on(OsEvent.CancelPending)
        now += OsMachine.ANNOUNCE_MS
        on(OsEvent.PendingDue(stale))
        assertFalse(opened("app:music"))
        // A new hold with its own deadline is not run by an old one's due either.
        go("app:tasks", source = Source.VOICE)
        on(OsEvent.PendingDue(stale))
        assertNotNull(model.pending)
        assertFalse(opened("app:tasks"))
    }

    @Test
    fun theBarWaitsWhileBobIsBusy() {
        on(OsEvent.BobBusy(true))
        go("app:music", source = Source.VOICE)
        assertFalse(model.pending!!.armed)
        now += OsMachine.ANNOUNCE_MS
        on(OsEvent.PendingDue(model.pending!!.untilMs))
        assertFalse(opened("app:music"))
        on(OsEvent.BobBusy(false))
        val armed = model.pending!!
        assertTrue(armed.armed)
        assertEquals(now + OsMachine.ANNOUNCE_MS, armed.untilMs)
        // The wake word freezes it back to full; free again restarts it full.
        now += 1_000
        on(OsEvent.BobBusy(true))
        assertFalse(model.pending!!.armed)
        now += OsMachine.ANNOUNCE_MS
        on(OsEvent.PendingDue(armed.untilMs))
        assertFalse(opened("app:music"))
        on(OsEvent.BobBusy(false))
        assertEquals(now + OsMachine.ANNOUNCE_MS, model.pending!!.untilMs)
        now += OsMachine.ANNOUNCE_MS
        due()
        assertTrue(opened("app:music"))
        // A hold never armed is dropped by the clock without acting.
        on(OsEvent.BobBusy(true))
        go("app:tasks", source = Source.VOICE)
        now += OsMachine.PENDING_MAX_MS
        tick()
        assertNull(model.pending)
        assertFalse(opened("app:tasks"))
    }

    @Test
    fun backCancelsThePendingFirst() {
        go("app:music")
        go("app:tasks", source = Source.VOICE)
        on(OsEvent.Back(Source.TOUCH))
        assertNull(model.pending)
        assertEquals(app("app:music"), model.top)
        // Any other move replaces the hold.
        go("app:tasks", source = Source.VOICE)
        go("qs", source = Source.TOUCH)
        assertNull(model.pending)
        assertFalse(opened("app:tasks"))
    }

    @Test
    fun aConfirmedOrGateAnsweredMoveActsAtOnce() {
        // The gate's card is the announcement: answered, the move runs with no second hold.
        model = model.copy(unlockedUntilMs = 0)
        on(OsEvent.GateSeed(7))
        go("app:settings", source = Source.VOICE)
        val g = model.gate!!
        assertNull(model.pending)
        on(OsEvent.GateDigit(g.sum.answer / 10))
        on(OsEvent.GateDigit(g.sum.answer % 10))
        assertNull(model.pending)
        assertTrue(opened("app:settings"))
        // Guest mode's confirm card is its announcement too.
        go("guest", "on", source = Source.VOICE)
        assertNotNull(model.confirm)
        assertNull(model.pending)
        on(OsEvent.ConfirmAnswer(true))
        assertNull(model.pending)
        assertNotNull(model.guest)
    }

    @Test
    fun protectionsSwitchingOnActAtOnce() {
        go("privacy", "on", source = Source.VOICE)
        assertNull(model.pending)
        assertTrue(model.privacy)
        model = model.copy(privacy = false)
        go("qs:mic", "off", source = Source.VOICE)
        assertNull(model.pending)
        assertFalse(model.micOn)
        go("qs:camera", "off", source = Source.VOICE)
        assertNull(model.pending)
        assertFalse(model.camera)
        // Turning the camera back on is no protection: it is announced.
        go("qs:camera", "on", source = Source.VOICE)
        assertNotNull(model.pending)
    }

    // Row 26.1 (owner O1 a): the household's names and the "Who's this?" picker, on the box only.

    /** The first turn asks who is here, even locked (it is a greeting, not a setting), until somebody answers it. */
    @Test
    fun theFirstTurnAsksWhoIsHereAndANameAnswersItForGood() {
        model = EVERY.copy(people = listOf("Grandma", "Sam"), unlockedUntilMs = 0)
        on(OsEvent.BobBusy(true))
        assertEquals(listOf("Grandma", "Sam"), model.who?.names)
        assertEquals("the picker is not behind the grown-up gate", 0L, model.unlockedUntilMs)
        go(OsMachine.WHO_PICK, "Grandma")
        assertEquals("Grandma", model.person)
        assertNull(model.who)
        // The pick lands mid-turn: the greeting waits, one shot, for the turn to end (a Notice would be dropped now).
        assertTrue("not said while he listens", fx.none { it is OsEffect.Say })
        assertEquals("Hi Grandma!", model.greeting)
        assertTrue("the choice is saved", fx.any { it is OsEffect.Persist })
        on(OsEvent.BobBusy(false))
        assertTrue("said after the reply", fx.any { it == OsEffect.Say("Hi Grandma!") })
        assertNull("never again", model.greeting)
        // The next session uses the last choice: no second ask.
        on(OsEvent.BobBusy(true))
        assertNull(model.who)
    }

    /** Row 26.1: a name picked outside a turn can be greeted at once; one picked mid-turn is not lost. */
    @Test
    fun aNamePickedMidTurnIsGreetedAfterTheReply() {
        model = EVERY.copy(people = listOf("Grandma"))
        on(OsEvent.BobBusy(true))
        go(OsMachine.WHO_PICK, "Grandma")
        assertEquals("Hi Grandma!", model.greeting)
        assertTrue(fx.none { it is OsEffect.Say })
        // Silent at the end keeps it unspoken and clears it: a greeting belongs to the moment, not the next morning.
        model = model.copy(mode = Mode.SILENT)
        on(OsEvent.BobBusy(false))
        assertNull(model.greeting)
        assertTrue(fx.none { it is OsEffect.Say })
        // Outside a turn the same pick is said at once.
        model = EVERY.copy(people = listOf("Sam"))
        go(OsMachine.WHO_PICK, "Sam")
        assertTrue(fx.any { it == OsEffect.Say("Hi Sam!") })
        assertNull(model.greeting)
    }

    @Test
    fun justBobSkipsItAndIsRemembered() {
        model = EVERY.copy(people = listOf("Grandma"))
        on(OsEvent.BobBusy(true))
        go(OsMachine.WHO_PICK, null)
        assertEquals("", model.person)
        assertNull(model.who)
        assertTrue("Just Bob says nothing", fx.none { it is OsEffect.Say })
        on(OsEvent.BobBusy(false))
        on(OsEvent.BobBusy(true))
        assertNull("answered once, not asked again", model.who)
    }

    @Test
    fun aGuestOrABoxWithNoNamesIsNeverAsked() {
        model = EVERY.copy(people = listOf("Grandma"), guest = "Grandma")
        on(OsEvent.BobBusy(true))
        assertNull(model.who)
        model = EVERY.copy(people = emptyList())
        on(OsEvent.BobBusy(true))
        assertNull(model.who)
        // A name the box does not have answers nothing.
        model = EVERY.copy(people = listOf("Grandma"))
        on(OsEvent.BobBusy(true))
        go(OsMachine.WHO_PICK, "Somebody else")
        assertNull(model.person)
        assertNotNull("the picker stays until a real answer", model.who)
    }

    @Test
    fun aGreetingIsSilentInSilentAndAtNight() {
        for (m in listOf(EVERY.copy(people = listOf("Grandma"), mode = Mode.SILENT),
            EVERY.copy(people = listOf("Grandma"), nightForced = true))) {
            model = m
            on(OsEvent.BobBusy(true))
            go(OsMachine.WHO_PICK, "Grandma")
            assertEquals("Grandma", model.person)
            assertTrue("words only", fx.none { it is OsEffect.Say })
        }
    }

    @Test
    fun namesAreAddedInSettingsAndForgottenOnlyByAGrownUp() {
        model = EVERY.copy(people = listOf("Grandma"))
        go(OsMachine.WHO_ADD, "  Sam  ")
        assertEquals(listOf("Sam", "Grandma"), model.people)
        go(OsMachine.WHO_ADD, "   ")
        assertEquals(listOf("Sam", "Grandma"), model.people)
        // Voice (and the control channel) cannot add or forget a name: only a touch reaches these.
        go(OsMachine.WHO_ADD, "Mallory", source = Source.VOICE)
        assertEquals(listOf("Sam", "Grandma"), model.people)
        // Forget names asks the gate first, then the confirm card; its yes clears the names and the last choice.
        model = model.copy(person = "Grandma", unlockedUntilMs = 0)
        go(OsMachine.FORGET_PEOPLE)
        assertNull(model.confirm)
        model = model.copy(people = listOf("Sam", "Grandma"), person = "Grandma", unlockedUntilMs = now + OsMachine.UNLOCK_MS)
        go(OsMachine.FORGET_PEOPLE)
        assertNotNull(model.confirm)
        on(OsEvent.ConfirmAnswer(true))
        assertEquals(emptyList<String>(), model.people)
        assertNull(model.person)
        assertNull(model.who)
    }

    @Test
    fun backLetsThePickerGoUnansweredAndItIsBoxOnly() {
        model = EVERY.copy(people = listOf("Grandma"))
        on(OsEvent.BobBusy(true))
        assertNotNull(model.who)
        on(OsEvent.Back(Source.TOUCH))
        assertNull(model.who)
        assertNull("no answer is no answer", model.person)
        // Its own moves are not in the catalog: voice, the web and the control channel can never name them.
        for (id in listOf(OsMachine.WHO_PICK, OsMachine.WHO_CLOSE, OsMachine.WHO_ADD, OsMachine.FORGET_PEOPLE)) {
            assertNull(id, Catalog.find(id))
        }
    }

    companion object {
        const val NOON = 12 * 60
        const val MINUTE = 60_000L
        val HOME = listOf<Surface>(Surface.Home)
        /** The pins of a box with every app (the box as it ships pins only the apps that work today). */
        val PINS = listOf("app:time:timers", "app:media:gallery", "app:music", "app:tasks")
        /** A box with every app, as most of these rules are written; the box as it ships holds only the apps that work (D10). */
        /** Unlocked for grown-ups, so these rules read as they were written; the grown-up gate has its own tests (GateTest). */
        val EVERY = OsModel(enabledApps = Catalog.appIds, pins = PINS, unlockedUntilMs = 1_000_000L + OsMachine.UNLOCK_MS, guestServer = true)
    }
}
