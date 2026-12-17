package `fun`.openbob.box.wire

import `fun`.openbob.box.os.NotificationPrivacy
import `fun`.openbob.box.os.VoiceCommands
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.security.SecureRandom

/**
 * Control messages of the device socket, as the Portal sends and reads them. The shapes are
 * apps/api/src/voice/protocol.ts's Zod schemas: the client side is strict, so every payload carries
 * exactly the keys listed there.
 */
object Messages {
    const val V = 1
    const val CONTROL_LIMIT_BYTES = 1024
    /** protocol.ts UI_CATALOG_LIMIT_BYTES: ui_catalog is the one message allowed past [CONTROL_LIMIT_BYTES]. */
    const val UI_CATALOG_LIMIT_BYTES = 6 * 1024

    /**
     * What the Portal advertises in hello (see docs/plans/android-bob-box.md section 5). `game` is the 17th and
     * `picture_ask` the 18th: a server still capped at 17 reads an 18-cap hello's caps as absent and drops every cap,
     * so this list may only ship once a server at protocol.ts's FW_CAPS_MAX 18 is deployed (row 42.1 B1's ship gate).
     */
    val CAPS = listOf("reply_text", "assistant_name", "end_of_turn", "express", "scene", "timers_state", "selfie", "announce", "os_settings", "typed_turn", "ui", "transcript", "ui_result", "voice_commands", "pair_resume", "picture", "game", "picture_ask")

    /** The server's selfie id: the upload's path segment, so nothing else is ever posted to (also the control channel's). */
    val SELFIE_ID = Regex("^selfie_[0-9a-f]{20}$")

    /**
     * protocol.ts PictureDtoSchema's picture_id: zod 4's uuid regex verbatim (version nibble 1-8, variant 8/9/a/b, plus the
     * nil and max uuids), so the box takes exactly the ids the server can send; it builds Bob's own picture route from it.
     */
    val PICTURE_ID = Regex("^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$")
    private const val PICTURE_CAPTION_MAX = 60
    private const val PICTURE_SOURCE_MAX = 40

    /** The server's announce_id (AnnounceIdSchema): announce_ack echoes it, so it must be one the server takes back. */
    val ANNOUNCE_ID = Regex("^[A-Za-z0-9_-]{8,60}$")

    /** protocol.ts AnnounceKindSchema: timers and alarms ring, the rest show as an alert (row 11.1). */
    val ANNOUNCE_KINDS = setOf("timer", "alarm", "reminder", "notice", "urgent", "baby")
    /** protocol.ts GAME_SCORES_MAX (voice/games-store.ts GAME_MAX_PLAYERS): six numbers is the whole scoreboard. */
    private const val GAME_SCORES_MAX = 6
    /** protocol.ts GamePayloadSchema's game: turn_start.game's rule, 1..40 characters. */
    private val GAME_NAME = Regex("^[a-z][a-z0-9_]{0,39}$")
    /** protocol-base.ts UiTargetIdSchema: a Catalog id, at most 48 characters. */
    private val UI_TARGET_ID = Regex("^(?=.{1,48}$)[a-z][a-z0-9_]*(?:[:.-][a-z0-9_]+)*$")
    /** protocol-base.ts uiText: no control characters (its length is checked apart, in UTF-16 units as zod counts). */
    private val NO_CONTROL = Regex("^[^\u0000-\u001f\u007f]+$")
    private const val VOICE_TARGETS_MAX = 64
    private const val VOICE_PHRASES_MAX = 5
    private const val VOICE_PHRASE_MAX = 40

    private val random = SecureRandom()
    private val json = Json { ignoreUnknownKeys = true }

    /** An OpaqueId: `<prefix>_<20 hex>`, 8..64 of [A-Za-z0-9_-]. */
    fun id(prefix: String): String = "${prefix}_${hex(10)}"

    /** The 32-hex pairing claim. */
    fun claim(): String = hex(16)

    private fun hex(bytes: Int): String {
        val b = ByteArray(bytes).also(random::nextBytes)
        return b.joinToString("") { "%02x".format(it) }
    }

