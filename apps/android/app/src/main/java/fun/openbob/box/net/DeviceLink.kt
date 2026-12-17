package `fun`.openbob.box.net

import android.os.Build
import android.util.Log
import `fun`.openbob.box.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

/**
 * One WebSocket authenticated by the stored device token: the device socket (/v2/cardputer) and the control
 * service's control socket (/v2/device/control). Callbacks of a socket that was replaced or closed on purpose are
 * dropped, so the owner only ever hears about the current one. OkHttp answers the server's pings itself.
 */
class DeviceLink(
    private val url: String,
    private val userAgent: String,
    private val listener: Listener,
) {
    interface Listener {
        fun onOpen()
        fun onText(text: String)
        fun onBinary(bytes: ByteArray)
        /**
         * [unauthorized] when the upgrade was refused with 401 (a bad token). [code] is the close code, the HTTP
         * status of a refused upgrade, or 1006 when the socket failed without either.
         */
        fun onClosed(unauthorized: Boolean, code: Int)
    }

    /** Also the selfie upload's, which derives its own timeouts from it. */
    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile private var socket: WebSocket? = null
    @Volatile private var generation = 0

    fun connect(token: String?) {
        close()
        val mine = ++generation
        val request = Request.Builder().url(url).header("User-Agent", userAgent).apply {
            if (token != null) header("Authorization", "Bearer $token")
        }.build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (mine == generation) listener.onOpen()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (mine == generation) listener.onText(text)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (mine == generation) listener.onBinary(bytes.toByteArray())
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                Log.i(TAG, "socket closed code=$code")
                if (mine == generation) listener.onClosed(unauthorized = false, code = code)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.w(TAG, "socket failed status=${response?.code ?: 0} error=${t.javaClass.simpleName}")
                if (mine == generation) listener.onClosed(unauthorized = response?.code == 401, code = response?.code ?: ABNORMAL)
            }
        })
    }

    fun send(text: String): Boolean = socket?.send(text) ?: false

    fun send(bytes: ByteArray): Boolean = socket?.send(bytes.toByteString()) ?: false

    /** Closes the current socket without reporting it. */
    fun close() {
        generation++
        socket?.close(1000, null)
        socket = null
    }

    companion object {
        private const val TAG = "BobBox"
        /** RFC 6455's "closed without a close frame". */
        private const val ABNORMAL = 1006

        /** Both sockets' User-Agent: app version, Android release and model (no ids). */
        val USER_AGENT: String get() = "BobBox/${BuildConfig.VERSION_NAME} (Android ${Build.VERSION.RELEASE}; ${Build.MODEL})"
    }
}
