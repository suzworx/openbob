package `fun`.openbob.box.net

import android.util.Log
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/** One of the household's pending tasks, as the ambient feed lists it: [due] is a local date or wall time, or null. */
data class TaskItem(val id: String, val title: String, val due: String?, val overdue: Boolean = false)

/** One of today's routine results, newest first: [at] is epoch ms. */
data class RoutineItem(val title: String, val summary: String, val at: Long)

/** One of the next agenda items within 24 hours: [start] is a local date or wall time. */
data class AgendaItem(val title: String, val start: String, val allDay: Boolean)

/** One slideshow photo, fetched by [id] from GET /v2/device/ambient/photo/:id; [at] is epoch ms. */
data class PhotoItem(val id: String, val at: Long)

/** What the box shows when ambient: the feed's four kinds, each the last copy that came. */
data class Ambient(
    val tasks: List<TaskItem> = emptyList(),
    val routines: List<RoutineItem> = emptyList(),
    val agenda: List<AgendaItem> = emptyList(),
    val photos: List<PhotoItem> = emptyList(),
)

/**
 * The ambient feed (GET /v2/device/ambient, AmbientFeedSchema): tasks, routines, agenda and photos, read with the device
 * token and the last ETag in one GET. A 304, no answer or a 5xx keeps the last copy; so does a kind the feed leaves out
 * (the server does when that read failed), and so does a malformed body (its ETag is forgotten so the next read is in
 * full). The copy and its ETag live in [file] (app storage), so a restart or an offline boot shows the last one. Titles,
 * ids and photo ids are household content: the journal has the status and counts only.
 */
class AmbientFeed(private val file: File? = null) {
    /** One HTTP answer: [status] 0 when none came. */
    data class Answer(val status: Int, val etag: String?, val body: String?)

    @Volatile var ambient: Ambient = Ambient()
        private set
    val tasks: List<TaskItem> get() = ambient.tasks
    @Volatile var etag: String? = null
        private set
    /** The feed has answered at least once (a 200, a 304 or a saved copy): until then the Tasks tile stays off (D10). */
    @Volatile var answered: Boolean = false
        private set

    init { load() }

    /** Folds one answer ([status] 0 when none came) into the copy and returns it. */
    @Synchronized
    fun apply(status: Int, etag: String?, body: String?): Ambient {
        if (status == 200 || status == 304) answered = true
        if (status != 200) return ambient
        val feed = runCatching { Json.parseToJsonElement(body.orEmpty()) }.getOrNull() as? JsonObject
        val read = feed?.let { read(it) }
        if (read == null) {
            this.etag = null
            save()
            return ambient
        }
        this.etag = etag
        ambient = Ambient(
            tasks = read.tasks ?: ambient.tasks,
            routines = read.routines ?: ambient.routines,
            agenda = read.agenda ?: ambient.agenda,
            photos = read.photos ?: ambient.photos,
        )
        save()
        return ambient
    }

    /** One read through [get] (given the ETag to send): one retry when no answer came or a 5xx. Never throws. */
    fun refresh(get: (String?) -> Answer): Ambient {
        var answer = Answer(0, null, null)
        for (attempt in 1..2) {
            answer = try { get(etag) } catch (e: Exception) {
                Log.w(TAG, "ambient feed failed attempt=$attempt error=${e.javaClass.simpleName}")
                Answer(0, null, null)
            }
            if (answer.status in 1..499) break
        }
        val a = apply(answer.status, answer.etag, answer.body)
        Log.i(TAG, "ambient feed status=${answer.status} tasks=${a.tasks.size} routines=${a.routines.size} agenda=${a.agenda.size} photos=${a.photos.size}")
        return a
    }

    /** Blocking read of the feed with the device token. */
    fun fetch(client: OkHttpClient, serverUrl: String, token: String): Ambient = refresh { tag ->
        val http = client.newBuilder().readTimeout(20, TimeUnit.SECONDS).writeTimeout(20, TimeUnit.SECONDS).pingInterval(0, TimeUnit.SECONDS).build()
        val request = Request.Builder().url(DeviceHttp.url(serverUrl, PATH)).header("Authorization", "Bearer $token")
            .apply { tag?.let { header("If-None-Match", it) } }.build()
        http.newCall(request).execute().use { r -> Answer(r.code, r.header("ETag"), if (r.code == 200) r.body?.string() else null) }
    }