    private fun envelope(type: String, id: String, turnRef: String? = null, seq: Long? = null, payload: JsonObject): String =
        buildJsonObject {
            put("v", V)
            put("type", type)
            put("id", id)
            if (turnRef != null) put("turn_ref", turnRef)
            if (seq != null) put("seq", seq)
            put("payload", payload)
        }.toString()

    /**
     * No `fw_version`: that field is the firmware's version, and the server gates it against
     * BOB_MIN_FW_VERSION; an absent version is never gated, so an APK can't be locked out by a firmware minimum.
     * `board` names the box in the server's journal, which reads "cardputer" without one; no firmware release lists it.
     */
    fun hello(formatId: Int = Olx2.FORMAT_MP3, caps: List<String> = CAPS): String =
        envelope("hello", id("hello"), payload = buildJsonObject {
            put("format_id", formatId)
            putJsonArray("caps") { caps.forEach { add(JsonPrimitive(it)) } }
            put("board", "portal")
        })

    fun pairRequest(model: String, appVersion: String, claim: String, resume: String?): String =
        envelope("pair_request", id("pairq"), payload = buildJsonObject {
            put("model", model.take(64))
            put("fw_version", appVersion.take(32))
            put("claim", claim)
            if (resume != null) put("resume", resume)
        })

    /**
     * [text]: a typed turn (welcome's typed_turn), the words a tap speaks for the person; turn_end follows with no audio.
     * [game]: a Games tile's game id (only beside [text]), so the server's one model call starts exactly that game.
     */
    fun turnStart(turnRef: String, assistantName: String?, text: String? = null, game: String? = null): String =
        envelope("turn_start", id("tstart"), turnRef = turnRef, payload = buildJsonObject {
            if (assistantName != null) put("assistant_name", assistantName)
            if (text != null) put("text", text.take(TYPED_TEXT_MAX))
            if (text != null && game != null) put("game", game)
        })

    /** protocol.ts TYPED_TEXT_MAX. */
    const val TYPED_TEXT_MAX = 200

    /**
     * protocol.ts PICTURE_ASK_QUERY_MAX (once the server half lands): the picture ask's subject in characters. The
     * detector's own bound is the same (fun.openbob.box.audio.PictureAsk.CHARS_MAX).
     */
    const val PICTURE_ASK_QUERY_MAX = 60

    /**
     * picture_ask (row 42.1 B1): the box's own ear heard a picture ask in this turn, [query] being the subject. Sent
     * only to a server that answered the hello's picture_ask cap, at most once per turn, with that turn's ref; the
     * server's vetted `picture` is still the only picture. Payload keys in contract order.
     */
    fun pictureAsk(turnRef: String, query: String): String =
        envelope("picture_ask", id("pask"), turnRef = turnRef, payload = buildJsonObject {
            put("query", query.trim().take(PICTURE_ASK_QUERY_MAX))
        })

    /** [lastSeq] is the sequence of the last audio_up frame sent, 0 when none was. */
    fun turnEnd(turnRef: String, lastSeq: Long): String =
        envelope("turn_end", id("tend"), turnRef = turnRef, seq = lastSeq, payload = JsonObject(emptyMap()))

    fun cancel(turnRef: String?): String =
        envelope("cancel", id("cancel"), turnRef = turnRef, payload = JsonObject(emptyMap()))

    /** How a ring ended, for the server's outbox: any device's ack ends the announcement for the account. */
    fun announceAck(announceId: String, action: AnnounceAction): String =
        envelope("announce_ack", id("aack"), payload = buildJsonObject {
            put("announce_id", announceId)
            put("action", action.wire)
        })

