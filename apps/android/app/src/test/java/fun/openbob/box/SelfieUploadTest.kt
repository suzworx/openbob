package `fun`.openbob.box

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class SelfieUploadTest {
    private val id = "selfie_0123456789abcdef0123"

    @Test
    fun theUploadGoesToTheSocketsOriginOverHttp() {
        assertEquals("https://api.heybob.xyz/v2/device/selfie/$id", SelfieUpload.url("wss://api.heybob.xyz/v2/cardputer", id))
        assertEquals("http://192.0.2.20:7444/v2/device/selfie/$id", SelfieUpload.url("ws://192.0.2.20:7444/v2/cardputer", id))
        assertEquals("https://dev.example.test:8443/v2/device/selfie/$id", SelfieUpload.url("wss://dev.example.test:8443/v2/cardputer?x=1", id))
    }

    @Test
    fun aPhotoThatFitsGoesAsItIs() {
        val jpeg = ByteArray(SelfieUpload.MAX_BYTES)
        assertSame(jpeg, SelfieUpload.fit(jpeg) { _, _ -> error("re-encoded a photo that fits") })
    }

    @Test
    fun aPhotoOverOneMebibyteIsReencodedSmallerUntilItFits() {
        assertEquals(1_048_576, SelfieUpload.MAX_BYTES)
        val tried = ArrayList<Pair<Int, Float>>()
        val fitted = SelfieUpload.fit(ByteArray(SelfieUpload.MAX_BYTES + 1)) { quality, scale ->
            tried += quality to scale
            ByteArray(if (tried.size < 3) SelfieUpload.MAX_BYTES + 1 else 500_000)
        }
        assertEquals(500_000, fitted!!.size)
        assertEquals(3, tried.size)
        // Each try is smaller than the last: lower quality first, then fewer pixels.
        assertEquals(tried.sortedWith(compareByDescending<Pair<Int, Float>> { it.second }.thenByDescending { it.first }), tried)
    }

    @Test
    fun aPhotoThatMustBeTurnedIsAlwaysReencoded() {
        var calls = 0
        val fitted = SelfieUpload.fit(null) { _, _ -> calls++; ByteArray(200_000) }
        assertEquals(1, calls)
        assertEquals(200_000, fitted!!.size)
    }

    /** The upload runs on a bare thread in Bob's HOME process: anything it throws must come back as "no answer". */
    @Test
    fun anUploadThatThrowsReturnsNoAnswerInsteadOfCrashingBob() {
        var calls = 0
        val client = OkHttpClient.Builder().addInterceptor { calls++; throw IllegalStateException("boom") }.build()
        assertEquals(0, SelfieUpload.post(client, SelfieUpload.url("wss://api.heybob.xyz/v2/cardputer", id), "token", ByteArray(10)))
        assertEquals(2, calls) // no answer is retried once, like a dropped connection
    }

    @Test
    fun nothingIsSentWhenNoTryFits() {
        assertEquals(null, SelfieUpload.fit(ByteArray(SelfieUpload.MAX_BYTES + 1)) { _, _ -> ByteArray(SelfieUpload.MAX_BYTES + 1) })
    }

    /** The Camera app's own shot: a selfie id minted by the server for the box, then the same upload (row 39.2). */
    @Test
    fun theCameraMintsItsSelfieIdAtTheUploadsRootAndReadsItBack() {
        assertEquals("https://api.heybob.xyz/v2/device/selfie", SelfieUpload.mintUrl("wss://api.heybob.xyz/v2/cardputer"))
        var seen: Request? = null
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            seen = chain.request()
            answer(chain.request(), 201, """{"selfie_id":"$id"}""")
        }.build()
        assertEquals(id, SelfieUpload.mint(client, SelfieUpload.mintUrl("wss://api.heybob.xyz/v2/cardputer"), "token"))
        assertEquals("POST", seen!!.method)
        assertEquals("Bearer token", seen!!.header("Authorization"))
    }

    @Test
    fun noChatOrNoAnswerMintsNothingAndNeverThrows() {
        val refused = OkHttpClient.Builder().addInterceptor { chain -> answer(chain.request(), 409, """{"error":{"code":"no_private_chat"}}""") }.build()
        assertEquals(null, SelfieUpload.mint(refused, "https://api.heybob.xyz/v2/device/selfie", "token"))
        val odd = OkHttpClient.Builder().addInterceptor { chain -> answer(chain.request(), 201, "not json") }.build()
        assertEquals(null, SelfieUpload.mint(odd, "https://api.heybob.xyz/v2/device/selfie", "token"))
        val down = OkHttpClient.Builder().addInterceptor { throw java.io.IOException("down") }.build()
        assertEquals(null, SelfieUpload.mint(down, "https://api.heybob.xyz/v2/device/selfie", "token"))
    }

    private fun answer(request: Request, code: Int, body: String): Response =
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("x").body(body.toResponseBody()).build()
}
