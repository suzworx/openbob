package `fun`.openbob.box

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Test

/** The live mirror's frame upload (row 15.2): POST /v2/device/mirror/frame on the device socket's origin, JPEG, capped. */
class MirrorUploadTest {
    private val url = MirrorUpload.url("wss://api.heybob.xyz/v2/cardputer")

    @Test
    fun theUploadGoesToTheSocketsOriginOverHttp() {
        assertEquals("https://api.heybob.xyz/v2/device/mirror/frame", url)
        assertEquals("http://192.0.2.20:7444/v2/device/mirror/frame", MirrorUpload.url("ws://192.0.2.20:7444/v2/cardputer"))
        assertEquals("https://dev.example.test:8443/v2/device/mirror/frame",
            MirrorUpload.url("wss://dev.example.test:8443/v2/cardputer?x=1#y"))
    }

    @Test
    fun aFrameGoesAsJpegWithTheDeviceBearer() {
        var seen: Request? = null
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            seen = chain.request()
            answer(chain.request(), 201, """{"ok":true}""")
        }.build()
        assertEquals(201, MirrorUpload.post(client, url, "token", ByteArray(10)))
        assertEquals("POST", seen!!.method)
        assertEquals("Bearer token", seen!!.header("Authorization"))
        assertEquals("image/jpeg", seen!!.body?.contentType().toString())
    }

    @Test
    fun aRefusedFrameIsItsStatusAndADeadAnswerIsNoAnswer() {
        val refused = OkHttpClient.Builder().addInterceptor { chain -> answer(chain.request(), 409, """{"error":{"code":"not_mirroring"}}""") }.build()
        assertEquals(409, MirrorUpload.post(refused, url, "token", ByteArray(10)))
        var calls = 0
        val down = OkHttpClient.Builder().addInterceptor { calls++; throw java.io.IOException("down") }.build()
        assertEquals(0, MirrorUpload.post(down, url, "token", ByteArray(10)))
        assertEquals(2, calls) // no answer is retried once, like the selfie
    }

    /** The route refuses a body over 1 MiB with 413: the box never sends one, not even by accident. */
    @Test
    fun aFrameOverOneMebibyteIsNeverPosted() {
        var calls = 0
        val client = OkHttpClient.Builder().addInterceptor { calls++; answer(it.request(), 201, """{"ok":true}""") }.build()
        assertEquals(0, MirrorUpload.post(client, url, "token", ByteArray(MirrorUpload.MAX_BYTES + 1)))
        assertEquals(0, calls)
        assertEquals(1_048_576, MirrorUpload.MAX_BYTES)
        assertEquals(MirrorPolicy.MAX_BYTES, MirrorUpload.MAX_BYTES)
    }

    private fun answer(request: Request, code: Int, body: String): Response =
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("x").body(body.toResponseBody()).build()
}
