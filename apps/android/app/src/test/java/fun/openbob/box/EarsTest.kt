package `fun`.openbob.box

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Bob's ears: the one microphone stream. Mic off (the switch, the mode, privacy) really closes it and mic on really opens
 * it again, and every change goes through [Live.sensed], the seam the privacy dot reads: the dot is never a setting's
 * word for it.
 */
class EarsTest {
    private var opens = 0
    private var closes = 0
    private var works = true
    private var live = Live()
    /** A debug build's test audio ([MicFeed]): it puts [clip] in place of what the stream read, while it lasts. */
    private var clip = shortArrayOf()
    private var drops = 0
    private val feed = object : MicFeed {
        override fun fill(pcm: ShortArray, count: Int): Boolean {
            if (clip.isEmpty()) return false
            clip.copyInto(pcm, 0, 0, minOf(count, clip.size))
            clip = clip.copyOfRange(minOf(count, clip.size), clip.size)
            return true
        }
        override fun drop() { drops++; clip = shortArrayOf() }
    }
    private var fed: MicFeed? = null
    private val ears = Ears(open = { opens++; works }, close = { closes++ }, sensed = { live = live.sensed(it) }, feed = { fed })

    @Test
    fun theStreamOpensWhenBobStartsAndClosesWhenHeStops() {
        assertFalse("nothing is open before he starts", ears.isOpen)
        ears.start()
        assertTrue(ears.isOpen && live.micOn)
        assertEquals(1 to 0, opens to closes)
        ears.start() // already open: not opened twice
        assertEquals(1, opens)
        ears.stop()
        assertFalse(ears.isOpen || live.micOn)
        assertEquals(1 to 1, opens to closes)
    }

    @Test
    fun micOffClosesTheStreamAndMicOnOpensItAgain() {
        ears.start()
        ears.allow(false)
        assertFalse("the stream is closed, not just ignored", ears.isOpen)
        assertFalse("and the dot says so", live.micOn)
        assertEquals(1 to 1, opens to closes)
        ears.allow(false)
        assertEquals("off twice closes once", 1, closes)
        ears.allow(true)
        assertTrue(ears.isOpen && live.micOn)
        assertEquals(2 to 1, opens to closes)
    }

    /** Mic off before the screen starts (privacy saved across a restart): the stream is never opened at all. */
    @Test
    fun aBoxThatStartsWithTheMicOffNeverOpensTheStream() {
        ears.allow(false)
        ears.start()
        assertEquals(0, opens)
        assertFalse(ears.isOpen || live.micOn)
        ears.stop()
        assertEquals("nothing to close", 0, closes)
        // Allowed while stopped: it waits for the start.
        ears.allow(true)
        assertEquals(0, opens)
        ears.start()
        assertTrue(ears.isOpen && live.micOn)
    }

    /** A stream that fails to open is no mic: the dot stays off, and the next start or mic on tries again. */
    @Test
    fun aStreamThatFailsToOpenIsNoMic() {
        works = false
        ears.start()
        assertFalse(ears.isOpen || live.micOn)
        assertEquals(1 to 0, opens to closes)
        works = true
        ears.allow(false)
        ears.allow(true)
        assertTrue(ears.isOpen && live.micOn)
        assertEquals(2, opens)
    }

    /** The room's chunk is what everyone hears, unless a debug build's feed puts its audio in its place. */
    @Test
    fun theOpenStreamHearsTheFeedInPlaceOfTheRoom() {
        ears.start()
        val room = shortArrayOf(1, 1, 1)
        ears.heard(room, room.size)
        assertEquals("no feed: the room", listOf<Short>(1, 1, 1), room.toList())
        fed = feed
        clip = shortArrayOf(7, 8)
        ears.heard(room, room.size)
        assertEquals("the clip in place of the room, the room after it", listOf<Short>(7, 8, 1), room.toList())
    }

    /**
     * The box never hears with the mic off: injected audio is dropped when the stream closes, and audio queued while it was
     * closed is dropped when it opens again, so none of it is ever heard later.
     */
    @Test
    fun micOffDropsTheFeedSoNothingIsHeardLater() {
        fed = feed
        ears.start()
        drops = 0
        clip = shortArrayOf(7, 8)
        ears.allow(false)
        assertTrue("closing drops what was left", clip.isEmpty() && drops == 1)
        clip = shortArrayOf(9) // queued while the mic is off
        val chunk = shortArrayOf(1)
        ears.heard(chunk, 1)
        assertEquals("a closed stream hears nothing of it", 1.toShort(), chunk[0])
        ears.allow(true)
        assertTrue("opening again drops it before the stream reads", clip.isEmpty() && drops == 2)
        ears.heard(chunk, 1)
        assertEquals(1.toShort(), chunk[0])
    }
}
