package `fun`.openbob.box.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.wire.Server
import `fun`.openbob.box.ui.os.OsType

/**
 * The Game scene's scoreboard (plan section 9.1, E-9.1-g), drawn from the server's last `game` message: the game's name,
 * every score, whose turn it is, and Paused or Finished when it is. The data carries no names, so players are neutral
 * ("Player 1", "Player 2"); the first player is never assumed to be the person. The card is the AnswerCard's own, so its
 * place beside Bob and its type come from the stage, not from here.
 */

/** The games whose ids the box shows in words; any other id is humanised ("guess_who" -> "Guess Who"). */
private val GAME_TITLES = mapOf(
    "animal_riddles" to "Animal Riddles", "simon_says" to "Simon Says", "slideshow" to "Photos", "stories" to "Stories",
    "pictionary" to "Pictionary",
)

/** The server's game id as a title: the known games by name, else each word capitalised; never blank. */
internal fun gameTitle(id: String): String =
    GAME_TITLES[id] ?: id.split('_').filter { it.isNotEmpty() }.joinToString(" ") { it.replaceFirstChar(Char::uppercaseChar) }
        .ifEmpty { "Game" }

/** A player's neutral label, 1-based as a person counts: "Player 1". */
internal fun gamePlayer(index: Int): String = "Player ${index + 1}"

/**
 * Whose turn it is from the server's [turnIndex]: the players are named humans the box gets no names for, so every index
 * is neutral ("Player 1's turn", "Player 2's turn"); null is nobody yet ("Waiting"). Never the person or Bob.
 */
internal fun gameTurn(turnIndex: Int?): String = when (turnIndex) {
    null -> "Waiting"
    else -> "${gamePlayer(turnIndex)}'s turn"
}

/** The turn's type: a big line under the scores ([OsType.display], 56), one step under the 128 scores. */
internal fun gameTurnStyle(): TextStyle = OsType.display

/** "Paused" or "Finished" for a game that is not playing, else null: the turn's line already says a playing game. */
internal fun gameStatus(status: Server.Game.Status): String? = when (status) {
    Server.Game.Status.PLAYING -> null
    Server.Game.Status.PAUSED -> "Paused"
    Server.Game.Status.ENDED -> "Finished"
}

/** The score's type: a value read from the sofa, stepping down as players are added so two fit a row (128, 96, 56). */
internal fun gameScoreStyle(players: Int): TextStyle = when {
    players <= 2 -> Type.cardValue
    players <= 4 -> OsType.numericXl
    else -> OsType.display
}

/** What a screen reader hears for the whole board: the game, every player's score, the turn (playing or paused), the status. */
internal fun gameSpoken(game: Server.Game): String = buildList {
    add(gameTitle(game.game))
    for ((i, score) in game.scores.withIndex()) add("${gamePlayer(i)}: $score")
    if (game.status != Server.Game.Status.ENDED) add(gameTurn(game.turnIndex))
    gameStatus(game.status)?.let(::add)
}.joinToString(". ")

/** The scoreboard: the game's name, each score over its neutral label, the turn while it plays, and Paused or Finished. */
@Composable
internal fun GameBoard(game: Server.Game, modifier: Modifier = Modifier) {
    val scoreStyle = gameScoreStyle(game.scores.size)
    val turn = gameTurn(game.turnIndex).takeIf { game.status != Server.Game.Status.ENDED }
    Column(modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = gameSpoken(game) },
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(gameTitle(game.game), style = Type.cardLabel, maxLines = 1, modifier = Modifier.align(Alignment.Start))
        for (row in game.scores.withIndex().chunked(2)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.Bottom) {
                for ((i, score) in row) {
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("$score", style = scoreStyle, maxLines = 1, softWrap = false, textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().lineBox(scoreStyle.lineHeight))
                        Text(gamePlayer(i), style = Type.cardLabel, maxLines = 1)
                    }
                }
                // One odd score keeps its half of the row, centred like the others.
                if (row.size == 1) Spacer(Modifier.weight(1f))
            }
        }
        if (turn != null) Text(turn, style = gameTurnStyle(), maxLines = 1, softWrap = false)
        gameStatus(game.status)?.let { Text(it, style = Type.cardLabel, maxLines = 1) }
    }
}
