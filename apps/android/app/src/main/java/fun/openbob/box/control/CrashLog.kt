package `fun`.openbob.box.control

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/** One crash, as `crashes` reports it: when, which process, the exception's class and the first frame in Bob's code. */
data class CrashItem(val at: String, val process: String, val exception: String, val frame: String)

/**
 * Bob's crash records: each process's uncaught-exception handler writes one small JSON file into the app's files dir
 * (`crashes/<ms>-<process>.json`, written whole, then renamed), the newest [KEEP] are kept, and the control service
 * reports them. A record never holds the exception's message, which can carry anything; only class names and a line.
 * Native crashes never reach a handler, and Android 10 does not tell an app about them.
 */
object CrashLog {
    const val KEEP = 10
    const val UI = "ui"
    const val CONTROL = "control"
    private const val EXCEPTION_MAX = 80
    private const val FRAME_MAX = 160
    private const val BOB = "fun.openbob.box."
    private val NAME = Regex("""^(\d{13})-(ui|control)\.json$""")
    private val ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)
    private val json = Json { ignoreUnknownKeys = true }

    fun dir(filesDir: File): File = File(filesDir, "crashes")

    /** The contract's timestamps: UTC with milliseconds, `2026-11-26T22:31:43.000Z`. */
    fun iso(ms: Long): String = ISO.format(Instant.ofEpochMilli(ms))

    fun item(error: Throwable, process: String, atMs: Long): CrashItem {
        val name = error.javaClass.simpleName.ifEmpty { error.javaClass.name.substringAfterLast('.') }
        val frame = generateSequence(error) { it.cause }.take(8).flatMap { it.stackTrace.asSequence() }
            .firstOrNull { it.className.startsWith(BOB) }?.let { "${it.className}.${it.methodName}:${it.lineNumber}" } ?: ""
        return CrashItem(iso(atMs), process, name.take(EXCEPTION_MAX), frame.take(FRAME_MAX))
    }

    /** Writes [error]'s record and drops all but the newest [KEEP]; false when it could not. Never throws: a handler calls it. */
    fun record(dir: File, error: Throwable, process: String, atMs: Long): Boolean = try {
        dir.mkdirs()
        val name = String.format(Locale.ROOT, "%013d-%s.json", atMs, process)
        val tmp = File(dir, "$name.tmp")
        tmp.writeText(ControlCodec.crashItem(item(error, process, atMs)).toString())
        val written = tmp.renameTo(File(dir, name))
        records(dir).drop(KEEP).forEach { it.delete() }
        written
    } catch (_: Exception) {
        false
    }

    /** The records, newest first, at most [KEEP]; a damaged one is skipped. */
    fun read(dir: File): List<CrashItem> = records(dir).take(KEEP).mapNotNull { file ->
        try {
            val o = json.parseToJsonElement(file.readText()) as JsonObject
            fun str(key: String) = (o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            CrashItem(str("at") ?: return@mapNotNull null, str("process") ?: return@mapNotNull null,
                str("exception") ?: return@mapNotNull null, str("frame") ?: return@mapNotNull null)
        } catch (_: Exception) {
            null
        }
    }

    /** Records the crash, then hands it to [then] (the handler that was there before), even when recording failed. */
    fun handler(dir: () -> File, process: String, now: () -> Long = System::currentTimeMillis,
        then: (Thread, Throwable) -> Unit): Thread.UncaughtExceptionHandler = Thread.UncaughtExceptionHandler { thread, error ->
        try {
            record(dir(), error, process, now())
        } catch (_: Exception) {
        }
        then(thread, error)
    }

    /** The record files, newest first (their names start with the time). */
    private fun records(dir: File): List<File> =
        (dir.listFiles() ?: emptyArray()).filter { NAME.matches(it.name) }.sortedByDescending { it.name }
}
