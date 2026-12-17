package `fun`.openbob.box.ui

import `fun`.openbob.box.ui.os.OsType
import `fun`.openbob.box.wire.Server
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** E-9.1-g: what the Game scoreboard says, pinned as pure rules (the render shows it beside Bob). */
class GameBoardTest {
    private fun game(
        status: Server.Game.Status = Server.Game.Status.PLAYING,
        scores: List<Int> = listOf(3, 2),
        turnIndex: Int? = 0,
        id: String = "animal_riddles",
    ) = Server.Game(status, scores, turnIndex, id)

    @Test fun theGameIsNamedInWordsAndEveryIdStillReads() {
        assertEquals("Animal Riddles", gameTitle("animal_riddles"))
        assertEquals("Simon Says", gameTitle("simon_says"))
        assertEquals("Photos", gameTitle("slideshow"))
        assertEquals("Guess Who", gameTitle("guess_who"))
        assertEquals("Game", gameTitle(""))
    }

    @Test fun playersAreNeutralAndTheTurnIsNeverAssumed() {
        assertEquals("Player 1", gamePlayer(0))
        assertEquals("Player 2", gamePlayer(1))
        assertEquals("Player 1's turn", gameTurn(0))
        assertEquals("Player 2's turn", gameTurn(1))
        assertEquals("Waiting", gameTurn(null))
        assertEquals("Player 3's turn", gameTurn(2))
    }

    @Test fun theTurnIsBigOneLineUnderTheScores() {
        assertEquals("the 56 token", 56f, gameTurnStyle().fontSize.value, 0f)
        assertTrue("bigger than the old caption", gameTurnStyle().fontSize.value > Type.caption.fontSize.value)
        assertTrue("under the 128 scores", gameTurnStyle().fontSize.value < gameScoreStyle(2).fontSize.value)
    }

    @Test fun pausedAndFinishedSaySoWhilePlayingLeavesItToTheTurn() {
        assertNull(gameStatus(Server.Game.Status.PLAYING))
        assertEquals("Paused", gameStatus(Server.Game.Status.PAUSED))
        assertEquals("Finished", gameStatus(Server.Game.Status.ENDED))
    }

    @Test fun theScoresStepDownAsPlayersAreAdded() {
        assertEquals(128f, gameScoreStyle(2).fontSize.value, 0f)
        assertEquals(OsType.numericXl.fontSize.value, gameScoreStyle(4).fontSize.value, 0f)
        assertEquals(56f, gameScoreStyle(6).fontSize.value, 0f)
        assertTrue(gameScoreStyle(3).fontSize.value < gameScoreStyle(2).fontSize.value)
    }

    @Test fun theWholeBoardIsOneLineForAScreenReader() {
        assertEquals("Animal Riddles. Player 1: 3. Player 2: 2. Player 1's turn",
            gameSpoken(game()))
        assertEquals("Guess Who. Player 1: 5. Player 2: 1. Player 2's turn. Paused",
            gameSpoken(game(scores = listOf(5, 1), turnIndex = 1, id = "guess_who", status = Server.Game.Status.PAUSED)))
        assertEquals("ended: no turn line, only Finished", "Animal Riddles. Player 1: 3. Player 2: 2. Finished",
            gameSpoken(game(turnIndex = null, status = Server.Game.Status.ENDED)))
    }
}
