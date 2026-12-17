package `fun`.openbob.box.net

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class PhotoCacheTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun photos(n: Int, from: Int = 0): List<PhotoItem> = (from until from + n).map { PhotoItem("msg_$it", 1_764_000_000_000L + it * 1000L) }

    /** A fake http: the id's bytes, recording each id it was asked for. */
    private class FakeHttp(val fail: Set<String> = emptySet(), val throws: Set<String> = emptySet()) {
        val asked = mutableListOf<String>()
        fun get(id: String): ByteArray? {
            asked += id
            if (id in throws) throw IOException("dead link")
            return if (id in fail) null else "jpeg:$id".toByteArray()
        }
    }

    @Test fun downloadsAndStoresEachPhoto() {
        val dir = File(tmp.root, "ambient-photos")
        val cache = PhotoCache(dir)
        val http = FakeHttp()
        cache.warm(photos(2), http::get)
        assertEquals(listOf("msg_1", "msg_0"), http.asked)
        assertArrayEquals("jpeg:msg_0".toByteArray(), cache.file("msg_0")!!.readBytes())
        assertEquals(setOf("msg_0", "msg_1"), cache.ids())
    }

    @Test fun keepsThirtyWithTheOldestOut() {
        val cache = PhotoCache(tmp.root)
        cache.warm(photos(30), FakeHttp()::get)
        cache.warm(photos(5, from = 30), FakeHttp()::get)
        val ids = cache.ids()
        assertEquals(30, ids.size)
        (0 until 5).forEach { assertNull(cache.file("msg_$it")) }
        (5 until 35).forEach { assertTrue("msg_$it" in ids) }
    }

    @Test fun readsOnlyTheNewestThirtyOfALongerFeed() {
        val cache = PhotoCache(tmp.root)
        val http = FakeHttp()
        cache.warm(photos(40), http::get)
        assertEquals(30, http.asked.size)
        assertEquals((10 until 40).map { "msg_$it" }.toSet(), cache.ids())
    }

    @Test fun skipsAnIdAlreadyCached() {
        val cache = PhotoCache(tmp.root)
        cache.warm(photos(2), FakeHttp()::get)
        val http = FakeHttp()
        cache.warm(photos(3), http::get)
        assertEquals(listOf("msg_2"), http.asked)
    }

    @Test fun aFailedDownloadLeavesNoFile() {
        val cache = PhotoCache(tmp.root)
        cache.warm(photos(3), FakeHttp(fail = setOf("msg_1"), throws = setOf("msg_2"))::get)
        assertEquals(setOf("msg_0"), cache.ids())
        assertEquals(listOf("msg_0"), tmp.root.list()!!.toList())
        // The next refresh asks for the failed ones again.
        val http = FakeHttp()
        cache.warm(photos(3), http::get)
        assertEquals(listOf("msg_2", "msg_1"), http.asked)
    }

    @Test fun servesTheCachedFileOffline() {
        val dir = File(tmp.root, "ambient-photos")
        PhotoCache(dir).warm(photos(1), FakeHttp()::get)
        // A restart with no link: every read fails, the file stays and is served.
        val offline = PhotoCache(dir)
        offline.warm(photos(1), FakeHttp(throws = setOf("msg_0"))::get)
        assertArrayEquals("jpeg:msg_0".toByteArray(), offline.file("msg_0")!!.readBytes())
        assertNull(offline.file("msg_9"))
    }

    @Test fun neverNamesAFileFromAPath() {
        val cache = PhotoCache(File(tmp.root, "p"))
        val http = FakeHttp()
        cache.warm(listOf(PhotoItem("../escape", 1L), PhotoItem("a/b", 2L)), http::get)
        assertTrue(http.asked.isEmpty())
        assertNull(cache.file("../escape"))
    }
}
