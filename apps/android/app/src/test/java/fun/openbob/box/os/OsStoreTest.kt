package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import `fun`.openbob.box.wire.Server
import org.junit.Test

/** Bob OS's settings as the box keeps them across a restart: one JSON line in his settings store. */
class OsStoreTest {
    private val changed = OsSettings(
        pins = listOf("app:settings", "app:media:gallery"),
        night = NightSettings(scheduleOn = false, fromMin = 21 * 60 + 30, untilMin = 6 * 60),
        brightness = 40,
        edits = CommandEdits(aliases = mapOf("app:music" to listOf("tunes", "play some tunes")), disabled = setOf("privacy")),
        mode = Mode.MIC_OFF,
        notificationPrivacy = NotificationPrivacy.PRIVATE,
        privacy = true,
        camera = false,
        beforeMicOff = Mode.SILENT,
        dndUntilMs = 1_800_000_900_000L,
        guest = "Grandma",
        people = listOf("Grandma", "Sam"),
        person = "Grandma",
    )

    /** E-9.1-a: the scene and its pin survive a reload; one this build does not know is the default, unpinned. */
    @Test
    fun theSceneSurvivesAReloadAndAnUnknownOneIsNormal() {
        val kitchen = changed.copy(scene = "kitchen", sceneManual = true)
        assertEquals(kitchen, OsStore.decode(OsStore.encode(kitchen)))
        assertEquals("conversation", OsStore.decode("""{"scene":"disco","scene_manual":true}""").scene)
        assertEquals(false, OsStore.decode("""{"scene":"disco","scene_manual":true}""").sceneManual)
        assertEquals("conversation", OsStore.decode("""{"scene":7}""").scene)
        assertEquals(OsSettings(), OsStore.decode("""{}"""))
    }

    /** E-9.1-f: the do not disturb the Call scene took comes back, so leaving after a restart still gives it back. */
    @Test
    fun theCallScenesDoNotDisturbBeforeComesBack() {
        val inCall = changed.copy(scene = "video_call", callDndBefore = 0L)
        assertEquals(inCall, OsStore.decode(OsStore.encode(inCall)))
        assertEquals(1_800_000_900_000L, OsStore.decode("""{"call_dnd_before":1800000900000}""").callDndBefore)
        assertEquals(null, OsStore.decode("""{"call_dnd_before":-5}""").callDndBefore)
    }

    @Test
    fun everySettingComesBackAsItWasSaved() {
        assertEquals(changed, OsStore.decode(OsStore.encode(changed)))
        // A guest who gave no name is still a guest; the household is none.
        assertEquals("", OsStore.decode(OsStore.encode(changed.copy(guest = ""))).guest)
        assertEquals(null, OsStore.decode(OsStore.encode(changed.copy(guest = null))).guest)
        assertEquals(null, OsStore.decode("""{"guest":7}""").guest)
        assertEquals(OsSettings(), OsStore.decode(OsStore.encode(OsSettings())))
        // No brightness of its own is kept as none, never as 0.
        assertEquals(null, OsStore.decode(OsStore.encode(changed.copy(brightness = null))).brightness)
    }

    /** Row 26.3: up to 8 past guests, most recent first, trimmed, capped and de-duplicated ignoring case. */
    @Test
    fun pastGuestsAreKeptMostRecentFirstDeduplicatedAndCapped() {
        var list = emptyList<String>()
        for (n in listOf("Ann", "  Bo  ", "", "   ", "ann", "C" + "x".repeat(60))) list = PastGuests.add(list, n)
        assertEquals(listOf("C" + "x".repeat(39), "ann", "Bo"), list)
        for (i in 1..10) list = PastGuests.add(list, "Guest $i")
        assertEquals(PastGuests.MAX, list.size)
        assertEquals("Guest 10", list.first())
        val saved = changed.copy(pastGuests = list)
        assertEquals(saved, OsStore.decode(OsStore.encode(saved)))
        // A saved line with duplicates or blanks is cleaned the same way.
        assertEquals(listOf("A", "b"), OsStore.decode("""{"past_guests":["A"," a ","","b"]}""").pastGuests)
    }

    /** Row 26.1: the household's names and the last pick survive a restart; "" is Just Bob; a stale name is dropped. */
    @Test
    fun namesAndTheLastPickComeBackAndAStaleNameIsDropped() {
        val saved = changed.copy(people = listOf("Grandma", "Sam"), person = "Sam")
        assertEquals(saved, OsStore.decode(OsStore.encode(saved)))
        assertEquals("", OsStore.decode(OsStore.encode(saved.copy(person = ""))).person)
        assertNull(OsStore.decode(OsStore.encode(saved.copy(person = null))).person)
        // A saved name that is no longer in the list is not a person any more; a bad person value keeps the default.
        val stale = OsStore.decode("""{"people":["Sam"],"person":"Grandma"}""")
        assertEquals(null, stale.person)
        assertEquals(OsSettings(), OsStore.decode("""{"person":"Grandma"}"""))
        assertEquals(listOf("A", "b"), OsStore.decode("""{"people":["A"," a ","","b"]}""").people)
        // A line from before this build has neither key: it keeps the defaults (and its own pins).
        assertEquals(OsSettings(pins = listOf("app:settings")), OsStore.decode("""{"pins":["app:settings"]}"""))
    }

    @Test
    fun nothingSavedOrALineThatCannotBeReadKeepsTheDefaults() {
        val defaults = OsSettings(pins = listOf("app:time:timers"))
        for (text in listOf(null, "", "not json", "[1, 2]", "{\"pins\": 7, \"mode\": \"disco\", \"night\": \"late\"}")) {
            assertEquals(text, defaults, OsStore.decode(text, defaults))
        }
    }

    /** A line from an older build holds fewer settings: each one it lacks keeps its default, and one it does not know is skipped. */
    @Test
    fun aSettingTheLineLacksKeepsItsDefault() {
        val read = OsStore.decode("""{"pins":["app:settings"],"privacy":true,"from_a_newer_build":[1]}""")
        assertEquals(OsSettings(pins = listOf("app:settings"), privacy = true), read)
    }

    /** Row 2.2: the slideshow's settings from the web are kept; a line from before them, or a bad one, keeps the defaults. */
    @Test
    fun theSlideshowsSettingsAreKeptAndAnOldLineKeepsTheDefaults() {
        val web = AmbientSettings(
            enabled = true, startAfterMs = 300_000, slideMs = 20_000,
            kinds = listOf(Server.AmbientKind.TIMERS, Server.AmbientKind.PHOTOS), photos = Server.AmbientPhotos.SELFIES_AND_CHAT,
        )
        val kept = changed.copy(ambient = web)
        assertEquals(kept, OsStore.decode(OsStore.encode(kept)))
        // A touch's pause is never kept.
        assertEquals(web, OsStore.decode(OsStore.encode(changed.copy(ambient = web.copy(paused = true)))).ambient)
        val off = OsSettings(ambient = AmbientSettings(enabled = false))
        assertEquals(off.ambient, OsStore.decode("""{"pins":["app:settings"]}""", off).ambient)
        val bad = """{"ambient":{"enabled":"yes","start_after_ms":1,"slide_ms":-4,"kinds":["disco"],"photos":7}}"""
        assertEquals(off.ambient, OsStore.decode(bad, off).ambient)
    }
}
