package `fun`.openbob.box.ui.os.apps

import `fun`.openbob.box.os.AmbientSettings
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsEvent
import `fun`.openbob.box.os.OsEffect
import `fun`.openbob.box.os.OsMachine
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.OsSettings
import `fun`.openbob.box.os.OsStore
import `fun`.openbob.box.os.Source
import `fun`.openbob.box.os.WorldClocks
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Clock (row 39.7): the face's hands, up to three world clocks kept on the box, and adding one asks the grown-up sum. */
class ClockTest {
    private val london = "Europe/London"
    private val delhi = "Asia/Kolkata"
    private val tokyo = "Asia/Tokyo"
    private val nyc = "America/New_York"

    @Test fun theHandsPointAtTheTime() {
        assertEquals(Hands(0f, 0f, 0f), hands(LocalTime.of(12, 0, 0)))
        assertEquals(Hands(90f, 0f, 0f), hands(LocalTime.of(3, 0, 0)))
        val h = hands(LocalTime.of(6, 30, 15))
        assertEquals(195.125f, h.hourDeg, 1e-3f)
        assertEquals(181.5f, h.minuteDeg, 1e-3f)
        assertEquals(90f, h.secondDeg, 1e-3f)
    }

    @Test fun atMostThreeWorldClocksNoTwiceAndOnlyCitiesTheBoxKnows() {
        var list = WorldClocks.add(emptyList(), london)
        list = WorldClocks.add(list, london)
        assertEquals(listOf(london), list)
        list = WorldClocks.add(WorldClocks.add(list, delhi), tokyo)
        assertEquals(listOf(london, delhi, tokyo), list)
        assertEquals("a fourth is not added", list, WorldClocks.add(list, nyc))
        assertEquals(listOf(london, tokyo), WorldClocks.remove(list, delhi))
        assertEquals(listOf(london), WorldClocks.add(listOf(london), "Mars/Olympus"))
        assertEquals(WorldClocks.MAX, 3)
        assertTrue(WorldClocks.CITIES.size >= 8)
        for (c in WorldClocks.CITIES) ZoneId.of(c.zone)
    }

    @Test fun theSavedLineReadsBackAndSkipsWhatItCannotUse() {
        assertEquals("$london,$delhi", WorldClocks.encode(listOf(london, delhi)))
        assertEquals(listOf(london, delhi), WorldClocks.parse("$london, $delhi"))
        assertEquals(listOf(london), WorldClocks.parse("$london,Not/AZone,$london"))
        assertEquals(listOf(london, delhi, tokyo), WorldClocks.parse("$london,$delhi,$tokyo,$nyc"))
        assertEquals(emptyList<String>(), WorldClocks.parse(null))
        assertEquals(emptyList<String>(), WorldClocks.parse(""))
    }

    @Test fun eachWorldClockSaysHowFarAheadOrBehindItIs() {
        val at = Instant.parse("2026-01-15T20:00:00Z")
        val home = ZoneId.of(london)
        assertEquals("Same time", offsetLine(ZoneId.of(london), home, at))
        assertEquals("5:30 ahead, tomorrow", offsetLine(ZoneId.of(delhi), home, at))
        assertEquals("5 hours behind", offsetLine(ZoneId.of(nyc), home, at))
        assertEquals("1 hour ahead", offsetLine(ZoneId.of("Europe/Paris"), home, at))
        assertEquals("9 hours ahead, tomorrow", offsetLine(ZoneId.of(tokyo), home, at))
        val morning = Instant.parse("2026-01-15T02:00:00Z")
        assertEquals("5 hours behind, yesterday", offsetLine(ZoneId.of(nyc), home, morning))
    }

    @Test fun changingTheWorldClocksIsASettingSoAChildMeetsTheSum() {
        val target = Catalog.find(WorldClocks.TARGET)
        assertNotNull(target)
        assertTrue(target!!.gated)
        assertTrue("never said, never on the wire", target.phrases.isEmpty())
        val now = 1_000_000L
        var m = OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false))
        m = OsMachine.step(m, OsEvent.Go(WorldClocks.TARGET, london, Source.TOUCH), now).model
        assertNotNull("the gate asks first", m.gate)
        assertEquals(emptyList<String>(), m.worldClocks)
        val answer = "%02d".format(m.gate!!.sum.answer)
        var fx: List<OsEffect> = emptyList()
        for (d in answer) OsMachine.step(m, OsEvent.GateDigit(d.digitToInt()), now).let { m = it.model; fx = it.effects }
        assertNull(m.gate)
        assertEquals(listOf(london), m.worldClocks)
        assertTrue("kept across a restart", fx.any { it is OsEffect.Persist && it.settings.worldClocks == listOf(london) })
        // The owner's phone needs no sum.
        val remote = OsMachine.step(OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false)),
            OsEvent.Go(WorldClocks.TARGET, "$london,$delhi", Source.REMOTE), now).model
        assertEquals(listOf(london, delhi), remote.worldClocks)
    }

    @Test fun theWorldClocksSurviveARestart() {
        val s = OsSettings(worldClocks = listOf(delhi, tokyo))
        assertEquals(listOf(delhi, tokyo), OsStore.decode(OsStore.encode(s)).worldClocks)
        assertEquals(emptyList<String>(), OsStore.decode("{}").worldClocks)
    }
}
