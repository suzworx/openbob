package `fun`.openbob.box

import `fun`.openbob.box.net.DeviceHttp
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The live mirror's way to the server (row 15.2): POST /v2/device/mirror/frame on the device socket's origin,
 * authenticated by the same device bearer, at most [MAX_BYTES] of JPEG. A frame is never stored, journaled or logged:
 * only a refused upload leaves a line on the server, with its status and reason.
 */
object MirrorUpload {
    /** The route's own cap (mirror-http.ts MIRROR_FRAME_MAX_BYTES): the box's encoder keeps every frame under it. */
    const val MAX_BYTES = MirrorPolicy.MAX_BYTES
    private val JPEG = "image/jpeg".toMediaType()

    /** wss://host[:port]/v2/cardputer -> https://host[:port]/v2/device/mirror/frame (ws -> http). */
    fun url(serverUrl: String): String = DeviceHttp.url(serverUrl, "/v2/device/mirror/frame").toString()

    /**
     * Blocking: the HTTP status, 0 when no answer came ([DeviceHttp.post]: one retry, never throws). An over-cap frame
     * is never posted (0): the route would refuse it with 413 and the box's own encoder must not produce one.
     */
    fun post(client: OkHttpClient, url: String, token: String, jpeg: ByteArray): Int {
        if (jpeg.size > MAX_BYTES) return 0
        return DeviceHttp.post(client, url, token, jpeg.toRequestBody(JPEG), "mirror frame")
    }
}
