package `fun`.openbob.box.net

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * The ambient slideshow's photos on disk (row 2.1): each [PhotoItem] the feed lists is read once from
 * GET /v2/device/ambient/photo/:id with the device token into [dir] (app storage), so the slideshow still has them
 * offline. At most [cap] files stay, the oldest photos (by [PhotoItem.at], kept as the file's time) out first; an id
 * already here is never read again. A read is written beside the file and renamed in, so a failed one leaves nothing.
 * Photo ids are household content: the journal has counts only.
 */
class PhotoCache(private val dir: File, private val cap: Int = CAP) {
    /** Photo [id]'s file, or null when it is not here (offline reads too). */
    fun file(id: String): File? = if (safe(id)) File(dir, id).takeIf { it.isFile } else null

    /** The ids cached now. */
    fun ids(): Set<String> = files().map { it.name }.toSet()

    /**
     * Reads each of the newest [cap] [photos] not cached yet through [get] (the photo's bytes, null when none came), then
     * evicts down to [cap]. Never throws: it runs on a bare thread.
     */
    @Synchronized
    fun warm(photos: List<PhotoItem>, get: (String) -> ByteArray?) {
        var fetched = 0
        var failed = 0
        var skipped = 0
        for (p in photos.filter { safe(it.id) }.sortedByDescending { it.at }.take(cap)) {
            if (file(p.id) != null) { skipped++; continue }
            val tmp = File(dir, p.id + ".part")
            try {
                val bytes = get(p.id)
                if (bytes == null || bytes.isEmpty()) { failed++; continue }
                dir.mkdirs()
                tmp.writeBytes(bytes)
                val target = File(dir, p.id)
                if (!tmp.renameTo(target)) throw java.io.IOException()
                target.setLastModified(p.at)
                fetched++
            } catch (e: Exception) {
                failed++
            } finally {
                tmp.delete()
            }
        }
        val evicted = files().sortedByDescending { it.lastModified() }.drop(cap).count { it.delete() }
        Log.i(TAG, "ambient photos listed=${photos.size} fetched=$fetched skipped=$skipped failed=$failed evicted=$evicted")
    }

    /** Blocking [warm] with the device token: one GET per photo not cached yet. */
    fun fetch(client: OkHttpClient, serverUrl: String, token: String, photos: List<PhotoItem>) {
        val http = client.newBuilder().readTimeout(20, TimeUnit.SECONDS).writeTimeout(20, TimeUnit.SECONDS).pingInterval(0, TimeUnit.SECONDS).build()
        warm(photos) { id ->
            val request = Request.Builder().url(DeviceHttp.url(serverUrl, PATH + id)).header("Authorization", "Bearer $token").build()
            http.newCall(request).execute().use { r -> if (r.code == 200) r.body?.bytes() else null }
        }
    }

    private fun files(): List<File> = dir.listFiles()?.filter { it.isFile && safe(it.name) }.orEmpty()

    companion object {
        private const val TAG = "BobBox"
        const val PATH = "/v2/device/ambient/photo/"
        const val CAP = 30
        private val ID = Regex("^[A-Za-z0-9_-]{1,128}$")

        /** Only a plain id names a file: never a path from the wire. */
        private fun safe(id: String): Boolean = ID.matches(id)
    }
}
