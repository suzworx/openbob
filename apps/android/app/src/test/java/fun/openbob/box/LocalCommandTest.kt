package `fun`.openbob.box

import `fun`.openbob.box.audio.CommandEar
import `fun`.openbob.box.audio.Endpointer
import `fun`.openbob.box.audio.HeardWord
import `fun`.openbob.box.audio.HeardWords
import `fun`.openbob.box.audio.LocalCommand
import `fun`.openbob.box.audio.LocalListen
import `fun`.openbob.box.audio.TurnCommands
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.Match
import `fun`.openbob.box.os.Target
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalCommandTest {
    private val voice = Catalog.targets(Catalog.appIds)

    private fun words(vararg pairs: Pair<String, Float>): List<HeardWord> = pairs.map { HeardWord(it.first, it.second) }

    private fun heard(vararg text: String, conf: Float = 0.99f): List<HeardWord> = text.map { HeardWord(it, conf) }

    @Test
    fun aSureCatalogCommandActs() {
        assertEquals("home", LocalCommand.of(words("go" to 0.99f, "home" to 0.97f), voice)?.target?.id)
        assertEquals("4", LocalCommand.of(heard("volume", "four"), voice)?.value)
        assertEquals("app:media:camera", LocalCommand.of(heard("open", "camera"), voice)?.target?.id)
        assertEquals("kitchen", LocalCommand.of(heard("kitchen", "mode"), voice)?.value)
    }

    @Test
    fun oneUnsureWordIsNoCommand() {
        val sure = 0.99f
        assertNull(LocalCommand.of(words("go" to sure, "home" to 0.79f), voice))
        assertNull(LocalCommand.of(words("go" to 0.5f, "home" to sure), voice))
        assertNull(LocalCommand.of(words("go" to 0.79f, "home" to 0.79f), voice))
    }

    /** The bar is inclusive: 0.80 is sure enough, 0.799 is not (each word must clear it). */
    @Test
    fun theBarIsEightTenthsInclusive() {
        val atBar = listOf(HeardWord("volume", 0.80f), HeardWord("four", 0.80f))
        assertEquals("4", LocalCommand.of(atBar, voice)?.value)
        val under = listOf(HeardWord("volume", 0.799f), HeardWord("four", 0.99f))
        assertNull(LocalCommand.of(under, voice))
    }

    @Test
    fun whatTheCatalogDoesNotKnowIsLeftToTheServer() {
        assertNull(LocalCommand.of(heard("what", "is", "the", "weather"), voice))
        assertNull(LocalCommand.of(heard("go", "hom"), voice))
        assertNull(LocalCommand.of(heard("open", "tasks", "today"), voice))
        assertNull(LocalCommand.of(emptyList(), voice))
        assertNull(LocalCommand.of(heard("please", "bob"), voice))
    }

    /** Owner requirement 26: a guest's box acts on a guest's commands only; the rest is the server's (device_ui enforces it). */
    @Test
    fun aGuestsBoxExcludesTheRest() {
        val guest = Catalog.targets(Catalog.appIds, guest = true)
        assertEquals("4", LocalCommand.of(heard("volume", "four"), guest)?.value)
        assertEquals("home", LocalCommand.of(heard("go", "home"), guest)?.target?.id)
        assertNull(LocalCommand.of(heard("open", "camera"), guest))
        assertNull(LocalCommand.of(heard("switch", "to", "silent"), guest))
    }

    @Test
    fun vosksFinalResultCarriesEachWordsConfidence() {
        val json = """{"text":"go home","result":[{"conf":0.98,"start":0.1,"end":0.3,"word":"go"},{"conf":0.91,"start":0.3,"end":0.6,"word":"home"}]}"""
        assertEquals(listOf(HeardWord("go", 0.98f), HeardWord("home", 0.91f)), HeardWords.of(json))
        assertEquals(emptyList<HeardWord>(), HeardWords.of("""{"text":""}"""))
        assertEquals(emptyList<HeardWord>(), HeardWords.of("not json"))
    }

    /** A word with no confidence is never assumed sure: it is dropped, so what is left is not the command said. */
    @Test
    fun aWordWithoutItsConfidenceIsNoCommand() {
        val json = """{"text":"volume four","result":[{"word":"volume"},{"conf":0.99,"word":"four"}]}"""
        assertEquals(listOf(HeardWord("four", 0.99f)), HeardWords.of(json))
        assertNull(LocalCommand.of(HeardWords.of(json), voice))
    }

    @Test
    fun theOneLogLineCarriesTheIdTheValueAndTheMilliseconds() {
        assertEquals("local_command ms=42 target=home", LocalCommand.line("home", null, 42))
        assertEquals("local_command ms=7 target=qs:volume value=4", LocalCommand.line("qs:volume", "4", 7))
        assertFalse(LocalCommand.line("home", null, 1).contains("go home"))
    }

    /** D-7.4-c: one ear per turn; every way the turn ends closes it, and a second finish acts nothing. */
    @Test
    fun theTurnsEarIsClosedOnTheEndAndABortAndANewTurn() {
        val ears = ArrayList<FakeEar>()
        val turns = TurnCommands({ _, _ -> FakeEar(heard("go", "home")).also { ears += it } }, { voice })
        assertTrue(turns.start())
        turns.feed(ShortArray(160), 160)
        assertEquals(1, ears[0].fed)
        assertEquals("home", turns.finish()?.target?.id)
        assertEquals(1, ears[0].closes)
        assertNull("a second final result is nothing", turns.finish())
        assertEquals(1, ears[0].closes)

        assertTrue(turns.start())
        turns.abort()
        assertEquals(1, ears[1].closes)
        assertNull(turns.finish())

        assertTrue(turns.start())
        assertTrue(turns.start()) // a second wake over a turn closes the first ear
        assertEquals(1, ears[2].closes)
        turns.abort()
        assertEquals(1, ears[3].closes)
    }

    @Test
    fun anEarThatCannotOpenFallsThroughToTheServer() {
        val turns = TurnCommands({ _, _ -> null }, { voice })
        assertFalse(turns.start())
        turns.feed(ShortArray(160), 160)
        assertNull(turns.finish())
        turns.abort()
    }

    /**
     * Row 42.1 B1: the streaming partial sends the ask once, as soon as a complete subject holds still; a segment final
     * while the capture is open is the fallback, with the measured 0.80 bar; a new turn starts clean.
     */
    @Test
    fun thePartialStreamSendsOneAskWhileCapturingAndTheSegmentFinalIsTheFallback() {
        var partial: ((String) -> Unit)? = null
        var segment: ((List<HeardWord>) -> Unit)? = null
        val asks = ArrayList<Pair<String, String>>()
        var clock = 0L
        val turns = TurnCommands(
            open = { p, s ->
                partial = p
                segment = s
                FakeEar(emptyList())
            },
            targets = { voice },
            onAsk = { query, phase -> asks += query to phase },
            nowMs = { clock },
        )
        assertTrue(turns.start())
        partial!!("show me a sea")
        assertEquals("a prefix is no subject", 0, asks.size)
        clock = 100
        partial!!("show me a sea otter")
        assertEquals("the complete subject is not stable yet", 0, asks.size)
        clock = 350
        partial!!("show me a sea otter")
        assertEquals(listOf("sea otter" to "partial"), asks)
        clock = 900
        partial!!("show me a sea otter")
        assertEquals("one a turn", 1, asks.size)

        assertTrue(turns.start())
        segment!!(heard("show", "me", "a", "cat"))
        assertEquals(listOf("sea otter" to "partial", "cat" to "final"), asks)

        assertTrue(turns.start())
        segment!!(listOf(HeardWord("show", 0.5f), HeardWord("me", 0.99f), HeardWord("a", 0.99f), HeardWord("cat", 0.99f)))
        assertEquals("under the 0.80 bar is no ask", 2, asks.size)
    }


    /** While the recogniser is built the uplink already runs: the first moments are held (bounded), then heard. */
    @Test
    fun audioDuringTheEarOpeningIsKeptAndHeardInOrder() {
        lateinit var turns: TurnCommands
        val ear = FakeEar(heard("go", "home"))
        turns = TurnCommands({ _, _ ->
            turns.feed(ShortArray(160), 160)
            turns.feed(ShortArray(160), 160)
            ear
        }, { voice })
        assertTrue(turns.start())
        assertEquals(2, ear.fed)
        assertEquals("home", turns.finish()?.target?.id)
        assertEquals(1, ear.closes)
    }

    /** D-7.4-f: offline, the box's own window hears "go home" and acts, with no socket and no turn. */
    @Test
    fun offlineAWakeAndGoHomeStillActs() {
        val ear = FakeEar(heard("go", "home"))
        val listen = LocalListen(ear)
        assertEquals(Endpointer.Result.NONE, listen.push(quiet(), quiet().size))
        var result = Endpointer.Result.NONE
        repeat(20) { if (result == Endpointer.Result.NONE) result = listen.push(loud(), loud().size) }
        repeat(40) { if (result == Endpointer.Result.NONE) result = listen.push(quiet(), quiet().size) }
        assertEquals(Endpointer.Result.SPEECH_ENDED, result)
        val match: Match? = LocalCommand.of(listen.finish(decide = true), voice)
        assertEquals("home", match?.target?.id)
        assertEquals(1, ear.closes)
        // Nothing more is heard or closed twice after the window ended.
        assertEquals(Endpointer.Result.NONE, listen.push(loud(), loud().size))
        assertEquals(emptyList<HeardWord>(), listen.finish(decide = true))
        assertEquals(1, ear.closes)
    }

    /** Nothing said: the window gives up on its own and nothing acts. */
    @Test
    fun offlineASilentWindowActsNothing() {
        val ear = FakeEar(heard("go", "home"))
        val listen = LocalListen(ear)
        var result = Endpointer.Result.NONE
        repeat(300) { if (result == Endpointer.Result.NONE) result = listen.push(quiet(), quiet().size) }
        assertEquals(Endpointer.Result.NO_SPEECH, result)
        assertEquals(emptyList<HeardWord>(), listen.finish(decide = false))
        assertEquals(1, ear.closes)
    }

    /** A tap (or the mic closing) drops the offline window unheard. */
    @Test
    fun anOfflineWindowClosedUnheardNeverActs() {
        val ear = FakeEar(heard("go", "home"))
        val listen = LocalListen(ear)
        listen.push(loud(), loud().size)
        listen.close()
        assertEquals(1, ear.closes)
        assertEquals(emptyList<HeardWord>(), listen.finish(decide = true))
        assertEquals(1, ear.closes)
    }

    private class FakeEar(private val words: List<HeardWord>) : CommandEar {
        var fed = 0
            private set
        var closes = 0
            private set
        private var open = true

        override fun listen(pcm: ShortArray, count: Int) {
            if (open) fed += 1
        }

        override fun finish(): List<HeardWord> {
            if (!open) return emptyList()
            open = false
            closes += 1
            return words
        }

        override fun close() {
            if (!open) return
            open = false
            closes += 1
        }
    }

    private companion object {
        fun loud(): ShortArray = ShortArray(Endpointer.FRAME_SAMPLES) { if (it % 2 == 0) 12_000 else -12_000 }

        fun quiet(): ShortArray = ShortArray(Endpointer.FRAME_SAMPLES)
    }
}
