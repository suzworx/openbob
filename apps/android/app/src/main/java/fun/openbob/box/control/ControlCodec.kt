package `fun`.openbob.box.control

import `fun`.openbob.box.wire.Messages
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.net.URI

/**
 * The control channel's wire, as the box sends and reads it: one JSON text frame per message, the envelope
 * `{"v":1,"type","id","payload"}`, every payload exactly the contract's keys in its order (the server is strict).
 */
object ControlCodec {
    const val V = 1
    const val LIMIT_BYTES = 4096
    /** An ack's error message, at most this long (never a token, URL or personal data). */
    const val MESSAGE_MAX = 120
    /**
     * The caps header the server sets on its `GET /v2/app/android` answer. A control channel behind it accepts
     * `state: "unavailable"` in an `update` message ([CAP_UPDATE_UNAVAILABLE]); a server from before it does not,
     * because its schema is strict.
     */
    const val CAPS_HEADER = "X-Bob-Control-Caps"
    const val CAP_UPDATE_UNAVAILABLE = "update_unavailable"
    /** The server's control channel accepts the post-install `health` key on `update` (row 27.1). */
    const val CAP_UPDATE_HEALTH = "update_health"
    /** The old servers' shape of an `unavailable` check: `failed` with this code and line, never "up to date". */
    const val CHECK_FAILED = "check_failed"
    const val CHECK_FAILED_MESSAGE = "Bob could not check for updates just now"
    /** The server's command ids. */
    private val COMMAND_ID = Regex("^cmd_[0-9a-f]{20}$")
    private val json = Json { ignoreUnknownKeys = true }

    /** A server command's envelope: its [id] and its payload, still to be checked. */
    data class Command(val id: String, val payload: JsonObject)

    /** The voice socket's origin with the control path: wss://host[:port]/v2/cardputer -> wss://host[:port]/v2/device/control. */
    fun url(serverUrl: String): String = URI(serverUrl).let { "${it.scheme}://${it.rawAuthority}/v2/device/control" }

    fun status(s: BoxStatus, id: String = Messages.id("st")): String = envelope("status", id, statusPayload(s))

    /** The status payload alone: also the diagnostics bundle's `status`. */
    fun statusPayload(s: BoxStatus): JsonObject = buildJsonObject {
        put("app_version", s.appVersion.take(32).ifEmpty { "0" })
        put("version_code", s.versionCode.coerceAtLeast(0))
        put("bob_in_front", s.bobInFront)
        put("screen_on", s.screenOn)
        put("volume", s.volume.coerceIn(0, 10))
        putJsonObject("battery") {
            put("percent", s.batteryPercent?.coerceIn(0, 100))
            put("charging", s.charging)
        }
        putJsonObject("permissions") {
            put("mic", if (s.mic) "granted" else "denied")
            put("camera", if (s.camera) "granted" else "denied")
        }
        putJsonObject("wifi") {
            put("rssi_dbm", s.rssiDbm?.coerceIn(-127, 0))
            put("level", s.wifiLevel?.coerceIn(0, 4))
        }
    }

    fun ackOk(commandId: String, result: JsonObject, id: String = Messages.id("ak")): String = envelope("ack", id, buildJsonObject {
        put("command_id", commandId)
        put("ok", true)
        put("result", result)
    })

    fun ackError(commandId: String, code: String, message: String, id: String = Messages.id("ak")): String = envelope("ack", id, buildJsonObject {
        put("command_id", commandId)
        put("ok", false)
        putJsonObject("error") {
            put("code", code)
            put("message", message.take(MESSAGE_MAX))
        }
    })

    /** One batch of a log stream ([LogStream] keeps it under [LIMIT_BYTES]); [reason] only on the last, done one. */
    fun log(seq: Int, lines: List<String>, done: Boolean, reason: String? = null, id: String = Messages.id("lg")): String =
        envelope("log", id, buildJsonObject {
            put("seq", seq)
            putJsonArray("lines") { lines.forEach { add(it) } }
            put("done", done)
            if (done && reason != null) put("reason", reason)
        })

    /** The crash records, newest first ([CrashLog] keeps 10; even ten of the longest fit one frame). */
    fun crashes(items: List<CrashItem>, id: String = Messages.id("cr")): String = envelope("crashes", id, buildJsonObject {
        putJsonArray("items") { items.forEach { add(crashItem(it)) } }
    })

    /** One crash record: the `crashes` item, also the diagnostics bundle's. */
    fun crashItem(c: CrashItem): JsonObject = buildJsonObject {
        put("at", c.at)
        put("process", c.process)
        put("exception", c.exception)
        put("frame", c.frame)
    }

    /** The person at the box tapped Stop on the remote notice (row 15.4): the server ends the session. */
    fun remoteStop(id: String = Messages.id("rs")): String = envelope("remote_stop", id, JsonObject(emptyMap()))

    /**
     * An `update` message. [acceptsUnavailable] is the server's word ([Updater.acceptsUnavailable]): when it is false
     * (a server from before the phase), an `unavailable` state goes out as `failed` with `check_failed`, the shape every
     * server already accepts; the owner still never reads "up to date". [acceptsHealth] is likewise the server's word
     * ([Updater.acceptsHealth]): an older server's strict schema refuses the whole message over an unknown `health`
     * key, so the key is sent only when the server advertised it.
     */
    fun update(s: UpdateState, acceptsUnavailable: Boolean, id: String = Messages.id("up"), acceptsHealth: Boolean = false): String {
        val phase = if (s.phase == UpdatePhase.UNAVAILABLE && !acceptsUnavailable) UpdatePhase.FAILED else s.phase
        val error = if (phase == UpdatePhase.FAILED && s.phase == UpdatePhase.UNAVAILABLE) {
            UpdateError(CHECK_FAILED, CHECK_FAILED_MESSAGE)
        } else {
            s.error
        }
        return envelope("update", id, buildJsonObject {
            put("state", phase.wire)
            put("current_version_code", s.current.coerceAtLeast(0))
            put("target_version_code", s.targetCode)
            put("target_version_name", s.targetName)
            put("progress", s.progress?.coerceIn(0, 100))
            if (error == null) put("error", JsonNull)
            else putJsonObject("error") {
                put("code", error.code)
                put("message", error.message.take(MESSAGE_MAX))
            }
            if (acceptsHealth) {
                val h = s.health
                if (h == null) {
                    put("health", JsonNull)
                } else {
                    putJsonObject("health") {
                        put("state", h.state.wire)
                        if (h.reason == null) put("reason", JsonNull) else put("reason", h.reason.wire)
                    }
                }
            }
        })
    }

    /** A `command` envelope (v 1, a server command id, an object payload), or null for anything else: it gets no ack. */
    fun parseCommand(text: String): Command? {
        val obj = try {
            json.parseToJsonElement(text) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: return null
        if ((obj["v"] as? JsonPrimitive)?.intOrNull != V || obj.str("type") != "command") return null
        val id = obj.str("id")?.takeIf(COMMAND_ID::matches) ?: return null
        val payload = obj["payload"] as? JsonObject ?: return null
        return Command(id, payload)
    }

    private fun envelope(type: String, id: String, payload: JsonObject): String = buildJsonObject {
        put("v", V)
        put("type", type)
        put("id", id)
        put("payload", payload)
    }.toString()

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
}
