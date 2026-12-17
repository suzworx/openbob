package `fun`.openbob.box.control

import `fun`.openbob.box.net.DeviceHttp
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * The update's HTTP, blocking (the [Updater]'s worker calls it): the check on the socket's origin with the device
 * token, and the APK from the signed URL the check gave, without the token (it is not the server's). The check's
 * [CheckAnswer] carries the server's control caps header. Never logs a URL.
 */
class UpdateHttp(client: OkHttpClient, private val serverUrl: String, private val token: () -> String?) : UpdateServer {
    private val http = client.newBuilder().readTimeout(60, TimeUnit.SECONDS).pingInterval(0, TimeUnit.SECONDS).build()

    override fun check(versionCode: Int): CheckAnswer {
        val bearer = token() ?: throw IOException("unpaired")
        val url = DeviceHttp.url(serverUrl, "/v2/app/android").newBuilder().addQueryParameter("version_code", "$versionCode").build()
        val request = Request.Builder().url(url).header("Authorization", "Bearer $bearer").get().build()
        return http.newCall(request).execute().use { response ->
            // The caps ride on every answer, the 503 included: they say which update phases this server's control
            // channel accepts (ControlCodec.CAP_UPDATE_UNAVAILABLE).
            val caps = response.header(ControlCodec.CAPS_HEADER)
                ?.split(',')?.map(String::trim)?.filter(String::isNotEmpty)?.toSet().orEmpty()
            CheckAnswer(response.code, if (response.code == 200) response.body?.string().orEmpty() else "", caps)
        }
    }

    override fun download(url: String, to: File, limit: Long, progress: (Long) -> Unit): Long {
        http.newCall(Request.Builder().url(url).get().build()).execute().use { response ->
            if (!response.isSuccessful) throw IOException("status ${response.code}")
            val body = response.body ?: throw IOException("no body")
            var total = 0L
            to.outputStream().use { out ->
                body.byteStream().use { input ->
                    val buffer = ByteArray(BUFFER)
                    // One buffer past the size is enough to know the file is too long.
                    while (total <= limit) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        total += n
                        progress(total)
                    }
                }
                out.fd.sync()
            }
            return total
        }
    }

    private companion object {
        const val BUFFER = 64 * 1024
    }
}
