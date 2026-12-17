package `fun`.openbob.box.control

import `fun`.openbob.box.control.ControlCodecTest.Companion.SAMPLE
import `fun`.openbob.box.control.ControlCodecTest.Companion.matchFixture
import `fun`.openbob.box.net.DeviceHttp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DiagnosticsTest {
    private val at = 1_795_732_303_000L
    private val crash = CrashItem("2026-11-26T22:31:43.000Z", "ui", "IllegalStateException", "fun.openbob.box.BoxController.dispatch:240")

    private fun obj(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject
    private fun logs(text: String): List<String> = obj(text)["logs"]!!.jsonArray.map { (it as JsonPrimitive).content }

    @Test
    fun theBundleCarriesTheContractKeysAndTheStatusPayload() {
        val text = Diagnostics.bundle(at, SAMPLE, listOf(crash), listOf("11-26 22:31:43.316 I/BobBox  ( 4242): control connected"))
        val o = obj(text)
        assertEquals(listOf("created_at", "app_version", "version_code", "status", "crashes", "logs"), o.keys.toList())
        assertEquals(JsonPrimitive("2026-11-26T22:31:43.000Z"), o["created_at"])
        assertEquals(JsonPrimitive("0.1.0"), o["app_version"])
        assertEquals(JsonPrimitive(1), o["version_code"])
        assertEquals(obj(ControlCodec.status(SAMPLE))["payload"], o["status"])
        assertEquals(listOf("at", "process", "exception", "frame"), o["crashes"]!!.jsonArray.single().jsonObject.keys.toList())
    }

    @Test
    fun logsAreRedactedAndOnlyTheLast4000Go() {
        val lines = (0 until 4_500).map { "line $it to wss://api.heybob.xyz/v2/cardputer for someone@example.com" }
        val sent = logs(Diagnostics.bundle(at, SAMPLE, emptyList(), lines))
        assertEquals(4_000, sent.size)
        assertEquals("line 500 to [redacted] for [redacted]", sent.first())
        assertEquals("line 4499 to [redacted] for [redacted]", sent.last())
    }

    @Test
    fun theBundleStaysUnderTwoMebibytesDroppingTheOldestLines() {
        val lines = (0 until 4_000).map { "$it ".padEnd(512, 'é') }
        val text = Diagnostics.bundle(at, SAMPLE, List(10) { crash }, lines)
        assertTrue(text.toByteArray().size <= Diagnostics.MAX_BYTES)
        val sent = logs(text)
        assertTrue(sent.size in 1 until 4_000)
        assertTrue(sent.last().startsWith("3999 "))
        assertEquals(lines.takeLast(sent.size).map(Redact::line), sent)
    }

    @Test
    fun theBundleGoesToTheSocketsOriginOverHttp() {
        assertEquals("https://api.heybob.xyz/v2/device/diagnostics", Diagnostics.url("wss://api.heybob.xyz/v2/cardputer"))
        assertEquals("http://192.0.2.20:7444/v2/device/diagnostics", Diagnostics.url("ws://192.0.2.20:7444/v2/cardputer?x=1"))
    }

    @Test
    fun thePostCarriesTheDeviceTokenAndJson() {
        var seen: Request? = null
        var body = ""
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            seen = chain.request()
            body = Buffer().also { chain.request().body!!.writeTo(it) }.readUtf8()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(201).message("Created")
                .body("""{"ok":true}""".toResponseBody()).build()
        }.build()
        val json = Diagnostics.bundle(at, SAMPLE, emptyList(), emptyList())
        assertEquals(201, DeviceHttp.post(client, Diagnostics.url("wss://api.heybob.xyz/v2/cardputer"), "olxd_tok", DeviceHttp.json(json), "diagnostics"))
        assertEquals("POST", seen!!.method)
        assertEquals("Bearer olxd_tok", seen!!.header("Authorization"))
        assertEquals("application/json; charset=utf-8", seen!!.body!!.contentType().toString())
        assertEquals(json, body)
    }

    @Test
    fun aPostThatThrowsIsNoAnswerAndNeverACrash() {
        val client = OkHttpClient.Builder().addInterceptor { throw IllegalStateException("boom") }.build()
        assertEquals(0, DeviceHttp.post(client, Diagnostics.url("wss://api.heybob.xyz/v2/cardputer"), "t", DeviceHttp.json("{}"), "diagnostics"))
    }

    /** The box's bundle: src/test/resources/control/diagnostics.json (UPDATE_WIRE_FIXTURES=1 writes it). */
    @Test
    fun committedDiagnosticsFixtureMatchesWhatTheBoxSends() {
        val text = Diagnostics.bundle(at, SAMPLE, listOf(crash), listOf("11-26 22:31:43.316 I/BobBox  ( 4242): control connected",
            "11-26 22:31:44.020 W/BobBox  ( 4242): socket failed status=0 url=wss://api.heybob.xyz/v2/cardputer"))
        assertFalse(text.contains("wss://"))
        matchFixture("diagnostics", text)
    }
}
