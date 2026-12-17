package `fun`.openbob.box.control

import `fun`.openbob.box.control.ControlCodecTest.Companion.ACK_ID
import `fun`.openbob.box.control.ControlCodecTest.Companion.NAMES
import `fun`.openbob.box.control.ControlCodecTest.Companion.fixture
import `fun`.openbob.box.control.ControlCodecTest.Companion.matchFixture
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.FamilyBoard
import `fun`.openbob.box.os.WorldClocks
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ControlDispatcherTest {
    private val cmd = "cmd_0123456789abcdef0123"
    private val selfie = "selfie_0123456789abcdef0123"

    /** Records every action; answers like a healthy box unless told otherwise. */
    private class FakeBox : ControlActions {
        val calls = ArrayList<String>()
        var handoff = Handoff.TAKEN
        var screenAnswer: ((Boolean) -> Boolean?) = { on -> on }
        var answers = 1
        var boom = false

        override fun uptimeS(): Long = 42L.also { calls += "ping" }
        override fun bringToFront() { calls += "bring_to_front"; if (boom) error("no activity") }
        override fun restartBob() { calls += "restart_bob" }
        override fun takeSelfie(selfieId: String, done: (Handoff) -> Unit) {
            calls += "take_selfie $selfieId"
            repeat(answers) { done(handoff) }
        }
        override fun setVolume(volume: Int): Int = volume.also { calls += "set_volume $it" }
        override fun screen(on: Boolean, done: (Boolean?) -> Unit) {
            calls += "screen $on"
            repeat(answers) { done(screenAnswer(on)) }
        }
        var uploading = false
        override fun logsStart(maxSeconds: Int, maxBytes: Int) { calls += "logs_start $maxSeconds $maxBytes" }
        override fun logsStop() { calls += "logs_stop" }
        override fun collectDiagnostics(): Boolean = (!uploading).also { calls += "collect_diagnostics" }
        override fun checkUpdate(): String = "checking".also { calls += "check_update" }
        override fun go(target: String, value: String?, done: (Handoff) -> Unit) {
            calls += "go $target $value"
            repeat(answers) { done(handoff) }
        }
        override fun remote(by: String?, active: Boolean) { calls += "remote $by $active" }
        override fun mirrorStart(fps: Int, done: (Handoff) -> Unit) {
            calls += "mirror_start $fps"
            repeat(answers) { done(handoff) }
        }
        override fun mirrorStop() { calls += "mirror_stop" }
    }

    private val box = FakeBox()
    private var clock = 1_000L
    private val dispatcher = ControlDispatcher(box, now = { clock }, newId = { ACK_ID })

    private fun command(name: String, args: String = "{}", id: String = cmd) =
        """{"v":1,"type":"command","id":"$id","payload":{"name":"$name","args":$args}}"""

    private fun send(text: String): List<ControlDispatcher.Ack> =
        ArrayList<ControlDispatcher.Ack>().also { acks -> assertTrue(text, dispatcher.dispatch(text) { acks += it }) }

    private fun one(text: String): ControlDispatcher.Ack = send(text).also { assertEquals(text, 1, it.size) }.single()

    private fun payload(ack: ControlDispatcher.Ack): JsonObject = Json.parseToJsonElement(ack.json).jsonObject["payload"]!!.jsonObject

    private fun result(ack: ControlDispatcher.Ack): JsonObject {
        assertEquals(ack.json, JsonPrimitive(true), payload(ack)["ok"])
        return payload(ack)["result"]!!.jsonObject
    }

    private fun errorCode(ack: ControlDispatcher.Ack): String {
        assertEquals(ack.json, JsonPrimitive(false), payload(ack)["ok"])
        val error = payload(ack)["error"]!!.jsonObject
        val message = (error["message"] as JsonPrimitive).content
        assertTrue(message, message.length in 1..120 && !message.contains("http") && !message.contains("olxd_"))
        return (error["code"] as JsonPrimitive).content
    }

    @Test
    fun pingAnswersAtOnceWithTheUptime() {
        val ack = one(command("ping"))
        assertEquals("""{"uptime_s":42}""", result(ack).toString())
        assertEquals(listOf("ping"), box.calls)
        assertEquals("ping", ack.name)
        assertTrue(ack.ok)
    }

    @Test
    fun bringToFrontOpensBob() {
        assertEquals("{}", result(one(command("bring_to_front"))).toString())
        assertEquals(listOf("bring_to_front"), box.calls)
    }

    @Test
    fun restartBobAcksFirstAndOnlyThenEndsBob() {
        val order = ArrayList<String>()
        val restarting = ControlDispatcher(object : ControlActions by box {
            override fun restartBob() { order += "restart" }
        }, now = { clock }, newId = { ACK_ID })
        restarting.dispatch(command("restart_bob")) { order += "ack ok=${it.ok}" }
        assertEquals(listOf("ack ok=true", "restart"), order)
    }

    @Test
    fun takeSelfieHandsTheServersIdToBobsScreen() {
        assertEquals("{}", result(one(command("take_selfie", """{"selfie_id":"$selfie"}"""))).toString())
        assertEquals(listOf("take_selfie $selfie"), box.calls)
        box.handoff = Handoff.BUSY
        assertEquals("busy", errorCode(one(command("take_selfie", """{"selfie_id":"$selfie"}"""))))
        box.handoff = Handoff.NOBODY
        assertEquals("failed", errorCode(one(command("take_selfie", """{"selfie_id":"$selfie"}"""))))
    }

    @Test
    fun setVolumeTakesBobsZeroToTenScaleAndSaysWhatItSet() {
        for (v in listOf(0, 4, 10)) assertEquals("""{"volume":$v}""", result(one(command("set_volume", """{"volume":$v}"""))).toString())
        assertEquals(listOf("set_volume 0", "set_volume 4", "set_volume 10"), box.calls)
    }

    @Test
    fun screenOffAndOnSayWhetherTheScreenIsOn() {
        assertEquals("""{"screen_on":false}""", result(one(command("screen", """{"on":false}"""))).toString())
        assertEquals("""{"screen_on":true}""", result(one(command("screen", """{"on":true}"""))).toString())
        assertEquals(listOf("screen false", "screen true"), box.calls)
        box.screenAnswer = { null }
        assertEquals("failed", errorCode(one(command("screen", """{"on":false}"""))))
    }

    @Test
    fun anUnknownCommandIsSaidSoAndNothingRuns() {
        for (text in listOf(command("dance"), command("PING"),
            """{"v":1,"type":"command","id":"$cmd","payload":{"args":{}}}""",
            """{"v":1,"type":"command","id":"$cmd","payload":{"name":7,"args":{}}}""")) {
            val ack = one(text)
            assertEquals(text, "unknown_command", errorCode(ack))
            assertEquals("unknown", ack.name)
        }
        assertEquals(emptyList<String>(), box.calls)
    }

    @Test
    fun badArgsAreSaidSoAndNothingRuns() {
        val bad = listOf(
            command("ping", """{"x":1}"""),
            command("bring_to_front", """{"now":true}"""),
            command("restart_bob", "[]"),
            command("set_volume", """{"volume":11}"""),
            command("set_volume", """{"volume":-1}"""),
            command("set_volume", """{"volume":4.5}"""),
            command("set_volume", """{"volume":"4"}"""),
            command("set_volume", """{"volume":null}"""),
            command("set_volume", "{}"),
            command("set_volume", """{"volume":4,"muted":false}"""),
            command("screen", """{"on":"true"}"""),
            command("screen", """{"on":1}"""),
            command("screen", "{}"),
            command("take_selfie", "{}"),
            command("take_selfie", """{"selfie_id":"selfie_0123456789ABCDEF0123"}"""),
            command("take_selfie", """{"selfie_id":"selfie_0123"}"""),
            command("take_selfie", """{"selfie_id":"$selfie/../x"}"""),
            command("take_selfie", """{"selfie_id":"$selfie","countdown_s":3}"""),
            """{"v":1,"type":"command","id":"$cmd","payload":{"name":"ping"}}""",
            """{"v":1,"type":"command","id":"$cmd","payload":{"name":"ping","args":{},"extra":1}}""",
        )
        for (text in bad) {
            val ack = one(text)
            assertEquals(text, "invalid_args", errorCode(ack))
            assertTrue(text, ack.name in NAMES)
        }
        assertEquals(emptyList<String>(), box.calls)
    }

    @Test
    fun everyAckEchoesTheCommandId() {
        val other = "cmd_ffffffffffffffffffff"
        for (text in listOf(command("ping", id = other), command("dance", id = other), command("set_volume", """{"volume":99}""", id = other))) {
            assertEquals(text, JsonPrimitive(other), payload(one(text))["command_id"])
        }
    }

    @Test
    fun whatIsNotACommandGetsNoAck() {
        for (text in listOf("not json", """{"v":1,"type":"hello","id":"$cmd","payload":{}}""", command("ping", id = "cmd_1"))) {
            val acks = ArrayList<ControlDispatcher.Ack>()
            assertFalse(text, dispatcher.dispatch(text) { acks += it })
            assertEquals(text, 0, acks.size)
        }
        assertEquals(emptyList<String>(), box.calls)
    }

    @Test
    fun exactlyOneAckEvenWhenBobAnswersTwice() {
        box.answers = 2
        assertEquals(1, send(command("take_selfie", """{"selfie_id":"$selfie"}""")).size)
        assertEquals(1, send(command("screen", """{"on":true}""")).size)
    }

    @Test
    fun anActionThatFailsIsAFailedAck() {
        box.boom = true
        assertEquals("failed", errorCode(one(command("bring_to_front"))))
    }

    @Test
    fun theAckCarriesHowLongTheCommandTook() {
        var answer: ((Handoff) -> Unit)? = null
        val slow = ControlDispatcher(object : ControlActions by box {
            override fun takeSelfie(selfieId: String, done: (Handoff) -> Unit) { answer = done }
        }, now = { clock }, newId = { ACK_ID })
        val acks = ArrayList<ControlDispatcher.Ack>()
        slow.dispatch(command("take_selfie", """{"selfie_id":"$selfie"}""")) { acks += it }
        assertEquals(0, acks.size)
        clock += 1_234
        answer!!(Handoff.TAKEN)
        assertEquals(1_234L, acks.single().ms)
        assertEquals("take_selfie", acks.single().name)
    }

    @Test
    fun logsStartTakesTheContractsDefaultsAndRanges() {
        assertEquals("""{"streaming":true}""", result(one(command("logs_start"))).toString())
        assertEquals("""{"streaming":true}""", result(one(command("logs_start", """{"max_seconds":1,"max_bytes":1048576}"""))).toString())
        one(command("logs_start", """{"max_bytes":1024}"""))
        one(command("logs_start", """{"max_seconds":600}"""))
        assertEquals(listOf("logs_start 300 262144", "logs_start 1 1048576", "logs_start 300 1024", "logs_start 600 262144"), box.calls)
    }

    @Test
    fun logsStartWithBadCapsIsInvalidAndStartsNothing() {
        for (args in listOf("""{"max_seconds":0}""", """{"max_seconds":601}""", """{"max_seconds":"300"}""", """{"max_seconds":1.5}""",
            """{"max_seconds":null}""", """{"max_bytes":1023}""", """{"max_bytes":1048577}""", """{"max_bytes":true}""", """{"lines":10}""",
            """{"max_seconds":300,"max_bytes":262144,"extra":1}""")) {
            assertEquals(args, "invalid_args", errorCode(one(command("logs_start", args))))
        }
        assertEquals(emptyList<String>(), box.calls)
    }

    @Test
    fun logsStopAcksFirstThenStops() {
        val order = ArrayList<String>()
        val stopping = ControlDispatcher(object : ControlActions by box {
            override fun logsStop() { order += "stop" }
        }, now = { clock }, newId = { ACK_ID })
        stopping.dispatch(command("logs_stop")) { order += "ack ${payload(it)["result"]}" }
        assertEquals(listOf("ack {\"streaming\":false}", "stop"), order)
        assertEquals("invalid_args", errorCode(one(command("logs_stop", """{"now":true}"""))))
    }

    @Test
    fun collectDiagnosticsAcksWhenTheUploadStartedAndIsBusyWhileOneRuns() {
        assertEquals("{}", result(one(command("collect_diagnostics"))).toString())
        box.uploading = true
        assertEquals("busy", errorCode(one(command("collect_diagnostics"))))
        assertEquals("invalid_args", errorCode(one(command("collect_diagnostics", """{"x":1}"""))))
        assertEquals(listOf("collect_diagnostics", "collect_diagnostics"), box.calls)
    }

    @Test
    fun checkUpdateSaysTheStateAfterTheCheckStarted() {
        assertEquals("""{"state":"checking"}""", result(one(command("check_update"))).toString())
        assertEquals("invalid_args", errorCode(one(command("check_update", """{"force":true}"""))))
        assertEquals(listOf("check_update"), box.calls)
    }

    /** The box's acks for the contract's commands: src/test/resources/control/ack-*.json (UPDATE_WIRE_FIXTURES=1 writes them). */
    @Test
    fun committedAckFixturesMatchWhatTheBoxSends() {
        for (name in NAMES) matchFixture("ack-ok-$name", one(fixture("command-$name")).json)
        matchFixture("ack-error-unknown", one(command("dance")).json)
        matchFixture("ack-error-invalid", one(command("set_volume", """{"volume":11}""")).json)
    }

    @Test
    fun goHandsTheTargetToBobsScreenAndAcksOnce() {
        box.answers = 2
        assertEquals(JsonObject(emptyMap()), result(one(command("go", """{"target":"home"}"""))))
        assertEquals(JsonObject(emptyMap()), result(one(command("go", """{"target":"qs:volume","value":"4"}"""))))
        assertEquals(listOf("go home null", "go qs:volume 4"), box.calls)
    }

    @Test
    fun goToATargetOrValueTheBoxDoesNotHaveIsAnErrorAck() {
        for (args in listOf("""{"target":"app:nope"}""", """{"target":"qs:volume","value":"99"}""", """{"target":"privacy","value":"maybe"}""",
            """{"target":"home","extra":1}""", """{}""", """{"target":7}""")) {
            assertEquals(args, "invalid_args", errorCode(one(command("go", args))))
        }
        assertTrue(box.calls.isEmpty())
    }

    /** A tap-only target is never named on the wire (no phrase, not in ui_catalog), so a remote go to it is an error. */
    @Test
    fun goToATapOnlyTargetIsAnErrorAck() {
        for (target in listOf(Catalog.PORTAL, WorldClocks.TARGET, Catalog.PHOTO_DELETE, FamilyBoard.DELETE, Catalog.BEDTIME, Catalog.WAKE)) {
            assertEquals(target, "invalid_args", errorCode(one(command("go", """{"target":"$target"}"""))))
        }
        assertTrue(box.calls.isEmpty())
    }

    @Test
    fun goThatNobodyTookFails() {
        box.handoff = Handoff.NOBODY
        assertEquals("failed", errorCode(one(command("go", """{"target":"back"}"""))))
    }

    /** Security review F3: a go the box refuses (a guest's lock, an app not on this box) acks an error, never ok. */
    @Test
    fun goTheBoxRefusedFails() {
        box.handoff = Handoff.REFUSED
        assertEquals("failed", errorCode(one(command("go", """{"target":"app:settings"}"""))))
    }

    /** Row 15.4: someone controls the box from afar; the box shows who and acks once, empty. */
    @Test
    fun remoteHandsWhoToBobsScreenAndAcksOnce() {
        assertEquals(JsonObject(emptyMap()), result(one(command("remote", """{"by":"  Sam  ","active":true}"""))))
        assertEquals(JsonObject(emptyMap()), result(one(command("remote", """{"active":false}"""))))
        assertEquals(listOf("remote Sam true", "remote null false"), box.calls)
    }

    /** A name the box cannot show safely (blank, too long, a control character) is shown as "Someone", never dropped. */
    @Test
    fun remoteWithABadNameShowsSomeone() {
        for (by in listOf("\"\"", "\"   \"", "\"${"x".repeat(41)}\"", "\"Sa\u0007m\"", "\"Sa\nm\"", "7",
            // Server parity: an email address and Unicode format characters (zero-width, bidi override, a supplementary one).
            "\"sam@example.com\"", "\"Sa​m\"", "\"Sa‮m\"", "\"𝅳Sam\"")) {
            assertEquals(by, JsonObject(emptyMap()), result(one(command("remote", """{"by":$by,"active":true}"""))))
        }
        assertEquals(List(10) { "remote Someone true" }, box.calls)
    }

    @Test
    fun remoteWithoutAnActiveFlagIsAnErrorAck() {
        for (args in listOf("{}", """{"by":"Sam"}""", """{"active":"yes"}""", """{"active":true,"extra":1}""")) {
            assertEquals(args, "invalid_args", errorCode(one(command("remote", args))))
        }
        assertTrue(box.calls.isEmpty())
    }

    /** Row 15.2: the live mirror starts at the requested fps and acks an empty result once the screen took it. */
    @Test
    fun mirrorStartHandsTheFpsToBobsScreenAndAcksOnce() {
        box.answers = 2
        for (fps in 1..5) assertEquals(JsonObject(emptyMap()), result(one(command("mirror_start", """{"fps":$fps}"""))))
        assertEquals((1..5).map { "mirror_start $it" }, box.calls)
    }

    /** The ack waits for Bob's screen: an unaccepted start is no mirror at all (the server keeps no frame for it). */
    @Test
    fun mirrorStartAcksOnlyAfterBobsScreenTookIt() {
        var answer: ((Handoff) -> Unit)? = null
        val slow = ControlDispatcher(object : ControlActions by box {
            override fun mirrorStart(fps: Int, done: (Handoff) -> Unit) { answer = done }
        }, now = { clock }, newId = { ACK_ID })
        val acks = ArrayList<ControlDispatcher.Ack>()
        slow.dispatch(command("mirror_start", """{"fps":3}""")) { acks += it }
        assertEquals(0, acks.size)
        answer!!(Handoff.TAKEN)
        assertEquals(1, acks.size)
        assertEquals("{}", result(acks.single()).toString())
    }

    @Test
    fun mirrorStartWithBadFpsIsInvalidAndStartsNothing() {
        for (args in listOf("""{"fps":0}""", """{"fps":6}""", """{"fps":1.5}""", """{"fps":"2"}""", """{"fps":null}""",
            """{}""", """{"fps":2,"extra":1}""")) {
            assertEquals(args, "invalid_args", errorCode(one(command("mirror_start", args))))
        }
        assertTrue(box.calls.isEmpty())
    }

    @Test
    fun mirrorStartThatNobodyTookIsAFailedAck() {
        for (handoff in listOf(Handoff.NOBODY, Handoff.REFUSED)) {
            box.handoff = handoff
            assertEquals("failed", errorCode(one(command("mirror_start", """{"fps":2}"""))))
        }
        box.handoff = Handoff.BUSY
        assertEquals("busy", errorCode(one(command("mirror_start", """{"fps":2}"""))))
    }

    @Test
    fun mirrorStopAcksOnceEmptyAndAnyArgIsInvalid() {
        assertEquals(JsonObject(emptyMap()), result(one(command("mirror_stop"))))
        assertEquals(listOf("mirror_stop"), box.calls)
        for (args in listOf("""{"fps":2}""", """{"now":true}""")) {
            assertEquals(args, "invalid_args", errorCode(one(command("mirror_stop", args))))
        }
        assertEquals(listOf("mirror_stop"), box.calls)
    }
}
