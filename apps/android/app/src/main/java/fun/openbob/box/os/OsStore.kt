package `fun`.openbob.box.os

import `fun`.openbob.box.wire.Personality
import `fun`.openbob.box.wire.Server
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * Bob OS's settings ([OsSettings]) as the one JSON line the box keeps across restarts, beside Bob's own in his settings
 * store, the web's slideshow settings (row 2.2) included.
 */
object OsStore {
    fun encode(s: OsSettings): String = buildJsonObject {
        putJsonArray("pins") { s.pins.forEach { add(JsonPrimitive(it)) } }
        putJsonObject("night") {
            put("on", s.night.scheduleOn)
            put("from", s.night.fromMin)
            put("until", s.night.untilMin)
        }
        put("brightness", s.brightness)
        putJsonObject("edits") {
            putJsonObject("aliases") { for ((id, phrases) in s.edits.aliases) put(id, buildJsonArray { phrases.forEach { add(JsonPrimitive(it)) } }) }
            putJsonArray("disabled") { s.edits.disabled.forEach { add(JsonPrimitive(it)) } }
        }
        put("mode", s.mode.value)
        put("notification_privacy", s.notificationPrivacy.name.lowercase())
        put("privacy", s.privacy)
        put("camera", s.camera)
        put("before_mic_off", s.beforeMicOff.value)
        put("dnd_until", s.dndUntilMs)
        put("guest", s.guest)
        putJsonArray("past_guests") { s.pastGuests.forEach { add(JsonPrimitive(it)) } }
        putJsonArray("people") { s.people.forEach { add(JsonPrimitive(it)) } }
        put("person", s.person)
        put("world_clocks", WorldClocks.encode(s.worldClocks))
        put("family_notes", FamilyBoard.encode(s.familyNotes))
        s.personality?.let { put("personality", it.wire) }
        put("scene", s.scene)
        put("scene_manual", s.sceneManual)
        put("touch_sounds", s.touchSounds)
        put("kitchen_before", s.kitchenBefore)
        put("kitchen_raised", s.kitchenRaised)
        put("call_dnd_before", s.callDndBefore)
        put("seen", s.seen)
        putJsonObject("ambient") {
            put("enabled", s.ambient.enabled)
            put("start_after_ms", s.ambient.startAfterMs)
            put("slide_ms", s.ambient.slideMs)
            putJsonArray("kinds") { s.ambient.kinds.forEach { add(JsonPrimitive(it.name.lowercase())) } }
            put("photos", s.ambient.photos.name.lowercase())
        }
    }.toString()