    private fun load() {
        val f = file?.takeIf { it.isFile } ?: return
        try {
            val saved = Json.parseToJsonElement(f.readText()) as? JsonObject ?: return
            val read = read(saved) ?: return
            ambient = Ambient(read.tasks.orEmpty(), read.routines.orEmpty(), read.agenda.orEmpty(), read.photos.orEmpty())
            etag = (saved["etag"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            answered = true
        } catch (e: Exception) {
            Log.w(TAG, "ambient copy unreadable error=${e.javaClass.simpleName}")
        }
    }

    private fun save() {
        val f = file ?: return
        val a = ambient
        val json = buildJsonObject {
            etag?.let { put("etag", it) }
            put("tasks", buildJsonArray { a.tasks.forEach { t -> add(buildJsonObject { put("id", t.id); put("title", t.title); put("due", t.due); put("overdue", t.overdue) }) } })
            put("routines", buildJsonArray { a.routines.forEach { r -> add(buildJsonObject { put("title", r.title); put("summary", r.summary); put("at", r.at) }) } })
            put("agenda", buildJsonArray { a.agenda.forEach { g -> add(buildJsonObject { put("title", g.title); put("start", g.start); put("all_day", g.allDay) }) } })
            put("photos", buildJsonArray { a.photos.forEach { p -> add(buildJsonObject { put("id", p.id); put("at", p.at) }) } })
        }
        try {
            f.parentFile?.mkdirs()
            val tmp = File(f.parentFile, f.name + ".tmp")
            tmp.writeText(json.toString())
            if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
        } catch (e: Exception) {
            Log.w(TAG, "ambient copy not saved error=${e.javaClass.simpleName}")
        }
    }

    /** Each kind the feed carries (null when left out); null for the whole read when anything is off the schema. */
    private class Read(val tasks: List<TaskItem>?, val routines: List<RoutineItem>?, val agenda: List<AgendaItem>?, val photos: List<PhotoItem>?)

    private class Bad : Exception()

    companion object {
        private const val TAG = "BobBox"
        const val PATH = "/v2/device/ambient"

        /** The feed's four kinds; an empty copy when the feed is malformed, an empty list for a kind it leaves out. */
        fun parse(json: String): Ambient {
            val feed = runCatching { Json.parseToJsonElement(json) }.getOrNull() as? JsonObject ?: return Ambient()
            val read = read(feed) ?: return Ambient()
            return Ambient(read.tasks.orEmpty(), read.routines.orEmpty(), read.agenda.orEmpty(), read.photos.orEmpty())
        }

        private fun read(feed: JsonObject): Read? = try {
            Read(
                tasks = feed.list("tasks") { o ->
                    TaskItem(o.text("id").takeIf { it.isNotEmpty() } ?: throw Bad(), o.text("title"), o.textOrNull("due"), o.flag("overdue", false))
                },
                routines = feed.list("routines") { o -> RoutineItem(o.text("title"), o.text("summary"), o.long("at")) },
                agenda = feed.list("agenda") { o -> AgendaItem(o.text("title"), o.text("start"), o.flag("all_day", null)) },
                photos = feed.list("photos") { o -> PhotoItem(o.text("id").takeIf { it.isNotEmpty() } ?: throw Bad(), o.long("at")) },
            )
        } catch (_: Bad) { null }

        private fun <T> JsonObject.list(key: String, item: (JsonObject) -> T): List<T>? {
            val raw = this[key] ?: return null
            val array = raw as? JsonArray ?: throw Bad()
            return array.map { item(it as? JsonObject ?: throw Bad()) }
        }

        private fun JsonObject.text(key: String): String = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw Bad()

        private fun JsonObject.textOrNull(key: String): String? = when (val v: JsonElement? = this[key]) {
            null, JsonNull -> null
            else -> (v as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw Bad()
        }

        private fun JsonObject.long(key: String): Long = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull ?: throw Bad()

        /** A boolean; [default] when absent (null default: required). */
        private fun JsonObject.flag(key: String, default: Boolean?): Boolean = when (val v = this[key]) {
            null -> default ?: throw Bad()
            else -> (v as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: throw Bad()
        }
    }
}
