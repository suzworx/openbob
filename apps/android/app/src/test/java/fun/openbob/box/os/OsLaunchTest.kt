package `fun`.openbob.box.os

import `fun`.openbob.box.BoxModel
import `fun`.openbob.box.OsController
import `fun`.openbob.box.Ring
import `fun`.openbob.box.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * D-1.3-c: a tap on an installed app in All apps asks OsController to start it. A guest is refused first; a locked box
 * asks the grown-up gate (Settings, a browser or a store may be on the list); only a touch at the box reaches it.
 */
class OsLaunchTest {
    private val now = 1_000_000L
    private val household = OsModel(enabledApps = Catalog.appIds)
    private val unlocked = household.copy(unlockedUntilMs = now + OsMachine.UNLOCK_MS)

    private fun launch(m: OsModel, pkg: String?, source: Source = Source.TOUCH) = OsMachine.step(m, OsEvent.Go(OsMachine.LAUNCH, pkg, source), now)

    @Test fun anUnlockedTapLaunchesAtOnce() {
        val step = launch(unlocked, "com.example.zoo")
        assertEquals(listOf(OsEffect.Launch("com.example.zoo")), step.effects)
        assertNull(step.model.gate)
    }

    @Test fun aLockedTapAsksTheGateAndLaunchesOnlyAfterTheRightAnswer() {
        val asked = launch(household, "com.example.zoo")
        assertNotNull(asked.model.gate)
        val gate = asked.model.gate!!
        assertEquals(emptyList<OsEffect>(), asked.effects)
        val answer = "%02d".format(gate.sum.answer)
        val first = OsMachine.step(asked.model, OsEvent.GateDigit(answer[0].digitToInt()), now)
        assertEquals(emptyList<OsEffect>(), first.effects)
        val second = OsMachine.step(first.model, OsEvent.GateDigit(answer[1].digitToInt()), now)
        assertEquals(listOf(OsEffect.Launch("com.example.zoo")), second.effects)
        assertNull(second.model.gate)
    }

    @Test fun aWrongAnswerLaunchesNothing() {
        val asked = launch(household, "com.example.zoo").model
        val wrong = "%02d".format((asked.gate!!.sum.answer + 1) % 100)
        val first = OsMachine.step(asked, OsEvent.GateDigit(wrong[0].digitToInt()), now)
        val second = OsMachine.step(first.model, OsEvent.GateDigit(wrong[1].digitToInt()), now)
        assertEquals(emptyList<OsEffect>(), first.effects + second.effects)
    }

    @Test fun aGuestIsRefusedWithTheHouseholdLineBeforeTheGate() {
        for (m in listOf(household, unlocked).map { it.copy(guest = "Grandma") }) {
            val step = launch(m, "com.example.zoo")
            assertEquals(listOf(OsEffect.Say(OsMachine.SAY_HOUSEHOLD)), step.effects)
            assertEquals(OsMachine.SAY_HOUSEHOLD, step.model.lastRefusal)
            assertNull(step.model.gate)
        }
    }

    @Test fun anythingButATouchChangesNothing() {
        val busy = unlocked.copy(confirm = Confirm("privacy", "on", now + 5_000), lastRefusal = "x")
        for (m in listOf(busy, busy.copy(guest = "Grandma"))) for (source in Source.entries - Source.TOUCH) {
            val step = launch(m, "com.example.zoo", source)
            assertEquals("$source", emptyList<OsEffect>(), step.effects)
            assertEquals("$source", m, step.model.copy(lastTouchMs = m.lastTouchMs)) // only the generic person stamp
        }
        assertEquals(emptyList<OsEffect>(), launch(unlocked, null).effects)
        assertEquals(emptyList<OsEffect>(), launch(unlocked, " ").effects)
    }

