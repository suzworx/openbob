package `fun`.openbob.box.control

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The control channel's wire (docs: the control contract). The box's messages are written to
 * src/test/resources/control/ with UPDATE_WIRE_FIXTURES=1; the api contract test parses each with the server's schemas.
 * The command-<name>.json fixtures there are written by hand from the contract.
 */
class ControlCodecTest {
    companion object {
        const val STATUS_ID = "st_0123456789abcdef0123"
        const val ACK_ID = "ak_0123456789abcdef0123"
        val NAMES = listOf("ping", "bring_to_front", "restart_bob", "take_selfie", "set_volume", "screen",
            "logs_start", "logs_stop", "collect_diagnostics", "check_update", "go", "remote", "mirror_start", "mirror_stop")
        const val UPDATE_ID = "up_0123456789abcdef0123"
        const val CRASHES_ID = "cr_0123456789abcdef0123"

        /** The contract's example update. */
        val READY = UpdateState(UpdatePhase.READY, current = 3, targetCode = 4, targetName = "0.2.0", progress = 100)
        val FAILED = UpdateState(UpdatePhase.FAILED, current = 3, targetCode = 4, targetName = "0.2.0",
            error = UpdateError("download_failed", "Bob could not download the update"))

        /** The contract's example status. */
        val SAMPLE = BoxStatus(appVersion = "0.1.0", versionCode = 1, bobInFront = true, screenOn = true, volume = 4,
            batteryPercent = 100, charging = true, mic = true, camera = false, rssiDbm = -55, wifiLevel = 3)

        /** Off Wi-Fi, no battery reading, Bob blanked and behind another app. */
        val NULLS = BoxStatus(appVersion = "0.1.0", versionCode = 1, bobInFront = false, screenOn = false, volume = 0,
            batteryPercent = null, charging = null, mic = false, camera = false, rssiDbm = null, wifiLevel = null)

        val dir = File("src/test/resources/control")

        fun fixture(name: String): String = File(dir, "$name.json").readText().trim()

        /** Compares with the committed fixture, or writes it with UPDATE_WIRE_FIXTURES=1. */
        fun matchFixture(name: String, text: String) {
            val file = File(dir, "$name.json")
            if (System.getenv("UPDATE_WIRE_FIXTURES") == "1") {
                dir.mkdirs()
                file.writeText(text + "\n")
            }
            assertTrue("missing fixture $name; run with UPDATE_WIRE_FIXTURES=1", file.exists())
            assertEquals(name, Json.parseToJsonElement(file.readText()), Json.parseToJsonElement(text))
        }
    }

