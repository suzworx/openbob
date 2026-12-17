package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.os.Catalog
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The Games app (row 39.4): one tile for each of Bob's voice games, pinned to the server's registry by the committed
 * fixture src/test/resources/os/games.json (apps/api/tests/contract/android-games.test.ts checks it against
 * registeredGames()); a tap speaks for the person as a child would. UPDATE_WIRE_FIXTURES=1 rewrites the fixture.
 */
class GamesAppTest {
    @Test fun theTilesAreTheServersGames() {
        val file = File("src/test/resources/os/games.json")
        val text = GAMES.joinToString(",", "[", "]") { """{"id":"${it.id}","title":"${it.title}"}""" }
        if (System.getenv("UPDATE_WIRE_FIXTURES") == "1") file.writeText(text + "\n")
        assertTrue("missing fixture ${file.path}; run with UPDATE_WIRE_FIXTURES=1", file.exists())
        val pinned = (Json.parseToJsonElement(file.readText()) as JsonArray).map { it as JsonObject }
            .map { it.getValue("id").jsonPrimitive.content to it.getValue("title").jsonPrimitive.content }
        assertEquals(pinned, GAMES.map { it.id to it.title })
    }

    @Test fun aTapAsksToPlayTheGameByName() {
        assertEquals("Let's play Animal Riddles!", gameAsk(GAMES.first { it.id == "animal_riddles" }))
        assertEquals("Let's play Simon Says!", gameAsk(GAMES.first { it.id == "simon_says" }))
        // A tile holds a one-word title's room and about eleven characters of line (Tile).
        assertTrue(GAMES.all { it.line.length <= 16 })
    }

    /** Plan 42.9: a preset the box has never heard of still gets a tile (the default glyph) and its tap starts it. */
    @Test fun anUnknownPresetFromTheServerGetsADefaultTileThatStartsIt() {
        val games = parseGames("""{"games":[{"game":"animal_riddles","title":"Animal Riddles","bands":["kid"]},""" +
            """{"game":"word_chain","title":"Word Chain","bands":["kid","grown"]},{"game":"Bad Id","title":"x","bands":[]}]}""")!!
        assertEquals(listOf("animal_riddles", "word_chain"), games.map { it.id })
        val tile = games.last()
        assertEquals(`fun`.openbob.box.ui.os.OsIcons.gamepad, tile.icon)
        assertEquals(DEFAULT_LINE, tile.line)
        assertEquals(`fun`.openbob.box.ui.os.OsIcons.pawPrint, games.first().icon)
        val asked = mutableListOf<Triple<String, Boolean, String?>>()
        val went = mutableListOf<String>()
        startGame(tile, { text, listen, id -> asked += Triple(text, listen, id) }, { to, _ -> went += to })
        assertEquals(listOf(Triple("Let's play Word Chain!", true, "word_chain")), asked)
        assertEquals(listOf("home"), went)
        assertEquals(null, parseGames("not json"))
    }

    /** I-42.9-b4: the slideshow, stories and pictionary presets each get their own glyph and a short warm line. */
    @Test fun theSlideshowStoriesAndPictionaryPresetsHaveTheirOwnTiles() {
        val tiles = listOf("slideshow", "stories", "pictionary").map { gameTile(it, it) }
        assertEquals(listOf("Your photos", "Story time!", "Guess the picture!"), tiles.map { it.line })
        assertEquals(listOf(`fun`.openbob.box.ui.os.OsIcons.images, AppIcons.book, `fun`.openbob.box.ui.os.OsIcons.brush), tiles.map { it.icon })
    }

    /** D39: open to everyone, no grown-up sum; not in the guest set (D31: photos, music, timers only). */
    @Test fun gamesIsAWorkingAppForEveryoneButNotForAGuest() {
        val games = Catalog.find("app:play:games")!!
        assertTrue("app:play:games" in Catalog.working)
        assertFalse(games.gated)
        assertFalse(games.guest)
        assertEquals("Games", games.label)
    }
}