    /**
     * The settings in [text] over [defaults]: nothing saved, a line that cannot be read, a setting it lacks (an older
     * build's line) or one that makes no sense each keep the default, and what it does not know is skipped.
     */
    fun decode(text: String?, defaults: OsSettings = OsSettings()): OsSettings {
        val o = text?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() } as? JsonObject ?: return defaults
        val night = o["night"] as? JsonObject
        val edits = o["edits"] as? JsonObject
        val people = strings(o["people"])?.let(People::clean) ?: defaults.people
        return defaults.copy(
            pins = strings(o["pins"]) ?: defaults.pins,
            night = NightSettings(
                scheduleOn = night.bool("on") ?: defaults.night.scheduleOn,
                fromMin = night.int("from")?.takeIf { it in MINUTES } ?: defaults.night.fromMin,
                untilMin = night.int("until")?.takeIf { it in MINUTES } ?: defaults.night.untilMin,
            ),
            brightness = if (o["brightness"] is JsonNull) null else o.int("brightness") ?: defaults.brightness,
            edits = CommandEdits(
                aliases = (edits?.get("aliases") as? JsonObject)?.mapNotNull { (id, phrases) -> strings(phrases)?.let { id to it } }?.toMap()
                    ?: defaults.edits.aliases,
                disabled = strings(edits?.get("disabled"))?.toSet() ?: defaults.edits.disabled,
            ),
            mode = Mode.of(o.string("mode")) ?: defaults.mode,
            notificationPrivacy = NotificationPrivacy.entries.firstOrNull { it.name.lowercase() == o.string("notification_privacy") }
                ?: defaults.notificationPrivacy,
            privacy = o.bool("privacy") ?: defaults.privacy,
            camera = o.bool("camera") ?: defaults.camera,
            beforeMicOff = Mode.of(o.string("before_mic_off")) ?: defaults.beforeMicOff,
            dndUntilMs = o.long("dnd_until")?.takeIf { it >= 0 } ?: defaults.dndUntilMs,
            // null is the household; a name ("" for none given) a guest. Anything else keeps the default.
            guest = if (o["guest"] is JsonNull) null else o.string("guest")?.trim()?.take(PastGuests.NAME_MAX) ?: defaults.guest,
            pastGuests = strings(o["past_guests"])?.let(PastGuests::clean) ?: defaults.pastGuests,
            people = people,
            // null is "the picker was never answered"; "" is Just Bob (kept, so it is not asked again); a name is kept only
            // while it is still one of the box's own (a forgotten name leaves no stale person behind).
            person = if (o["person"] is JsonNull) null
                else o.string("person")?.let { s -> if (s.isEmpty()) "" else People.saved(people, s) } ?: defaults.person,
            worldClocks = o.string("world_clocks")?.let(WorldClocks::parse) ?: defaults.worldClocks,
            familyNotes = o.string("family_notes")?.let(FamilyBoard::parse) ?: defaults.familyNotes,
            personality = Personality.of(o.string("personality")) ?: defaults.personality,
            ambient = ambient(o["ambient"] as? JsonObject, defaults.ambient),
            touchSounds = o.bool("touch_sounds") ?: defaults.touchSounds,
            kitchenBefore = o.int("kitchen_before") ?: defaults.kitchenBefore,
            kitchenRaised = o.int("kitchen_raised") ?: defaults.kitchenRaised,
            callDndBefore = o.long("call_dnd_before")?.takeIf { it >= 0 } ?: defaults.callDndBefore,
            // Meet Bob (plan section 34): a line from before this build lacks the key, so the tour is un-seen and runs
            // once on this build's first welcome — the plan's "or the first start of a build with Bob OS".
            seen = o.bool("seen") ?: defaults.seen,
        ).let { s ->
            // A scene this build does not know is the default, unpinned.
            val scene = o.string("scene")
            if (scene != null && scene !in Catalog.SCENES) s.copy(scene = Catalog.SCENES.first(), sceneManual = false)
            else s.copy(scene = scene ?: defaults.scene, sceneManual = o.bool("scene_manual") ?: defaults.sceneManual)
        }
    }

    /** The slideshow as saved over [d]: each field it lacks, out of range or unknown keeps the default. */
    private fun ambient(a: JsonObject?, d: AmbientSettings): AmbientSettings = AmbientSettings(
        enabled = a.bool("enabled") ?: d.enabled,
        startAfterMs = a.long("start_after_ms")?.takeIf { it in 30_000L..3_600_000L } ?: d.startAfterMs,
        slideMs = a.long("slide_ms")?.takeIf { it in 5_000L..120_000L } ?: d.slideMs,
        kinds = strings(a?.get("kinds"))?.map { w -> Server.AmbientKind.entries.firstOrNull { it.name.lowercase() == w } ?: return d }
            ?.distinct() ?: d.kinds,
        photos = Server.AmbientPhotos.entries.firstOrNull { it.name.lowercase() == a.string("photos") } ?: d.photos,
    )

    private val MINUTES = 0 until 24 * 60

    private fun JsonObject?.prim(key: String): JsonPrimitive? = this?.get(key) as? JsonPrimitive
    private fun JsonObject?.bool(key: String): Boolean? = prim(key)?.takeUnless { it.isString }?.booleanOrNull
    private fun JsonObject?.int(key: String): Int? = prim(key)?.takeUnless { it.isString }?.intOrNull
    private fun JsonObject?.long(key: String): Long? = prim(key)?.takeUnless { it.isString }?.longOrNull
    private fun JsonObject?.string(key: String): String? = prim(key)?.takeIf { it.isString }?.contentOrNull

    /** A JSON array of strings, or null for anything else. */
    private fun strings(e: JsonElement?): List<String>? =
        (e as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null }
}
