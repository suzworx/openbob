package `fun`.openbob.box.ui.os.apps

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.components.Tile
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/*
 * Games (Bob OS row 39.4, plan 42.9): Bob's voice games as big tiles, open to everyone (D39). The tiles are the server's
 * list (GET /v2/device/ambient/games: list_games's allowed games and presets, [GamesRepo]), so a new game, which is a
 * new preset, gets a tile with no box code: a known id has its own line and glyph ([KNOWN]), any other the friendly
 * default. Until the list answers (or with no server) the box shows its built-in [GAMES]. A tap starts the game with
 * Bob the way a spoken "let's play Animal Riddles" would ([LocalAsk], a typed turn that keeps listening), naming the
 * game's id so the server's one model call starts exactly that game, then goes home, where Bob is the hero and the game
 * goes on by voice. src/test/resources/os/games.json pins the built-in list to the server's registry.
 */

/** One of Bob's games: the server's [id] and title, a short invitation for its tile and its glyph. */
internal data class Game(val id: String, val title: String, val line: String, val icon: ImageVector)

/** The line and glyph of the games the box knows; every other id gets [DEFAULT_LINE] and the gamepad. */
private val KNOWN: Map<String, Pair<String, ImageVector>> = mapOf(
    "animal_riddles" to ("Guess who I am!" to OsIcons.pawPrint),
    "simon_says" to ("Copy me!" to OsIcons.hand),
    "slideshow" to ("Your photos" to OsIcons.images),
    "stories" to ("Story time!" to AppIcons.book),
    "pictionary" to ("Guess the picture!" to OsIcons.brush),
)
internal const val DEFAULT_LINE = "Let's play!"

/** A tile for the server's game or preset [id] titled [title]. */
internal fun gameTile(id: String, title: String): Game {
    val known = KNOWN[id]
    return Game(id, title, known?.first ?: DEFAULT_LINE, known?.second ?: OsIcons.gamepad)
}

internal val GAMES = listOf(gameTile("animal_riddles", "Animal Riddles"), gameTile("simon_says", "Simon Says"))

/** What a game's tap says for the person, as a child would: "Let's play Animal Riddles!". */
internal fun gameAsk(g: Game): String = "Let's play ${g.title}!"

/** A tile's tap: ask Bob to play [g] by name and id (a typed turn that keeps listening), then go home. */
internal fun startGame(g: Game, ask: (String, Boolean, String?) -> Unit, onGo: (String, String?) -> Unit) {
    ask(gameAsk(g), true, g.id)
    onGo(HOME, null)
}

/** The server's games list (`{games: [{game, title, ...}]}`) as tiles; null when it is not that shape. */
internal fun parseGames(json: String): List<Game>? = runCatching {
    val games = (Json.parseToJsonElement(json) as JsonObject).getValue("games") as JsonArray
    games.mapNotNull { entry ->
        val o = entry as? JsonObject ?: return@mapNotNull null
        val id = o["game"]?.jsonPrimitive?.contentOrNull?.takeIf { ID.matches(it) } ?: return@mapNotNull null
        val title = o["title"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        gameTile(id, title.take(TITLE_MAX))
    }
}.getOrNull()

@Composable
internal fun GamesApp(onGo: (String, String?) -> Unit) {
    val ask = LocalAsk.current
    val source = LocalBobApps.current.games
    val fallback = remember { MutableStateFlow(GAMES) }
    val games by (source?.state ?: fallback).collectAsState()
    LaunchedEffect(source) { source?.refresh() }
    val big = games.size <= BIG_MAX
    // Big square tiles while they fit one row; more games are home-tile tall, SMALL_COLS to a row across the margins
    // (so a two-word title fits), the rows filled evenly (seven are 4 + 3, never 6 + 1), scrolling past two rows.
    val tile = if (big) Modifier.size(minOf(OsLayout.TILE_BIG, rowWidth(games.size)).dp) else Modifier.size(SMALL_W.dp, OsLayout.TILE_H.dp)
    val rows = ((games.size + SMALL_COLS - 1) / SMALL_COLS).coerceAtLeast(1)
    FlowRow(Modifier.verticalScroll(rememberScrollState()).padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8, bottom = OsSpace.s8),
        horizontalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp), verticalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp),
        maxItemsInEachRow = if (big) BIG_MAX else ((games.size + rows - 1) / rows).coerceAtLeast(1)) {
        for (g in games) key(g.id) {
            Tile(g.title, g.line, g.icon, onClick = { startGame(g, ask, onGo) }, modifier = tile)
        }
    }
}

/** The width of each of [n] tiles that, with their gaps, fill the screen between the margins. */
private fun rowWidth(n: Int): Int = (OsLayout.WIDTH - 2 * OsLayout.MARGIN - (n.coerceAtLeast(1) - 1) * OsLayout.GRID_GAP) / n.coerceAtLeast(1)

private const val SMALL_COLS = 4
private val SMALL_W = rowWidth(SMALL_COLS)

private const val HOME = "home"
private const val BIG_MAX = 3
private const val TITLE_MAX = 20
/** The wire's game id shape (turn_start.game). */
private val ID = Regex("^[a-z][a-z0-9_]{0,39}$")
