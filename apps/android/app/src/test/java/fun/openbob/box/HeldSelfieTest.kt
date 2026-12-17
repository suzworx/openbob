package `fun`.openbob.box

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * E-10-c2: the one selfie the box keeps for later. It survives a restart (a new instance over the same storage), goes up
 * under a fresh id (never the expired one it was taken with), stays on a failed mint or upload, is replaced by a newer
 * photo — and an older upload's 201 never takes that newer one with it — is dropped when privacy comes on or it outlives
 * a day, and is never sent with the camera off or a guest here.
 */
class HeldSelfieTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val t0 = 1_800_000_000_000L
    private val jpeg = ByteArray(2_000) { (it % 251).toByte() }
    private val newer = ByteArray(1_500) { (it % 97).toByte() }
    private val id = "selfie_0123456789abcdef0123"

    private fun dir(name: String = "held-selfie") = File(tmp.root, name)

    private fun store(name: String = "held-selfie", now: () -> Long = { t0 + 1_000 }, log: (String) -> Unit = {}) =
        HeldSelfie(dir(name), log, now)

    /** A restart is a new instance over the same storage: the photo and when it was taken are both still there. */
    @Test
    fun aRestartKeepsThePhotoAndSendsItAfterAFreshMint() {
        store().keep(jpeg, t0)
        val restarted = store()
        assertTrue(restarted.has())
        assertArrayEquals(jpeg, restarted.jpeg)
        assertEquals(t0, restarted.takenAtMs)
        // The way out always asks for a new id first: nothing stored was ever the server's, and it expired long ago.
        val minted = ArrayList<Unit>()
        val ids = ArrayList<String>()
        var posted: ByteArray? = null
        val status = restarted.send(mint = { minted += Unit; id }, post = { id, bytes -> ids += id; posted = bytes; 201 })
        assertEquals(201, status)
        assertEquals("one fresh mint", 1, minted.size)
        assertEquals(listOf(id), ids)
        assertArrayEquals(jpeg, posted)
        assertFalse("a 201 clears it", restarted.has())
        assertFalse("and nothing is left on disk", store().has())
    }

    /** No id (409 no private chat, no answer) and no answer's status keep the photo for the next chance, unsent. */
    @Test
    fun aFailedMintOrUploadKeepsThePhotoForTheNextChance() {
        for (status in listOf(0, 409, 500)) {
            val held = store()
            held.keep(jpeg, t0)
            val ids = ArrayList<String>()
            assertEquals(status, held.send(mint = { id }, post = { fresh, _ -> ids += fresh; status }))
            assertEquals(1, ids.size)
            assertTrue("a $status keeps it", held.has())
        }
        val noChat = store()
        noChat.keep(jpeg, t0)
        var posted = false
        assertEquals(0, noChat.send(mint = { null }, post = { _, _ -> posted = true; 201 }))
        assertFalse("nothing is posted without an id", posted)
        assertTrue(noChat.has())
        // The next chance still finds it on disk, whole.
        assertArrayEquals(jpeg, store().jpeg)
    }

    /** One photo only: a newer shot replaces the one before, and the storage never holds two. */
    @Test
    fun aSecondSelfieReplacesTheFirst() {
        val held = store()
        held.keep(jpeg, t0)
        held.keep(newer, t0 + 1_000)
        assertArrayEquals(newer, held.jpeg)
        assertEquals(t0 + 1_000, held.takenAtMs)
        assertArrayEquals("a restart finds the newest alone", newer, store().jpeg)
        // The photo and its little line, and nothing else.
        assertEquals(2, dir().listFiles()!!.size)
        // A blank photo is no photo at all: the one held stays.
        held.keep(ByteArray(0), t0 + 2_000)
        assertArrayEquals(newer, held.jpeg)
    }

    /** E-10-c2: a 201 for the photo that is no longer held (a slower, older upload) never clears the newer one. */
    @Test
    fun anOlderUploads201NeverClearsANewerPhoto() {
        val held = store()
        held.keep(jpeg, t0)
        val uploading = held.jpeg!!
        // A second selfie is taken while the first is still on its way up: the newest wins.
        held.keep(newer, t0 + 5_000)
        held.clearIf(uploading)
        assertArrayEquals("the newer photo is still held", newer, held.jpeg)
        // The 201 for the photo held now does clear it.
        held.clearIf(newer)
        assertFalse(held.has())
        assertTrue(dir().listFiles().orEmpty().isEmpty())
    }

    /** E-10-c2: nothing sits forever — a photo older than a day is dropped at start, and again instead of being sent. */
    @Test
    fun aPhotoHeldPastTheDayIsDroppedInsteadOfSent() {
        // A box that stayed awake: the send drops it, never posts it.
        var clock = t0
        val awake = HeldSelfie(dir("awake"), now = { clock })
        awake.keep(jpeg, t0)
        clock = t0 + HeldSelfie.MAX_AGE_MS
        var sent = false
        assertEquals(0, awake.send(mint = { id }, post = { _, _ -> sent = true; 201 }))
        assertFalse("never sent", sent)
        assertFalse("and gone", awake.has())
        // A restart after the day: gone at load, before any send can ask.
        HeldSelfie(dir("start"), now = { t0 }).keep(jpeg, t0)
        assertFalse(HeldSelfie(dir("start"), now = { t0 + HeldSelfie.MAX_AGE_MS }).has())
        assertTrue(dir("start").listFiles().orEmpty().isEmpty())
        // Just inside the day, it still goes.
        var inside = t0
        val fresh = HeldSelfie(dir("fresh"), now = { inside })
        fresh.keep(jpeg, t0)
        inside = t0 + HeldSelfie.MAX_AGE_MS - 1
        assertEquals(201, fresh.send(mint = { id }, post = { _, _ -> 201 }))
    }

    /** Privacy before sending, as before taking: the camera off, a guest here or no token sends nothing. */
    @Test
    fun theCameraOffAndAGuestPathNeverSends() {
        assertTrue(HeldSelfie.maySend(cameraOff = false, guest = false, hasToken = true))
        assertFalse(HeldSelfie.maySend(cameraOff = true, guest = false, hasToken = true))
        assertFalse(HeldSelfie.maySend(cameraOff = false, guest = true, hasToken = true))
        assertFalse(HeldSelfie.maySend(cameraOff = false, guest = false, hasToken = false))
        assertFalse(HeldSelfie.maySend(cameraOff = true, guest = true, hasToken = false))
    }

    /** The journal gets counts and statuses only: never the photo, an id or a byte. */
    @Test
    fun theJournalNeverNamesTheIdOrAByte() {
        val lines = ArrayList<String>()
        val held = store(log = { lines += it })
        held.keep(jpeg, t0)
        held.send(mint = { id }, post = { _, _ -> 500 })
        held.send(mint = { null }, post = { _, _ -> 201 })
        held.clear()
        assertTrue("something was said", lines.isNotEmpty())
        for (line in lines) {
            assertFalse("no id: $line", line.contains(id) || line.contains("selfie_0"))
            assertFalse("no photo bytes: $line", line.contains(jpeg.take(8).joinToString("")))
        }
        assertTrue("counts and statuses: $lines", lines.any { it.contains("bytes=${jpeg.size}") } && lines.any { it.contains("status=500") })
    }
}
