package `fun`.openbob.box.control

import `fun`.openbob.box.MirrorPolicy
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.unsafeCodePoint
import `fun`.openbob.box.wire.Messages
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.util.concurrent.atomic.AtomicBoolean

/**
 * What Bob's screen (the UI process) said to a hand-off: it took it, a selfie is already on screen, nobody answered, or
 * (a go) the box's rules refused it.
 */
enum class Handoff { TAKEN, BUSY, NOBODY, REFUSED }

/** What the box can do for the control channel; the control service does it for real, the tests with a fake. */
interface ControlActions {
    /** Seconds since the box booted. */
    fun uptimeS(): Long
    fun bringToFront()
    /** Ends Bob's UI process and opens him again; called only after the ack went out. */
    fun restartBob()
    /** Brings Bob forward and hands him [selfieId]; [done] once. */
    fun takeSelfie(selfieId: String, done: (Handoff) -> Unit)
    /** Sets Bob's playback volume (0..10) and returns the volume now set. */
    fun setVolume(volume: Int): Int
    /** Blanks or unblanks Bob; [done] once with screen_on after it, or null when Bob's screen did not take it. */
    fun screen(on: Boolean, done: (Boolean?) -> Unit)
    /** Streams Bob's own log lines with these caps; a stream already running starts its caps and seq over. */
    fun logsStart(maxSeconds: Int, maxBytes: Int)
    /** Ends the stream with its done frame; nothing when none runs. Called only after the ack went out. */
    fun logsStop()
    /** Starts building and posting the diagnostics bundle; false while the last one is still on its way. */
    fun collectDiagnostics(): Boolean
    /** Starts an update check now and returns the update state after it started (its wire name). */
    fun checkUpdate(): String
    /** Brings Bob forward and hands his OS [target] (a Catalog id) with its [value]; [done] once. */
    fun go(target: String, value: String?, done: (Handoff) -> Unit)
    /** Tells Bob's screen someone controls the box from afar ([by], already checked) or no longer does; nothing to wait on. */
    fun remote(by: String?, active: Boolean)
    /** Starts the live mirror (row 15.2) at [fps]; [done] once Bob's screen took it. */
    fun mirrorStart(fps: Int, done: (Handoff) -> Unit)
    /** Ends the live mirror; nothing to wait on (no frame is owed to the server). */
    fun mirrorStop()
}

/**
 * The control channel's commands, pure: parse, check the args strictly, act through [actions], and answer exactly
 * one ack that echoes the command id. Nothing runs for an unknown command or bad args.
 */
