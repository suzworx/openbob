package `fun`.openbob.box.os

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Family board (row 39.8): notes kept on the box, the newest first; leaving one is open, removing one asks the grown-up sum. */
class FamilyBoardTest {
    @Test fun aNoteGoesFirstBlankOnesChangeNothingAndTheOldestFallsOff() {
        var list = FamilyBoard.add(emptyList(), "Dad", "Dinner is ready!", 1_000)
        list = FamilyBoard.add(list, " Mum ", " I love you! ", 2_000)
        assertEquals(listOf(Note(2_000, "Mum", "I love you!"), Note(1_000, "Dad", "Dinner is ready!")), list)
        assertEquals(list, FamilyBoard.add(list, "Dad", "   ", 3_000))
        assertEquals(list, FamilyBoard.add(list, "", "Hi", 3_000))
        var full = emptyList<Note>()
        for (i in 1..FamilyBoard.MAX + 2) full = FamilyBoard.add(full, "Kids", "note $i", i.toLong())
        assertEquals(FamilyBoard.MAX, full.size)
        assertEquals("note ${FamilyBoard.MAX + 2}", full.first().text)
        assertEquals("note 3", full.last().text)
        assertEquals(FamilyBoard.TEXT_MAX, FamilyBoard.add(emptyList(), "Dad", "x".repeat(200), 1).first().text.length)
    }

    @Test fun twoNotesInOneMillisecondKeepTwoIdsAndRemoveTakesOnlyOne() {
        val list = FamilyBoard.add(FamilyBoard.add(emptyList(), "Dad", "a", 5), "Mum", "b", 5)
        assertEquals(2, list.map { it.id }.toSet().size)
        assertEquals(listOf("a"), FamilyBoard.remove(list, list.first().id).map { it.text })
        assertEquals(list, FamilyBoard.remove(list, 999))
    }

    @Test fun theAddValueCarriesWhoAndTheWords() {
        assertEquals("Dad" to "Dinner is ready!", FamilyBoard.parseAdd(FamilyBoard.addValue("Dad", "Dinner is ready!")))
        assertNull(FamilyBoard.parseAdd(null))
        assertNull(FamilyBoard.parseAdd("Dad"))
        assertNull(FamilyBoard.parseAdd("Dad\n  "))
    }

    @Test fun voiceSaysWhoAndTheWordsAfterAColonForOneOfTheHousehold() {
        assertEquals("Dad" to "Dinner is ready!", FamilyBoard.parseAdd("Dad: Dinner is ready!"))
        assertEquals("Everyone" to "Back soon: 5 min", FamilyBoard.parseAdd(" everyone : Back soon: 5 min"))
        assertNull(FamilyBoard.parseAdd("Granny: hi"))
        assertNull(FamilyBoard.parseAdd("Dad:  "))
    }

    @Test fun bobLeavesANoteByVoiceButNotForAGuest() {
        val m = OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false), guestServer = true)
        val held = OsMachine.step(m, OsEvent.Go(FamilyBoard.ADD, "Dad: Dinner is ready!", Source.VOICE), 1_000 - OsMachine.ANNOUNCE_MS).model
        // Announced first (D-37-e), then left once the strip's time is up.
        val said = OsMachine.step(held, OsEvent.PendingDue(held.pending!!.untilMs), 1_000).model
        assertNull(said.gate)
        assertEquals(listOf(Note(1_000, "Dad", "Dinner is ready!")), said.familyNotes)
        assertTrue(Catalog.find(FamilyBoard.ADD)!!.phrases.isNotEmpty())
        assertTrue(FamilyBoard.ADD !in Catalog.guestTargets)
    }

    @Test fun theSavedLineReadsBackAndSkipsWhatItCannotUse() {
        val list = listOf(Note(2, "Mum", "Back soon!"), Note(1, "Dad", "Say \"hi\", ok?"))
        assertEquals(list, FamilyBoard.parse(FamilyBoard.encode(list)))
        assertEquals(emptyList<Note>(), FamilyBoard.parse(null))
        assertEquals(emptyList<Note>(), FamilyBoard.parse("not json"))
        assertEquals(listOf(Note(3, "Dad", "ok")),
            FamilyBoard.parse("""[{"id":"x","for":"Dad","text":"a"},{"id":3,"for":"Dad","text":"ok"},{"id":4,"for":"","text":"b"},7]"""))
    }

    @Test fun theNotesSurviveARestartInTheBoxsSettings() {
        val s = OsSettings(familyNotes = listOf(Note(9, "Everyone", "Well done!")))
        assertEquals(s.familyNotes, OsStore.decode(OsStore.encode(s)).familyNotes)
        assertEquals(emptyList<Note>(), OsStore.decode("{}").familyNotes)
    }

    @Test fun leavingANoteIsOpenAndRemovingOneAsksTheGrownUpSum() {
        val locked = OsModel(enabledApps = Catalog.appIds, ambient = AmbientSettings(enabled = false), guestServer = true)
        val added = OsMachine.step(locked, OsEvent.Go(FamilyBoard.ADD, FamilyBoard.addValue("Dad", "Dinner is ready!"), Source.TOUCH), 1_000).model
        assertNull(added.gate)
        assertEquals(listOf(Note(1_000, "Dad", "Dinner is ready!")), added.familyNotes)
        assertEquals(added.familyNotes, added.settings.familyNotes)
        val asked = OsMachine.step(added, OsEvent.Go(FamilyBoard.DELETE, "1000", Source.TOUCH), 2_000).model
        assertNotNull(asked.gate)
        assertEquals(added.familyNotes, asked.familyNotes)
        val removed = OsMachine.step(added, OsEvent.Go(FamilyBoard.DELETE, "1000", Source.REMOTE), 2_000).model
        assertTrue(removed.familyNotes.isEmpty())
    }

    @Test fun readAsksBobToSayTheNote() {
        assertEquals("Read this family note out loud, just as it is: Dad, Dinner is ready!", FamilyBoard.readAsk(Note(1, "Dad", "Dinner is ready!")))
    }
}
