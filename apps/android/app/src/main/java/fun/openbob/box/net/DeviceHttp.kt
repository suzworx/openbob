package `fun`.openbob.box.net

import android.util.Log
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/** The box's HTTP calls beside its sockets: the selfie, the diagnostics bundle, the update check and a timer's Stop. */
object DeviceHttp {
    private const val TAG = "BobBox"
    private val JSON = "application/json; charset=utf-8".toMediaType()

    /** wss://host[:port]/v2/cardputer -> https://host[:port][path] (ws -> http), no query or fragment. */
    fun url(serverUrl: String, path: String): HttpUrl =
        serverUrl.replaceFirst(Regex("^ws", RegexOption.IGNORE_CASE), "http").toHttpUrl().newBuilder()
            .encodedPath(path).query(null).fragment(null).build()

    fun json(text: String): RequestBody = text.toRequestBody(JSON)

    /**
     * Blocking POST with the device token: the HTTP status, 0 when no answer came. One retry, only when there was no
     * answer or a 5xx. Never throws: it runs on bare threads, in Bob's HOME process too, where anything thrown would
     * kill him. Logs [what] and the error class only.
     */
    fun post(client: OkHttpClient, url: String, token: String, body: RequestBody, what: String): Int =
        send(client, url, token, what) { it.post(body) }

    /** Blocking DELETE with the device token, as [post] answers and retries. */
    fun delete(client: OkHttpClient, url: String, token: String, what: String): Int =
        send(client, url, token, what) { it.delete() }

    private fun send(client: OkHttpClient, url: String, token: String, what: String, method: (Request.Builder) -> Request.Builder): Int {
        var status = 0
        for (attempt in 1..2) {
            status = try {
                val http = client.newBuilder().readTimeout(20, TimeUnit.SECONDS).writeTimeout(20, TimeUnit.SECONDS).pingInterval(0, TimeUnit.SECONDS).build()
                val request = method(Request.Builder().url(url).header("Authorization", "Bearer $token")).build()
                http.newCall(request).execute().use { it.code }
            } catch (e: Exception) {
                Log.w(TAG, "$what failed attempt=$attempt error=${e.javaClass.simpleName}")
                0
            }
            if (status in 1..499) break
        }
        return status
    }
}
