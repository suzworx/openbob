package `fun`.openbob.box

import `fun`.openbob.box.os.OsMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The announce hold's timer (D-37-e3): a held voice move answers ok at once, and the controller's own timer runs it at the
 * strip's end while Bob is free; a cancel drops it, and Bob busy freezes it until he is free again plus ANNOUNCE_MS.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class OsControllerPendingTest {
    private val ready = BoxModel(screen = Screen.Ready, welcomed = true, osSettings = true)
    private val note = "setting:family:note"

    private fun TestScope.controller(): OsController {
        val os = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, now = { BASE + testScheduler.currentTime })
        os.box(ready)
        backgroundScope.launch { os.holdTimer() }
        runCurrent()
        return os
    }

    private fun OsController.notes() = model.value.familyNotes.size

    @Test
    fun aVoiceGoThatAnnouncesAnswersOkAtOnce() = runTest {
        val os = controller()
        val verdict = os.fromServer(note, "Dad: Dinner is ready!", confirm = false)
        assertEquals(GoOutcome.ANNOUNCED, verdict.outcome)
        assertTrue(verdict.ok)
        assertNull("no line: the strip says it", verdict.line)
        assertNotNull(os.model.value.pending)
    }

    @Test
    fun theTimerRunsTheHeldMoveAfterTheAnnounceWhileBobIsFree() = runTest {
        val os = controller()
        os.fromServer(note, "Dad: Dinner is ready!", confirm = false)
        runCurrent()
        advanceTimeBy(OsMachine.ANNOUNCE_MS - 1)
        runCurrent()
        assertEquals("not before the strip runs out", 0, os.notes())
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1, os.notes())
        assertNull(os.model.value.pending)
    }

    @Test
    fun aCancelBeforeTheDeadlineMeansNoMove() = runTest {
        val os = controller()
        os.fromServer(note, "Dad: Dinner is ready!", confirm = false)
        runCurrent()
        advanceTimeBy(OsMachine.ANNOUNCE_MS / 2)
        os.cancelPending()
        advanceTimeBy(OsMachine.ANNOUNCE_MS * 2)
        runCurrent()
        assertEquals(0, os.notes())
        assertNull(os.model.value.pending)
    }

    @Test
    fun bobBusyFreezesTheHoldUntilHeIsFreeAndTheAnnounceAgain() = runTest {
        val os = controller()
        os.fromServer(note, "Dad: Dinner is ready!", confirm = false)
        runCurrent()
        advanceTimeBy(OsMachine.ANNOUNCE_MS / 2)
        os.box(ready.copy(screen = Screen.Speaking, turnHandle = 3))
        advanceTimeBy(OsMachine.ANNOUNCE_MS * 2)
        runCurrent()
        assertEquals("frozen while Bob talks", 0, os.notes())
        os.box(ready)
        runCurrent()
        advanceTimeBy(OsMachine.ANNOUNCE_MS - 1)
        runCurrent()
        assertEquals("the strip starts over once he is free", 0, os.notes())
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1, os.notes())
    }

    @Test
    fun aHoldThroughALongReplyIsKeptAndRunsAfterIt() = runTest {
        val os = controller()
        os.box(ready.copy(screen = Screen.Speaking, turnHandle = 4))
        os.fromServer(note, "Dad: Dinner is ready!", confirm = false)
        runCurrent()
        advanceTimeBy(15_000) // a 15 s reply
        os.tick(12 * 60)
        assertNotNull("not dropped mid-reply", os.model.value.pending)
        os.box(ready)
        runCurrent()
        advanceTimeBy(OsMachine.ANNOUNCE_MS + 1)
        runCurrent()
        assertEquals(1, os.notes())
    }

    private companion object {
        const val BASE = 1_800_000_000_000L
    }
}
