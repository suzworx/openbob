package `fun`.openbob.box.control

import `fun`.openbob.box.wire.Messages
import kotlinx.serialization.json.JsonPrimitive

/**
 * A log line made safe to leave the box: device tokens, `Bearer ...`, http(s)/ws(s) URLs and e-mail addresses become
 * [REDACTED] (the server redacts the same patterns again), then the line is cut to [MAX_CHARS].
 */
object Redact {
    const val REDACTED = "[redacted]"
    const val MAX_CHARS = 512

    /** URLs first: a URL can carry a token or an address, which then goes with it. */
    private val PATTERNS = listOf(
        Regex("""(?i)\b(?:https?|wss?)://\S+"""),
        Regex("""(?i)\bBearer\s+\S+"""),
        Regex("""olxd_[A-Za-z0-9_-]*"""),
        Regex("""[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"""),
    )

    fun line(raw: String): String {
        val safe = PATTERNS.fold(raw) { text, pattern -> pattern.replace(text, REDACTED) }
        if (safe.length <= MAX_CHARS) return safe
        // Never end on half a surrogate pair: it would go up as a replacement character.
        val end = if (Character.isHighSurrogate(safe[MAX_CHARS - 1])) MAX_CHARS - 1 else MAX_CHARS
        return safe.substring(0, end)
    }
}

/**
 * One `logs_start` stream, pure: Bob's log lines, redacted and cut, go up in `log` frames of at most
 * [ControlCodec.LIMIT_BYTES], seq 0, 1, 2 ... It ends once: at logs_stop ("stopped"), after [maxSeconds] ("time"),
 * before a line would pass [maxBytes] of line text ("bytes"), or when logcat ends ("error"), with a final frame
 * that has done:true and the reason. Every call returns the frames to send now, in order.
 */
class LogStream(
    private val maxSeconds: Int,
    private val maxBytes: Int,
    private val startedAtMs: Long,
    private val newId: () -> String = { Messages.id("lg") },
) {
    var done = false
        private set
    /** Why it ended, once [done]. */
    var reason: String? = null
        private set
    /** Lines sent (or waiting) and their bytes, for the log line at the end. */
    var lines = 0
        private set
    var bytes = 0L
        private set
    private var seq = 0
    private val pending = ArrayList<String>()
    /** The pending lines' bytes as JSON strings, with the commas between them. */
    private var pendingBytes = 0

    /** A line from logcat: a full batch goes up when this line no longer fits beside it; a cap reached ends the stream. */
    fun add(raw: String, nowMs: Long): List<String> {
        if (done) return emptyList()
        if (raw.startsWith(SEPARATOR)) return emptyList()
        if (expired(nowMs)) return finish(TIME)
        val line = Redact.line(raw)
        val size = line.toByteArray(Charsets.UTF_8).size
        if (bytes + size > maxBytes) return finish(BYTES)
        val out = ArrayList<String>(1)
        val encoded = JsonPrimitive(line).toString().toByteArray(Charsets.UTF_8).size
        if (pending.isNotEmpty() && emptyFrameBytes() + pendingBytes + 1 + encoded > ControlCodec.LIMIT_BYTES) out += batch()
        pendingBytes += encoded + if (pending.isEmpty()) 0 else 1
        pending += line
        lines++
        bytes += size
        return out
    }

    /** About once a second: the lines waiting go up, or the stream ends when its time is up. */
    fun tick(nowMs: Long): List<String> {
        if (done) return emptyList()
        if (expired(nowMs)) return finish(TIME)
        return if (pending.isEmpty()) emptyList() else listOf(batch())
    }

    /** Ends the stream with [reason]: the lines waiting, then the done frame. Nothing once it has ended. */
    fun finish(reason: String): List<String> {
        if (done) return emptyList()
        val out = ArrayList<String>(2)
        if (pending.isNotEmpty()) out += batch()
        out += ControlCodec.log(seq++, emptyList(), done = true, reason = reason, id = newId())
        done = true
        this.reason = reason
        return out
    }

    private fun expired(nowMs: Long): Boolean = nowMs - startedAtMs >= maxSeconds * 1000L

    private fun batch(): String {
        val frame = ControlCodec.log(seq++, pending.toList(), done = false, id = newId())
        pending.clear()
        pendingBytes = 0
        return frame
    }

    /** A frame with no lines yet, at the next seq; the worst case of the ids [newId] makes. */
    private fun emptyFrameBytes(): Int =
        ControlCodec.log(seq, emptyList(), done = false, id = "lg_" + "0".repeat(ID_HEX)).toByteArray(Charsets.UTF_8).size

    companion object {
        const val STOPPED = "stopped"
        const val TIME = "time"
        const val BYTES = "bytes"
        const val ERROR = "error"
        const val DEFAULT_SECONDS = 300
        const val DEFAULT_BYTES = 262_144
        val SECONDS = 1..600
        val BYTES_RANGE = 1024..1_048_576
        /** logcat's "--------- beginning of main" lines between buffers: not Bob's. */
        const val SEPARATOR = "--------- "
        /** Messages.id's 20 hex digits. */
        private const val ID_HEX = 20
    }
}