    private fun obj(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject
    private fun payload(text: String): JsonObject = obj(text)["payload"]!!.jsonObject

    @Test
    fun theControlSocketIsOnTheVoiceSocketsOrigin() {
        assertEquals("wss://api.heybob.xyz/v2/device/control", ControlCodec.url("wss://api.heybob.xyz/v2/cardputer"))
        assertEquals("ws://192.0.2.20:7444/v2/device/control", ControlCodec.url("ws://192.0.2.20:7444/v2/cardputer"))
        assertEquals("wss://dev.example.test:8443/v2/device/control", ControlCodec.url("wss://dev.example.test:8443/v2/cardputer?x=1#y"))
    }

    @Test
    fun statusCarriesTheContractKeysInOrder() {
        val text = ControlCodec.status(SAMPLE, STATUS_ID)
        assertEquals(listOf("v", "type", "id", "payload"), obj(text).keys.toList())
        assertEquals(JsonPrimitive("status"), obj(text)["type"])
        val p = payload(text)
        assertEquals(listOf("app_version", "version_code", "bob_in_front", "screen_on", "volume", "battery", "permissions", "wifi"), p.keys.toList())
        assertEquals(listOf("percent", "charging"), p["battery"]!!.jsonObject.keys.toList())
        assertEquals(listOf("mic", "camera"), p["permissions"]!!.jsonObject.keys.toList())
        assertEquals(listOf("rssi_dbm", "level"), p["wifi"]!!.jsonObject.keys.toList())
    }

    @Test
    fun statusRoundTripsEveryField() {
        val p = payload(ControlCodec.status(SAMPLE, STATUS_ID))
        val back = BoxStatus(
            appVersion = (p["app_version"] as JsonPrimitive).content,
            versionCode = (p["version_code"] as JsonPrimitive).content.toInt(),
            bobInFront = (p["bob_in_front"] as JsonPrimitive).content.toBoolean(),
            screenOn = (p["screen_on"] as JsonPrimitive).content.toBoolean(),
            volume = (p["volume"] as JsonPrimitive).content.toInt(),
            batteryPercent = (p["battery"]!!.jsonObject["percent"] as JsonPrimitive).content.toIntOrNull(),
            charging = (p["battery"]!!.jsonObject["charging"] as JsonPrimitive).content.toBooleanStrictOrNull(),
            mic = (p["permissions"]!!.jsonObject["mic"] as JsonPrimitive).content == "granted",
            camera = (p["permissions"]!!.jsonObject["camera"] as JsonPrimitive).content == "granted",
            rssiDbm = (p["wifi"]!!.jsonObject["rssi_dbm"] as JsonPrimitive).content.toIntOrNull(),
            wifiLevel = (p["wifi"]!!.jsonObject["level"] as JsonPrimitive).content.toIntOrNull(),
        )
        assertEquals(SAMPLE, back)
        assertEquals(JsonPrimitive("granted"), p["permissions"]!!.jsonObject["mic"])
        assertEquals(JsonPrimitive("denied"), p["permissions"]!!.jsonObject["camera"])
    }

    @Test
    fun unknownReadingsGoUpAsNullAndEveryNumberStaysInItsRange() {
        val nulls = payload(ControlCodec.status(NULLS, STATUS_ID))
        assertEquals(JsonNull, nulls["battery"]!!.jsonObject["percent"])
        assertEquals(JsonNull, nulls["battery"]!!.jsonObject["charging"])
        assertEquals(JsonNull, nulls["wifi"]!!.jsonObject["rssi_dbm"])
        assertEquals(JsonNull, nulls["wifi"]!!.jsonObject["level"])
        val wild = payload(ControlCodec.status(SAMPLE.copy(appVersion = "x".repeat(40), versionCode = -3, volume = 14,
            batteryPercent = 140, rssiDbm = -200, wifiLevel = 9), STATUS_ID))
        assertEquals(32, (wild["app_version"] as JsonPrimitive).content.length)
        assertEquals(JsonPrimitive(0), wild["version_code"])
        assertEquals(JsonPrimitive(10), wild["volume"])
        assertEquals(JsonPrimitive(100), wild["battery"]!!.jsonObject["percent"])
        assertEquals(JsonPrimitive(-127), wild["wifi"]!!.jsonObject["rssi_dbm"])
        assertEquals(JsonPrimitive(4), wild["wifi"]!!.jsonObject["level"])
    }

    @Test
    fun acksEchoTheCommandIdWithAResultOrAnError() {
        val ok = ControlCodec.ackOk("cmd_0123456789abcdef0123", buildJsonObject { put("uptime_s", 42) }, ACK_ID)
        assertEquals(listOf("v", "type", "id", "payload"), obj(ok).keys.toList())
        assertEquals(JsonPrimitive("ack"), obj(ok)["type"])
        assertEquals(JsonPrimitive(ACK_ID), obj(ok)["id"])
        assertEquals(listOf("command_id", "ok", "result"), payload(ok).keys.toList())
        assertEquals(JsonPrimitive(true), payload(ok)["ok"])
        assertEquals(JsonPrimitive(42), payload(ok)["result"]!!.jsonObject["uptime_s"])
        val err = ControlCodec.ackError("cmd_0123456789abcdef0123", "unknown_command", "Bob does not know that command", ACK_ID)
        assertEquals(listOf("command_id", "ok", "error"), payload(err).keys.toList())
        assertEquals(JsonPrimitive(false), payload(err)["ok"])
        assertEquals(listOf("code", "message"), payload(err)["error"]!!.jsonObject.keys.toList())
    }

    @Test
    fun everyMessageIsAnEnvelopeUnderTheLimit() {
        val texts = listOf(ControlCodec.status(SAMPLE), ControlCodec.status(NULLS),
            ControlCodec.ackOk("cmd_0123456789abcdef0123", JsonObject(emptyMap())),
            ControlCodec.ackError("cmd_0123456789abcdef0123", "failed", "x".repeat(500)))
        for (text in texts) {
            assertEquals(JsonPrimitive(1), obj(text)["v"])
            assertTrue(text, (obj(text)["id"] as JsonPrimitive).content.matches(Regex("^[A-Za-z0-9_-]{1,64}$")))
            assertTrue(text, text.toByteArray().size <= ControlCodec.LIMIT_BYTES)
        }
        // An error message is at most 120 characters.
        val long = payload(texts.last())["error"]!!.jsonObject["message"] as JsonPrimitive
        assertEquals(120, long.content.length)
    }

    @Test
    fun parsesEveryCommandFixture() {
        for (name in NAMES) {
            val text = fixture("command-$name")
            val command = ControlCodec.parseCommand(text)!!
            assertEquals(name, (obj(text)["id"] as JsonPrimitive).content, command.id)
            assertEquals(name, payload(text), command.payload)
        }
    }

    @Test
    fun anythingButACommandEnvelopeIsNotACommand() {
        val good = """{"v":1,"type":"command","id":"cmd_0123456789abcdef0123","payload":{"name":"ping","args":{}}}"""
        assertEquals("cmd_0123456789abcdef0123", ControlCodec.parseCommand(good)?.id)
        for (bad in listOf("not json", "[]", """{"v":1,"type":"status","id":"cmd_0123456789abcdef0123","payload":{}}""",
            """{"v":2,"type":"command","id":"cmd_0123456789abcdef0123","payload":{}}""",
            """{"v":1,"type":"command","id":"cmd_0123","payload":{}}""",
            """{"v":1,"type":"command","id":"cmd_0123456789ABCDEF0123","payload":{}}""",
            """{"v":1,"type":"command","payload":{}}""",
            """{"v":1,"type":"command","id":"cmd_0123456789abcdef0123"}""",
            """{"v":1,"type":"command","id":"cmd_0123456789abcdef0123","payload":[]}""")) {
            assertNull(bad, ControlCodec.parseCommand(bad))
        }
    }

    @Test
    fun committedStatusFixturesMatchWhatTheBoxSends() {
        matchFixture("status", ControlCodec.status(SAMPLE, STATUS_ID))
        matchFixture("status-nulls", ControlCodec.status(NULLS, STATUS_ID))
    }

    @Test
    fun aLogFrameCarriesSeqLinesDoneAndAReasonOnlyAtTheEnd() {
        val batch = ControlCodec.log(3, listOf("a", "b"), done = false, id = "lg_0123456789abcdef0123")
        assertEquals(JsonPrimitive("log"), obj(batch)["type"])
        assertEquals(listOf("seq", "lines", "done"), payload(batch).keys.toList())
        assertEquals("""{"seq":3,"lines":["a","b"],"done":false}""", payload(batch).toString())
        val end = ControlCodec.log(4, emptyList(), done = true, reason = "bytes", id = "lg_0123456789abcdef0123")
        assertEquals("""{"seq":4,"lines":[],"done":true,"reason":"bytes"}""", payload(end).toString())
    }

    @Test
    fun crashesFitOneFrameEvenAtTenOfTheLongest() {
        val longest = CrashItem("2026-11-26T22:31:43.000Z", "control", "E".repeat(80), "fun.openbob.box." + "f".repeat(146))
        val text = ControlCodec.crashes(List(CrashLog.KEEP) { longest })
        assertTrue(text.toByteArray().size <= ControlCodec.LIMIT_BYTES)
        assertEquals(JsonPrimitive("crashes"), obj(text)["type"])
        assertEquals(listOf("items"), payload(text).keys.toList())
        assertEquals("""{"items":[]}""", payload(ControlCodec.crashes(emptyList())).toString())
    }

    @Test
    fun anUpdateCarriesTheContractKeysInOrderWithNullsForWhatIsUnknown() {
        val ready = payload(ControlCodec.update(READY, acceptsUnavailable = false, UPDATE_ID))
        assertEquals(listOf("state", "current_version_code", "target_version_code", "target_version_name", "progress", "error"), ready.keys.toList())
        assertEquals("""{"state":"ready","current_version_code":3,"target_version_code":4,"target_version_name":"0.2.0","progress":100,"error":null}""",
            ready.toString())
        val idle = payload(ControlCodec.update(UpdateState(UpdatePhase.IDLE, 3), acceptsUnavailable = false, UPDATE_ID))
        assertEquals("""{"state":"idle","current_version_code":3,"target_version_code":null,"target_version_name":null,"progress":null,"error":null}""",
            idle.toString())
        val failed = payload(ControlCodec.update(FAILED.copy(error = UpdateError("install_failed", "x".repeat(200))), false, UPDATE_ID))
        assertEquals(listOf("code", "message"), failed["error"]!!.jsonObject.keys.toList())
        assertEquals(120, (failed["error"]!!.jsonObject["message"] as JsonPrimitive).content.length)
        assertEquals(setOf("idle", "checking", "downloading", "ready", "installing", "installed", "failed", "unavailable"),
            UpdatePhase.entries.map { it.wire }.toSet())
    }

    /**
     * The phase a 503 (or a 5xx, or no answer) reports: "unavailable", never "idle". A server from before it (no cap)
     * would refuse that state and count a bad frame, so it is sent `failed` with the old `check_failed` code instead.
     */
    @Test
    fun anUnavailableCheckIsItsOwnPhaseOrAnOldServersFailedCheck() {
        val unavailable = UpdateState(UpdatePhase.UNAVAILABLE, 3)
        val current = payload(ControlCodec.update(unavailable, acceptsUnavailable = true, UPDATE_ID))
        assertEquals("""{"state":"unavailable","current_version_code":3,"target_version_code":null,"target_version_name":null,"progress":null,"error":null}""",
            current.toString())
        val oldServer = payload(ControlCodec.update(unavailable, acceptsUnavailable = false, UPDATE_ID))
        assertEquals(
            """{"state":"failed","current_version_code":3,"target_version_code":null,"target_version_name":null,"progress":null,"error":{"code":"check_failed","message":"Bob could not check for updates just now"}}""",
            oldServer.toString(),
        )
    }

    /**
     * Row 27.1: the post-install health rides `update` only for a server whose caps name it; an older server's strict
     * schema refuses an unknown key, so it goes without. The reason is a bounded code, never a crash message.
     */
    @Test
    fun updateHealthRidesOnlyOnAServerThatAcceptsIt() {
        val failed = UpdateState(UpdatePhase.INSTALLED, 4, 4, "0.1.4",
            health = UpdateHealth(HealthState.FAILED, HealthReason.CRASH))
        val body = payload(ControlCodec.update(failed, acceptsUnavailable = true, UPDATE_ID, acceptsHealth = true))
        assertEquals(listOf("state", "current_version_code", "target_version_code", "target_version_name", "progress", "error", "health"),
            body.keys.toList())
        assertEquals(
            """{"state":"installed","current_version_code":4,"target_version_code":4,"target_version_name":"0.1.4","progress":null,"error":null,"health":{"state":"failed","reason":"crash"}}""",
            body.toString(),
        )
        // No health run: null for a server that takes the key.
        val idle = payload(ControlCodec.update(UpdateState(UpdatePhase.IDLE, 4), true, UPDATE_ID, acceptsHealth = true))
        assertEquals(JsonNull, idle["health"])
        assertEquals(JsonNull, idle["health"])
        // An older server: no health key at all, with a health or without one.
        assertFalse(payload(ControlCodec.update(failed, true, UPDATE_ID)).containsKey("health"))
        assertFalse(payload(ControlCodec.update(UpdateState(UpdatePhase.IDLE, 4), true, UPDATE_ID)).containsKey("health"))
        assertEquals(setOf("checking", "ok", "failed"), HealthState.entries.map { it.wire }.toSet())
        assertEquals(setOf("welcome_timeout", "crash"), HealthReason.entries.map { it.wire }.toSet())
    }

    /** The box's crashes and update messages: src/test/resources/control/ (UPDATE_WIRE_FIXTURES=1 writes them). */
    @Test
    fun committedCrashAndUpdateFixturesMatchWhatTheBoxSends() {
        matchFixture("crashes", ControlCodec.crashes(listOf(
            CrashItem("2026-11-26T22:31:43.000Z", "ui", "IllegalStateException", "fun.openbob.box.BoxController.dispatch:240"),
            CrashItem("2026-11-25T08:02:11.512Z", "control", "NullPointerException", "")), CRASHES_ID))
        matchFixture("update-ready", ControlCodec.update(READY, acceptsUnavailable = false, UPDATE_ID))
        matchFixture("update-failed", ControlCodec.update(FAILED, acceptsUnavailable = false, UPDATE_ID))
        // U7: the release source is not set up, or the check could not run: never "up to date".
        matchFixture("update-unavailable", ControlCodec.update(UpdateState(UpdatePhase.UNAVAILABLE, 3), acceptsUnavailable = true, UPDATE_ID))
        // Row 27.1: the post-install health, on `update` (the server's caps say it takes the key).
        matchFixture("update-health", ControlCodec.update(UpdateState(UpdatePhase.INSTALLED, 4, 4, "0.1.4",
            health = UpdateHealth(HealthState.OK)), acceptsUnavailable = true, UPDATE_ID, acceptsHealth = true))
        // Row 15.4: the person at the box tapped Stop on the remote notice.
        matchFixture("remote-stop", ControlCodec.remoteStop("rs_0123456789abcdef0123"))
    }
}
