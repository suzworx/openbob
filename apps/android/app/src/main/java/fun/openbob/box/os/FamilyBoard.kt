package `fun`.openbob.box.os

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** A note on the Family board: when it was left ([id], epoch ms, also its time on the card), who it is for and its words. */
data class Note(val id: Long, val forWho: String, val text: String)

/**
 * The Family board (row 39.8, `app:family:board`): short notes the household leaves each other on the box ("Dad: dinner is
 * ready!"), kept on the box in [OsSettings.familyNotes], the newest first, [MAX] at most. Leaving one is open to everyone
 * ([ADD], a tap's value [addValue], or said: "Dad: Dinner is ready!" from the server's device_ui); taking one off asks the grown-up sum ([DELETE], the note's id; decision D28),
 * as a photo's removal does.
 */
object FamilyBoard {
    const val ADD = "setting:family:note"
    const val DELETE = "setting:family:note-delete"
    const val MAX = 12
    const val TEXT_MAX = 80
    private const val WHO_MAX = 24

    /** Who a note is for: the household's names a child taps. */
    val WHO: List<String> = listOf("Everyone", "Mum", "Dad", "Kids")

    /** The big preset notes a child can leave with one tap. */
    val PRESETS: List<String> = listOf("Dinner is ready!", "I love you!", "Come and play!", "Time for bed!", "Back soon!", "Well done!")

    /** [list] with a new note for [forWho] at [now] first; blank words change nothing, and the oldest falls off past [MAX]. */
    fun add(list: List<Note>, forWho: String, text: String, now: Long): List<Note> {
        val who = forWho.trim().take(WHO_MAX)
        val words = text.trim().take(TEXT_MAX)
        if (who.isEmpty() || words.isEmpty()) return list
        // Two taps in the same millisecond still get two ids, so a removal never takes both.
        val id = list.maxOfOrNull { it.id }?.let { maxOf(now, it + 1) } ?: now
        return (listOf(Note(id, who, words)) + list).take(MAX)
    }

    fun remove(list: List<Note>, id: Long): List<Note> = list.filterNot { it.id == id }

    /** [ADD]'s value: who, a line break, the words. */
    fun addValue(forWho: String, text: String): String = "$forWho\n$text"

    /** Who and the words in [ADD]'s value (a tap's [addValue], or voice's "Dad: words" for one of [WHO]), or null when it is not one. */
    fun parseAdd(raw: String?): Pair<String, String>? {
        if (raw == null) return null
        val tapped = raw.split('\n', limit = 2).takeIf { it.size == 2 }
        val parts = tapped ?: raw.split(':', limit = 2).takeIf { it.size == 2 } ?: return null
        val who = if (tapped != null) parts[0].trim() else WHO.firstOrNull { it.equals(parts[0].trim(), ignoreCase = true) } ?: return null
        return (who to parts[1].trim()).takeIf { it.first.isNotEmpty() && it.second.isNotEmpty() }
    }

    fun encode(list: List<Note>): String = buildJsonArray {
        for (n in list) add(buildJsonObject {
            put("id", n.id)
            put("for", n.forWho)
            put("text", n.text)
        })
    }.toString()

    /** The notes in [raw]: anything unreadable is skipped, each id once, the newest first, [MAX] at most. */
    fun parse(raw: String?): List<Note> {
        val arr = raw?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() } as? JsonArray ?: return emptyList()
        return arr.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val id = (o["id"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull ?: return@mapNotNull null
            val who = (o["for"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.take(WHO_MAX)
            val text = (o["text"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.take(TEXT_MAX)
            if (who.isNullOrEmpty() || text.isNullOrEmpty()) null else Note(id, who, text)
        }.distinctBy { it.id }.sortedByDescending { it.id }.take(MAX)
    }

    /** What a note's Read says for the person (a typed turn), so Bob reads it out: "... Dad, Dinner is ready!". */
    fun readAsk(n: Note): String = "Read this family note out loud, just as it is: ${n.forWho}, ${n.text}"
}
