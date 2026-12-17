package `fun`.openbob.box.ui.os.apps

import android.content.SharedPreferences
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.util.Log
import android.util.LruCache
import `fun`.openbob.box.BoxController
import `fun`.openbob.box.net.DeviceHttp
import `fun`.openbob.box.net.PhotoCache
import `fun`.openbob.box.ui.pictureSampleSize
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

/** What the Gallery shows: the household's photos, the ones removed here, and each photo's picture. */
internal interface PhotoSource {
    data class State(val photos: List<GalleryPhoto> = emptyList(), val loading: Boolean = true)

    val state: StateFlow<State>
    val hidden: StateFlow<Set<String>>
    suspend fun refresh()
    /** The slideshow's photos: the chosen folder's, or every photo when none is chosen. */
    val slides: StateFlow<State> get() = state
    suspend fun refreshSlides() = refresh()
    /** Photo [id], decoded to about [maxPx] on its long side, or null when it cannot be had. */
    suspend fun bitmap(id: String, maxPx: Int): Bitmap?
    /** Photo [id] at [maxPx] when it is already decoded (no flash of the empty square), else null. */
    fun cached(id: String, maxPx: Int): Bitmap? = null
}

/**
 * Where the Gallery's photos come from: the server's list (GET /v2/device/ambient/photos) and each photo's bytes (GET
 * /v2/device/ambient/photo/<id>), with the box's device token, decoded small and kept in memory. A photo removed here is
 * kept out of the grid on this box ([hidden], saved beside Bob's settings). The journal line has counts only.
 */
internal class GalleryRepo(private val prefs: SharedPreferences, private val serverUrl: String, private val client: OkHttpClient = OkHttpClient()) :
    PhotoSource {
    private val _state = MutableStateFlow(PhotoSource.State())
    override val state: StateFlow<PhotoSource.State> = _state
    private val _hidden = MutableStateFlow(prefs.getStringSet(KEY_HIDDEN, null).orEmpty().toSet())
    override val hidden: StateFlow<Set<String>> = _hidden
    /** Decoded photos by id and size, about 32 MB at most. */
    private val cache = object : LruCache<String, Bitmap>(CACHE_BYTES) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }

    /** The list again (each time the Gallery opens: a new shot shows); what was shown stays when the server cannot answer. */
    override suspend fun refresh() = load(_state, slideshow = false)

    private val _slides = MutableStateFlow(PhotoSource.State())
    override val slides: StateFlow<PhotoSource.State> = _slides

    /** The slideshow's list (GET /v2/device/ambient/photos?slideshow=1), each time the slideshow opens. */
    override suspend fun refreshSlides() = load(_slides, slideshow = true)

    private suspend fun load(into: MutableStateFlow<PhotoSource.State>, slideshow: Boolean) {
        val body = withContext(Dispatchers.IO) { get(Gallery.listUrl(serverUrl, slideshow))?.let { String(it) } }
        val photos = body?.let(Gallery::parse)
        Log.i(TAG, "gallery list slideshow=$slideshow ok=${photos != null} photos=${photos?.size ?: 0}")
        into.value = PhotoSource.State(photos ?: into.value.photos, loading = false)
    }

    /** Photo [id], decoded to about [maxPx] on its long side, or null when it cannot be had. */
    override fun cached(id: String, maxPx: Int): Bitmap? = cache.get("${PhotoCache.PATH}$id@$maxPx")

    override suspend fun bitmap(id: String, maxPx: Int): Bitmap? = fetch(PhotoCache.PATH, id, maxPx)

    /**
     * A picture the server cleared for the screen (row 42.1): GET /v2/device/ambient/picture/<id>, through the photos' own
     * token and cache. Only the id comes from the wire, never a URL.
     */
    suspend fun picture(id: String, maxPx: Int): Bitmap? = fetch(PICTURE_ROUTE, id, maxPx)

    private suspend fun fetch(route: String, id: String, maxPx: Int): Bitmap? {
        val key = "$route$id@$maxPx"
        val picture = route == PICTURE_ROUTE
        cache.get(key)?.let {
            // A picture already decoded: no network and no decode, the same counts-only shape as a miss.
            if (picture) Log.i(TAG, "picture_fetch_ms=0 picture_decode_ms=0 bytes=0 cache=hit")
            return it
        }
        return withContext(Dispatchers.IO) {
            val fetchStarted = SystemClock.elapsedRealtime()
            val bytes = get(DeviceHttp.url(serverUrl, route + id))
            val fetchMs = SystemClock.elapsedRealtime() - fetchStarted
            if (bytes == null) {
                if (picture) Log.i(TAG, "picture_fetch_ms=$fetchMs picture_decode_ms=0 bytes=0 cache=miss")
                return@withContext null
            }
            val decodeStarted = SystemClock.elapsedRealtime()
            val bitmap = decode(bytes, maxPx, rgb565 = picture)
            val decodeMs = SystemClock.elapsedRealtime() - decodeStarted
            // Counts and times only: never the picture, its id, its words or the URL.
            if (picture) Log.i(TAG, "picture_fetch_ms=$fetchMs picture_decode_ms=$decodeMs bytes=${bytes.size} cache=miss")
            bitmap?.also { cache.put(key, it) }
        }
    }

    fun hide(id: String) {
        _hidden.value = _hidden.value + id
        prefs.edit().putStringSet(KEY_HIDDEN, _hidden.value).apply()
    }

    private fun get(url: HttpUrl): ByteArray? {
        val token = prefs.getString(BoxController.KEY_TOKEN, null) ?: return null
        return try {
            val request = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
            client.newCall(request).execute().use { r -> if (r.isSuccessful) r.body?.bytes() else null }
        } catch (e: Exception) {
            Log.w(TAG, "gallery read failed error=${e.javaClass.simpleName}")
            null
        }
    }

    private fun decode(bytes: ByteArray, maxPx: Int, rgb565: Boolean = false): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
            inSampleSize = pictureSampleSize(bounds.outWidth, bounds.outHeight, maxPx)
            // A shown picture is at most the screen's long side, so 565 saves decode time and memory with no
            // downscale; gallery photos keep ARGB_8888 so a favourite stays exact.
            if (rgb565) inPreferredConfig = Bitmap.Config.RGB_565
        })
    }

    private companion object {
        const val TAG = "BobBox"
        const val PICTURE_ROUTE = "/v2/device/ambient/picture/"
        const val KEY_HIDDEN = "gallery_hidden"
        const val CACHE_BYTES = 32 * 1024 * 1024
    }
}