class ControlDispatcher(
    private val actions: ControlActions,
    private val now: () -> Long = System::currentTimeMillis,
    private val newId: () -> String = { Messages.id("ak") },
) {
    /** One ack to send; [name] is the command's (or "unknown"), [ms] from the command to the ack. */
    data class Ack(val json: String, val name: String, val ok: Boolean, val ms: Long)

    private sealed interface Outcome {
        data class Ok(val result: JsonObject = JsonObject(emptyMap())) : Outcome
        data class Err(val code: String, val message: String) : Outcome
    }

    /** Handles one server text frame: false when it is not a command (no ack), else [reply] runs exactly once. */
    fun dispatch(text: String, reply: (Ack) -> Unit): Boolean {
        val command = ControlCodec.parseCommand(text) ?: return false
        val startedAt = now()
        val name = (command.payload["name"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it in NAMES }
        val answered = AtomicBoolean()
        fun answer(outcome: Outcome) {
            if (!answered.compareAndSet(false, true)) return
            val json = when (outcome) {
                is Outcome.Ok -> ControlCodec.ackOk(command.id, outcome.result, newId())
                is Outcome.Err -> ControlCodec.ackError(command.id, outcome.code, outcome.message, newId())
            }
            reply(Ack(json, name ?: "unknown", outcome is Outcome.Ok, now() - startedAt))
        }
        if (name == null) {
            answer(UNKNOWN)
            return true
        }
        val args = command.payload["args"] as? JsonObject
        if (args == null || command.payload.keys != PAYLOAD_KEYS) {
            answer(INVALID)
            return true
        }
        try {
            run(name, args, ::answer)
        } catch (_: Exception) {
            answer(FAILED)
        }
        return true
    }

    private fun run(name: String, args: JsonObject, answer: (Outcome) -> Unit) {
        when (name) {
            "ping" -> if (args.isEmpty()) answer(Outcome.Ok(buildJsonObject { put("uptime_s", actions.uptimeS()) })) else answer(INVALID)
            "bring_to_front" -> if (args.isEmpty()) {
                actions.bringToFront()
                answer(Outcome.Ok())
            } else answer(INVALID)
            // Ack first: ending Bob's UI never stops the ack, which this process sends.
            "restart_bob" -> if (args.isEmpty()) {
                answer(Outcome.Ok())
                actions.restartBob()
            } else answer(INVALID)
            "take_selfie" -> {
                val id = args.only("selfie_id")?.takeIf { it.isString }?.content?.takeIf(Messages.SELFIE_ID::matches)
                if (id == null) answer(INVALID)
                else actions.takeSelfie(id) { handoff ->
                    answer(when (handoff) {
                        Handoff.TAKEN -> Outcome.Ok()
                        Handoff.BUSY -> BUSY
                        Handoff.NOBODY, Handoff.REFUSED -> FAILED
                    })
                }
            }
            "set_volume" -> {
                val volume = args.only("volume")?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 0..10 }
                if (volume == null) answer(INVALID)
                else answer(Outcome.Ok(buildJsonObject { put("volume", actions.setVolume(volume).coerceIn(0, 10)) }))
            }
            "screen" -> {
                val on = args.only("on")?.takeIf { !it.isString }?.booleanOrNull
                if (on == null) answer(INVALID)
                else actions.screen(on) { screenOn ->
                    answer(if (screenOn == null) FAILED else Outcome.Ok(buildJsonObject { put("screen_on", screenOn) }))
                }
            }
            "logs_start" -> {
                val seconds = args.intOr("max_seconds", LogStream.SECONDS, LogStream.DEFAULT_SECONDS)
                val bytes = args.intOr("max_bytes", LogStream.BYTES_RANGE, LogStream.DEFAULT_BYTES)
                if (!LOGS_KEYS.containsAll(args.keys) || seconds == null || bytes == null) answer(INVALID)
                else {
                    actions.logsStart(seconds, bytes)
                    answer(Outcome.Ok(buildJsonObject { put("streaming", true) }))
                }
            }
            "logs_stop" -> if (args.isEmpty()) {
                answer(Outcome.Ok(buildJsonObject { put("streaming", false) }))
                actions.logsStop()
            } else answer(INVALID)
            "collect_diagnostics" -> if (args.isEmpty()) answer(if (actions.collectDiagnostics()) Outcome.Ok() else DIAGNOSING) else answer(INVALID)
            "check_update" -> if (args.isEmpty()) answer(Outcome.Ok(buildJsonObject { put("state", actions.checkUpdate()) })) else answer(INVALID)
            // Row 15.4: a name the box cannot show safely is "Someone", never a refusal; only the flag must be right.
            "remote" -> {
                val active = (args["active"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
                if (!REMOTE_KEYS.containsAll(args.keys) || active == null) answer(INVALID)
                else {
                    actions.remote(if (active) remoteName(args["by"]) else null, active)
                    answer(Outcome.Ok())
                }
            }
            // Row 15.2: the live mirror. The ack waits for Bob's screen to accept the start; a refused one starts nothing.
            "mirror_start" -> {
                val fps = args.only("fps")?.takeIf { !it.isString }?.intOrNull
                    ?.takeIf { it in MirrorPolicy.FPS_MIN..MirrorPolicy.FPS_MAX }
                if (fps == null) answer(INVALID)
                else actions.mirrorStart(fps) { handoff ->
                    answer(when (handoff) {
                        Handoff.TAKEN -> Outcome.Ok()
                        Handoff.BUSY -> BUSY_SCREEN
                        Handoff.NOBODY, Handoff.REFUSED -> FAILED
                    })
                }
            }
            // Acked before the screen stops it: the server's stop ends the session on its own, and no frame is owed.
            "mirror_stop" -> if (args.isEmpty()) {
                answer(Outcome.Ok())
                actions.mirrorStop()
            } else answer(INVALID)
            // Checked against this box's own catalog: a target or value it does not have is an error, never a silent no-op.
            "go" -> {
                val target = (args["target"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val value = args["value"]?.let { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return answer(INVALID) }
                // Only a target the box names on the wire: a tap-only one (no phrase) is never reached from afar.
                val known = target?.let(Catalog::named)
                if (!GO_KEYS.containsAll(args.keys) || known == null || !Catalog.accepts(known, value)) answer(INVALID)
                else actions.go(known.id, value) { handoff ->
                    answer(when (handoff) {
                        Handoff.TAKEN -> Outcome.Ok()
                        Handoff.BUSY -> BUSY_SCREEN
                        Handoff.NOBODY -> FAILED
                        Handoff.REFUSED -> REFUSED
                    })
                }
            }
        }
    }

    /** The one value of an args object that has exactly [key], else null. */
    private fun JsonObject.only(key: String): JsonPrimitive? = if (keys == setOf(key)) this[key] as? JsonPrimitive else null

    /** An optional whole number in [range]: [default] when absent, null when it is anything else. */
    private fun JsonObject.intOr(key: String, range: IntRange, default: Int): Int? {
        val value = this[key] ?: return default
        return (value as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it in range }
    }

    companion object {
        val NAMES = setOf("ping", "bring_to_front", "restart_bob", "take_selfie", "set_volume", "screen",
            "logs_start", "logs_stop", "collect_diagnostics", "check_update", "go", "remote", "mirror_start", "mirror_stop")
        private val PAYLOAD_KEYS = setOf("name", "args")
        private val LOGS_KEYS = setOf("max_seconds", "max_bytes")
        private val GO_KEYS = setOf("target", "value")
        private val REMOTE_KEYS = setOf("by", "active")
        const val REMOTE_NAME_MAX = 40
        const val SOMEONE = "Someone"

        /**
         * The remote notice's name: [by] trimmed, at most 40 characters, no '@' (an email is never shown, as the server's
         * own check) and no control or Unicode format characters (zero-width, bidi overrides), else "Someone".
         */
        fun remoteName(by: kotlinx.serialization.json.JsonElement?): String =
            (by as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()
                ?.takeIf { it.isNotEmpty() && it.length <= REMOTE_NAME_MAX && '@' !in it && it.codePoints().noneMatch(::unsafeCodePoint) }
                ?: SOMEONE

        private val UNKNOWN: Outcome = Outcome.Err("unknown_command", "Bob does not know that command")
        private val INVALID: Outcome = Outcome.Err("invalid_args", "Bob could not read that command's settings")
        private val BUSY: Outcome = Outcome.Err("busy", "Bob is in the middle of a selfie")
        private val BUSY_SCREEN: Outcome = Outcome.Err("busy", "Bob's screen is busy just now")
        private val DIAGNOSING: Outcome = Outcome.Err("busy", "Bob is still sending the last diagnostics")
        private val FAILED: Outcome = Outcome.Err("failed", "Bob could not do that just now")
        /** A go the box's own rules refused (a guest's lock, an app not on this box): `failed`, the target itself is supported. */
        private val REFUSED: Outcome = Outcome.Err("failed", "Bob's box said no to that just now")
    }
}