    /**
     * The box's live settings, in the contract's key order. No ring keys (both or neither: the Portal rings for the
     * default 30 s with its own sound, and takes no ring settings yet), no wake_word (not a cap) and no health keys.
     * [fwVersion] is the app version; unlike hello's, this one is only reported, never gated. [os] only after a welcome
     * that answered os_settings: true (an older server's report stays exactly as it was): Bob OS's keys, `mode` staying
     * the wire's mode under Mic off and Silent, `guest` and `camera_off` always there, and `personality` only when the box knows one (absent, the server keeps the stored one).
     */
    fun deviceState(volume: Int, muted: Boolean, mode: DeviceMode, dnd: Boolean, batteryPct: Int?, charging: Boolean?, fwVersion: String,
        os: OsReport? = null): String =
        envelope("device_state", id("dstate"), payload = buildJsonObject {
            put("volume", volume.coerceIn(0, 10))
            put("muted", muted)
            put("mode", mode.wire)
            put("dnd", dnd)
            if (os != null) {
                put("mic_off", os.micOff)
                put("silent", os.silent)
                put("dnd_until", os.dndUntilMs)
                if (os.personality != null) put("personality", os.personality.wire)
                put("guest", os.guest)
                put("camera_off", os.cameraOff)
            }
            put("battery_pct", batteryPct?.coerceIn(0, 100))
            put("charging", charging)
            put("fw_version", fwVersion.take(16))
        })

    /**
     * ui_catalog: Bob OS's voice catalog, [targets] being Catalog.wire's JSON array (what is reachable on the box now), sent
     * after a welcome that answered ui and on every change. Null when it would pass [UI_CATALOG_LIMIT_BYTES]: the server
     * would refuse it, so it is not sent at all.
     */
    fun uiCatalog(targets: String): String? {
        val text = envelope("ui_catalog", id("uicat"), payload = buildJsonObject { put("targets", json.parseToJsonElement(targets)) })
        return text.takeIf { it.toByteArray(Charsets.UTF_8).size <= UI_CATALOG_LIMIT_BYTES }
    }

    /** protocol.ts UI_RESULT_LINE_MAX. */
    const val UI_RESULT_LINE_MAX = 120

    /**
     * ui_result: the box's answer to one server `ui` (D-24.1-c), with no turn_ref or seq. [target] as received; [ok] when
     * the move was taken or changed nothing; [line] (Bob's fixed refusal line) only when not [ok], never empty.
     */
    fun uiResult(target: String, ok: Boolean, line: String?): String =
        envelope("ui_result", id("uires"), payload = buildJsonObject {
            put("target", target)
            put("ok", ok)
            line?.take(UI_RESULT_LINE_MAX)?.takeIf { !ok && it.isNotEmpty() }?.let { put("line", it) }
        })