    /** The two right digits typed on [m] at [at]: both steps' effects together. */
    private fun answer(m: OsModel, sum: Int, at: Long): List<OsEffect> {
        val digits = "%02d".format(sum)
        val first = OsMachine.step(m, OsEvent.GateDigit(digits[0].digitToInt()), at)
        return first.effects + OsMachine.step(first.model, OsEvent.GateDigit(digits[1].digitToInt()), at).effects
    }

    /** D-1.3-c2: a LAUNCH card closed by its X, Back or its own timeout leaves no launch behind, whatever digits follow. */
    @Test fun aClosedOrTimedOutCardLaunchesNothingAfterTheRightDigits() {
        val asked = launch(household, "com.example.zoo").model
        val sum = asked.gate!!.sum.answer
        val later = now + OsMachine.GATE_MS + 1_000
        val closed = mapOf(
            "GateClose" to OsMachine.step(asked, OsEvent.GateClose, now),
            "Back" to OsMachine.step(asked, OsEvent.Back(Source.TOUCH), now),
            "timeout" to OsMachine.step(asked, OsEvent.Tick(600), later),
        )
        for ((how, step) in closed) {
            assertNull(how, step.model.gate)
            assertEquals(how, emptyList<OsEffect>(), step.effects + answer(step.model, sum, later))
        }
    }

    /**
     * D-1.3-c3: an expired card unlocks nothing even before a Tick closes it. The right digits typed after GATE_MS (no
     * Tick between) close the card: no unlock, no launch, no Settings.
     */
    @Test fun anExpiredCardWithNoTickUnlocksNothing() {
        val asked = mapOf(
            "launch" to launch(household, "com.example.zoo").model,
            "settings" to OsMachine.step(household, OsEvent.Go("app:settings", null, Source.TOUCH), now).model,
        )
        for ((what, m) in asked) {
            assertNotNull(what, m.gate)
            val gate = m.gate!!
            for (late in listOf(gate.untilMs, gate.untilMs + 1_000)) {
                val digits = "%02d".format(gate.sum.answer)
                val first = OsMachine.step(m, OsEvent.GateDigit(digits[0].digitToInt()), late)
                val second = OsMachine.step(first.model, OsEvent.GateDigit(digits[1].digitToInt()), late)
                assertEquals(what, emptyList<OsEffect>(), first.effects + second.effects)
                assertNull(what, second.model.gate)
                assertEquals(what, m.unlockedUntilMs, second.model.unlockedUntilMs)
                assertEquals(what, m.stack, second.model.stack)
            }
        }
    }

    /** D-1.3-c2: Bob's moment (a ring) closes the card (OsController.yieldGate); the right digits after it start nothing. */
    @Test fun bobsMomentClosesTheCardAndTheRightDigitsAfterLaunchNothing() {
        val ready = BoxModel(screen = Screen.Ready, welcomed = true)
        val logs = ArrayList<String>()
        // No context: a Launch effect that runs shows as its "refused" line, so a launch is seen either way.
        fun controller() = OsController(load = { null }, save = {}, setBox = { _, _, _ -> }, log = { logs += it }, now = { now })

        val baseline = controller().apply { box(ready); go(OsMachine.LAUNCH, "com.example.zoo") }
        "%02d".format(baseline.model.value.gate!!.sum.answer).forEach { baseline.gateDigit(it.digitToInt()) }
        assertEquals("the right answer reaches Launch", listOf("os launch refused pkg=com.example.zoo"), logs)
        logs.clear()

        val os = controller().apply { box(ready); go(OsMachine.LAUNCH, "com.example.zoo") }
        val sum = os.model.value.gate!!.sum.answer
        os.box(ready.copy(rings = listOf(Ring("ann_sample_timer_01", "timer", "Pasta", startedAtMs = now))))
        assertNull("the ring took the screen", os.model.value.gate)
        "%02d".format(sum).forEach { os.gateDigit(it.digitToInt()) }
        assertEquals(emptyList<String>(), logs.filter { it.startsWith("os launch") })
    }
}
