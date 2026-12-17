package `fun`.openbob.box

import `fun`.openbob.box.audio.Nudge
import `fun`.openbob.box.os.Mode
import `fun`.openbob.box.os.NudgeRunner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** E-35-b: an announce's alert reaches the speaker as its nudge, after Bob's speech, respecting Silent; kind-only log. */
class OsControllerNudgeTest {
    private val logs = mutableListOf<String>()
    private val played = mutableListOf<Nudge>()
    private var now = 1_000_000L

    private fun controller() = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, log = { logs += it }, now = { now },
        switches = object : OsSwitches { override fun nudge(n: Nudge) { played += n } })

    @Test
    fun anAlertNudgesOnceBobHasFinishedSpeaking() {
        val os = controller()
        os.box(BoxModel(screen = Screen.Speaking, welcomed = true))
        os.announced(Effect.Alert("a1", "reminder", "Take the bins out"))
        assertEquals(emptyList<Nudge>(), played)
        os.box(BoxModel(screen = Screen.Ready, welcomed = true))
        assertEquals(listOf(Nudge.INFO), played)
        assertTrue(logs.contains("nudge kind=info"))
        assertTrue(logs.none { "bins" in it })
    }

    /** E-35-d: a failed turn (the box's kind error) plays "oops" once; the log says only its kind. */
    @Test
    fun aFailedTurnPlaysOops() {
        val os = controller()
        os.box(BoxModel(screen = Screen.Thinking, welcomed = true))
        os.box(BoxModel(screen = Screen.Error("stt_failed", now + 5_000), welcomed = true))
        os.box(BoxModel(screen = Screen.Error("stt_failed", now + 5_000), welcomed = true))
        assertEquals(listOf(Nudge.OOPS), played)
        assertTrue(logs.contains("nudge kind=oops"))
    }

    private fun chip(id: String) = TimerChip(id, "timer", "Pasta", now + 60_000)
    private fun box(screen: Screen, vararg ids: String, welcomed: Boolean = true, dnd: Boolean = false) =
        BoxModel(screen = screen, welcomed = welcomed, timers = ids.map(::chip), settings = DeviceSettings(dnd = dnd))

    /** E-35-d2: a timer the person's own turn set (a new chip during it) plays "done" once; the log says only its kind. */
    @Test
    fun aTimerSetInThePersonsTurnPlaysDone() {
        val os = controller()
        os.box(box(Screen.Ready))
        os.box(box(Screen.Thinking))
        os.box(box(Screen.Thinking, "t1"))
        os.box(box(Screen.Ready, "t1"))
        assertEquals(listOf(Nudge.DONE), played)
        assertTrue(logs.contains("nudge kind=done"))
        assertTrue(logs.none { "Pasta" in it })
    }

    @Test
    fun aTimerJustAfterTheTurnStillCountsButNotLater() {
        val os = controller()
        os.box(box(Screen.Thinking))
        os.box(box(Screen.Ready))
        now += 1_000
        os.box(box(Screen.Ready, "t1"))
        assertEquals(listOf(Nudge.DONE), played)
        now += 60_000
        os.box(box(Screen.Ready, "t1", "t2"))
        assertEquals(listOf(Nudge.DONE), played)
    }

    @Test
    fun twoTimersInOneTurnPlayOneDone() {
        val os = controller()
        os.box(box(Screen.Thinking))
        os.box(box(Screen.Thinking, "t1"))
        os.box(box(Screen.Speaking, "t1", "t2"))
        os.box(box(Screen.Ready, "t1", "t2"))
        assertEquals(listOf(Nudge.DONE), played)
    }

    @Test
    fun timersRestoredAfterAReconnectStayQuiet() {
        val os = controller()
        os.box(box(Screen.Thinking))
        os.box(box(Screen.Connecting, welcomed = false))
        os.box(box(Screen.Ready))
        os.box(box(Screen.Ready, "t1", "t2"))
        assertEquals(emptyList<Nudge>(), played)
    }

    @Test
    fun aTimerFromElsewhereOutsideATurnStaysQuiet() {
        val os = controller()
        os.box(box(Screen.Ready))
        os.box(box(Screen.Ready, "t1"))
        assertEquals(emptyList<Nudge>(), played)
    }

    @Test
    fun aHushedBoxPlaysNoDoneForATimer() {
        val os = controller()
        os.box(box(Screen.Ready, dnd = true))
        assertTrue(os.model.value.hushed)
        played.clear()
        os.box(box(Screen.Thinking, dnd = true))
        os.box(box(Screen.Thinking, "t1", dnd = true))
        os.box(box(Screen.Ready, "t1", dnd = true))
        assertEquals(emptyList<Nudge>(), played)
    }

    @Test
    fun aTimerRemovedOrFinishedInATurnPlaysNothing() {
        val os = controller()
        os.box(box(Screen.Ready, "t1", "t2"))
        os.box(box(Screen.Thinking, "t1", "t2"))
        os.box(box(Screen.Thinking, "t1"))
        os.box(box(Screen.Ready))
        assertEquals(emptyList<Nudge>(), played)
    }

    @Test
    fun silentLetsOnlyUrgentAndBabySound() {
        val os = controller()
        os.fromWeb(micOff = null, silent = true, dndUntilMs = null)
        assertEquals(Mode.SILENT, os.model.value.mode)
        os.announced(Effect.Alert("a1", "reminder", "x"))
        assertEquals(emptyList<Nudge>(), played)
        os.announced(Effect.Alert("a2", "baby", "x"))
        assertEquals(listOf(Nudge.BABY), played)
    }

    @Test
    fun aBabyAlertRepeatsUntilDismissed() {
        val os = controller()
        os.announced(Effect.Alert("a1", "baby", "x"))
        now += NudgeRunner.REPEAT_MS
        os.tick(600)
        assertEquals(2, played.size)
        os.dismissAlert("announce:a1")
        now += NudgeRunner.REPEAT_MS
        os.tick(601)
        assertEquals(2, played.size)
    }
}
