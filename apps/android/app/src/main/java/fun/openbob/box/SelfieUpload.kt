package `fun`.openbob.box

import android.util.Log
import `fun`.openbob.box.net.DeviceHttp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** The selfie's way to the chat: POST /v2/device/selfie/<id> on the device socket's origin, at most 1 MiB of JPEG. */
object SelfieUpload {
    const val MAX_BYTES = 1_048_576

    /** The re-encodes tried, best first, when a photo is too big or must be turned: (JPEG quality, scale). */
    private val TRIES = listOf(85 to 1f, 70 to 1f, 70 to 0.5f, 50 to 0.25f)
    private val JPEG = "image/jpeg".toMediaType()

    /** wss://host[:port]/v2/cardputer -> https://host[:port]/v2/device/selfie/<id> (ws -> http). */
    fun url(serverUrl: String, selfieId: String): String = DeviceHttp.url(serverUrl, "/v2/device/selfie/$selfieId").toString()

    /** [original] when it fits (null when it must be re-encoded anyway), else the first re-encode that does; null if none. */
    fun fit(original: ByteArray?, encode: (quality: Int, scale: Float) -> ByteArray): ByteArray? =
        (sequenceOf(original) + TRIES.asSequence().map { (quality, scale) -> encode(quality, scale) })
            .firstOrNull { it != null && it.size <= MAX_BYTES }

    /** The Camera app's own shot asks here for its selfie id: POST /v2/device/selfie (no id). */
    fun mintUrl(serverUrl: String): String = DeviceHttp.url(serverUrl, "/v2/device/selfie").toString()

    /**
     * Blocking: a selfie id the server minted for this box's own shot (its private chat), or null (no chat, no answer, an
     * odd body). Never throws: it runs on a bare thread in Bob's HOME process.
     */
    fun mint(client: OkHttpClient, url: String, token: String): String? = try {
        val request = Request.Builder().url(url).header("Authorization", "Bearer $token").post(ByteArray(0).toRequestBody()).build()
        client.newCall(request).execute().use { r ->
            if (r.code != 201) null
            else (Json.parseToJsonElement(r.body?.string().orEmpty()) as? JsonObject)?.get("selfie_id")?.jsonPrimitive?.contentOrNull
        }
    } catch (e: Exception) {
        Log.w("BobBox", "selfie mint failed error=${e.javaClass.simpleName}")
        null
    }

    /** Blocking: the HTTP status, 0 when no answer came ([DeviceHttp.post]: one retry, never throws). */
    fun post(client: OkHttpClient, url: String, token: String, jpeg: ByteArray): Int =
        DeviceHttp.post(client, url, token, jpeg.toRequestBody(JPEG), "selfie upload")
}