    /** A server control message, or null when it is not JSON with a string `type`. */
    fun parse(text: String): Server? {
        val obj = try {
            json.parseToJsonElement(text) as? JsonObject
        } catch (_: Exception) {
            null
        } ?: return null
        val type = obj.str("type") ?: return null
        val turnRef = obj.str("turn_ref")
        val p = (obj["payload"] as? JsonObject) ?: JsonObject(emptyMap())
        return when (type) {
            "welcome" -> Server.Welcome(
                assistantName = p.bool("assistant_name") == true,
                deviceName = (p["device"] as? JsonObject)?.str("name"),
                osSettings = p.bool("os_settings") == true,
                typedTurn = p.bool("typed_turn") == true,
                ui = p.bool("ui") == true,
                pictureAsk = p.bool("picture_ask") == true,
            )
            "pairing_required" -> Server.PairingRequired(p.str("reason") ?: "none")
            "pair_code" -> Server.PairCode(
                pairingId = p.str("pairing_id") ?: return null,
                userCode = p.str("user_code") ?: return null,
                verificationUri = p.str("verification_uri") ?: "",
                expiresInS = p.int("expires_in") ?: 600,
            )
            "pair_resumed" -> Server.PairResumed(
                p.str("pairing_id") ?: return null,
                p.str("expires_at")?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0,
            )
            "paired" -> Server.Paired(p.str("device_token") ?: return null, p.str("name") ?: "Bob")
            "pair_expired" -> Server.PairEnded(denied = false)
            "pair_denied" -> Server.PairEnded(denied = true)
            "status" -> Server.Status(turnRef, p.str("stage") ?: return null)
            "reply_text" -> Server.ReplyText(turnRef, p.str("heard") ?: "", p.str("reply") ?: "")
            "playback_start" -> Server.PlaybackStart(turnRef)
            "playback_end" -> Server.PlaybackEnd(turnRef)
            "end_of_turn" -> Server.EndOfTurn(turnRef)
            // The caption's words are the person's: kept for the screen only, never printed (Transcript.toString).
            "transcript" -> p.bool("final")?.let {
                val text = p.str("text").orEmpty()
                Server.Transcript(turnRef, it && text.isNotBlank(), text)
            } ?: Server.Other(type)
            "error" -> Server.Error(turnRef, p.str("code") ?: "INTERNAL")
            "express" -> Server.Express(p.str("emotion") ?: return null, p.int("seconds") ?: 3)
            "scene" -> Server.Scene(p.str("scene") ?: return null, p.int("seconds") ?: 3, p.str("label"), p.long("value"))
            "timers_state" -> Server.Timers(
                (p["timers"] as? JsonArray)?.mapNotNull { t ->
                    val o = t as? JsonObject ?: return@mapNotNull null
                    Server.Timer(o.str("id") ?: return@mapNotNull null, o.str("kind") ?: "timer", o.str("label") ?: "", o.long("fires_in_ms") ?: 0)
                } ?: emptyList()
            )
            // device_ui's command: Bob OS checks the target and value itself (decision D27).
            "ui" -> p.str("target")?.let { Server.Ui(it, p.str("value"), p.bool("confirm") == true) } ?: Server.Other(type)
            "update_required" -> Server.UpdateRequired
            // A field outside the contract reads as absent; the ring settings and wake_word are not the Portal's yet, nor
            // the Bob OS key it has no setting for (night).
            "device_control" -> Server.DeviceControl(
                volume = p.int("volume")?.takeIf { it in 0..10 },
                muted = p.bool("muted"),
                mode = DeviceMode.of(p.str("mode")),
                dnd = p.bool("dnd"),
                micOff = p.bool("mic_off"),
                silent = p.bool("silent"),
                // The wire's null (no end) is 0 here; absent is null.
                dndUntilMs = if (p["dnd_until"] is JsonNull) 0 else p.long("dnd_until")?.takeIf { it > 0 },
                // settings.ts NotificationPrivacySchema's lowercase names; any other value reads as absent.
                notificationPrivacy = p.str("notification_privacy")?.let { w -> NotificationPrivacy.entries.firstOrNull { it.name.lowercase() == w } },
                personality = Personality.of(p.str("personality")),
                ambient = (p["ambient"] as? JsonObject)?.let(::ambient),
                ambientPhotos = p.str("ambient_photos")?.let { w -> Server.AmbientPhotos.entries.firstOrNull { it.name.lowercase() == w } },
                voiceCommands = p["voice_commands"]?.let(::voiceCommands),
            )
            "selfie" -> p.str("selfie_id")?.takeIf(SELFIE_ID::matches)?.let { id ->
                Server.Selfie(id, (p.int("countdown_s") ?: Server.Selfie.COUNTDOWN_S).coerceIn(1, 10),
                    (p.int("preview_s") ?: Server.Selfie.PREVIEW_S).coerceIn(1, 10))
            } ?: Server.Other(type)
            // An already-cleared picture (row 42.5): every field in PictureDtoSchema's bounds, or dropped like any invalid message.
            "picture" -> picture(p) ?: Server.Other(type)
            // The game state for the Game layout (E-9.1-g): every field in GamePayloadSchema's bounds, or dropped.
            "game" -> game(p) ?: Server.Other(type)
            // body is not the Portal's: it shows the title. A kind outside the server's six (AnnounceKindSchema) is dropped.
            "announce" -> p.str("announce_id")?.takeIf(ANNOUNCE_ID::matches)?.let { id ->
                p.str("kind")?.takeIf { it in ANNOUNCE_KINDS }?.let { kind ->
                    Server.Announce(id, kind, p.str("title") ?: "", p.bool("ring") == true, p.long("expires_at") ?: 0)
                }
            } ?: Server.Other(type)
            else -> Server.Other(type)
        }
    }

