package `fun`.openbob.box.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

class AmbientFeedTest {
    @get:Rule val tmp = TemporaryFolder()

    private val fixture = javaClass.getResource("/net/ambient_feed.json")!!.readText()
    private val tasks = listOf(
        TaskItem("task_overdue_1", "Water the plants", "2026-11-30", overdue = true),
        TaskItem("task_today_2", "Call grandma", "2026-12-01T16:00"),
        TaskItem("task_undated_3", "Fix the bike bell", null),
    )
    private val expected = Ambient(
        tasks = tasks,
        routines = listOf(RoutineItem("Morning brief", "Sunny, 3 tasks", 1764590000000)),
        agenda = listOf(AgendaItem("Dentist", "2026-12-01T15:00", false), AgendaItem("Pi day", "2026-12-02", true)),
        photos = listOf(PhotoItem("msg_abcdefgh", 1764600000000), PhotoItem("msg_ijklmnop", 1764500000000)),
    )

    /** A fake http: answers in turn, recording each If-None-Match it was sent; a null answer throws as a dead link. */
    private class FakeHttp(vararg answers: AmbientFeed.Answer?) {
        val queue = ArrayDeque(answers.toList())
        val sent = mutableListOf<String?>()
        fun get(etag: String?): AmbientFeed.Answer { sent += etag; return queue.removeFirst() ?: throw IOException("down") }
    }

    private fun file(): File = File(tmp.root, "ambient-feed.json")

    @Test fun eachSectionParses() {
        val a = AmbientFeed.parse(fixture)
        assertEquals(expected.tasks, a.tasks)
        assertEquals(expected.routines, a.routines)
        assertEquals(expected.agenda, a.agenda)
        assertEquals(expected.photos, a.photos)
    }

    @Test fun oneGetSendsTheLastEtag() {
        val feed = AmbientFeed(file())
        val http = FakeHttp(AmbientFeed.Answer(200, "W/\"a1\"", fixture), AmbientFeed.Answer(304, null, null))
        feed.refresh(http::get)
        assertEquals(expected, feed.refresh(http::get))
        assertEquals(listOf(null, "W/\"a1\""), http.sent)
        assertEquals("W/\"a1\"", feed.etag)
    }

    @Test fun notModifiedKeepsTheCopy() {
        val feed = AmbientFeed(file())
        feed.apply(200, "W/\"a1\"", fixture)
        assertEquals(expected, feed.apply(304, null, null))
        assertEquals("W/\"a1\"", feed.etag)
    }

    @Test fun aFailedReadKeepsTheCopy() {
        val feed = AmbientFeed(file())
        feed.apply(200, "W/\"a1\"", fixture)
        // A thrown read is retried once, then kept; so is a 5xx after its retry.
        assertEquals(expected, feed.refresh(FakeHttp(null, null)::get))
        assertEquals(expected, feed.refresh(FakeHttp(AmbientFeed.Answer(503, null, "oops"), AmbientFeed.Answer(502, null, null))::get))
        assertEquals("W/\"a1\"", feed.etag)
    }

    @Test fun theDiskCopySurvivesAReload() {
        AmbientFeed(file()).apply(200, "W/\"a1\"", fixture)
        val reloaded = AmbientFeed(file())
        assertEquals(expected, reloaded.ambient)
        assertEquals("W/\"a1\"", reloaded.etag)
        assertEquals(true, reloaded.answered)
        // Offline after the restart: still the copy.
        assertEquals(expected, reloaded.refresh(FakeHttp(null, null)::get))
    }

    @Test fun aBadDiskCopyStartsEmpty() {
        file().writeText("{oops")
        val feed = AmbientFeed(file())
        assertEquals(Ambient(), feed.ambient)
        assertEquals(false, feed.answered)
    }

    @Test fun aBadBodyIsIgnored() {
        val bad = listOf(
            "", "not json", "[]", "{\"tasks\": 7}", "{\"tasks\": [{\"title\": \"no id\"}]}",
            "{\"tasks\": [{\"id\": 3, \"title\": null}]}", "{\"tasks\": [{\"id\": \"a\", \"title\": \"x\", \"due\": 5}]}",
            "{\"routines\": [{\"title\": \"r\", \"summary\": \"s\", \"at\": \"soon\"}]}",
            "{\"agenda\": [{\"title\": \"a\", \"start\": \"2026-12-01\"}]}",
            "{\"photos\": [{\"id\": \"msg_abcdefgh\"}]}", "{\"photos\": {}}",
        )
        for (body in bad) assertEquals(body, Ambient(), AmbientFeed.parse(body))
        val feed = AmbientFeed(file())
        feed.apply(200, "W/\"a1\"", fixture)
        for (body in bad) assertEquals(body, expected, feed.apply(200, "W/\"b2\"", body))
        assertNull(feed.etag)
        assertEquals(expected, AmbientFeed(file()).ambient)
    }

    @Test fun onlyA200Or304CountsAsTheFeedAnswering() {
        val feed = AmbientFeed()
        feed.apply(0, null, null)
        feed.apply(503, null, "oops")
        feed.apply(401, null, null)
        assertEquals(false, feed.answered)
        feed.apply(304, null, null)
        assertEquals(true, feed.answered)
    }

    @Test fun aKindTheFeedLeavesOutKeepsItsCopy() {
        // The server leaves a kind out when its read failed: the box keeps the copy it has of that kind.
        val feed = AmbientFeed(file())
        feed.apply(200, "W/\"a1\"", fixture)
        val noTasks = "{\"settings\":{\"enabled\":true,\"start_after_s\":120,\"slide_s\":10,\"kinds\":[\"tasks\"]},\"photos\":[]}"
        assertEquals(expected.copy(photos = emptyList()), feed.apply(200, "W/\"c3\"", noTasks))
    }

    @Test fun emptyListsClearTheCopy() {
        val feed = AmbientFeed(file())
        feed.apply(200, "W/\"a1\"", fixture)
        val off = "{\"settings\":{\"enabled\":false,\"start_after_s\":120,\"slide_s\":10,\"kinds\":[]},\"tasks\":[],\"routines\":[],\"agenda\":[],\"photos\":[]}"
        assertEquals(Ambient(), feed.apply(200, "W/\"d4\"", off))
        assertEquals(Ambient(), AmbientFeed(file()).ambient)
    }
}
