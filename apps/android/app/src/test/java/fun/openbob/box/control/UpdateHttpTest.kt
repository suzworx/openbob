package `fun`.openbob.box.control

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException

class UpdateHttpTest {
    @get:Rule val tmp = TemporaryFolder()

    private val requests = ArrayList<Request>()

    private fun client(code: Int, body: ByteArray = ByteArray(0), caps: String? = null) = OkHttpClient.Builder().addInterceptor(Interceptor { chain ->
        requests += chain.request()
        val response = Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("x").body(body.toResponseBody())
        if (caps != null) response.header(ControlCodec.CAPS_HEADER, caps)
        response.build()
    }).build()

    @Test
    fun theCheckAsksTheSocketsOriginWithTheInstalledVersionAndTheDeviceToken() {
        val http = UpdateHttp(client(200, """{"version_code":4}""".toByteArray()), "wss://api.heybob.xyz/v2/cardputer") { "olxd_tok" }
        assertEquals(CheckAnswer(200, """{"version_code":4}"""), http.check(3))
        val r = requests.single()
        assertEquals("GET", r.method)
        assertEquals("https://api.heybob.xyz/v2/app/android?version_code=3", r.url.toString())
        assertEquals("Bearer olxd_tok", r.header("Authorization"))
        assertEquals(CheckAnswer(204), UpdateHttp(client(204), "ws://192.0.2.20:7444/v2/cardputer") { "t" }.check(7))
        assertEquals("http://192.0.2.20:7444/v2/app/android?version_code=7", requests.last().url.toString())
    }

    /** The caps header rides on every answer, the 503 that says the release source is not set up included. */
    @Test
    fun theCheckCarriesTheServersControlCaps() {
        val advertised = UpdateHttp(client(503, caps = " update_unavailable , future "), "wss://api.heybob.xyz/v2/cardputer") { "olxd_tok" }
        assertEquals(CheckAnswer(503, "", setOf("update_unavailable", "future")), advertised.check(3))
        val older = UpdateHttp(client(503), "wss://api.heybob.xyz/v2/cardputer") { "t" }
        assertEquals(CheckAnswer(503), older.check(3))
    }

    @Test(expected = IOException::class)
    fun noTokenIsNoCheck() {
        UpdateHttp(client(200), "wss://api.heybob.xyz/v2/cardputer") { null }.check(3)
    }

    @Test
    fun theDownloadStreamsToTheFileWithoutTheDeviceToken() {
        val apk = ByteArray(100_000) { (it % 251).toByte() }
        val to = tmp.newFile("bob.apk")
        val progress = ArrayList<Long>()
        val n = UpdateHttp(client(200, apk), "wss://api.heybob.xyz/v2/cardputer") { "olxd_tok" }
            .download("https://storage.test/apk?token=signed", to, apk.size.toLong()) { progress += it }
        assertEquals(apk.size.toLong(), n)
        assertTrue(to.readBytes().contentEquals(apk))
        assertNull(requests.single().header("Authorization"))
        assertEquals(apk.size.toLong(), progress.last())
        assertEquals(progress, progress.sorted())
    }

    @Test
    fun aDownloadStopsOnceItPassesTheExpectedSize() {
        val to = tmp.newFile("bob.apk")
        val n = UpdateHttp(client(200, ByteArray(500_000)), "wss://api.heybob.xyz/v2/cardputer") { "t" }.download("https://s.test/a", to, 1_000) { }
        assertTrue(n in 1_001..200_000)
        assertFalse(to.length() > 200_000)
    }

    @Test(expected = IOException::class)
    fun aDownloadThatIsNotOkThrows() {
        UpdateHttp(client(403), "wss://api.heybob.xyz/v2/cardputer") { "t" }.download("https://s.test/a", tmp.newFile("x"), 10) { }
    }
}