    /** protocol.ts PictureDtoSchema (lengths in characters, code points, as the server counts); any field out of bounds is null. */
    private fun picture(p: JsonObject): Server.Picture? {
        return Server.Picture(
            pictureId = p.str("picture_id")?.takeIf(PICTURE_ID::matches) ?: return null,
            caption = p.str("caption")?.takeIf { it.codePointCount(0, it.length) in 1..PICTURE_CAPTION_MAX } ?: return null,
            source = p.str("source")?.takeIf { it.codePointCount(0, it.length) in 1..PICTURE_SOURCE_MAX } ?: return null,
            // A number only: the server never sends "15", and intOrNull would read the string.
            seconds = (p["seconds"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 1..30 } ?: return null,
            layout = p.str("layout")?.let { w -> Server.Picture.Layout.entries.firstOrNull { it.name.lowercase() == w } } ?: return null,
        )
    }

    /**
     * protocol.ts GamePayloadSchema (E-9.1-e2): the three status words, at most six integer scores (GAME_MAX_PLAYERS),
     * a non-negative turn index or the wire's null, and the turn_start.game id rule in 1..40 characters. Every field
     * present and in bounds, else null (the message is dropped like any invalid one).
     */
    private fun game(p: JsonObject): Server.Game? {
        val status = p.str("status")?.let { w -> Server.Game.Status.entries.firstOrNull { it.name.lowercase() == w } } ?: return null
        val scores = p["scores"] as? JsonArray ?: return null
        if (scores.size > GAME_SCORES_MAX) return null
        val values = scores.map { s ->
            (s as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull ?: return null
        }
        val turn = p["turn_index"] ?: return null
        val turnIndex = when (turn) {
            is JsonNull -> null
            // A number only: the server never sends "2", and intOrNull would read the string.
            is JsonPrimitive -> if (turn.isString) return null else turn.intOrNull?.takeIf { it >= 0 } ?: return null
            else -> return null
        }
        val game = p.str("game")?.takeIf(GAME_NAME::matches) ?: return null
        return Server.Game(status, values, turnIndex, game)
    }

    /** settings.ts AmbientSettingsSchema (strict): every field present and in range, kinds known and unique; else null. */
    private fun ambient(o: JsonObject): Server.Ambient? {
        val kinds = (o["kinds"] as? JsonArray)?.map { k ->
            (k as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { w -> Server.AmbientKind.entries.firstOrNull { it.name.lowercase() == w } }
                ?: return null
        } ?: return null
        if (kinds.toSet().size != kinds.size) return null
        return Server.Ambient(
            enabled = o.bool("enabled") ?: return null,
            startAfterS = o.int("start_after_s")?.takeIf { it in 30..3600 } ?: return null,
            slideS = o.int("slide_s")?.takeIf { it in 5..120 } ?: return null,
            kinds = kinds,
        )
    }

    /**
     * settings.ts VoiceCommandsSchema (D-25.2-b): up to [VOICE_TARGETS_MAX] target ids with 1..[VOICE_PHRASES_MAX] phrases of
     * 1..[VOICE_PHRASE_MAX] characters each, and up to [VOICE_TARGETS_MAX] disabled ids. Anything outside it is null: the
     * whole key is dropped, never half of it.
     */
    private fun voiceCommands(e: JsonElement): VoiceCommands? {
        val o = e as? JsonObject ?: return null
        val aliases = o["aliases"] as? JsonObject ?: return null
        val disabled = o["disabled"] as? JsonArray ?: return null
        if (aliases.size > VOICE_TARGETS_MAX || disabled.size > VOICE_TARGETS_MAX) return null
        val map = aliases.mapValues { (id, v) ->
            if (!UI_TARGET_ID.matches(id)) return null
            val phrases = (v as? JsonArray)?.takeIf { it.size in 1..VOICE_PHRASES_MAX } ?: return null
            phrases.map { ph -> (ph as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.length <= VOICE_PHRASE_MAX && NO_CONTROL.matches(it) } ?: return null }
        }
        val off = disabled.map { d -> (d as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(UI_TARGET_ID::matches) ?: return null }
        return VoiceCommands(map, off.toSet())
    }

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull
    private fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull
    private fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.booleanOrNull
}

/** The server messages the Portal acts on. */
sealed interface Server {
    /**
     * [osSettings]: the server takes Bob OS's keys in device_state (it answered the hello's cap os_settings). [ui]: it takes
     * ui_catalog (the hello's cap ui), so it offers the device_ui tool. [pictureAsk]: it takes the box's local picture ask
     * (the hello's cap picture_ask), so a turn's ask may go up (row 42.1 B1).
     */
    data class Welcome(
        val assistantName: Boolean, val deviceName: String?, val osSettings: Boolean = false, val typedTurn: Boolean = false, val ui: Boolean = false,
        val pictureAsk: Boolean = false,
    ) : Server
    data class PairingRequired(val reason: String) : Server
    data class PairCode(val pairingId: String, val userCode: String, val verificationUri: String, val expiresInS: Int) : Server
    /**
     * The pending pairing survived a reconnect (cap pair_resume): the code the box stored is still good; the server never
     * re-sends it. [expiresAtMs] is the server's expiry (epoch ms, its clock; 0 when absent or unreadable).
     */
    data class PairResumed(val pairingId: String, val expiresAtMs: Long = 0) : Server
    data class Paired(val deviceToken: String, val name: String) : Server
    data class PairEnded(val denied: Boolean) : Server
    data class Status(val turnRef: String?, val stage: String) : Server
    data class ReplyText(val turnRef: String?, val heard: String, val reply: String) : Server
    data class PlaybackStart(val turnRef: String?) : Server
    data class PlaybackEnd(val turnRef: String?) : Server
    data class EndOfTurn(val turnRef: String?) : Server
    /**
     * A live caption (cap transcript): [final] is the sentence understood, before the agent runs; [text] the words so far,
     * for the screen only. The words are the person's, so [toString] never prints them (no log can carry them).
     */
    data class Transcript(val turnRef: String?, val final: Boolean, val text: String = "") : Server {
        override fun toString(): String = "Transcript(turnRef=$turnRef, final=$final, text=<${text.length} chars>)"
    }
    data class Error(val turnRef: String?, val code: String) : Server
    data class Express(val emotion: String, val seconds: Int) : Server
    data class Scene(val scene: String, val seconds: Int, val label: String?, val value: Long?) : Server
    data class Timer(val id: String, val kind: String, val label: String, val firesInMs: Long)
    data class Timers(val timers: List<Timer>) : Server
    data object UpdateRequired : Server
    /** device_ui's command: reach [target] (a Catalog id) with [value]; [confirm] asks first with the confirm card. */
    data class Ui(val target: String, val value: String?, val confirm: Boolean) : Server
    /**
     * A settings change from the web; null = not in this message. [volume] is 0..10. [micOff], [silent] and [dndUntilMs]
     * (epoch ms, a timed do not disturb's end; 0 for the wire's null, no end) are Bob OS's, sent only after the hello's cap
     * os_settings.
     */
    data class DeviceControl(
        val volume: Int? = null, val muted: Boolean? = null, val mode: DeviceMode? = null, val dnd: Boolean? = null,
        val micOff: Boolean? = null, val silent: Boolean? = null, val dndUntilMs: Long? = null,
        val notificationPrivacy: NotificationPrivacy? = null, val personality: Personality? = null,
        val ambient: Ambient? = null, val ambientPhotos: AmbientPhotos? = null, val voiceCommands: VoiceCommands? = null,
    ) : Server {
        /** It carries a Bob OS key: Bob OS applies those (BoxMachine has no such setting of its own). */
        val forOs: Boolean get() = micOff != null || silent != null || dndUntilMs != null || notificationPrivacy != null ||
            personality != null || ambient != null || ambientPhotos != null || voiceCommands != null
    }
    /** The slideshow from the web (settings.ts AmbientSettingsSchema): [startAfterS] 30..3600, [slideS] 5..120. */
    data class Ambient(val enabled: Boolean, val startAfterS: Int, val slideS: Int, val kinds: List<AmbientKind>)
    /** settings.ts AMBIENT_KINDS, lowercase on the wire. */
    enum class AmbientKind { PHOTOS, TASKS, ROUTINES, TIMERS, CALENDAR }
    /** settings.ts AmbientPhotosSchema, lowercase on the wire. */
    enum class AmbientPhotos { SELFIES, SELFIES_AND_CHAT }
    /** Take a photo after a [countdownS] countdown, post it to the selfie upload, show it for [previewS]. */
    data class Selfie(val selfieId: String, val countdownS: Int, val previewS: Int) : Server {
        companion object {
            /** A selfie without its timings (the control channel's take_selfie) counts down and shows for these. */
            const val COUNTDOWN_S = 3
            const val PREVIEW_S = 4
        }
    }
    /**
     * A card the server pushes: a fired timer or alarm ([ring]: no audio follows), a reminder or notice. The server
     * replays it until [expiresAtMs] (epoch ms, its clock; 0 when absent).
     */
    data class Announce(val announceId: String, val kind: String, val title: String, val ring: Boolean, val expiresAtMs: Long = 0) : Server
    /**
     * An already-cleared picture to show for [seconds]: the box fetches it by [pictureId] from Bob's own picture route
     * (there is never a URL on the wire). [Layout.CLUE] leaves room for a game's clue.
     */
    data class Picture(val pictureId: String, val caption: String, val source: String, val seconds: Int, val layout: Layout) : Server {
        enum class Layout { FULL, CLUE }
    }
    data class Other(val type: String) : Server
    /**
     * The game state the server pushes for the box's Game layout (E-9.1-g), sent only to a box whose hello caps list
     * `game` (protocol.ts GamePayloadSchema): [status] how the game stands, [scores] one integer per player (at most
     * six, position-keyed), [turnIndex] whose turn it is (null: no turn — ended, or waiting to start) and [game] the id
     * the box itself sent in turn_start, so it matches the tile it tapped. The last one received wins (BoxMachine).
     */
    data class Game(val status: Status, val scores: List<Int>, val turnIndex: Int?, val game: String) : Server {
        /** protocol.ts GamePayloadSchema's status enum (the row's own 'active' goes out as 'playing'). */
        enum class Status { PLAYING, PAUSED, ENDED }
    }
}

/**
 * What Bob OS adds to device_state for a server that takes it (welcome's os_settings): the mic held off (its switch, the
 * Mic off mode, privacy), Silent, a timed do not disturb's end (epoch ms; null when off or with no end of its own),
 * whether a guest is at the box, the camera held off (its switch, privacy: the server then offers no selfie), and Bob's
 * personality when the box knows one (null: not reported, the server keeps the stored one).
 */
data class OsReport(val micOff: Boolean, val silent: Boolean, val dndUntilMs: Long?, val guest: Boolean, val cameraOff: Boolean = false,
    val personality: Personality? = null)

/** How Bob talks and moves (apps/api/src/devices/settings.ts PersonalitySchema). */
enum class Personality(val wire: String) {
    CHEERFUL("cheerful"),
    CALM("calm"),
    PLAYFUL("playful"),
    GENTLE("gentle");

    companion object {
        /** The wire's name, or null for anything outside the server's four. */
        fun of(wire: String?): Personality? = entries.firstOrNull { it.wire == wire }
    }
}

/** How a ring or an alert ended, as announce_ack says it (protocol.ts AnnounceActionSchema). */
enum class AnnounceAction(val wire: String) {
    /** An alert (reminder, notice, urgent, baby) was shown (row 11.1). */
    PLAYED("played"),
    /** A tap, its Stop or the wake word. */
    DISMISSED("dismissed"),
    /** It rang its full time with nobody there. */
    MISSED("missed"),
}

/** How a person starts a turn (apps/api/src/devices/settings.ts DeviceModeSchema). */
enum class DeviceMode(val wire: String) {
    PTT("ptt"),
    WAKE("wake"),
    /** Bob only speaks announcements: no tap, no wake word. */
    ANNOUNCE_ONLY("announce_only");

    companion object {
        fun of(wire: String?): DeviceMode? = entries.firstOrNull { it.wire == wire }
    }
}
