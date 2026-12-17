package `fun`.openbob.box.control

import `fun`.openbob.box.net.DeviceHttp
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * `collect_diagnostics`: one JSON bundle (when, this build, the status, the crash records and Bob's last log lines,
 * redacted) for `POST /v2/device/diagnostics`. The server takes at most [MAX_BYTES], so the oldest lines go first.
 */
object Diagnostics {
    const val MAX_LINES = 4000
    const val MAX_BYTES = 2 * 1024 * 1024

    fun url(serverUrl: String): String = DeviceHttp.url(serverUrl, "/v2/device/diagnostics").toString()

    fun bundle(createdAtMs: Long, status: BoxStatus, crashes: List<CrashItem>, logs: List<String>): String {
        val payload = ControlCodec.statusPayload(status)
        fun json(lines: List<String>): String = buildJsonObject {
            put("created_at", CrashLog.iso(createdAtMs))
            put("app_version", payload.getValue("app_version"))
            put("version_code", payload.getValue("version_code"))
            put("status", payload)
            putJsonArray("crashes") { crashes.forEach { add(ControlCodec.crashItem(it)) } }
            putJsonArray("logs") { lines.forEach { add(it) } }
        }.toString()
        val safe = logs.filterNot { it.startsWith(LogStream.SEPARATOR) }.takeLast(MAX_LINES).map(Redact::line)
        // The newest lines that fit beside everything else.
        var room = MAX_BYTES - json(emptyList()).toByteArray(Charsets.UTF_8).size
        var keep = 0
        for (line in safe.asReversed()) {
            val cost = JsonPrimitive(line).toString().toByteArray(Charsets.UTF_8).size + if (keep == 0) 0 else 1
            if (cost > room) break
            room -= cost
            keep++
        }
        return json(safe.takeLast(keep))
    }
}
