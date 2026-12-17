package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.net.DeviceHttp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.HttpUrl

/** The Gallery's catalog id (row 39.1). */
internal const val PHOTOS = "app:media:gallery"

/** One photo of the household's, by the id the server serves it under, and when it was taken (epoch ms). */
internal data class GalleryPhoto(val id: String, val at: Long)

/**
 * The Gallery's rules, pure: the server's list (GET /v2/device/ambient/photos: Bob's selfies and Camera shots, the
 * owner's uploads once they opt in), the ones removed on this box left out, and the app's pages: one photo full screen
 * ([photoPage]) or the slideshow ([SLIDESHOW]), so Back leaves either as it leaves any page.
 */
internal object Gallery {
    const val SLIDESHOW = "slideshow"
    /** How long the slideshow shows each photo. */
    const val SLIDE_MS = 5_000L
    /** How long the slideshow's controls stay after the last touch, so the photos fill the screen. */
    const val CONTROLS_MS = 3_000L
    private const val PHOTO = "photo:"
    private const val LIST = "/v2/device/ambient/photos"

    /** The server's list: every photo for the grid, the chosen slideshow folder (or every photo) for the slideshow. */
    fun listUrl(serverUrl: String, slideshow: Boolean): HttpUrl = DeviceHttp.url(serverUrl, LIST)
        .let { if (slideshow) it.newBuilder().addQueryParameter("slideshow", "1").build() else it }

    /** The slideshow's controls show for [CONTROLS_MS] after the last touch ([touchedAt]; opening counts as one). */
    fun controlsShown(touchedAt: Long, now: Long): Boolean = now - touchedAt < CONTROLS_MS

    /** Whether the page shows its controls: a photo page always; the slideshow for [CONTROLS_MS] after a touch. */
    fun controls(slideshow: Boolean, touchedAt: Long, now: Long): Boolean = !slideshow || controlsShown(touchedAt, now)

    /** The slideshow with its controls gone has the whole screen (no strip, header or dock); a touch ends it. */
    fun immersive(slideshow: Boolean, touchedAt: Long, now: Long): Boolean = slideshow && !controlsShown(touchedAt, now)

    /** The server's list, newest first; anything that is not a photo is skipped, and a body that is not one is none. */
    fun parse(json: String): List<GalleryPhoto> {
        val photos = runCatching { (Json.parseToJsonElement(json) as? JsonObject)?.get("photos") as? JsonArray }.getOrNull() ?: return emptyList()
        return photos.mapNotNull { p ->
            val o = p as? JsonObject ?: return@mapNotNull null
            val id = runCatching { o["id"]?.jsonPrimitive?.contentOrNull }.getOrNull() ?: return@mapNotNull null
            val at = runCatching { o["at"]?.jsonPrimitive?.longOrNull }.getOrNull() ?: return@mapNotNull null
            GalleryPhoto(id, at)
        }.sortedByDescending { it.at }
    }

    /** The grid: [photos] without the ones removed here ([hidden]). */
    fun shown(photos: List<GalleryPhoto>, hidden: Set<String>): List<GalleryPhoto> = photos.filterNot { it.id in hidden }

    /** The photo [delta] away from [index] among [size], round the ends (a swipe, the slideshow's next). */
    fun step(index: Int, delta: Int, size: Int): Int = if (size <= 0) 0 else (index + delta).mod(size)

    fun photoPage(id: String): String = PHOTO + id

    /** The photo a page shows, or null (the slideshow, or no photo page). */
    fun photoOf(page: String?): String? = page?.takeIf { it.startsWith(PHOTO) }?.removePrefix(PHOTO)

    fun isSlideshow(page: String?): Boolean = page == SLIDESHOW
}
